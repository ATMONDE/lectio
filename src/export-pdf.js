// Export du document traduit en PDF.
//
// Chaque page est rendue comme à l'écran — la page d'origine, puis la
// traduction recomposée par-dessus (mêmes polices, couleurs, alignements :
// composeParagraph de full-doc-overlay.js) — et enregistrée comme une image
// dans un vrai fichier PDF, écrit ici même, sans librairie. Une couche de
// texte invisible est ajoutée pour que le PDF reste cherchable et copiable.
//
// Tout se passe sur l'appareil : rien n'est envoyé nulle part.
// Dépendance circulaire volontaire (utilisée seulement dans des fonctions).
import { freeCanvas, trackStep } from "./device.js";
import { releasePage } from "./pdf-viewer.js";
import { dom } from "./dom.js";
import { state } from "./state.js";
import { drawPage, modelOfPage } from "./page-model.js";
import { findEmphasis } from "./emphasis.js";
import { linksOf } from "./links.js";
import { outlineOf, pageOfItem } from "./outline.js";
import { translateParagraph, translateParagraphs, plainText } from "./protect.js";
import { LANGUAGES, loadEngine, friendlyTranslationError } from "./translate.js";
import { showStatusBar, hideStatusBar } from "./status-bar.js";
import { toast } from "./toast.js";
import { composeParagraph, evenSizes, pageGeometry, ensureFonts } from "./overlay-compose.js";
import { paintParagraph } from "./formula-chips.js";
import { PdfWriter } from "./pdf-writer.js";
import { safeFileName, deliver, formatSize } from "./deliver.js";

const TARGET_WIDTH_PX = 1500; // ≈ 180 points par pouce pour une page A4
const MAX_PIXELS = 4_500_000;
const JPEG_QUALITY = 0.88;

let exporting = false;
let cancelled = false; // { blob, file, name, url } : dernier PDF créé, prêt à partager

const exportDialog = document.getElementById("export-dialog");
const exportForm = document.getElementById("export-form");
const fromInput = document.getElementById("export-from");
const toInput = document.getElementById("export-to");

dom.exportBtn.addEventListener("click", () => openExportDialog());
dom.engineStatusClose.addEventListener("click", () => {
  if (exporting) cancelled = true;
});

/** Fenêtre de choix : traduction seule ou bilingue, tout ou partie. */
export function openExportDialog() {
  const doc = state.pdfDoc;
  if (!doc || exporting) return;
  const sourceLang = dom.sourceLangSelect.value;
  const targetLang = dom.targetLangSelect.value;
  if (sourceLang === targetLang) {
    toast("Choisis deux langues différentes avant d'exporter.", { isError: true });
    return;
  }
  const total = doc.numPages;
  document.getElementById("export-summary").textContent =
    `${LANGUAGES[sourceLang].label} → ${LANGUAGES[targetLang].label} · ${total} page${total > 1 ? "s" : ""}`;
  document.getElementById("export-all-label").textContent = total > 1 ? `Tout le document (${total} pages)` : "La page du document";
  document.getElementById("export-pages").hidden = total < 2;
  exportForm.elements["export-range"].value = "all";
  fromInput.max = toInput.max = String(total);
  fromInput.value = String(Math.min(state.currentPage || 1, total));
  toInput.value = String(Math.min(total, Number(fromInput.value) + 9));
  exportDialog.returnValue = "";
  exportDialog.showModal();
}

// Vérifier le vocabulaire avant de créer le PDF.
document.getElementById("export-terms-btn").addEventListener("click", async () => {
  exportDialog.close("cancel");
  (await import("./key-terms.js")).openKeyTerms();
});

// Taper un numéro de page choisit « De la page … à … ».
[fromInput, toInput].forEach((input) =>
  input.addEventListener("focus", () => {
    exportForm.elements["export-range"].value = "custom";
  })
);

exportDialog.addEventListener("close", () => {
  if (exportDialog.returnValue !== "go") return;
  const total = state.pdfDoc?.numPages || 1;
  const custom = exportForm.elements["export-range"].value === "custom";
  let from = custom ? Math.round(Number(fromInput.value)) || 1 : 1;
  let to = custom ? Math.round(Number(toInput.value)) || total : total;
  from = Math.min(Math.max(1, from), total);
  to = Math.min(Math.max(from, to), total);
  const make = exportForm.elements["export-format"].value === "epub" ? exportEpub : exportTranslatedPdf;
  make({ bilingual: exportForm.elements["export-layout"].value === "bilingual", from, to });
});

// Les deux formats se fabriquent page par page, avec la même progression et
// la même annulation ; seul l'écrivain change.
const exportTranslatedPdf = (options) =>
  exportDocument(options, {
    format: "PDF",
    start: () => new PdfWriter(),
    page: (doc, num, from, to, writer, more) => exportPage(doc, num, from, to, writer, more),
    outline: true,
    finish: (writer, title) => writer.finish(title),
    type: "application/pdf",
    ready: "Ton PDF est prêt",
  });
async function exportEpub(options) {
  const { EpubWriter } = await import("./epub.js");
  return exportDocument(options, {
    format: "EPUB",
    start: (info) => new EpubWriter(info),
    page: (doc, num, from, to, writer, more) => writer.addPage({ doc, num, ...more }),
    finish: (writer) => writer.finish(),
    type: "application/epub+zip",
    ready: "Ton livre est prêt",
  });
}

async function exportDocument({ bilingual = false, from = 1, to = null } = {}, maker) {
  const doc = state.pdfDoc;
  if (!doc || exporting) return;
  const sourceLang = dom.sourceLangSelect.value;
  const targetLang = dom.targetLangSelect.value;
  if (sourceLang === targetLang) {
    toast("Choisis deux langues différentes avant d'exporter.", { isError: true });
    return;
  }
  const last = Math.min(to || doc.numPages, doc.numPages);
  const count = last - from + 1;

  exporting = true;
  cancelled = false;
  dom.exportBtn.disabled = true;
  const progress = (message, value) => showStatusBar(message, value, false, true);

  try {
    const onEngineNeeded = async () => {
      progress("Préparation du traducteur…", 0);
      await loadEngine(sourceLang, targetLang, (p) => progress(`Préparation du traducteur… ${Math.round(p)} %`, p));
    };

    const writer = maker.start({ meta: state.currentDocMeta, from: sourceLang, to: targetLang, bilingual });
    for (let num = from; num <= last; num += 1) {
      if (cancelled || doc !== state.pdfDoc) break;
      progress(`${maker.format} — page ${num - from + 1} sur ${count}…`, ((num - from) / count) * 100);
      await trackStep(`export ${maker.format} (page ${num})`, maker.page(doc, num, sourceLang, targetLang, writer, { bilingual, onEngineNeeded, alive: () => !cancelled && doc === state.pdfDoc }));
      // Laisse l'interface respirer entre deux pages.
      await new Promise((resolve) => setTimeout(resolve, 0));
    }

    if (cancelled || doc !== state.pdfDoc) {
      hideStatusBar();
      toast("Export annulé");
      return;
    }

    if (maker.outline) writer.outline = await translatedOutline(doc, from, last, sourceLang, targetLang).catch((err) => console.warn("Sommaire non repris :", err)) || [];
    const title = state.currentDocMeta?.title || "document";
    const label = LANGUAGES[targetLang].label;
    const suffix = bilingual ? `bilingue ${LANGUAGES[sourceLang].label.toLowerCase()}-${label.toLowerCase()}` : label.toLowerCase();
    const part = count < doc.numPages ? ` p${from}-${last}` : "";
    const blob = await maker.finish(writer, `${title} (${bilingual ? "bilingue" : label})`);
    const name = `${safeFileName(title)} - ${safeFileName(suffix)}${part}.${maker.format.toLowerCase()}`;
    hideStatusBar();
    deliver(blob, name, `${count} page${count > 1 ? "s" : ""}${bilingual ? " en version bilingue" : ""} · ${formatSize(blob.size)}`, { type: maker.type, title: maker.ready });
  } catch (err) {
    console.error("Export impossible :", err);
    const why = friendlyTranslationError(err, "Réessaie, ou choisis moins de pages.");
    showStatusBar(`L'export a échoué. ${why}`, null, true);
  } finally {
    exporting = false;
    dom.exportBtn.disabled = false;
  }
}

// Sommaire (signets) du document, traduit, limité aux pages exportées.
async function translatedOutline(doc, from, to, sourceLang, targetLang) {
  let left = 400; // un sommaire démesuré ne doit pas retenir le fichier
  const walk = async (items, depth) => {
    const list = [];
    for (const item of items || []) {
      if (left <= 0 || cancelled) break;
      left -= 1;
      const page = await pageOfItem(doc, item);
      const items = depth < 4 ? await walk(item.items, depth + 1) : [];
      if (!page || page < from || page > to) {
        list.push(...items);
        continue;
      }
      const text = (item.title || "").replace(/\s+/gu, " ").trim();
      const paragraph = { text };
      const translated = /\p{L}{2}/u.test(text) ? await translateParagraph(paragraph, sourceLang, targetLang) : null;
      list.push({ title: translated ? plainText(translated, paragraph) : text || "—", page, items });
    }
    return list;
  };
  return walk(await outlineOf(doc), 0);
}

async function exportPage(doc, num, sourceLang, targetLang, writer, { bilingual = false, onEngineNeeded } = {}) {
  const page = await doc.getPage(num);
  const native = page.getViewport({ scale: 1 });
  let scale = Math.min(2.4, TARGET_WIDTH_PX / native.width);
  scale = Math.min(scale, Math.sqrt(MAX_PIXELS / (native.width * native.height)));
  const { canvas, ctx, viewport } = await drawPage(page, scale);
  // Version bilingue : la page d'origine, telle quelle, avant sa traduction.
  const original = bilingual ? await jpegOf(canvas) : null;
  const live = state.pageState.get(num);
  const model = await modelOfPage({ doc, page, num, canvas, viewport, scale, lang: sourceLang });

  const links = await linksOf(doc, page, native);
  const textOps = [];
  if (model.length) {
    await ensureFonts(model);
    const langKey = `${sourceLang}:${targetLang}`;
    const known = live?.overlayLangKey === langKey && live.translated?.length === model.length ? live.translated : null;
    const pseudo = { paragraphs: model, canvas, outputScale: 1, width: canvas.width, height: canvas.height };
    const geometry = pageGeometry(pseudo);

    // On compose TOUT avant de peindre : les couleurs sont relevées sur la
    // page d'origine, pas sur une page déjà partiellement recouverte.
    // `null` : paragraphe laissé tel quel (formule, code, chiffres…).
    const texts = known || [];
    if (!known) {
      await translateParagraphs(model, sourceLang, targetLang, { onEngineNeeded, onEach: (text) => texts.push(text), wanted: () => !cancelled, ahead: 5 });
    }
    if (cancelled) return;
    await findEmphasis(model, texts, sourceLang, targetLang, () => !cancelled);
    evenSizes(pseudo, geometry, texts);
    const all = texts.map((text, i) => (text == null ? [] : composeParagraph(pseudo, geometry, i, text)));
    // Tous les caches, puis tous les textes : la ligne du dessous ne rogne pas
    // les jambages (p, g, q) de celle du dessus.
    paintParagraph(ctx, all.flat());
    all.forEach((ops) => {
      textOps.push(...ops.filter((op) => op.text).map((op) => ({ ...op, text: op.plain ?? op.text })));
    });
  }

  const jpeg = await jpegOf(canvas);
  if (original) {
    writer.addPage({ widthPt: native.width, heightPt: native.height, widthPx: canvas.width, heightPx: canvas.height, jpeg: original, scale, textOps: [], links });
  }
  writer.addPage({
    widthPt: native.width,
    heightPt: native.height,
    widthPx: canvas.width,
    heightPx: canvas.height,
    jpeg,
    scale,
    textOps,
    links,
    num,
  });
  freeCanvas(canvas); // rend la mémoire tout de suite
  releasePage(page);
}

async function jpegOf(canvas) {
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", JPEG_QUALITY));
  return new Uint8Array(await blob.arrayBuffer());
}
