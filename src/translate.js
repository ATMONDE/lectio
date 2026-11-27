// Traduction interactive — façade utilisée par toute l'application.
//
// Le calcul lui-même vit dans translate-core.js. Par défaut il tourne dans
// un Web Worker (translate-worker.js) ; si le worker ne peut pas démarrer
// (navigateur ancien sans « module workers », politique de sécurité…), on
// retombe automatiquement sur le fil principal — plus lent à l'usage mais
// fonctionnel, exactement comme avant la refonte.
import { trackStep, constrained, useEngine, registerEngine } from "./device.js";
// Dépendance circulaire volontaire (utilisée seulement dans des fonctions).
import "./ocr.js";
import { LANGUAGES, resolveRoute } from "./translate-core.js";

export { LANGUAGES };

const readyPairs = new Set(); // paires dont le modèle est chargé en mémoire
const memo = new Map(); // "src:tgt:texte" -> traduction (réponses instantanées)
const MEMO_MAX = 6000;

class SupersededError extends Error {}
class WorkerUnavailableError extends Error {}

// ─── Backend « worker » ────────────────────────────────────────────────
let worker = null;
let workerBroken = false;
let workerEverReady = false;
let nextId = 1;
const pending = new Map(); // id -> { resolve, reject, onProgress }

function getWorker() {
  if (workerBroken) return null;
  if (worker) return worker;
  try {
    worker = new Worker(new URL("./translate-worker.js", import.meta.url), { type: "module" });
  } catch (err) {
    console.warn("Worker de traduction indisponible, repli sur le fil principal :", err);
    workerBroken = true;
    return null;
  }
  worker.addEventListener("message", (event) => {
    workerEverReady = true;
    const { id, type } = event.data;
    const job = pending.get(id);
    if (!job) return;
    if (type === "progress") {
      job.onProgress?.(event.data.progress);
      return;
    }
    pending.delete(id);
    if (type === "done") job.resolve(event.data.text);
    else if (type === "superseded") job.reject(new SupersededError("Demande remplacée par une plus récente."));
    else job.reject(new Error(event.data.message));
  });
  // "error" sur le worker lui-même = le script n'a pas pu se charger ou
  // s'est arrêté : toutes les demandes en cours repartent sur le repli.
  worker.addEventListener("error", (event) => {
    console.warn("Worker de traduction arrêté, repli sur le fil principal :", event.message || event);
    workerBroken = true;
    worker = null;
    pending.forEach((job) => job.reject(new WorkerUnavailableError("worker indisponible")));
    pending.clear();
  });
  return worker;
}

function callWorker(message, onProgress) {
  const w = getWorker();
  if (!w) return Promise.reject(new WorkerUnavailableError("worker indisponible"));
  return new Promise((resolve, reject) => {
    const id = nextId;
    nextId += 1;
    pending.set(id, { resolve, reject, onProgress });
    w.postMessage({ ...message, id });
  });
}

// ─── Backend de repli (fil principal) ──────────────────────────────────
let corePromise = null;
const core = () => (corePromise ||= import("./translate-core.js"));

function run(message, onProgress) {
  clearTimeout(idleTimer);
  const job = useEngine("translator", () => runNow(message, onProgress));
  if (constrained) job.finally(scheduleIdleRelease).catch(() => {});
  return job;
}

// Sur téléphone, le modèle (≈ 500 à 650 Mo en mémoire pendant qu'il sert,
// mesuré) est déchargé après une minute sans traduction : la mémoire n'est
// occupée que pendant qu'on traduit vraiment. Il se recharge depuis le cache
// du navigateur en quelques secondes à la demande suivante.
const IDLE_RELEASE_MS = 60_000;
let idleTimer = null;
function scheduleIdleRelease() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(releaseTranslator, IDLE_RELEASE_MS);
}

async function runNow(message, onProgress) {
  try {
    return await callWorker(message, onProgress);
  } catch (err) {
    if (!(err instanceof WorkerUnavailableError)) throw err;
    // Sur un appareil modeste, si le worker s'est arrêté après avoir chargé
    // un modèle (mémoire), on ne recharge pas tout une seconde fois sur le
    // fil principal : ce serait le plus sûr moyen de faire fermer l'onglet.
    if (constrained && workerEverReady) throw new Error("Le traducteur s'est arrêté faute de mémoire. Recharge la page puis réessaie.");
    const { loadRoute, translateRoute } = await core();
    if (message.type === "load") return loadRoute(message.route, onProgress);
    return translateRoute(message.text, message.route);
  }
}

// ─── API publique ──────────────────────────────────────────────────────
function unsupportedPairError(sourceLang, targetLang) {
  const names = Object.values(LANGUAGES)
    .map(({ label }) => label)
    .join(", ");
  return new Error(
    `Paire non prise en charge pour l'instant : ${sourceLang} → ${targetLang}. Langues disponibles : ${names}.`
  );
}

export function isEngineReady(sourceLang, targetLang) {
  const route = resolveRoute(sourceLang, targetLang);
  if (route === null) return false;
  return route.every((key) => readyPairs.has(key));
}

const listeners = new Set();
/** Prévient l'interface quand un modèle devient disponible. */
export function onEngineReady(listener) {
  listeners.add(listener);
}

export async function loadEngine(sourceLang, targetLang, onProgress) {
  const route = resolveRoute(sourceLang, targetLang);
  if (route === null) throw unsupportedPairError(sourceLang, targetLang);
  if (route.every((key) => readyPairs.has(key))) return;

  await trackStep(`chargement du traducteur (${route.join(", ")})`, run({ type: "load", route }, onProgress));
  route.forEach((key) => readyPairs.add(key));
  listeners.forEach((listener) => listener());
}

/**
 * @param {object} [options]
 * @param {string} [options.channel] Les demandes d'un même canal se
 *   remplacent (seule la dernière est calculée) et sont prioritaires.
 *   Une demande remplacée rejette avec une erreur `isSuperseded(err)`.
 */
export async function translateText(text, sourceLang, targetLang, options = {}) {
  const route = resolveRoute(sourceLang, targetLang);
  if (route === null) throw unsupportedPairError(sourceLang, targetLang);
  if (route.length === 0) return text; // même langue source et cible

  const key = `${sourceLang}:${targetLang}:${text}`;
  if (memo.has(key)) return memo.get(key);

  const translated = await run({ type: "translate", route, text, channel: options.channel });
  if (!route.every((pair) => readyPairs.has(pair))) {
    route.forEach((pair) => readyPairs.add(pair));
    listeners.forEach((listener) => listener());
  }
  if (memo.size >= MEMO_MAX) memo.delete(memo.keys().next().value);
  memo.set(key, translated);
  return translated;
}

export function isSuperseded(err) {
  return err instanceof SupersededError;
}

/** Message d'erreur lisible par un humain (jamais une trace technique). */
export function friendlyTranslationError(err) {
  const message = err?.message || "";
  if (!navigator.onLine) {
    return "Tu es hors connexion et ce traducteur n'a pas encore été téléchargé sur cet appareil.";
  }
  if (/Failed to fetch|NetworkError|dynamically imported|Load failed|import/i.test(message)) {
    return "Le traducteur n'a pas pu être téléchargé. Vérifie ta connexion, puis réessaie.";
  }
  return message || "Traduction indisponible pour le moment.";
}

const segmenters = new Map();
function sentencesOf(text, lang) {
  if (!("Segmenter" in Intl)) return text.match(/[^.!?…]+[.!?…]*\s*/g) || [text];
  if (!segmenters.has(lang)) segmenters.set(lang, new Intl.Segmenter(lang, { granularity: "sentence" }));
  return [...segmenters.get(lang).segment(text)].map((s) => s.segment);
}

// Une phrase qui commence par un pronom ou un démonstratif (« It », « She »,
// « Elle », « Cela »…) dépend de la précédente : seule, le modèle ne sait pas
// de quoi elle parle.
const CONTEXT_STARTERS = {
  en: "it he she they this that these those its his her their there",
  fr: "il elle ils elles ce cela ça ceci celui celle ceux celles son sa ses leur leurs on y",
  es: "él ella ellos ellas esto eso este esta estos estas su sus lo le",
  de: "er sie es dies diese dieser dieses das ihr ihre sein seine dort",
  it: "egli ella esso essa lui lei loro questo questa questi queste quello quella suo sua suoi sue lì ciò",
  nl: "hij zij ze het dit dat deze die zijn haar hun daar",
  ru: "он она оно они это этот эта эти тот та те его её их там",
};
const starterSets = Object.fromEntries(Object.entries(CONTEXT_STARTERS).map(([lang, words]) => [lang, new Set(words.split(" "))]));
const CONTEXT_MAX_CHARS = 320;

function needsContext(sentence, lang) {
  const first = sentence.match(/[\p{L}']+/u)?.[0]?.toLowerCase().replace(/^(c|l|j|s|d|qu)'/, "");
  return Boolean(first && starterSets[lang]?.has(first));
}

// Regroupe chaque phrase « dépendante » avec celle(s) qui la précède(nt).
function groupForContext(sentences, lang) {
  const groups = [];
  sentences.forEach((sentence) => {
    const last = groups[groups.length - 1];
    const joinedLength = last ? last.join(" ").length + sentence.length : Infinity;
    if (last && last.length < 3 && joinedLength <= CONTEXT_MAX_CHARS && needsContext(sentence, lang)) last.push(sentence);
    else groups.push([sentence]);
  });
  return groups;
}

// Le modèle traduit mieux avec le contexte… mais, sur plusieurs phrases, il
// lui arrive d'en OUBLIER une (mesuré : voir docs/handoff-technique.md). La
// version « avec contexte » n'est donc acceptée que si rien ne manque :
// longueur comparable à la traduction phrase par phrase, et tous les nombres
// de l'original présents.
function contextTranslationIsComplete(joint, solos, source) {
  const reference = solos.join(" ").length || 1;
  const ratio = joint.length / reference;
  if (ratio < 0.72 || ratio > 1.35) return false;
  return (source.match(/\d+/g) || []).every((number) => joint.includes(number));
}

/**
 * Traduit un texte de plusieurs phrases (paragraphe, sélection libre, page
 * entière) dans le sens du texte : phrase par phrase (les modèles OPUS-MT
 * tronquent les textes longs), en donnant à chaque phrase qui en dépend
 * celle qui la précède.
 */
export async function translateLongText(text, sourceLang, targetLang, options = {}) {
  const sentences = sentencesOf(text, sourceLang)
    .map((s) => s.trim())
    .filter(Boolean);
  if (sentences.length <= 1) return translateText(text, sourceLang, targetLang, options);

  const translateOne = async (sentence) =>
    // Numéros, symboles, ponctuation seule : rien à traduire.
    /\p{L}/u.test(sentence) ? (await translateText(sentence, sourceLang, targetLang, options)) || sentence : sentence;

  const parts = [];
  for (const group of groupForContext(sentences, sourceLang)) {
    const solos = [];
    for (const sentence of group) solos.push(await translateOne(sentence));
    if (group.length === 1) {
      parts.push(solos[0]);
      continue;
    }
    const source = group.join(" ");
    const joint = await translateText(source, sourceLang, targetLang, options);
    parts.push(contextTranslationIsComplete(joint, solos, source) ? joint : solos.join(" "));
  }
  return parts.join(" ");
}

/**
 * Décharge le modèle de traduction (arrêt du worker) s'il ne travaille pas.
 * Les traductions déjà faites restent en mémoire ; le modèle se recharge
 * depuis le cache du navigateur à la prochaine demande.
 */
export function releaseTranslator() {
  if (!worker || pending.size) return;
  worker.terminate();
  worker = null;
  readyPairs.clear();
  listeners.forEach((listener) => listener());
}
registerEngine("translator", releaseTranslator);
