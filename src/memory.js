// Mémoire de l'appareil : ce que Lectio a déjà calculé ne se recalcule pas.
//
// - Traductions : chaque phrase passée par le moteur est gardée. Un document
//   déjà traduit se rouvre traduit, sans même charger le traducteur (rien à
//   télécharger, rien à démarrer, ≈ 400 Mo de mémoire épargnés sur téléphone).
// - Pages scannées : le texte reconnu, corrections manuelles comprises.
//
// Base séparée de la bibliothèque (db.js) : ce sont des données que l'on
// peut toujours refaire, et la vider ne touche à aucun document. Toute
// panne (navigation privée, espace plein) est sans conséquence : on calcule.
import { state } from "./state.js";
import { tidyParagraphs } from "./ocr.js";

const DB_NAME = "lectio-memory";
const SENTENCES = "sentences"; // { key, value, doc, at }
const SCANS = "scans"; // { key, value, doc, at }
// À changer avec les modèles de traduction : les anciennes phrases ne sont
// alors plus retrouvées, puis disparaissent au fil des nettoyages.
const MODEL_TAG = "b033";
const MAX_SENTENCES = 60_000; // ≈ 20 à 30 Mo
const FLUSH_MS = 400;

let dbPromise = null;
function openDb() {
  dbPromise ||= new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      for (const name of [SENTENCES, SCANS]) {
        const store = request.result.createObjectStore(name, { keyPath: "key" });
        store.createIndex("by-doc", "doc");
        store.createIndex("by-date", "at");
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      // Connexion fermée par le navigateur (iPhone en arrière-plan) : on rouvrira.
      db.onclose = () => {
        dbPromise = null;
      };
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    request.onerror = () => reject(request.error);
  });
  return dbPromise;
}

async function read(storeName, key) {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const request = db.transaction(storeName, "readonly").objectStore(storeName).get(key);
      request.onsuccess = () => resolve(request.result?.value);
      request.onerror = () => reject(request.error);
    });
  } catch {
    dbPromise = null;
    return undefined;
  }
}

// Écritures groupées : une seule transaction pour toutes les phrases d'une page.
const pending = { [SENTENCES]: new Map(), [SCANS]: new Map() };
let flushTimer = null;

function write(storeName, key, value, doc) {
  pending[storeName].set(key, { key, value, doc: doc || "", at: Date.now() });
  flushTimer ||= setTimeout(flushMemory, FLUSH_MS);
}

async function flushMemory() {
  clearTimeout(flushTimer);
  flushTimer = null;
  const batches = Object.entries(pending).map(([name, map]) => [name, [...map.values()]]);
  if (!batches.some(([, rows]) => rows.length)) return;
  Object.values(pending).forEach((map) => map.clear());
  try {
    const db = await openDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction([SENTENCES, SCANS], "readwrite");
      batches.forEach(([name, rows]) => rows.forEach((row) => tx.objectStore(name).put(row)));
      tx.oncomplete = resolve;
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  } catch (err) {
    dbPromise = null;
    console.warn("Mémoire de traduction non enregistrée :", err);
  }
}
// L'onglet passe en arrière-plan : il peut être fermé sans prévenir.
document.addEventListener("visibilitychange", () => {
  if (document.hidden) flushMemory();
});

// ─── Traductions ───────────────────────────────────────────────────────
const sentenceKey = (from, to, text) => `${MODEL_TAG}:${from}:${to}:${text}`;

export function recallTranslation(from, to, text) {
  const key = sentenceKey(from, to, text);
  return pending[SENTENCES].get(key)?.value ?? read(SENTENCES, key);
}

export function rememberTranslation(from, to, text, translated) {
  // Rien n'est gardé en clair d'un document protégé par mot de passe.
  if (translated && !state.currentDocMeta?.locked) write(SENTENCES, sentenceKey(from, to, text), translated, state.currentDocumentId);
}

// ─── Pages scannées ────────────────────────────────────────────────────
const scanKey = (doc, page, kind, lang) => `${doc}:${page}:${kind}:${lang}`;

/** `kind` : "page" (page scannée) ou "images" (texte des figures). */
export async function recallScan(doc, page, kind, lang) {
  if (!doc) return undefined;
  const key = scanKey(doc, page, kind, lang);
  const known = pending[SCANS].get(key)?.value ?? (await read(SCANS, key));
  return known && tidyParagraphs(known); // lus avant la règle de découpage
}

export function rememberScan(doc, page, kind, lang, paragraphs) {
  if (doc && paragraphs && !state.currentDocMeta?.locked) write(SCANS, scanKey(doc, page, kind, lang), paragraphs, doc);
}

// ─── Nettoyage ─────────────────────────────────────────────────────────

/** Oublie tout ce qui vient d'un document supprimé. */
export async function forgetDocument(doc) {
  if (!doc) return;
  await flushMemory();
  try {
    const db = await openDb();
    const tx = db.transaction([SENTENCES, SCANS], "readwrite");
    for (const name of [SENTENCES, SCANS]) {
      const store = tx.objectStore(name);
      store.index("by-doc").getAllKeys(doc).onsuccess = (event) => event.target.result.forEach((key) => store.delete(key));
    }
  } catch {
    // rien à oublier
  }
}

export async function forgetEverything() {
  Object.values(pending).forEach((map) => map.clear());
  try {
    const db = await openDb();
    const tx = db.transaction([SENTENCES, SCANS], "readwrite");
    [SENTENCES, SCANS].forEach((name) => tx.objectStore(name).clear());
  } catch {
    // déjà vide
  }
}

// Une fois par visite, bien après l'ouverture : les plus anciennes phrases
// au-delà de la limite sont retirées.
setTimeout(async () => {
  try {
    const db = await openDb();
    const store = db.transaction(SENTENCES, "readwrite").objectStore(SENTENCES);
    store.count().onsuccess = (event) => {
      let extra = event.target.result - MAX_SENTENCES;
      if (extra <= 0) return;
      store.index("by-date").openCursor().onsuccess = (cursorEvent) => {
        const cursor = cursorEvent.target.result;
        if (!cursor || extra <= 0) return;
        cursor.delete();
        extra -= 1;
        cursor.continue();
      };
    };
  } catch {
    // sans conséquence
  }
}, 30_000);
