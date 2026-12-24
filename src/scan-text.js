// Lecture du texte des pages scannées et des images d'une page.
import { budget, freeCanvas } from "./device.js";
import { releasePage } from "./pdf-viewer.js";
import { recognizeCanvas, isSkipped } from "./ocr.js";
import { showStatusBar, hideStatusBar } from "./status-bar.js";

// ─── OCR ───────────────────────────────────────────────────────────────

// La reconnaissance se fait sur un rendu dédié, plus fin que l'affichage :
// sur un écran d'ordinateur, une page affichée fait ~900 px de large, trop
// peu pour lire un petit corps de texte de façon fiable.
const OCR_TARGET_WIDTH = budget.ocrWidth; // voir device.js
const OCR_MAX_PIXELS = budget.ocrPixels;

async function renderPageForOcr(page) {
  const native = page.getViewport({ scale: 1 });
  let scale = OCR_TARGET_WIDTH / native.width;
  scale = Math.min(scale, 4, Math.sqrt(OCR_MAX_PIXELS / (native.width * native.height)));
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement("canvas");
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport }).promise;
  releasePage(page);
  return canvas;
}

/**
 * Reconnaît le texte d'une page scannée (sans barre d'état : utilisé aussi
 * par l'export PDF). Mesures en fractions de la largeur de la page.
 */
export function recognizePage(page, lang, onProgress, options) {
  return recognizeCanvas(() => renderPageForOcr(page), lang, onProgress, options);
}

/**
 * Reconnaît le texte contenu dans des zones d'image d'une page (figures,
 * captures d'écran, encadrés scannés). `regions` : boîtes en fractions de la
 * largeur de la page. Retourne des paragraphes dans le repère de la page.
 */
export async function recognizeRegions(page, regions, lang, { isWanted } = {}) {
  if (!regions.length) return [];
  if (isWanted && !isWanted()) throw Object.assign(new Error("Reconnaissance abandonnée"), { skipped: true });
  const canvas = await renderPageForOcr(page);
  const paragraphs = [];
  try {
    for (const region of regions) {
      const crop = document.createElement("canvas");
      crop.width = Math.max(1, Math.round(region.width * canvas.width));
      crop.height = Math.max(1, Math.round(region.height * canvas.width));
      crop
        .getContext("2d")
        .drawImage(canvas, Math.round(region.left * canvas.width), Math.round(region.top * canvas.width), crop.width, crop.height, 0, 0, crop.width, crop.height);
      const found = await recognizeCanvas(crop, lang, null, { isWanted });
      // Du repère de la zone (fractions de SA largeur) vers celui de la page.
      const k = region.width;
      found.forEach((paragraph) => {
        paragraph.lines.forEach((line) => {
          if (line.size) {
            line.size *= k;
            line.baseline = line.baseline * k + region.top;
          }
          line.words.forEach((word) => {
            word.left = word.left * k + region.left;
            word.top = word.top * k + region.top;
            word.width *= k;
            word.height *= k;
          });
        });
        paragraphs.push(paragraph);
      });
      freeCanvas(crop);
    }
  } finally {
    freeCanvas(canvas);
  }
  return paragraphs;
}

/**
 * Reconnaissance d'une page scannée affichée, avec suivi dans la barre
 * d'état. Retourne `null` en cas d'échec ou d'abandon (on réessaiera au
 * prochain affichage de la page).
 */
export async function runOcr(page, pageNum, lang, isWanted) {
  const label = `Lecture de la page ${pageNum} (reconnaissance du texte)…`;
  let token = null;
  let paragraphs = [];
  try {
    paragraphs = await recognizePage(
      page,
      lang,
      (progress) => {
        token = showStatusBar(`${label} ${Math.round(progress)} %`, progress);
      },
      {
        isWanted: () => {
          const wanted = !isWanted || isWanted();
          if (wanted) token = showStatusBar(label, 0);
          return wanted;
        },
      }
    );
  } catch (err) {
    if (isSkipped(err)) return null;
    console.error("Échec de l'OCR :", err);
    showStatusBar(`La page ${pageNum} n'a pas pu être lue (reconnaissance du texte indisponible).`, null, true);
    return null;
  }

  if (!paragraphs.length) {
    const shown = showStatusBar(`Aucun texte trouvé sur la page ${pageNum} — c'est peut-être une image.`, 100);
    setTimeout(() => hideStatusBar(shown), 3500);
    return [];
  }
  hideStatusBar(token);
  return paragraphs;
}

// ─── Images contenant du texte, dans une page qui a aussi du texte natif ──

/**
 * Repère les images de la page (figures, captures, encadrés scannés) qui ne
 * sont pas déjà couvertes par du texte natif. Retourne leurs boîtes en
 * fractions de la largeur de la page.
 */
export async function findImageRegions(page, model, scale = 1) {
  const OPS = pdfjsLib.OPS;
  const viewport = page.getViewport({ scale: 1 });
  const { fnArray, argsArray } = await page.getOperatorList();
  const multiply = (m, n) => pdfjsLib.Util.transform(m, n);
  const stack = [];
  let ctm = [1, 0, 0, 1, 0, 0];
  const boxes = [];

  for (let i = 0; i < fnArray.length; i += 1) {
    const fn = fnArray[i];
    if (fn === OPS.save) stack.push(ctm);
    else if (fn === OPS.restore) ctm = stack.pop() || ctm;
    else if (fn === OPS.transform) ctm = multiply(ctm, argsArray[i]);
    else if (fn === OPS.paintFormXObjectBegin) {
      stack.push(ctm);
      if (Array.isArray(argsArray[i]?.[0])) ctm = multiply(ctm, argsArray[i][0]);
    } else if (fn === OPS.paintFormXObjectEnd) ctm = stack.pop() || ctm;
    else if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject || fn === OPS.paintJpegXObject) {
      // Une image occupe le carré unité de son repère.
      const m = multiply(viewport.transform, ctm);
      const xs = [m[4], m[4] + m[0], m[4] + m[2], m[4] + m[0] + m[2]];
      const ys = [m[5], m[5] + m[1], m[5] + m[3], m[5] + m[1] + m[3]];
      const left = Math.max(0, Math.min(...xs));
      const top = Math.max(0, Math.min(...ys));
      const right = Math.min(viewport.width, Math.max(...xs));
      const bottom = Math.min(viewport.height, Math.max(...ys));
      if (right - left > 90 && bottom - top > 40) boxes.push({ left, top, right, bottom });
    }
  }

  // `model` est exprimé à l'échelle d'affichage : on le ramène à l'échelle 1.
  const nativeLines = model.flatMap((paragraph) => paragraph.lines).map((line) => ({
    x: (line.left + line.width / 2) / scale,
    y: (line.top + line.height / 2) / scale,
  }));

  return boxes
    .filter((box) => {
      // Au moins ~3 % de la page : en dessous, c'est une puce ou un logo.
      if ((box.right - box.left) * (box.bottom - box.top) < viewport.width * viewport.height * 0.03) return false;
      // Du texte natif déjà posé dessus (PDF scanné « cherchable ») : rien à faire.
      const covered = nativeLines.filter((p) => p.x > box.left && p.x < box.right && p.y > box.top && p.y < box.bottom).length;
      return covered < 2;
    })
    .slice(0, 6)
    .map((box) => ({
      left: box.left / viewport.width,
      top: box.top / viewport.width,
      width: (box.right - box.left) / viewport.width,
      height: (box.bottom - box.top) / viewport.width,
    }));
}
