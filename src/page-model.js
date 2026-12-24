// Une page prête à être relue hors de l'écran : son dessin sur un canvas et
// ses paragraphes (texte natif, ou reconnu si elle est scannée). Sert à
// l'export PDF et à la liseuse. Le texte déjà reconnu à l'écran (corrections
// manuelles comprises) ou lors d'une visite précédente est réutilisé.
import { state } from "./state.js";
import { recallScan, rememberScan } from "./memory.js";
import { buildPageModel } from "./paragraph-model.js";
import { renderOcrTextLayer } from "./text-layer.js";
import { recognizePage, recognizeRegions, findImageRegions } from "./scan-text.js";

export async function drawPage(page, scale) {
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement("canvas");
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport }).promise;
  return { canvas, ctx, viewport };
}

/** `images` : lire aussi le texte contenu dans les images de la page. */
export async function modelOfPage({ doc, page, num, canvas, viewport, scale, lang, images = true }) {
  const live = doc === state.pdfDoc ? state.pageState.get(num) : null;
  const docId = state.currentDocumentId;
  const textContent = await page.getTextContent();
  if (textContent.items.some((item) => item.str && item.str.trim())) {
    const model = buildPageModel(textContent, viewport, lang, page);
    if (images) {
      const found =
        live?.imageOcr ??
        (await recallScan(docId, num, "images", lang)) ??
        (await recognizeRegions(page, await findImageRegions(page, model, scale), lang));
      if (found.length) renderOcrTextLayer(found, canvas.width, document.createElement("div"), lang, model, model.length);
    }
    return model;
  }
  let ocr = live?.ocr ?? (await recallScan(docId, num, "page", lang));
  if (!ocr) {
    ocr = await recognizePage(page, lang);
    if (doc === state.pdfDoc) rememberScan(docId, num, "page", lang, ocr);
  }
  return ocr.length ? renderOcrTextLayer(ocr, canvas.width, document.createElement("div"), lang) : [];
}
