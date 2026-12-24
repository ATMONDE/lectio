// Étape 4 — bibliothèque de documents, surlignages, réglages.
// Petit wrapper IndexedDB sans dépendance. Voir docs/handoff-technique.md.
//
// 4 object stores :
// - documents  : métadonnées (titre, nb de pages, dernière page lue, dates)
// - files      : le contenu binaire (ArrayBuffer) du PDF, séparé des
//                métadonnées pour ne pas réécrire un gros blob à chaque
//                changement de page (seul "documents" est mis à jour souvent)
// - highlights : surlignages, indexés par documentId
// - settings   : réglages simples clé/valeur (ex. seuil de confiance OCR)

const DB_NAME = "lectio";
const DB_VERSION = 1;

const STORE_DOCUMENTS = "documents";
const STORE_FILES = "files";
const STORE_HIGHLIGHTS = "highlights";
const STORE_SETTINGS = "settings";

let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_DOCUMENTS)) {
        db.createObjectStore(STORE_DOCUMENTS, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(STORE_FILES)) {
        db.createObjectStore(STORE_FILES, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(STORE_HIGHLIGHTS)) {
        const highlightStore = db.createObjectStore(STORE_HIGHLIGHTS, { keyPath: "id" });
        highlightStore.createIndex("by-document", "documentId");
      }
      if (!db.objectStoreNames.contains(STORE_SETTINGS)) {
        db.createObjectStore(STORE_SETTINGS, { keyPath: "key" });
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      // Connexion coupée par le navigateur (iPhone en arrière-plan) ou base
      // demandée par un autre onglet : la suivante sera rouverte.
      db.onclose = () => {
        dbPromise = null;
      };
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    request.onerror = () => {
      dbPromise = null; // l'échec n'est pas définitif
      reject(request.error);
    };
  });
  return dbPromise;
}

function reqToPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

// --- Documents (métadonnées) ------------------------------------------------
export async function saveDocument(doc) {
  const db = await openDb();
  const tx = db.transaction(STORE_DOCUMENTS, "readwrite");
  tx.objectStore(STORE_DOCUMENTS).put(doc);
  await txDone(tx);
}

export async function getDocument(id) {
  const db = await openDb();
  const tx = db.transaction(STORE_DOCUMENTS, "readonly");
  const result = await reqToPromise(tx.objectStore(STORE_DOCUMENTS).get(id));
  return result || null;
}

export async function listDocuments() {
  const db = await openDb();
  const tx = db.transaction(STORE_DOCUMENTS, "readonly");
  const all = await reqToPromise(tx.objectStore(STORE_DOCUMENTS).getAll());
  return all.sort((a, b) => (b.lastOpenedAt || 0) - (a.lastOpenedAt || 0));
}

export async function deleteDocument(id) {
  const highlights = await listHighlights(id);
  const db = await openDb();
  // Suppression en cascade : le document, son fichier, et ses surlignages.
  const tx = db.transaction([STORE_DOCUMENTS, STORE_FILES, STORE_HIGHLIGHTS], "readwrite");
  tx.objectStore(STORE_DOCUMENTS).delete(id);
  tx.objectStore(STORE_FILES).delete(id);
  const highlightStore = tx.objectStore(STORE_HIGHLIGHTS);
  highlights.forEach((highlight) => highlightStore.delete(highlight.id));
  await txDone(tx);
}

export async function clearLibrary() {
  const db = await openDb();
  const tx = db.transaction([STORE_DOCUMENTS, STORE_FILES, STORE_HIGHLIGHTS], "readwrite");
  tx.objectStore(STORE_DOCUMENTS).clear();
  tx.objectStore(STORE_FILES).clear();
  tx.objectStore(STORE_HIGHLIGHTS).clear();
  await txDone(tx);
}

// --- Fichiers (contenu binaire du PDF) --------------------------------------
// `data` : le fichier lui-même (Blob/File, rangé sans copie en mémoire) ou,
// pour les documents rangés avant le 27/11/2026, ses octets (ArrayBuffer).
export async function saveDocumentFile(id, data) {
  const db = await openDb();
  const tx = db.transaction(STORE_FILES, "readwrite");
  tx.objectStore(STORE_FILES).put({ id, data });
  await txDone(tx);
}

export async function getDocumentFile(id) {
  const db = await openDb();
  const tx = db.transaction(STORE_FILES, "readonly");
  const result = await reqToPromise(tx.objectStore(STORE_FILES).get(id));
  return result ? result.data : null;
}

// --- Surlignages -------------------------------------------------------------
export async function addHighlight(highlight) {
  const db = await openDb();
  const tx = db.transaction(STORE_HIGHLIGHTS, "readwrite");
  tx.objectStore(STORE_HIGHLIGHTS).put(highlight);
  await txDone(tx);
}

export async function listHighlights(documentId) {
  const db = await openDb();
  const tx = db.transaction(STORE_HIGHLIGHTS, "readonly");
  const index = tx.objectStore(STORE_HIGHLIGHTS).index("by-document");
  const all = await reqToPromise(index.getAll(documentId));
  return all.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

/** Tous les passages gardés, tous documents confondus (révision). */
export async function listAllHighlights() {
  const db = await openDb();
  const tx = db.transaction(STORE_HIGHLIGHTS, "readonly");
  return reqToPromise(tx.objectStore(STORE_HIGHLIGHTS).getAll());
}

export async function deleteHighlight(id) {
  const db = await openDb();
  const tx = db.transaction(STORE_HIGHLIGHTS, "readwrite");
  tx.objectStore(STORE_HIGHLIGHTS).delete(id);
  await txDone(tx);
}

// --- Réglages ----------------------------------------------------------------
export async function getSetting(key, fallback) {
  const db = await openDb();
  const tx = db.transaction(STORE_SETTINGS, "readonly");
  const result = await reqToPromise(tx.objectStore(STORE_SETTINGS).get(key));
  return result ? result.value : fallback;
}

export async function saveSetting(key, value) {
  const db = await openDb();
  const tx = db.transaction(STORE_SETTINGS, "readwrite");
  tx.objectStore(STORE_SETTINGS).put({ key, value });
  await txDone(tx);
}
