// Lecteur PDF : ouverture d'un document, navigation, rendu des pages
// (page par page ou défilement continu), zoom.
import { dom } from "./dom.js";
import { pageHits } from "./search-panel.js";
import { state, ZOOM_MIN, ZOOM_MAX } from "./state.js";
import { saveDocument, saveDocumentFile, getDocument, getDocumentFile, listDocuments } from "./db.js";
import { clamp, debounce } from "./utils.js";
import { animate, spring, scrollMode } from "./fx.js";
import { toast } from "./toast.js";
import { recallScan, rememberScan } from "./memory.js";
// Dépendances circulaires volontaires et sans risque (voir "Modularisation"
// dans docs/handoff-technique.md) : utilisées seulement depuis des
// fonctions, jamais pendant le chargement du graphe de modules.
import { hideBubble, hideSelectionButton } from "./hover-translate.js";
import { hideStatusBar } from "./status-bar.js";
import { markLinks } from "./links.js";
import { renderNativeTextLayer, renderOcrTextLayer, runOcr, findImageRegions, recognizeRegions } from "./text-layer.js";
import { showStatusBar } from "./status-bar.js";
import { isSkipped } from "./ocr.js";
import { buildThumbnails, highlightActiveThumbnail, releaseThumbnails } from "./thumbnails.js";
import { queueOverlay, invalidateTranslation, setFullDocTranslation } from "./full-doc-overlay.js";
import { showHome, showReader } from "./home.js";
import { syncViewControlButtons } from "./view-controls.js";
import { warmEngine, adoptDocumentLanguage } from "./lang.js";
import { budget, beginStep, trackStep, freeCanvas, isIOS } from "./device.js";

// pdf.js et son worker sont servis depuis notre propre origine (vendor/).
pdfjsLib.GlobalWorkerOptions.workerSrc = new URL("../vendor/pdf.worker.min.js", import.meta.url).href;

// Ouvre un PDF avec les options de sécurité voulues.
// isEvalSupported: false — pdf.js 3.x compile sinon certaines polices avec
// `new Function`, ce qui permettait à un PDF piégé d'exécuter du JavaScript
// dans la page (CVE-2024-4367). C'est la parade recommandée par Mozilla, et
// elle rend aussi pdf.js compatible avec une CSP sans 'unsafe-eval'.
// Le worker de pdf.js (1 Mo) et le découpage en phrases se préparent pendant
// que l'accueil est affiché : le premier document s'ouvre ≈ 0,15 s plus tôt.
let warmWorker = null;
setTimeout(() => {
  if (state.pdfDoc) return;
  warmWorker = new pdfjsLib.PDFWorker();
  if ("Segmenter" in Intl) [...new Intl.Segmenter("en", { granularity: "sentence" }).segment("One. Two.")];
}, 900);

function loadPdf(data) {
  const worker = warmWorker?.destroyed ? null : warmWorker;
  warmWorker = null; // un worker par document : il s'éteint avec lui
  const task = pdfjsLib.getDocument({
      data,
      ...(worker ? { worker } : {}),
      isEvalSupported: false,
      enableXfa: false,
      // Safari (iPhone/iPad) : le décodage d'images de pdf.js via
      // OffscreenCanvas y a connu des fuites et des plantages ; on garde le
      // chemin classique, éprouvé.
      isOffscreenCanvasSupported: !isIOS,
    });
  // PDF protégé : le mot de passe est demandé, donné à pdf.js sur l'appareil,
  // et jamais gardé.
  let locked = false;
  let cancelled = false;
  task.onPassword = async (answer, reason) => {
    locked = true;
    const password = await askPassword(reason === pdfjsLib.PasswordResponses.INCORRECT_PASSWORD);
    if (password === null) {
      cancelled = true;
      task.destroy();
    } else answer(password);
  };
  return trackStep("analyse du fichier PDF", task.promise).then(
    (pdfDoc) => {
      if (locked) lockedDocs.add(pdfDoc);
      return pdfDoc;
    },
    (err) => {
      if (cancelled) throw Object.assign(new Error("Ouverture annulée"), { cancelled: true });
      throw err;
    }
  );
}

document.getElementById("password-cancel").addEventListener("click", () => document.getElementById("password-dialog").close("cancel"));
const lockedDocs = new WeakSet();
const passwordDialog = document.getElementById("password-dialog");
const passwordInput = document.getElementById("password-input");
function askPassword(wrong) {
  passwordInput.value = "";
  passwordDialog.classList.toggle("is-wrong", wrong);
  passwordInput.setAttribute("aria-invalid", String(wrong));
  passwordDialog.returnValue = "cancel";
  passwordDialog.showModal();
  passwordInput.focus();
  return new Promise((resolve) => {
    passwordDialog.addEventListener(
      "close",
      () => {
        const value = passwordInput.value;
        passwordInput.value = "";
        resolve(passwordDialog.returnValue === "ok" ? value : null);
      },
      { once: true }
    );
  });
}

// Largeur idéale : la page occupe la largeur disponible, sans dépasser
// 1.5× sa taille native (au-delà, une page A4 devient inconfortable à lire).
const FIT_SCALE_CAP = 1.5;
// Plafond de pixels par page : au-delà, un téléphone manque de mémoire.
const MAX_CANVAS_PIXELS = budget.pagePixels; // voir device.js

// ─── Ouverture ─────────────────────────────────────────────────────────

dom.fileInput.addEventListener("change", async (event) => {
  const files = [...event.target.files];
  event.target.value = ""; // permet de rouvrir le même fichier ensuite
  await openFiles(files);
});

// Deux documents ouverts coup sur coup : c'est le DERNIER demandé qui
// s'affiche, même si le premier, plus gros, finit de se charger après lui.
let openRequest = 0;

const isPdfFile = (file) => file.type === "application/pdf" || /\.pdf$/i.test(file.name);

/** Un PDF, ou des photos : elles sont alors réunies en un document. */
export async function openFiles(files) {
  const list = [...files];
  if (!list.length) return;
  const pdf = list.find(isPdfFile);
  const { isPhoto, photosToPdf } = await import("./photos.js");
  const photos = list.filter(isPhoto).slice(0, 60);
  if (!pdf && !photos.length) return openOther(list[0]);
  if (pdf) return openPdfFile(pdf);
  let file;
  try {
    file = await photosToPdf(photos, (i, total) => showStatusBar(total > 1 ? `Photo ${i + 1} sur ${total}…` : "Préparation de la photo…", (i / total) * 100));
  } catch (err) {
    console.error("Photo illisible :", err);
    toast("Cette photo n'a pas pu être lue. Essaie en JPEG ou PNG.", { isError: true });
    return;
  } finally {
    hideStatusBar();
  }
  await openPdfFile(file);
}

// Word, EPUB, HTML, texte : composé en PDF sur l'appareil, puis ouvert.
async function openOther(file) {
  const { isConvertible, convertToPdf } = await import("./convert.js");
  if (!isConvertible(file)) {
    const old = /\.(?:doc|rtf|odt|pages)$/iu.test(file.name);
    toast(old ? "Enregistre d'abord ce document en .docx ou en PDF." : "Lectio ouvre les PDF, Word, EPUB, textes et photos.", { isError: true });
    return;
  }
  let pdf;
  try {
    showStatusBar("Mise en page…", 0);
    pdf = await convertToPdf(file, (done) => showStatusBar("Mise en page…", done * 100));
  } catch (err) {
    console.error("Conversion impossible :", err);
    toast(err.friendly ? err.message : "Ce document n'a pas pu être ouvert.", { isError: true });
    return;
  } finally {
    hideStatusBar();
  }
  await openPdfFile(pdf);
}

export async function openPdfFile(file) {
  if (!isPdfFile(file)) {
    toast("Lectio ouvre les PDF, Word, EPUB, textes et photos.", { isError: true });
    return;
  }

  const request = (openRequest += 1);
  let pdfDoc;
  try {
    // pdf.js reçoit les octets (il les transfère à son worker : ils quittent
    // la page). La bibliothèque, elle, range le fichier lui-même (Blob), sans
    // copie en mémoire — sur un gros PDF, l'ancienne double copie suffisait à
    // faire fermer l'onglet par Safari sur iPhone.
    pdfDoc = await loadPdf(await file.arrayBuffer());
  } catch (err) {
    if (err?.cancelled) return;
    console.error("Erreur de lecture du PDF :", err);
    toast("Ce PDF n'a pas pu être lu. Il est peut-être endommagé.", { isError: true });
    return;
  }

  const title = file.name.replace(/\.pdf$/i, "");
  // Même fichier déjà dans la bibliothèque ? On le rouvre (progression et
  // carnet conservés) au lieu d'empiler des doublons.
  const known = (await listDocuments().catch(() => [])).find(
    (doc) => doc.size === file.size && doc.numPages === pdfDoc.numPages && doc.title === title
  );
  const meta = known
    ? { ...known, lastOpenedAt: Date.now() }
    : {
        id: crypto.randomUUID(),
        title,
        size: file.size,
        numPages: pdfDoc.numPages,
        lastPage: 1,
        createdAt: Date.now(),
        lastOpenedAt: Date.now(),
      };

  // Le fichier est rangé AVANT tout le reste : la fiche du document ne doit
  // jamais exister sans son fichier (sinon l'étagère montre un document
  // impossible à rouvrir). Si le fichier connu a disparu, on le remet.
  meta.inLibrary = await storeFileIfNeeded(meta.id, file, Boolean(known));
  meta.locked = lockedDocs.has(pdfDoc);
  // La fiche est rangée tout de suite (sans attendre l'affichage) : si
  // l'appareil manque de mémoire pendant le rendu, le document reste dans
  // l'étagère et peut être rouvert (en mode économe).
  if (meta.inLibrary) await saveDocument(meta).catch((err) => console.error("Fiche du document non enregistrée :", err));
  await showDocument(pdfDoc, meta, known ? known.lastPage || 1 : 1, request);
}

async function storeFileIfNeeded(id, blob, alreadyKnown) {
  try {
    if (alreadyKnown && (await getDocumentFile(id))) return true;
    // Demande au navigateur de ne pas effacer la bibliothèque s'il manque de
    // place (sans effet visible ; accordé ou non selon le navigateur).
    navigator.storage?.persist?.().catch(() => {});
    try {
      await saveDocumentFile(id, blob);
    } catch (err) {
      // Safari refuse de ranger un fichier (Blob) dans IndexedDB dans certains
      // contextes (navigation privée notamment) : on range alors ses octets.
      console.warn("Rangement du fichier tel quel refusé, essai avec ses octets :", err);
      await saveDocumentFile(id, await blob.arrayBuffer());
    }
    return true;
  } catch (err) {
    console.error("Sauvegarde du fichier PDF dans la bibliothèque impossible :", err);
    toast("Le document est ouvert, mais n'a pas pu être rangé dans la bibliothèque (espace insuffisant ?).", {
      isError: true,
    });
    return false;
  }
}

// Affiche un document et met à jour SA fiche. Chaque étape vérifie que ce
// document est toujours celui à l'écran : on peut en ouvrir un autre (ou
// revenir au pupitre) pendant le rendu ou la reconnaissance de texte, qui
// prennent plusieurs secondes — la fiche d'un document ne doit alors jamais
// recevoir les données d'un autre.
async function showDocument(pdfDoc, meta, startPage, request) {
  if (request === openRequest) await closeCurrentDocument();
  if (request !== openRequest) {
    pdfDoc.destroy().catch(() => {});
    return;
  }
  state.pdfDoc = pdfDoc;
  state.currentDocumentId = meta.id;
  state.currentDocMeta = meta;
  const stillOpen = () => state.pdfDoc === pdfDoc;

  try {
    await adoptDocumentLanguage(pdfDoc, meta);
    if (!stillOpen()) return;
    await openViewer(Math.min(startPage, pdfDoc.numPages));
  } catch (err) {
    if (!stillOpen()) return;
    console.error("Erreur d'affichage du document :", err);
    toast("Ce document n'a pas pu être affiché.", { isError: true });
    return;
  }

  // Document protégé : pas de couverture lisible sur l'étagère.
  if (!meta.cover && !meta.locked) meta.cover = await renderCover(pdfDoc).catch(() => null);
  // Même si un autre document a été ouvert entre-temps, la fiche de CELUI-CI
  // reçoit sa couverture : `meta` est la sienne, pas la fiche courante.
  if (meta.inLibrary !== false) {
    // On complète la fiche telle qu'elle est MAINTENANT : retirée de la
    // bibliothèque pendant le rendu, elle ne doit pas revenir ; rouverte, sa
    // progression ne doit pas reculer.
    const current = await getDocument(meta.id).catch(() => meta);
    if (!current) return;
    const lastOpenedAt = Math.max(current.lastOpenedAt || 0, meta.lastOpenedAt || 0);
    saveDocument({ ...meta, ...current, cover: meta.cover, lastOpenedAt }).catch((err) => console.error("Sauvegarde du document dans la bibliothèque impossible :", err));
  }
}

// Reconnaissances de texte en cours ou faites, par document : partagées entre
// les rendus successifs d'une même page. Un échec ou un abandon (`null`) est
// oublié, pour être retenté au prochain affichage.
const ocrJobsByDoc = new WeakMap();
function ocrJob(doc, key, start) {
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
function isPageWanted(doc, num) {
  if (doc !== state.pdfDoc) return false;
  if (state.readingMode === "paged") return state.currentPage === num;
  const wrapper = state.pageState.get(num)?.wrapper;
  if (!wrapper?.isConnected) return false;
  const rect = wrapper.getBoundingClientRect();
  return rect.bottom > -window.innerHeight && rect.top < window.innerHeight * 2;
}

// Lit, en arrière-plan, le texte contenu dans les images d'une page qui a
// par ailleurs du texte natif. Le résultat est gardé pour la page.
async function readImagesOfPage(args) {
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

export async function openDocumentFromLibrary(id) {
  const request = (openRequest += 1);
  let meta;
  let pdfDoc;
  try {
    meta = await getDocument(id);
    const buffer = await getDocumentFile(id);
    if (!meta || !buffer) {
      toast("Ce document n'est plus disponible sur cet appareil.", { isError: true });
      return;
    }
    // Fichier rangé comme Blob (nouveau format) ou comme octets (ancien).
    pdfDoc = await loadPdf(buffer instanceof Blob ? await buffer.arrayBuffer() : buffer.slice(0));
  } catch (err) {
    if (err?.cancelled) return;
    console.error("Erreur d'ouverture du document depuis la bibliothèque :", err);
    toast("Ce document n'a pas pu être rouvert.", { isError: true });
    return;
  }
  await showDocument(pdfDoc, { ...meta, inLibrary: true, lastOpenedAt: Date.now() }, meta.lastPage || 1, request);
}

// Libère ce que pdf.js garde d'une page après l'avoir dessinée : surtout
// ses images DÉCODÉES (environ 48 Mo pour une photo de 12 mégapixels). Sans
// cela, un cours photographié de quelques pages suffisait à faire fermer
// l'onglet par Safari sur iPhone. Sans effet si la page est encore en cours
// de rendu ailleurs (pdf.js le vérifie lui-même).
export function releasePage(page) {
  try {
    page?.cleanup();
  } catch {
    // page déjà libérée
  }
}

// Petite image de la première page, pour l'étagère.
async function renderCover(pdfDoc) {
  const page = await pdfDoc.getPage(1);
  const native = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: 300 / native.width });
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport }).promise;
  releasePage(page);
  const dataUrl = canvas.toDataURL("image/jpeg", 0.72);
  freeCanvas(canvas);
  return dataUrl;
}

/** Complète la fiche du document ouvert (place dans la liseuse…). */
export function updateMeta(patch) {
  if (!state.currentDocMeta) return;
  Object.assign(state.currentDocMeta, patch);
  saveMeta();
}

function saveMeta() {
  if (!state.currentDocMeta || state.currentDocMeta.inLibrary === false) return;
  saveDocument(state.currentDocMeta).catch((err) =>
    console.error("Sauvegarde du document dans la bibliothèque impossible :", err)
  );
}

async function closeCurrentDocument() {
  const previous = state.pdfDoc;
  pageHits.close();
  teardownObservers();
  state.pdfDoc = null;
  state.pageState = new Map();
  clearTimeout(preloadTimer);
  preloadHost.textContent = "";
  dom.pagesScroll.textContent = "";
  dom.thumbnailRail.textContent = "";
  releaseThumbnails();
  if (previous) {
    try {
      await previous.destroy();
    } catch {
      // document déjà libéré
    }
  }
}

/** Ferme le document et revient au pupitre. */
export async function closeDocument() {
  openRequest += 1; // une ouverture en cours est abandonnée
  hideBubble();
  hideSelectionButton();
  hideStatusBar();
  setFullDocTranslation(false);
  await closeCurrentDocument();
  state.currentDocumentId = null;
  state.currentDocMeta = null;
  showHome();
}

// ─── Mise en place du lecteur ──────────────────────────────────────────

// (Re)construit le lecteur pour le document courant, à la page demandée.
// `keepTranslations` : conserve les traductions déjà calculées (zoom,
// redimensionnement) — elles ne dépendent pas de l'échelle.
let viewerRequest = 0;
export async function openViewer(startPage, { keepTranslations = false } = {}) {
  const doc = state.pdfDoc;
  if (!doc) return;
  const request = (viewerRequest += 1);

  teardownObservers();
  hideBubble();
  hideSelectionButton();

  const previousState = state.pageState;
  state.pageState = new Map();
  if (keepTranslations) {
    previousState.forEach((old, num) => {
      const fresh = getPageState(num);
      fresh.translated = old.translated;
      fresh.overlayLangKey = old.overlayLangKey;
      fresh.ocr = old.ocr;
      fresh.imageOcr = old.imageOcr;
      fresh.ocrRequested = old.ocrRequested;
    });
  } else {
    hideStatusBar();
    setFullDocTranslation(false);
    if (budget.warmEngineOnOpen) warmEngine();
  }
  previousState.forEach(releaseCanvas);
  clearTimeout(preloadTimer);
  preloadHost.textContent = "";

  dom.pagesScroll.textContent = "";
  showReader();
  dom.docTitle.textContent = state.currentDocMeta?.title || "Document";
  dom.docTitle.title = dom.docTitle.textContent;
  dom.translateDocBtn.disabled = false;
  dom.pageTotal.textContent = String(doc.numPages);
  syncViewControlButtons();

  state.currentPage = clamp(startPage, 1, doc.numPages);

  const firstPage = await doc.getPage(1);
  if (doc !== state.pdfDoc || request !== viewerRequest) return; // autre document ou nouvelle échelle entre-temps
  const native = firstPage.getViewport({ scale: 1 });
  state.basePageSize = { width: native.width, height: native.height };

  let firstRender = null;
  if (state.readingMode === "scroll") {
    const fragment = document.createDocumentFragment();
    for (let num = 1; num <= doc.numPages; num += 1) fragment.appendChild(buildPageWrapper(num));
    dom.pagesScroll.appendChild(fragment);

    const startWrapper = getPageState(state.currentPage).wrapper;
    if (state.currentPage > 1) scrollToWrapper(startWrapper, "auto");
    else window.scrollTo({ top: 0, behavior: "auto" });
    // Les pages voisines se dessinent sans attendre la première, qui peut
    // demander plusieurs secondes de lecture si elle est scannée.
    firstRender = renderPageIntoWrapper(state.currentPage, startWrapper);
    setupScrollModeObserver();
  } else {
    const wrapper = buildPageWrapper(state.currentPage);
    dom.pagesScroll.appendChild(wrapper);
    window.scrollTo({ top: 0, behavior: "auto" });
    firstRender = renderPageIntoWrapper(state.currentPage, wrapper);
  }

  updatePageUi();
  // Miniatures : après la première page, sans attendre une lecture longue.
  await Promise.race([firstRender, new Promise((resolve) => setTimeout(resolve, 1500))]);
  if (doc !== state.pdfDoc || request !== viewerRequest) return;
  if (state.showThumbnails) buildThumbnails();
  await firstRender;
  if (doc === state.pdfDoc && request === viewerRequest && state.readingMode === "paged") schedulePreload();
}

// Zoom et redimensionnement : même document, même page, nouvelle échelle.
export function rerenderPages() {
  if (!state.pdfDoc) return Promise.resolve();
  return openViewer(state.currentPage, { keepTranslations: true });
}

export function setZoom(value) {
  const zoom = clamp(Math.round(value * 100) / 100, ZOOM_MIN, ZOOM_MAX);
  if (zoom === state.zoom) return;
  state.zoom = zoom;
  syncViewControlButtons();
  rerenderPagesSoon();
}

const rerenderPagesSoon = debounce(() => rerenderPages(), 120);

// La largeur disponible change (rotation du téléphone, fenêtre
// redimensionnée, colonne de miniatures) : on re-rend à la bonne taille,
// sinon le texte invisible ne serait plus aligné avec la page.
let lastAvailableWidth = 0;
new ResizeObserver(
  debounce(() => {
    const width = dom.pagesScroll.clientWidth;
    if (!state.pdfDoc || !width || Math.abs(width - lastAvailableWidth) < 2) return;
    const before = computeRenderScale(lastAvailableWidth);
    lastAvailableWidth = width;
    if (Math.abs(before - computeRenderScale(width)) > 0.001) rerenderPages();
  }, 200)
).observe(dom.pagesScroll);

// `nativeWidth` : largeur de la page à rendre (par défaut, celle de la page
// 1). Chaque page a la sienne : un tableau en paysage au milieu d'un livre
// en portrait doit tenir dans la même largeur que les autres.
function computeRenderScale(availableWidth = dom.pagesScroll.clientWidth, nativeWidth = state.basePageSize?.width || 612) {
  const usable = Math.max(200, (availableWidth || window.innerWidth) - 10);
  return Math.min(FIT_SCALE_CAP, usable / nativeWidth) * state.zoom;
}

// ─── Navigation ────────────────────────────────────────────────────────

dom.prevBtn.addEventListener("click", () => goToPage(state.currentPage - 1));
dom.nextBtn.addEventListener("click", () => goToPage(state.currentPage + 1));

dom.pageInput.addEventListener("focus", () => dom.pageInput.select());
dom.pageInput.addEventListener("keydown", (event) => {
  event.stopPropagation(); // les raccourcis globaux ne s'appliquent pas ici
  if (event.key === "Enter") dom.pageInput.blur();
  if (event.key === "Escape") {
    dom.pageInput.value = String(state.currentPage);
    dom.pageInput.blur();
  }
});
dom.pageInput.addEventListener("change", () => {
  const num = parseInt(dom.pageInput.value, 10);
  if (Number.isFinite(num)) goToPage(num);
  dom.pageInput.value = String(state.currentPage);
});

export async function goToPage(num) {
  if (!state.pdfDoc) return;
  const target = clamp(num, 1, state.pdfDoc.numPages);
  hideBubble();
  hideSelectionButton();

  if (state.readingMode === "paged") {
    if (target === state.currentPage && dom.pagesScroll.childElementCount) return;
    const direction = target > state.currentPage ? 1 : -1;
    // La page qu'on quitte rend son canvas ; ses traductions restent en cache.
    const old = state.pageState.get(state.currentPage);
    if (old) {
      releaseCanvas(old);
      old.wrapper = null;
    }
    const ready = takePreloaded(target);

    state.currentPage = target;
    updatePageUi();
    saveReadingProgress();

    const wrapper = ready || buildPageWrapper(target);
    dom.pagesScroll.replaceChildren(wrapper);
    window.scrollTo({ top: 0, behavior: "auto" });
    // La page arrive du côté vers lequel on tourne.
    animate(wrapper, { opacity: [0, 1], x: [28 * direction, 0] }, spring(380, 34));
    if (!ready) await renderPageIntoWrapper(target, wrapper);
    schedulePreload();
    return;
  }

  const wrapper = getPageState(target).wrapper;
  if (!wrapper) return;
  scrollToWrapper(wrapper, Math.abs(target - state.currentPage) > 3 ? "auto" : scrollMode());
  setCurrentPage(target);
}

// ─── Page suivante dessinée d'avance (mode page par page) ──────────────
// Tourner la page l'affiche alors aussitôt. Un seul canvas de plus ; rien
// sur iPhone ni en mode économe, où chaque mégaoctet compte.
const preloadHost = document.createElement("div");
preloadHost.className = "page-preload";
preloadHost.setAttribute("aria-hidden", "true");
preloadHost.inert = true;
dom.viewer.appendChild(preloadHost);
let preloadTimer = null;

function schedulePreload() {
  clearTimeout(preloadTimer);
  if (isIOS || !budget.prefetchPages) return;
  const doc = state.pdfDoc;
  const from = state.currentPage;
  preloadTimer = setTimeout(() => {
    const num = from + 1;
    if (doc !== state.pdfDoc || state.readingMode !== "paged" || state.currentPage !== from || num > doc.numPages) return;
    if (getPageState(num).wrapper) return;
    const wrapper = buildPageWrapper(num);
    preloadHost.replaceChildren(wrapper);
    renderPageIntoWrapper(num, wrapper);
  }, 300);
}

/** La page dessinée d'avance si c'est celle-là ; sinon libère ce qui l'était. */
function takePreloaded(num) {
  clearTimeout(preloadTimer);
  const wrapper = preloadHost.firstElementChild;
  if (!wrapper) return null;
  const stored = Number(wrapper.dataset.pageNum);
  const pState = getPageState(stored);
  // Lecture du texte (scan, images) écartée tant que la page n'était pas à
  // l'écran : elle est alors refaite normalement.
  const unread = pState.ocrSkipped || (budget.autoImageText && pState.rendered && pState.nativeCount && pState.imageOcr === undefined);
  if (stored === num && !unread && pState.wrapper === wrapper) return wrapper;
  if (pState.wrapper === wrapper) {
    releaseCanvas(pState);
    pState.wrapper = null;
  }
  wrapper.remove();
  return null;
}

function scrollToWrapper(wrapper, behavior) {
  // Pendant un défilement demandé par le code, on ne recalcule pas la page
  // courante : les pages traversées l'écraseraient l'une après l'autre.
  state.suppressVisibilityTracking = true;
  wrapper.scrollIntoView({ behavior, block: "start" });

  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    state.suppressVisibilityTracking = false;
    updateReadProgress();
  };
  if (behavior === "smooth" && "onscrollend" in window) {
    window.addEventListener("scrollend", release, { once: true });
    setTimeout(release, 1500); // filet si aucun défilement n'a eu lieu
  } else {
    setTimeout(release, behavior === "smooth" ? 700 : 80);
  }
}

function setCurrentPage(num) {
  if (num === state.currentPage) return;
  state.currentPage = num;
  updatePageUi();
  saveReadingProgress();
}

const saveReadingProgress = debounce(() => {
  if (!state.currentDocMeta || !state.currentDocumentId) return;
  state.currentDocMeta.lastPage = state.currentPage;
  state.currentDocMeta.lastOpenedAt = Date.now();
  saveMeta();
}, 400);

function updatePageUi() {
  const total = state.pdfDoc?.numPages || 1;
  if (document.activeElement !== dom.pageInput) dom.pageInput.value = String(state.currentPage);
  dom.pageInput.setAttribute("aria-label", `Page ${state.currentPage} sur ${total}`);
  dom.prevBtn.disabled = !state.pdfDoc || state.currentPage <= 1;
  dom.nextBtn.disabled = !state.pdfDoc || state.currentPage >= total;
  highlightActiveThumbnail(state.currentPage);
  updateReadProgress();
}

function updateReadProgress() {
  let ratio = 0;
  if (state.pdfDoc) {
    if (state.readingMode === "scroll") {
      const max = document.documentElement.scrollHeight - window.innerHeight;
      ratio = max > 0 ? window.scrollY / max : 1;
    } else {
      ratio = state.currentPage / state.pdfDoc.numPages;
    }
  }
  dom.readProgressBar.style.transform = `scaleX(${clamp(ratio, 0, 1)})`;
}

// En défilement continu, la page courante est celle qui traverse le tiers
// haut de l'écran. Calculé au défilement (et non avec un seuil de
// visibilité à 50 %, jamais atteint par une page plus haute que l'écran).
let scrollFrame = 0;
window.addEventListener(
  "scroll",
  () => {
    if (scrollFrame) return;
    scrollFrame = requestAnimationFrame(() => {
      scrollFrame = 0;
      document.body.classList.toggle("is-scrolled", window.scrollY > 8);
      if (!state.pdfDoc || state.readingMode !== "scroll") return;
      updateReadProgress();
      if (state.suppressVisibilityTracking) return;

      const probe = window.innerHeight * 0.35;
      let num = state.currentPage;
      const rectOf = (n) => state.pageState.get(n)?.wrapper?.getBoundingClientRect();
      let rect = rectOf(num);
      while (rect && rect.bottom < probe && num < state.pdfDoc.numPages) rect = rectOf((num += 1));
      while (rect && rect.top > probe && num > 1) rect = rectOf((num -= 1));
      setCurrentPage(num);
      // Pages scannées dont la lecture avait été abandonnée et qui reviennent
      // à l'écran : on la relance.
      for (let n = Math.max(1, num - 1); n <= Math.min(state.pdfDoc.numPages, num + 2); n += 1) {
        const pState = state.pageState.get(n);
        if (pState?.ocrSkipped && pState.wrapper && isPageWanted(state.pdfDoc, n)) {
          pState.ocrSkipped = false;
          renderPageIntoWrapper(n, pState.wrapper);
        }
      }
    });
  },
  { passive: true }
);

// Téléphone : balayer la page pour la tourner (lecture page par page). Pas
// en sélection libre (le doigt sert à sélectionner), ni si la page est
// agrandie (le doigt sert à la déplacer).
let swipe = null;
dom.pagesScroll.addEventListener(
  "touchstart",
  (event) => {
    swipe = event.touches.length === 1 ? { x: event.touches[0].clientX, y: event.touches[0].clientY, t: Date.now() } : null;
  },
  { passive: true }
);
dom.pagesScroll.addEventListener(
  "touchend",
  (event) => {
    if (!swipe || !state.pdfDoc || state.readingMode !== "paged" || state.currentMode === "selection") return;
    const touch = event.changedTouches[0];
    const dx = touch.clientX - swipe.x;
    const dy = touch.clientY - swipe.y;
    const quick = Date.now() - swipe.t < 600;
    swipe = null;
    const zoomed = (window.visualViewport?.scale || 1) > 1.05 || dom.pagesScroll.scrollWidth > dom.pagesScroll.clientWidth + 4;
    if (!quick || zoomed || Math.abs(dx) < 70 || Math.abs(dy) > Math.abs(dx) * 0.6) return;
    goToPage(state.currentPage + (dx < 0 ? 1 : -1));
  },
  { passive: true }
);

// La barre du haut s'efface quand on descend dans le document et revient
// dès qu'on remonte (effet visible sur téléphone uniquement, voir styles/).
let lastScrollY = 0;
window.addEventListener(
  "scroll",
  () => {
    const y = window.scrollY;
    if (Math.abs(y - lastScrollY) < 8) return;
    document.body.classList.toggle("topbar-away", y > lastScrollY && y > 120);
    lastScrollY = y;
  },
  { passive: true }
);

// Langue source changée pendant la lecture : les pages scannées sont relues
// dans la nouvelle langue (accents, lettres propres à la langue) et les
// phrases redécoupées selon ses règles. Les traductions déjà faites restent
// en mémoire (elles sont rangées par paire de langues).
dom.sourceLangSelect.addEventListener("change", () => {
  if (!state.pdfDoc || !state.pageState.size) return; // ouverture en cours : rien à refaire
  state.pageState.forEach((pState) => {
    pState.ocr = undefined;
    pState.imageOcr = undefined;
  });
  rerenderPages();
});

// ─── Rendu des pages ───────────────────────────────────────────────────

export function getPageState(num) {
  if (!state.pageState.has(num)) {
    state.pageState.set(num, {
      rendered: false,
      renderToken: null,
      wrapper: null,
      canvas: null,
      outputScale: 1,
      paragraphs: [],
      overlayEl: null,
      translated: null, // texte traduit de chaque paragraphe (indépendant du zoom)
      overlayLangKey: null,
      ocr: undefined, // paragraphes reconnus (pages scannées), en fractions de largeur
      imageOcr: undefined, // idem pour le texte des images d'une page à texte natif
      nativeCount: 0,
    });
  }
  return state.pageState.get(num);
}

function teardownObservers() {
  state.renderObserver?.disconnect();
  state.thumbObserver?.disconnect();
  state.renderObserver = null;
  state.thumbObserver = null;
}

function skeletonHtml(num) {
  return `<div class="page-skeleton" aria-hidden="true">${"<i></i>".repeat(14)}<span class="page-skeleton-num">${num}</span></div>`;
}

// Une page vide aux bonnes dimensions (celles de la page 1, en attendant
// de connaître les siennes) : rien ne saute quand son contenu arrive.
function buildPageWrapper(num) {
  const scale = computeRenderScale();
  lastAvailableWidth = dom.pagesScroll.clientWidth;
  const wrapper = document.createElement("div");
  wrapper.className = "page-wrapper";
  wrapper.dataset.pageNum = String(num);
  wrapper.setAttribute("role", "region");
  wrapper.setAttribute("aria-label", `Page ${num}`);
  wrapper.style.width = `${Math.floor(state.basePageSize.width * scale)}px`;
  wrapper.style.height = `${Math.floor(state.basePageSize.height * scale)}px`;
  wrapper.innerHTML = skeletonHtml(num);
  getPageState(num).wrapper = wrapper;
  return wrapper;
}

function releaseCanvas(pState) {
  pState.renderToken = null;
  pState.rendered = false;
  if (pState.canvas) {
    freeCanvas(pState.canvas); // rend la mémoire tout de suite
    pState.canvas = null;
  }
  pState.overlayEl = null;
}

// Défilement continu : on ne garde en mémoire que les pages proches de
// l'écran. Une page qui s'éloigne rend son canvas (ses traductions et son
// OCR restent en cache) — indispensable pour un document de 300 pages.
function setupScrollModeObserver() {
  state.renderObserver = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        const num = Number(entry.target.dataset.pageNum);
        const pState = getPageState(num);
        if (entry.isIntersecting) {
          if (!pState.rendered && !pState.renderToken) renderPageIntoWrapper(num, entry.target);
        } else if (pState.rendered || pState.renderToken) {
          releaseCanvas(pState);
          entry.target.innerHTML = skeletonHtml(num);
        }
      });
    },
    { root: null, rootMargin: `${budget.keepAroundPx}px 0px`, threshold: 0 }
  );
  dom.pagesScroll.querySelectorAll(".page-wrapper").forEach((wrapper) => state.renderObserver.observe(wrapper));
}

// Teinte des pages (thèmes sépia et nuit) sur appareil modeste : appliquée
// une fois, directement sur les pixels de la page, au lieu d'un filtre CSS
// qui obligerait le navigateur à garder une seconde copie de chaque page.
function tintCanvas(canvas) {
  const root = document.documentElement;
  if (root.dataset.lite !== "on" || root.dataset.tint !== "on") return;
  const theme = root.dataset.theme;
  if (theme !== "night" && theme !== "sepia") return;
  const ctx = canvas.getContext("2d");
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  if (theme === "night") nightTint(canvas, ctx);
  else {
    ctx.globalCompositeOperation = "multiply";
    ctx.fillStyle = "#f2e5c8";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  ctx.restore();
}

// Le même rendu que le filtre CSS « invert(0.88) hue-rotate(180deg) » :
// inverser, réduire (× 193/255), relever le noir (+ 31) — un gris clair reste
// ainsi plus clair que le papier. Puis chaque couleur reprend sa teinte
// d'origine. Par bandes, pour ne jamais garder une seconde page en mémoire.
function nightTint(canvas, ctx) {
  const { width } = canvas;
  const band = document.createElement("canvas");
  band.width = width;
  band.height = Math.min(256, canvas.height);
  const copy = band.getContext("2d");
  copy.globalCompositeOperation = "copy";
  for (let y = 0; y < canvas.height; y += band.height) {
    const height = Math.min(band.height, canvas.height - y);
    copy.drawImage(canvas, 0, y, width, height, 0, 0, width, height);
    for (const [operation, color] of [["difference", "#fff"], ["multiply", "#c1c1c1"], ["lighter", "#1f1f1f"]]) {
      ctx.globalCompositeOperation = operation;
      ctx.fillStyle = color;
      ctx.fillRect(0, y, width, height);
    }
    ctx.globalCompositeOperation = "color";
    ctx.drawImage(band, 0, 0, width, height, 0, y, width, height);
  }
  freeCanvas(band);
}

// Changement de thème : sur appareil modeste, la teinte fait partie de
// l'image des pages, qui sont donc redessinées.
document.addEventListener("lectio:appearance", () => {
  if (document.documentElement.dataset.lite === "on" && state.pdfDoc && state.pageState.size) rerenderPages();
});

// Mode économe : bouton « Lire le texte de cette page » sur une page scannée.
function offerOcr(wrapper, num) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "ocr-offer";
  button.innerHTML = `<strong>Page scannée</strong><span>Toucher pour lire son texte et pouvoir le traduire</span>`;
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    const pState = getPageState(num);
    pState.ocrRequested = true;
    renderPageIntoWrapper(num, wrapper);
  });
  wrapper.appendChild(button);
}

async function renderPageIntoWrapper(num, wrapper) {
  const doc = state.pdfDoc;
  const pState = getPageState(num);
  const token = Symbol("render");
  pState.renderToken = token;
  // Le rendu est périmé si la page a été libérée, re-rendue ou si le
  // document a changé pendant une étape asynchrone.
  const isStale = () => pState.renderToken !== token || doc !== state.pdfDoc || !wrapper.isConnected;

  try {
    const page = await doc.getPage(num);
    if (isStale()) return;

    const scale = computeRenderScale(undefined, page.getViewport({ scale: 1 }).width);
    const viewport = page.getViewport({ scale });
    const cssWidth = Math.floor(viewport.width);
    const cssHeight = Math.floor(viewport.height);

    // Rendu net sur écrans haute densité (téléphones, Retina) : le canvas
    // contient plus de pixels que sa taille d'affichage.
    const dpr = window.devicePixelRatio || 1;
    const outputScale = Math.min(budget.maxOutputScale, Math.max(1, Math.min(dpr, Math.sqrt(MAX_CANVAS_PIXELS / (cssWidth * cssHeight)))));

    const pdfCanvas = document.createElement("canvas");
    pdfCanvas.className = "pdf-canvas";
    pdfCanvas.width = Math.floor(cssWidth * outputScale);
    pdfCanvas.height = Math.floor(cssHeight * outputScale);
    pdfCanvas.style.width = `${cssWidth}px`;
    pdfCanvas.style.height = `${cssHeight}px`;

    await trackStep(
      `dessin de la page ${num}`,
      page.render({
        canvasContext: pdfCanvas.getContext("2d"),
        viewport,
        transform: outputScale !== 1 ? [outputScale, 0, 0, outputScale, 0, 0] : null,
      }).promise
    );
    if (isStale()) {
      freeCanvas(pdfCanvas);
      return;
    }
    tintCanvas(pdfCanvas);

    const overlayEl = document.createElement("div");
    overlayEl.className = "overlay-layer";
    // Le texte d'origine reste la version lue par les lecteurs d'écran (la
    // traduction suivie se lit dans la liseuse).
    overlayEl.setAttribute("aria-hidden", "true");
    overlayEl.hidden = true;
    const inkEl = document.createElement("div");
    inkEl.className = "page-ink";
    inkEl.append(pdfCanvas, overlayEl);
    const textLayerEl = document.createElement("div");
    textLayerEl.className = "text-layer";
    textLayerEl.lang = dom.sourceLangSelect.value;
    textLayerEl.classList.toggle("selection-mode", state.currentMode === "selection");

    wrapper.style.width = `${cssWidth}px`;
    wrapper.style.height = `${cssHeight}px`;
    wrapper.replaceChildren(inkEl, textLayerEl);
    animate(inkEl, { opacity: [0, 1] }, { duration: 0.25 });

    pState.canvas = pdfCanvas;
    pState.outputScale = outputScale;
    pState.overlayEl = overlayEl;

    const lang = dom.sourceLangSelect.value;
    const textContent = await page.getTextContent();
    if (isStale()) return;
    const hasNativeText = textContent.items.some((item) => item.str && item.str.trim());

    let imagesPending = false;
    if (hasNativeText) {
      pState.paragraphs = renderNativeTextLayer(textContent, viewport, textLayerEl, lang, page);
      pState.nativeCount = pState.paragraphs.length;
      // Texte contenu dans les images de la page (figures, captures) : déjà
      // lu → ajouté tout de suite ; sinon lu en arrière-plan, sans bloquer.
      if (pState.imageOcr?.length) {
        renderOcrTextLayer(pState.imageOcr, cssWidth, textLayerEl, lang, pState.paragraphs, pState.nativeCount);
      } else if (pState.imageOcr === undefined) {
        imagesPending = true;
      }
    } else {
      // Page scannée déjà lue lors d'une visite précédente (corrections
      // comprises) : relue sur l'appareil, sans reconnaissance.
      if (pState.ocr === undefined) {
        const known = await recallScan(state.currentDocumentId, num, "page", lang);
        if (isStale()) return;
        if (known) pState.ocr = known;
      }
      // Page scannée : une seule reconnaissance par page et par langue, même
      // si la page est re-rendue (zoom, rotation) pendant qu'elle tourne.
      if (pState.ocr === undefined && !budget.autoOcr && !pState.ocrRequested) {
        // Mode économe : la lecture d'une page scannée est la tâche la plus
        // gourmande de Lectio ; elle attend que l'utilisateur la demande.
        offerOcr(wrapper, num);
      } else if (pState.ocr === undefined) {
        const result = await ocrJob(doc, `page:${num}:${lang}`, () =>
          trackStep(`lecture du texte de la page scannée ${num}`, runOcr(page, num, lang, () => isPageWanted(doc, num)))
        );
        if (isStale()) return;
        if (result !== null) {
          pState.ocr = result;
          rememberScan(state.currentDocumentId, num, "page", lang, result);
        }
        // Abandonnée (page dépassée en défilant) : relancée quand la page
        // reviendra à l'écran, voir le suivi du défilement.
        else pState.ocrSkipped = true;
      }
      pState.paragraphs = pState.ocr?.length
        ? renderOcrTextLayer(pState.ocr, cssWidth, textLayerEl, lang)
        : [];
    }

    // (Sans attendre : un lien n'est jamais ce qui retient une page.)
    const linked = markLinks({ doc, page, num, viewport, layer: textLayerEl, isStale: () => doc !== state.pdfDoc || !textLayerEl.isConnected }).catch((err) =>
      console.warn("Liens de la page non lus :", err)
    );
    pState.rendered = true;
    pState.renderToken = null;
    if (state.fullDocTranslationEnabled) queueOverlay(num);
    if (imagesPending && budget.autoImageText) readImagesOfPage({ doc, page, num, pState, pdfCanvas, textLayerEl, cssWidth, scale, lang });
    else linked.then(() => releasePage(page));
  } catch (err) {
    if (isStale()) return;
    console.error(`Erreur de rendu de la page ${num} :`, err);
    toast(`La page ${num} n'a pas pu être affichée.`, { isError: true });
    pState.renderToken = null;
    wrapper.innerHTML = `<div class="page-error">La page ${num} n'a pas pu être affichée.</div>`;
  }
}
