// Traduction interactive — façade utilisée par toute l'application.
//
// Le calcul lui-même vit dans translate-core.js. Par défaut il tourne dans
// un Web Worker (translate-worker.js) ; si le worker ne peut pas démarrer
// (navigateur ancien sans « module workers », politique de sécurité…), on
// retombe automatiquement sur le fil principal — plus lent à l'usage mais
// fonctionnel, exactement comme avant la refonte.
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

async function run(message, onProgress) {
  try {
    return await callWorker(message, onProgress);
  } catch (err) {
    if (!(err instanceof WorkerUnavailableError)) throw err;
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

  await run({ type: "load", route }, onProgress);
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

/**
 * Traduit un texte de plusieurs phrases (paragraphe, sélection libre).
 * Les modèles OPUS-MT sont entraînés phrase par phrase et tronquent les
 * textes longs : on traduit donc chaque phrase, puis on recolle.
 */
export async function translateLongText(text, sourceLang, targetLang, options = {}) {
  const sentences = sentencesOf(text, sourceLang)
    .map((s) => s.trim())
    .filter(Boolean);
  if (sentences.length <= 1) return translateText(text, sourceLang, targetLang, options);

  const parts = [];
  for (const sentence of sentences) {
    // Numéros, symboles, ponctuation seule : rien à traduire.
    if (!/\p{L}/u.test(sentence)) parts.push(sentence);
    else parts.push((await translateText(sentence, sourceLang, targetLang, options)) || sentence);
  }
  return parts.join(" ");
}
