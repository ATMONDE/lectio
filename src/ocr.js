// Étape 3 : OCR pour les pages PDF sans texte natif (scans/images).
// Voir docs/handoff-technique.md — "la partie la plus incertaine
// techniquement", donc traitée avec un vrai retour de confiance et une
// correction manuelle plutôt que de faire semblant que ça marche toujours.
//
// Choix technique : on demande à Tesseract.js une sortie hOCR (standard
// ouvert, stable) plutôt que sa structure JS interne `data.blocks`, qui a
// changé de forme plusieurs fois entre les versions récentes de la
// librairie. hOCR donne la hiérarchie paragraphe > ligne > mot avec la
// position (bbox) et la confiance (x_wconf) de façon fiable.

const TESSERACT_LANG = { en: "eng", fr: "fra", es: "spa", de: "deu" };

/**
 * Lance l'OCR sur un canvas déjà rendu (une page PDF) et retourne une
 * structure simple : un tableau de paragraphes, chacun avec ses lignes et
 * ses mots (texte, position en pixels relatifs au canvas, confiance 0-100).
 */
export async function recognizeCanvas(canvas, sourceLang, onProgress) {
  const lang = TESSERACT_LANG[sourceLang] ?? "eng";
  const worker = await Tesseract.createWorker(lang, 1, {
    logger: (m) => {
      if (m.status === "recognizing text" && typeof m.progress === "number") {
        onProgress?.(m.progress * 100);
      }
    },
  });

  try {
    const { data } = await worker.recognize(canvas, {}, { text: true, hocr: true });
    return parseHocr(data.hocr || "");
  } finally {
    await worker.terminate();
  }
}

function parseHocr(hocrHtml) {
  if (!hocrHtml) return [];
  const doc = new DOMParser().parseFromString(hocrHtml, "text/html");
  const paragraphs = [];

  doc.querySelectorAll(".ocr_par").forEach((parEl) => {
    const lines = [];

    parEl.querySelectorAll(".ocr_line").forEach((lineEl) => {
      const words = [];

      lineEl.querySelectorAll(".ocrx_word").forEach((wordEl) => {
        const title = wordEl.getAttribute("title") || "";
        const bboxMatch = /bbox (\d+) (\d+) (\d+) (\d+)/.exec(title);
        const confMatch = /x_wconf ([\d.]+)/.exec(title);
        const text = wordEl.textContent.trim();
        if (!bboxMatch || !text) return;

        const [, x0, y0, x1, y1] = bboxMatch.map(Number);
        words.push({
          text,
          confidence: confMatch ? Number(confMatch[1]) : 0,
          left: x0,
          top: y0,
          width: x1 - x0,
          height: y1 - y0,
        });
      });

      if (words.length) {
        lines.push({ words, text: words.map((w) => w.text).join(" ") });
      }
    });

    if (lines.length) {
      paragraphs.push({ lines, text: lines.map((l) => l.text).join(" ") });
    }
  });

  return paragraphs;
}
