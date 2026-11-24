// OCR (reconnaissance de texte dans une image) — étape 3 du MVP, voir
// docs/handoff-technique.md. Tesseract.js : open source, tourne
// entièrement dans le navigateur (aucun serveur, aucune clé API, coût nul).
//
// Appelé uniquement pour les pages sans texte natif (scans, images) — voir
// renderOcrTextLayer() dans text-layer.js.

const TESSERACT_LANG = { en: "eng", fr: "fra", es: "spa", de: "deu" };

// Un seul worker Tesseract par langue, gardé en vie entre deux pages :
// en créer un par page (comportement d'avant) rechargeait le moteur et les
// données de langue à chaque fois. Les reconnaissances sont mises en file —
// en défilement continu, plusieurs pages scannées peuvent arriver d'un coup.
let current = null; // { lang, workerPromise }
let progressListener = null;
let chain = Promise.resolve();

function getWorker(lang) {
  if (current?.lang === lang) return current.workerPromise;
  const previous = current;
  const workerPromise = (async () => {
    if (previous) {
      try {
        (await previous.workerPromise).terminate();
      } catch {
        // l'ancien worker n'avait pas démarré : rien à arrêter
      }
    }
    return Tesseract.createWorker(lang, 1, {
      logger: (m) => {
        if (m.status === "recognizing text" && typeof m.progress === "number") {
          progressListener?.(m.progress * 100);
        }
      },
    });
  })();
  current = { lang, workerPromise };
  workerPromise.catch(() => {
    if (current?.workerPromise === workerPromise) current = null;
  });
  return workerPromise;
}

/**
 * Lance l'OCR sur un canvas déjà rendu (une page PDF) et retourne une
 * structure simple : un tableau de paragraphes, chacun avec ses lignes et
 * ses mots (texte, position en pixels du canvas, confiance 0-100).
 */
export function recognizeCanvas(canvas, sourceLang, onProgress) {
  const lang = TESSERACT_LANG[sourceLang] ?? "eng";
  const job = chain.then(async () => {
    const worker = await getWorker(lang);
    progressListener = onProgress;
    try {
      const { data } = await worker.recognize(canvas, {}, { text: true, hocr: true });
      return parseHocr(data.hocr || "");
    } finally {
      progressListener = null;
    }
  });
  chain = job.catch(() => {});
  return job;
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

      if (words.length) lines.push({ words });
    });

    if (lines.length) paragraphs.push({ lines });
  });

  return paragraphs;
}
