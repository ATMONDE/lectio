// Texte contenu dans les images d'une page, et lectures en cours.
import { state } from "./state.js";
import { releasePage } from "./pdf-viewer.js";
import { recallScan, rememberScan } from "./memory.js";
import { findImageRegions, recognizeRegions } from "./scan-text.js";
import { dom } from "./dom.js";
import { showStatusBar, hideStatusBar } from "./status-bar.js";
import { trackStep } from "./device.js";
import { isSkipped } from "./ocr.js";
import { renderOcrTextLayer } from "./text-layer.js";
import { invalidateTranslation } from "./full-doc-overlay.js";

// Reconnaissances de texte en cours ou faites, par document : partagées entre
// les rendus successifs d'une même page. Un échec ou un abandon (`null`) est
// oublié, pour être retenté au prochain affichage.
const ocrJobsByDoc = new WeakMap();
export function ocrJob(doc, key, start) {
  if (!ocrJobsByDoc.has(doc)) ocrJobsByDoc.set(doc, new Map());
  const jobs = ocrJobsByDoc.get(doc);
  if (!jobs.has(key)) {
    const job = start().then(
      (result) => {
        if (result === null) jobs.delete(key);
        return result;
      },
      (err) => {
        jobs.delete(key);
        throw err;
      }
    );
    jobs.set(key, job);
  }
  return jobs.get(key);
}

// Une page mérite-t-elle encore sa reconnaissance de texte ? Non si le
// document a changé, ou si on l'a dépassée (défilement rapide d'un livre
// scanné) : la page affichée n'attend plus derrière toutes les autres.
export function isPageWanted(doc, num) {
  if (doc !== state.pdfDoc) return false;
  if (state.readingMode === "paged") return state.currentPage === num;
  const wrapper = state.pageState.get(num)?.wrapper;
  if (!wrapper?.isConnected) return false;
  const rect = wrapper.getBoundingClientRect();
  return rect.bottom > -window.innerHeight && rect.top < window.innerHeight * 2;
}

// Lit, en arrière-plan, le texte contenu dans les images d'une page qui a
// par ailleurs du texte natif. Le résultat est gardé pour la page.
export async function readImagesOfPage(args) {
  try {
    await readImagesOfPageInner(args);
  } finally {
    releasePage(args.page);
  }
}

async function readImagesOfPageInner({ doc, page, num, pState, pdfCanvas, textLayerEl, cssWidth, scale, lang }) {
  const stillThere = () => doc === state.pdfDoc && pState.canvas === pdfCanvas && textLayerEl.isConnected;
  const docId = state.currentDocumentId;
  try {
    const known = await recallScan(docId, num, "images", lang);
    if (doc !== state.pdfDoc) return;
    if (known) {
      pState.imageOcr = known;
      if (known.length && stillThere()) addImageText();
      return;
    }
    const regions = await findImageRegions(page, pState.paragraphs, scale);
    if (!regions.length) {
      pState.imageOcr = [];
      rememberScan(docId, num, "images", lang, []);
      return;
    }
    const message = `Lecture du texte des images — page ${num}…`;
    const shown = dom.engineStatus.hidden ? showStatusBar(message, 30) : null;
    const found = await ocrJob(doc, `images:${num}:${lang}`, () =>
      trackStep(`lecture du texte des images de la page ${num}`, recognizeRegions(page, regions, lang, { isWanted: () => isPageWanted(doc, num) })).catch((err) => {
        if (isSkipped(err)) return null;
        throw err;
      })
    );
    hideStatusBar(shown);
    if (doc !== state.pdfDoc || found === null) return; // abandonnée : retentée au prochain affichage
    pState.imageOcr = found;
    rememberScan(docId, num, "images", lang, found);
    if (found.length && stillThere()) addImageText();
  } catch (err) {
    console.warn(`Images de la page ${num} non lues :`, err);
    pState.imageOcr = [];
  }

  function addImageText() {
    renderOcrTextLayer(pState.imageOcr, cssWidth, textLayerEl, lang, pState.paragraphs, pState.nativeCount);
    // De nouveaux paragraphes : la traduction complète de la page est à refaire
    // (celle du texte déjà traduit revient aussitôt, elle est en mémoire).
    invalidateTranslation(num);
  }
}

// Mot reconnu corrigé à la main : la correction est gardée sur l'appareil,
// et la traduction de la page est à refaire avec le bon mot.
document.addEventListener("lectio:ocr-corrected", (event) => {
  const num = Number(event.target.closest(".page-wrapper")?.dataset.pageNum);
  const pState = state.pageState.get(num);
  if (!pState) return;
  const lang = dom.sourceLangSelect.value;
  if (pState.ocr?.length) rememberScan(state.currentDocumentId, num, "page", lang, pState.ocr);
  else if (pState.imageOcr?.length) rememberScan(state.currentDocumentId, num, "images", lang, pState.imageOcr);
  invalidateTranslation(num);
});
