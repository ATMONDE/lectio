// Traduction — façade utilisée par toute l'application.
//
// Moteur : Bergamot, celui que Firefox utilise pour traduire sur l'appareil
// (Mozilla, licence MPL-2.0, copie dans vendor/bergamot/), avec les modèles
// publics du projet Bergamot / Firefox Translations (src/translation-models.json),
// servis par Lectio sous /models/ (réécriture Vercel vers leur stockage public :
// le CDN de Mozilla refuse les navigateurs Chrome, Android compris). Il remplace depuis le 27/11/2026 le moteur ONNX (transformers.js +
// OPUS-MT), qui occupait ≈ 1 Go dans Safari et faisait fermer l'onglet sur
// iPhone. Mesuré dans WebKit : ≈ 400 Mo au pic pour un modèle, 10 fois plus
// rapide — voir docs/handoff-technique.md.
//
// Chaque paire passe par l'anglais quand elle ne le contient pas (ex.
// français → espagnol = français → anglais → espagnol), comme dans Firefox.
import { trackStep, constrained, veryConstrained, isIOS, useEngine, registerEngine } from "./device.js";
import { BatchTranslator, TranslatorBacking } from "../vendor/bergamot/translator.js";
// Dépendance circulaire volontaire (utilisée seulement dans des fonctions).
import { recallTranslation, rememberTranslation } from "./memory.js";
import { readableError } from "./utils.js";
import "./ocr.js";

export const LANGUAGES = {
  en: { label: "Anglais" },
  fr: { label: "Français" },
  es: { label: "Espagnol" },
  de: { label: "Allemand" },
  it: { label: "Italien" },
  nl: { label: "Néerlandais" },
  ru: { label: "Russe" },
};

const MODEL_CACHE = "lectio-models-v2";
const OLD_MODEL_CACHES = ["lectio-models-v1"]; // modèles gardés sur l'appareil (hors connexion)
const MEMO_MAX = 6000;
const MAX_TOGETHER = 8; // phrases traduites d'un même calcul
const JOB_TIMEOUT_MS = 90_000;

const readyPairs = new Set(); // « fr-en »… : modèles chargés dans le moteur
const memo = new Map(); // "src:tgt:texte" -> traduction (réponses instantanées)

class SupersededError extends Error {}

/** Modèles nécessaires pour une paire : [] si même langue, null si non prise en charge. */
function resolveRoute(sourceLang, targetLang) {
  if (!(sourceLang in LANGUAGES) || !(targetLang in LANGUAGES)) return null;
  if (sourceLang === targetLang) return [];
  if (sourceLang === "en" || targetLang === "en") return [`${sourceLang}-${targetLang}`];
  return [`${sourceLang}-en`, `en-${targetLang}`];
}

// ─── Fichiers des modèles : cache de l'appareil + progression ──────────
let registryPromise = null;
function registry() {
  registryPromise ||= fetch(new URL("./translation-models.json", import.meta.url))
    .then((response) => response.json())
    .catch((cause) => {
      registryPromise = null;
      throw new Error("Téléchargement du modèle impossible (catalogue)", { cause });
    });
  return registryPromise;
}

let progress = null; // { total, loaded: Map(url -> octets), onProgress }

let extendJob = null; // repousse le délai de la tâche en cours
function reportProgress(url, bytes) {
  extendJob?.(); // ça avance : une connexion lente n'est pas une panne
  if (!progress) return;
  progress.loaded.set(url, bytes);
  let loaded = 0;
  progress.loaded.forEach((value) => {
    loaded += value;
  });
  progress.onProgress?.(Math.min(100, (loaded / progress.total) * 100));
}

function hexToBase64(hex) {
  return btoa(String.fromCharCode(...hex.match(/../g).map((byte) => parseInt(byte, 16))));
}

let oldCachesCleared = false;
async function openModelCache() {
  try {
    if (!oldCachesCleared) {
      oldCachesCleared = true;
      // Anciens modèles (autre source) : place libérée sur l'appareil.
      await Promise.all(OLD_MODEL_CACHES.map((name) => caches.delete(name).catch(() => {})));
    }
    return await caches.open(MODEL_CACHE);
  } catch {
    return null; // Cache API indisponible : on téléchargera à chaque fois
  }
}

// Télécharge (ou relit depuis l'appareil) un fichier de modèle, en vérifiant
// son empreinte SHA-256 publiée avec le modèle. Le téléchargement est écrit
// DIRECTEMENT dans le cache de l'appareil, puis relu une seule fois : une
// seule copie du fichier en mémoire (mesuré : plusieurs centaines de Mo de
// moins au pic dans Safari qu'en assemblant le fichier morceau par morceau).
async function fetchModelFile(url, checksum) {
  const cache = await openModelCache();
  const cached = cache && (await cache.match(url));
  if (cached) {
    reportProgress(url, Number(cached.headers.get("Content-Length")) || 1e9);
    return cached.arrayBuffer();
  }
  if (!cache) return downloadModelFile(null, url, checksum);

  // Même fichier déjà en route (nouvel essai) : on attend celui-là.
  if (!downloads.has(url)) {
    downloads.set(url, keepModelFile(cache, url, checksum).finally(() => downloads.delete(url)));
  }
  const direct = await downloads.get(url);
  if (direct) return direct.slice(0);
  const stored = await cache.match(url);
  if (!stored) throw new Error("Modèle introuvable dans le cache après téléchargement");
  return stored.arrayBuffer();
}

// Mémoire de l'appareil pleine : le traducteur sert quand même, sans être
// gardé pour la prochaine fois.
async function keepModelFile(cache, url, checksum) {
  try {
    return await downloadModelFile(cache, url, checksum);
  } catch (err) {
    if (err?.name !== "QuotaExceededError") throw err;
    console.warn("Plus de place pour garder le traducteur sur l'appareil.");
    return downloadModelFile(null, url, checksum);
  }
}

// Range le fichier dans le cache (et ne retourne rien), ou retourne ses
// octets quand le navigateur ne sait pas l'y ranger au fil de l'eau.
const downloads = new Map();
async function downloadModelFile(cache, url, checksum) {
  const response = await fetch(url, {
    credentials: "omit",
    integrity: checksum ? `sha256-${hexToBase64(checksum)}` : undefined,
  });
  if (!response.ok) throw new Error(`Téléchargement du modèle impossible (HTTP ${response.status})`);

  if (!cache || !response.body || typeof TransformStream === "undefined") {
    const buffer = await response.arrayBuffer();
    reportProgress(url, buffer.byteLength);
    return buffer;
  }

  // Compte les octets au passage, pour la barre de progression.
  let received = 0;
  const counter = new TransformStream({
    transform(chunk, controller) {
      received += chunk.byteLength;
      reportProgress(url, received);
      controller.enqueue(chunk);
    },
  });
  await cache.put(
    url,
    new Response(response.body.pipeThrough(counter), {
      headers: { "Content-Type": "application/octet-stream", "Content-Length": String(response.headers.get("Content-Length") || "") },
    })
  );
  return null;
}

// Adaptateur entre le moteur de Mozilla et Lectio : catalogue local des
// modèles, téléchargements mis en cache, et AUCUNE copie des modèles gardée
// dans la page (le worker a la sienne ; en garder une seconde doublerait la
// mémoire).
class LectioBacking extends TranslatorBacking {
  async loadModelRegistery() {
    const entries = await registry();
    return Object.entries(entries).map(([key, files]) => ({ from: key.slice(0, 2), to: key.slice(2, 4), files }));
  }

  getTranslationModel(pair, options) {
    return this.loadTranslationModel(pair, options);
  }

  fetch(url, checksum) {
    return fetchModelFile(url, checksum);
  }
}

// ─── Le moteur ─────────────────────────────────────────────────────────
let translator = null;
function getTranslator() {
  if (!translator) {
    const options = { pivotLanguage: "en", downloadTimeout: 0, workers: 1, batchSize: MAX_TOGETHER };
    translator = new BatchTranslator(
      {
        ...options,
        // Erreur du moteur lui-même (démarrage impossible, arrêt) : la
        // demande en cours échoue tout de suite, sans attendre le délai.
        onerror: (err) => {
          console.error("Moteur de traduction :", err);
          failCurrentJob?.(engineError(err));
        },
      },
      new LectioBacking(options)
    );
  }
  return translator;
}

// File d'attente : un calcul à la fois. Les demandes d'un même « canal »
// (le survol) se remplacent — inutile de traduire un mot que le curseur a
// déjà quitté — et passent devant le travail de fond (document entier).
const queue = [];
let busy = false;

// Un mot demande plusieurs calculs à la suite : `order` (numéro de la demande)
// empêche la suite d'un ancien mot de prendre la place du mot le plus récent.
const latestOrder = new Map(); // canal → plus grand numéro vu

function run(task, { channel, order = 0 } = {}) {
  clearTimeout(idleTimer);
  return new Promise((resolve, reject) => {
    if (channel && order) {
      if (order < (latestOrder.get(channel) || 0)) {
        reject(new SupersededError("Demande remplacée par une plus récente."));
        return;
      }
      latestOrder.set(channel, order);
    }
    const job = { task, channel, resolve, reject };
    if (channel) {
      for (let i = queue.length - 1; i >= 0; i -= 1) {
        if (queue[i].channel === channel) {
          queue[i].reject(new SupersededError("Demande remplacée par une plus récente."));
          queue.splice(i, 1);
        }
      }
      queue.unshift(job);
    } else {
      queue.push(job);
    }
    pump();
  });
}

async function pump() {
  if (busy) return;
  busy = true;
  while (queue.length) {
    // Une demande de l'utilisateur passe seule et d'abord ; le travail de
    // fond part par lots, que le moteur traduit d'un seul calcul (≈ 2 fois
    // plus rapide sur une page entière, même texte).
    const jobs = [queue.shift()];
    while (!jobs[0].channel && queue.length && !queue[0].channel && jobs.length < MAX_TOGETHER) jobs.push(queue.shift());
    const settle = (job) =>
      Promise.resolve()
        .then(job.task)
        .then(job.resolve, job.reject);
    try {
      await useEngine("translator", () => withJobTimeout(Promise.all(jobs.map(settle))));
    } catch (err) {
      jobs.forEach((job) => job.reject(err)); // sans effet sur ceux déjà rendus
    }
  }
  busy = false;
  if (constrained) scheduleIdleRelease();
}

let failCurrentJob = null;

function engineError(err) {
  const message = String(err?.message || err);
  if (/WebAssembly|initiali[sz]e|wasm/i.test(message)) {
    return readableError("Le moteur de traduction n'a pas pu démarrer sur cet appareil. Recharge la page puis réessaie.");
  }
  return err instanceof Error ? err : new Error(message);
}

// Filets de sécurité : une erreur signalée par le moteur fait échouer la
// demande aussitôt ; et si le moteur s'est arrêté sans rien dire (mémoire),
// ses promesses ne se résolvent jamais — au-delà du délai, on le remplace.
function withJobTimeout(promise) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      failCurrentJob = (err) => {
        resetTranslator();
        reject(err);
      };
      extendJob = () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          resetTranslator();
          reject(readableError("Le traducteur ne répond plus. Réessaie : il va redémarrer."));
        }, JOB_TIMEOUT_MS);
      };
      extendJob();
    }),
  ]).finally(() => {
    clearTimeout(timer);
    failCurrentJob = null;
    extendJob = null;
  });
}

// Sur iPhone (et en mode économe), le modèle est déchargé après une minute
// sans traduction : la mémoire n'est occupée que pendant qu'on traduit.
// Ailleurs (Android…), il reste prêt cinq minutes : les téléphones Android
// moins rapides mettaient plusieurs secondes à le recharger à chaque pause.
const IDLE_RELEASE_MS = isIOS || veryConstrained ? 60_000 : 300_000;
let idleTimer = null;
function scheduleIdleRelease() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(releaseTranslator, IDLE_RELEASE_MS);
}

function resetTranslator() {
  try {
    translator?.delete();
  } catch {
    // déjà arrêté
  }
  translator = null;
  readyPairs.clear();
  listeners.forEach((listener) => listener());
}

/** Décharge le moteur s'il ne travaille pas (rechargé à la demande suivante). */
export function releaseTranslator() {
  if (!translator || busy || queue.length) return;
  resetTranslator();
}
registerEngine("translator", releaseTranslator);

// ─── API publique ──────────────────────────────────────────────────────
function unsupportedPairError(sourceLang, targetLang) {
  const names = Object.values(LANGUAGES)
    .map(({ label }) => label)
    .join(", ");
  return readableError(
    `Paire non prise en charge pour l'instant : ${sourceLang} → ${targetLang}. Langues disponibles : ${names}.`
  );
}

export function isEngineReady(sourceLang, targetLang) {
  const route = resolveRoute(sourceLang, targetLang);
  if (route === null) return false;
  return route.every((key) => readyPairs.has(key));
}

const listeners = new Set();
/** Prévient l'interface quand un modèle devient disponible (ou est déchargé). */
export function onEngineReady(listener) {
  listeners.add(listener);
}

function markReady(route) {
  if (route.every((key) => readyPairs.has(key))) return;
  route.forEach((key) => readyPairs.add(key));
  listeners.forEach((listener) => listener());
}

async function translateRaw(text, sourceLang, targetLang, html = false) {
  const response = await getTranslator().translate({ from: sourceLang, to: targetLang, text, html });
  return response?.target?.text ?? "";
}

/** Poids du traducteur d'une paire, en octets (0 si inconnu). */
export async function engineSize(sourceLang, targetLang) {
  const entries = await registry().catch(() => ({}));
  const files = (resolveRoute(sourceLang, targetLang) || []).flatMap((key) => Object.values(entries[key.replace("-", "")] || {}));
  return files.reduce((sum, file) => sum + (file.size || 0), 0);
}

/** Télécharge (si besoin) et charge les modèles d'une paire, avec progression. */
export async function loadEngine(sourceLang, targetLang, onProgress) {
  const route = resolveRoute(sourceLang, targetLang);
  if (route === null) throw unsupportedPairError(sourceLang, targetLang);
  if (route.every((key) => readyPairs.has(key))) return;

  const entries = await registry();
  // Téléphone : un seul traducteur à la fois. Chaque langue de plus gardait
  // sinon 110 à 160 Mo ; relire un modèle déjà téléchargé prend moins d'une
  // seconde. (Sans effet si le moteur travaille.)
  if (constrained && [...readyPairs].some((key) => !route.includes(key))) releaseTranslator();
  const files = route.flatMap((key) => Object.values(entries[key.replace("-", "")] || {}));
  progress = { total: files.reduce((sum, file) => sum + (file.size || 0), 0) || 1, loaded: new Map(), onProgress };
  try {
    // Une toute petite traduction force le chargement des modèles.
    await trackStep(`chargement du traducteur (${route.join(", ")})`, run(() => translateRaw(".", sourceLang, targetLang)));
  } finally {
    progress = null;
  }
  markReady(route);
}

/**
 * @param {object} [options]
 * @param {string} [options.channel] Les demandes d'un même canal se
 *   remplacent (seule la dernière est calculée) et sont prioritaires.
 *   Une demande remplacée rejette avec une erreur `isSuperseded(err)`.
 */
const engineLoads = new Map(); // paire → chargement en cours
export async function translateText(text, sourceLang, targetLang, options = {}) {
  const route = resolveRoute(sourceLang, targetLang);
  if (route === null) throw unsupportedPairError(sourceLang, targetLang);
  if (route.length === 0) return text; // même langue source et cible

  const key = `${sourceLang}:${targetLang}:${text}`;
  if (memo.has(key)) return memo.get(key);

  // Déjà traduite lors d'une visite précédente : relue sur l'appareil.
  const recalled = await recallTranslation(sourceLang, targetLang, text);
  if (recalled !== undefined) return keepInMemo(key, recalled);

  // `onEngineNeeded` : appelé seulement s'il faut vraiment le moteur — c'est
  // là que l'appelant le charge en affichant sa progression.
  if (options.onEngineNeeded && !isEngineReady(sourceLang, targetLang)) {
    // Plusieurs phrases demandées ensemble : un seul chargement.
    const pair = `${sourceLang}:${targetLang}`;
    if (!engineLoads.has(pair)) {
      engineLoads.set(pair, Promise.resolve(options.onEngineNeeded()).finally(() => engineLoads.delete(pair)));
    }
    await engineLoads.get(pair);
  }
  if (memo.has(key)) return memo.get(key);

  const translated = await run(() => translateRaw(text, sourceLang, targetLang), options);
  markReady(route);
  rememberTranslation(sourceLang, targetLang, text, translated);
  return keepInMemo(key, translated);
}

/**
 * Quel mot traduit quel mot ? Chaque mot de la phrase est entouré d'une
 * balise, que le moteur replace dans sa traduction d'après son alignement
 * interne. Une seule traduction, et la carte vaut pour toute la phrase.
 * @returns {Promise<{ target: string, links: { a, b, c, d }[] }>}
 *   [a, b[ dans `text` correspond à [c, d[ dans `target` (une même source peut
 *   donner plusieurs liens, ou aucun).
 */
const wordMaps = new Map();
export async function mapWords(text, sourceLang, targetLang, options = {}) {
  const key = `${sourceLang}:${targetLang}:${text}`;
  if (wordMaps.has(key)) return wordMaps.get(key);
  if (options.onEngineNeeded && !isEngineReady(sourceLang, targetLang)) await options.onEngineNeeded();
  const escape = (part) => part.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const words = [];
  let html = "";
  let cursor = 0;
  for (const match of text.matchAll(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu)) {
    const end = match.index + match[0].length;
    html += `${escape(text.slice(cursor, match.index))}<u id="${words.length}">${escape(match[0])}</u>`;
    words.push([match.index, end]);
    cursor = end;
  }
  html += escape(text.slice(cursor));
  const tagged = await run(() => translateRaw(html, sourceLang, targetLang, true), options);

  // Lu comme un document inerte : rien de ce texte n'entre dans la page.
  const body = new DOMParser().parseFromString(tagged, "text/html").body;
  const links = [];
  let target = "";
  const walk = (node, id) => {
    if (node.nodeType === 3) {
      if (words[id] && node.data.trim()) {
        const lead = node.data.length - node.data.trimStart().length;
        const c = target.length + lead;
        links.push({ a: words[id][0], b: words[id][1], c, d: c + node.data.trim().length });
      }
      target += node.data;
    } else node.childNodes.forEach((child) => walk(child, node.id || id));
  };
  walk(body, "");
  const map = { target, links };
  if (wordMaps.size >= 200) wordMaps.delete(wordMaps.keys().next().value);
  wordMaps.set(key, map);
  return map;
}

function keepInMemo(key, translated) {
  if (memo.size >= MEMO_MAX) memo.delete(memo.keys().next().value);
  memo.set(key, translated);
  return translated;
}

export function isSuperseded(err) {
  return err instanceof SupersededError;
}

/** Message d'erreur lisible par un humain (jamais une trace technique). */
export function friendlyTranslationError(err, fallback = "Traduction indisponible pour le moment. Réessaie.") {
  const message = err?.message || "";
  if (err?.readable) return message;
  if (err?.name === "QuotaExceededError") return "Il n'y a plus de place sur cet appareil.";
  // Seuls les vrais échecs de téléchargement accusent le traducteur.
  if (/Could not fetch|Téléchargement du modèle|Modèle introuvable/i.test(message)) {
    return navigator.onLine
      ? "Le traducteur n'a pas pu être téléchargé. Vérifie ta connexion, puis réessaie."
      : "Tu es hors connexion et ce traducteur n'a pas encore été téléchargé sur cet appareil.";
  }
  if (err instanceof RangeError || /out of memory|allocation failed/i.test(message)) return "Mémoire insuffisante sur cet appareil.";
  return fallback;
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
 * entière) dans le sens du texte : phrase par phrase, en donnant à chaque
 * phrase qui en dépend celle qui la précède.
 */
export async function translateLongText(text, sourceLang, targetLang, options = {}) {
  const sentences = sentencesOf(text, sourceLang)
    .map((s) => s.trim())
    .filter(Boolean);
  if (sentences.length <= 1) return translateText(text, sourceLang, targetLang, options);

  const translateOne = async (sentence) =>
    // Numéros, symboles, ponctuation seule : rien à traduire.
    /\p{L}/u.test(sentence) ? (await translateText(sentence, sourceLang, targetLang, options)) || sentence : sentence;

  const translateGroup = async (group) => {
    if (group.length === 1) return translateOne(group[0]);
    const source = group.join(" ");
    const [joint, ...solos] = await all([() => translateText(source, sourceLang, targetLang, options), ...group.map((s) => () => translateOne(s))]);
    return contextTranslationIsComplete(joint, solos, source) ? joint : solos.join(" ");
  };
  // Travail de fond : tout est demandé d'un coup, le moteur groupe. Dans la
  // bulle (canal), une demande remplace la précédente : l'une après l'autre.
  const all = async (tasks) => {
    if (!options.channel) return Promise.all(tasks.map((task) => task()));
    const results = [];
    for (const task of tasks) results.push(await task());
    return results;
  };
  return (await all(groupForContext(sentences, sourceLang).map((group) => () => translateGroup(group)))).join(" ");
}

