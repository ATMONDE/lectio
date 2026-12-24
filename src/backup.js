// Sauvegarde de la bibliothèque dans un seul fichier (.lectio) : documents,
// progression, carnet et glossaire. Pour changer d'appareil, ou se protéger
// d'un navigateur qui efface ses données. Rien n'est envoyé nulle part.
//
// À la restauration, le contenu du fichier est traité comme inconnu : seuls
// les champs attendus sont repris, avec le bon type, et rien de ce qui est
// déjà sur l'appareil n'est écrasé.
import { listDocuments, getDocument, getDocumentFile, saveDocument, saveDocumentFile, listAllHighlights, addHighlight } from "./db.js";
import { allGlossary, setTerm, lookupTerm, glossaryReady } from "./glossary.js";
import { LANGUAGES } from "./translate.js";
import { writeZip, readZip } from "./zip.js";
import { showStatusBar, hideStatusBar } from "./status-bar.js";

const FORMAT = 1;

export async function makeBackup() {
  showStatusBar("Sauvegarde…", 0);
  try {
    await glossaryReady;
    const [documents, highlights] = await Promise.all([listDocuments(), listAllHighlights()]);
    const entries = [];
    const kept = [];
    for (const doc of documents) {
      const data = await getDocumentFile(doc.id).catch(() => null);
      if (!data) continue;
      kept.push(doc);
      entries.push({ name: `documents/${kept.length}.pdf`, blob: data instanceof Blob ? data : new Blob([data]) });
    }
    const manifest = { format: FORMAT, documents: kept, highlights, glossary: allGlossary() };
    entries.unshift({ name: "lectio.json", blob: new Blob([JSON.stringify(manifest)]) });
    const blob = await writeZip(entries, {
      type: "application/octet-stream",
      onProgress: (p) => showStatusBar("Sauvegarde…", p * 100),
    });
    return { blob, count: kept.length };
  } finally {
    hideStatusBar();
  }
}

// ─── Restauration ──────────────────────────────────────────────────────

const text = (value, max = 2000) => (typeof value === "string" ? value.slice(0, max) : "");
const number = (value, fallback = 0) => (Number.isFinite(value) ? value : fallback);
const language = (value) => (Object.hasOwn(LANGUAGES, value) ? value : undefined);
const idOf = (value) => (typeof value === "string" && /^[\w-]{1,64}$/.test(value) ? value : null);

function cleanDocument(raw) {
  const id = idOf(raw?.id);
  const numPages = Math.round(number(raw?.numPages));
  if (!id || numPages < 1) return null;
  const doc = {
    id,
    numPages,
    title: text(raw.title, 300) || "Document",
    size: number(raw.size),
    lastPage: Math.min(numPages, Math.max(1, Math.round(number(raw.lastPage, 1)))),
    createdAt: number(raw.createdAt, Date.now()),
    lastOpenedAt: number(raw.lastOpenedAt, Date.now()),
    inLibrary: true,
    locked: raw.locked === true,
  };
  if (/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(raw.cover || "")) doc.cover = raw.cover;
  if (language(raw.lang)) doc.lang = raw.lang;
  return doc;
}

function cleanHighlight(raw) {
  const id = idOf(raw?.id);
  const documentId = idOf(raw?.documentId);
  const sourceText = text(raw?.sourceText, 20_000);
  if (!id || !documentId || !sourceText) return null;
  return {
    id,
    documentId,
    sourceText,
    translatedText: text(raw.translatedText, 20_000),
    sourceLang: language(raw.sourceLang),
    targetLang: language(raw.targetLang),
    note: text(raw.note, 20_000),
    page: Math.max(1, Math.round(number(raw.page, 1))),
    createdAt: number(raw.createdAt, Date.now()),
    box: Math.min(5, Math.max(0, Math.round(number(raw.box)))),
    due: number(raw.due),
  };
}

/** Retourne { documents, highlights, terms } : ce qui a été ajouté. */
export async function restoreBackup(file) {
  showStatusBar("Restauration…", 0);
  try {
    const files = await readZip(file);
    const manifest = JSON.parse((await files.get("lectio.json")?.text()) || "null");
    if (!manifest || manifest.format !== FORMAT || !Array.isArray(manifest.documents)) {
      throw new Error("Ce fichier n'est pas une sauvegarde de Lectio.");
    }
    const added = { documents: 0, highlights: 0, terms: 0 };
    for (const [i, raw] of manifest.documents.entries()) {
      showStatusBar("Restauration…", (i / manifest.documents.length) * 100);
      const doc = cleanDocument(raw);
      const data = files.get(`documents/${i + 1}.pdf`);
      if (!doc || !data || (await data.slice(0, 1024).text()).indexOf("%PDF-") === -1) continue;
      if ((await getDocument(doc.id)) && (await getDocumentFile(doc.id))) continue;
      // Octets copiés : le fichier de sauvegarde peut être déplacé ensuite.
      const copy = await data.arrayBuffer();
      await saveDocumentFile(doc.id, new Blob([copy], { type: "application/pdf" })).catch(() => saveDocumentFile(doc.id, copy));
      await saveDocument(doc);
      added.documents += 1;
    }
    const present = new Set((await listAllHighlights()).map((h) => h.id));
    for (const raw of Array.isArray(manifest.highlights) ? manifest.highlights : []) {
      const highlight = cleanHighlight(raw);
      if (!highlight || present.has(highlight.id)) continue;
      await addHighlight(highlight);
      added.highlights += 1;
    }
    await glossaryReady;
    for (const term of Array.isArray(manifest.glossary) ? manifest.glossary : []) {
      const from = language(term?.from);
      const to = language(term?.to);
      if (!from || !to || lookupTerm(text(term.src, 80), from, to)) continue;
      if (setTerm(from, to, text(term.src, 80), text(term.tgt, 120))) added.terms += 1;
    }
    return added;
  } finally {
    hideStatusBar();
  }
}
