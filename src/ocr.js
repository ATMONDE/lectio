// OCR (reconnaissance de texte dans une image) — étape 3 du MVP, voir
// docs/handoff-technique.md. Tesseract.js : open source, tourne
// entièrement dans le navigateur (aucun serveur, aucune clé API, coût nul).
//
// Appelé uniquement pour les pages sans texte natif (scans, images) — voir
// renderOcrTextLayer() dans text-layer.js.

import { freeCanvas, registerEngine, useEngine } from "./device.js";
import { readableError } from "./utils.js";
const TESSERACT_LANG = { en: "eng", fr: "fra", es: "spa", de: "deu", it: "ita", nl: "nld", ru: "rus" };

// Chargé à la première page scannée seulement : la plupart des documents
// n'en ont pas besoin.
// Plus petit module WebAssembly utilisant une instruction SIMD.
const hasSimd = WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]));
let tesseractScript = null;
function loadTesseract() {
  if (window.Tesseract) return Promise.resolve();
  tesseractScript ||= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = new URL("../vendor/tesseract.min.js", import.meta.url).href;
    script.onload = resolve;
    script.onerror = () => {
      tesseractScript = null;
      script.remove();
      reject(readableError("La reconnaissance de texte n'a pas pu être chargée."));
    };
    document.head.appendChild(script);
  });
  return tesseractScript;
}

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
    await loadTesseract();
    // Moteur servi par Lectio (aucun code venu d'un autre site) ; seules les
    // données de langue, qui ne s'exécutent pas, viennent de jsDelivr.
    const local = (file) => new URL(`../vendor/tesseract/${file}`, import.meta.url).href;
    return Tesseract.createWorker(lang, 1, {
      workerPath: local("worker.min.js"),
      workerBlobURL: false,
      corePath: local(hasSimd ? "tesseract-core-simd-lstm.wasm.js" : "tesseract-core-lstm.wasm.js"),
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

// En dessous de cette confiance moyenne, un « paragraphe » reconnu est
// presque toujours du bruit (photo, logo, tache) : on ne le garde pas, pour
// ne pas afficher ni traduire du texte inventé.
const MIN_PARAGRAPH_CONFIDENCE = 48;

/**
 * Lance l'OCR sur un canvas et retourne ses paragraphes : lignes, mots
 * (texte, boîte, confiance 0-100), corps et ligne de base de chaque ligne.
 * Toutes les mesures sont en FRACTIONS DE LA LARGEUR du canvas : le résultat
 * reste valable quelle que soit la taille d'affichage de la page.
 */
/** Erreur d'une reconnaissance abandonnée parce que plus personne n'en a besoin. */
export function isSkipped(err) {
  return Boolean(err?.skipped);
}

/**
 * @param {HTMLCanvasElement | (() => Promise<HTMLCanvasElement>)} source le
 *   canvas, ou une fonction qui le fabrique — appelée seulement quand vient
 *   son tour dans la file (pas de grosse image en mémoire pendant l'attente).
 * @param {object} [options]
 * @param {() => boolean} [options.isWanted] consultée quand vient son tour :
 *   si elle répond non (page sortie de l'écran, document fermé), la
 *   reconnaissance est abandonnée et la file passe à la suivante.
 */
// Le moteur de reconnaissance occupe plusieurs dizaines de mégaoctets : on
// le libère quand il n'a plus servi depuis un moment (il se recharge vite,
// ses données restent dans le cache du navigateur).
const IDLE_RELEASE_MS = 20_000;
let idleTimer = null;
let pending = 0;
function releaseWhenIdle() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(async () => {
    if (pending > 0 || !current) return;
    const { workerPromise } = current;
    current = null;
    try {
      (await workerPromise).terminate();
    } catch {
      // déjà arrêté
    }
  }, IDLE_RELEASE_MS);
}

export function recognizeCanvas(source, sourceLang, onProgress, { isWanted } = {}) {
  const lang = TESSERACT_LANG[sourceLang] ?? "eng";
  pending += 1;
  clearTimeout(idleTimer);
  const job = chain.then(() =>
    useEngine("ocr", async () => {
      if (isWanted && !isWanted()) throw Object.assign(new Error("Reconnaissance abandonnée"), { skipped: true });
      const made = typeof source === "function";
      const canvas = made ? await source() : source;
      const unit = canvas.width || 1;
      const worker = await getWorker(lang);
      progressListener = onProgress;
      try {
        const { data } = await worker.recognize(canvas, {}, { text: true, hocr: true });
        return parseHocr(data.hocr || "", unit);
      } finally {
        progressListener = null;
        if (made) freeCanvas(canvas); // rend la mémoire tout de suite
      }
    })
  );
  chain = job.catch(() => {});
  job.finally(() => {
    pending -= 1;
    releaseWhenIdle();
  }).catch(() => {});
  return job;
}

// Interligne : à partir de combien de fois l'interligne courant commence un
// nouveau paragraphe.
const PARAGRAPH_GAP = 1.2;

/**
 * Tesseract réunit parfois un titre, un sous-titre et plusieurs paragraphes,
 * et son choix change pour un détail de l'image. On redécoupe donc ses blocs
 * d'après la page : un autre corps, ou un blanc plus grand que l'interligne,
 * ouvre un nouveau paragraphe.
 */
export function splitByLayout(lines) {
  const gaps = lines.map((line, i) => (i && line.baseline && lines[i - 1].baseline ? line.baseline - lines[i - 1].baseline : 0));
  // L'interligne courant est parmi les plus petits : les blancs s'y ajoutent.
  const sorted = gaps.filter((gap) => gap > 0).sort((a, b) => a - b);
  const leading = sorted.length >= 3 ? sorted[Math.floor(sorted.length / 3)] : Infinity;
  const parts = [];
  lines.forEach((line, i) => {
    const previous = lines[i - 1];
    const resized = previous?.size && line.size && Math.abs(line.size - previous.size) / Math.max(line.size, previous.size) > 0.2;
    if (!previous || resized || gaps[i] > leading * PARAGRAPH_GAP) parts.push([]);
    parts.at(-1).push(line);
  });
  return parts;
}

// Un morceau sans lettre ni chiffre est un trait ou une tache.
const isReadable = (lines) => lines.some((line) => line.words.some((word) => /[\p{L}\p{N}]/u.test(word.text)));

/** Les blocs du moteur, redécoupés et sans taches. Sans effet sur un résultat déjà rangé. */
export function tidyParagraphs(paragraphs) {
  return paragraphs.flatMap(({ lines, ...rest }) => splitByLayout(lines).filter(isReadable).map((part) => ({ ...rest, lines: part })));
}

function parseHocr(hocrHtml, unit) {
  if (!hocrHtml) return [];
  const doc = new DOMParser().parseFromString(hocrHtml, "text/html");
  const paragraphs = [];

  doc.querySelectorAll(".ocr_par").forEach((parEl) => {
    const lines = [];
    let confidenceSum = 0;
    let wordCount = 0;

    parEl.querySelectorAll(".ocr_line, .ocr_header, .ocr_caption, .ocr_textfloat").forEach((lineEl) => {
      const words = [];

      lineEl.querySelectorAll(".ocrx_word").forEach((wordEl) => {
        const title = wordEl.getAttribute("title") || "";
        const bboxMatch = /bbox (\d+) (\d+) (\d+) (\d+)/.exec(title);
        const confMatch = /x_wconf ([\d.]+)/.exec(title);
        const text = wordEl.textContent.trim();
        if (!bboxMatch || !text) return;

        const [, x0, y0, x1, y1] = bboxMatch.map(Number);
        const confidence = confMatch ? Number(confMatch[1]) : 0;
        // Un signe isolé et peu sûr (trait, tache prise pour une lettre) : bruit.
        if (confidence < 35 && !/[\p{L}\p{N}]{2,}/u.test(text)) return;
        // Puce, pictogramme ou logo lu comme un caractère (« ® », « @ », « • ») :
        // ce n'est pas du texte, et le laisser ferait masquer le dessin d'origine.
        if (/^[®©@•·*°¢§¤¥£|_~^<>«»=+#]+$/u.test(text)) return;
        words.push({ text, confidence, left: x0 / unit, top: y0 / unit, width: (x1 - x0) / unit, height: (y1 - y0) / unit });
        confidenceSum += confidence;
        wordCount += 1;
      });
      if (!words.length) return;

      // Tesseract donne aussi, par ligne, le corps du texte (x_size) et la
      // position de sa ligne de base : bien plus régulier que la boîte des
      // mots, dont la hauteur change selon qu'ils ont des hampes ou des
      // jambages (« on » est moins haut que « glyph »).
      const title = lineEl.getAttribute("title") || "";
      const lineBox = /bbox (\d+) (\d+) (\d+) (\d+)/.exec(title);
      const baseline = /baseline (-?[\d.]+) (-?[\d.]+)/.exec(title);
      const size = /x_size ([\d.]+)/.exec(title);
      const line = { words };
      if (lineBox && baseline && size && Number(size[1]) > 4) {
        line.size = Number(size[1]) / unit;
        line.baseline = (Number(lineBox[4]) + Number(baseline[2])) / unit;
      }
      lines.push(line);
    });

    if (!lines.length || confidenceSum / wordCount < MIN_PARAGRAPH_CONFIDENCE) return;
    paragraphs.push({ lines });
  });

  return tidyParagraphs(paragraphs);
}

/** Décharge le moteur de reconnaissance s'il ne travaille pas (voir device.js). */
async function releaseOcrEngine() {
  if (!current) return;
  const { workerPromise } = current;
  current = null;
  try {
    (await workerPromise).terminate();
  } catch {
    // jamais démarré
  }
}
registerEngine("ocr", releaseOcrEngine);
