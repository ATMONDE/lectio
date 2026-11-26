// Lecteur PDF : ouverture d'un document, navigation, rendu des pages
// (page par page ou défilement continu), zoom.
import { dom } from "./dom.js";
import { state, ZOOM_MIN, ZOOM_MAX } from "./state.js";
import { saveDocument, saveDocumentFile, getDocument, getDocumentFile, listDocuments } from "./db.js";
import { clamp, debounce } from "./utils.js";
import { animate, spring } from "./fx.js";
import { toast } from "./toast.js";
// Dépendances circulaires volontaires et sans risque (voir "Modularisation"
// dans docs/handoff-technique.md) : utilisées seulement depuis des
// fonctions, jamais pendant le chargement du graphe de modules.
import { hideBubble, hideSelectionButton } from "./hover-translate.js";
import { hideStatusBar } from "./status-bar.js";
import { renderNativeTextLayer, renderOcrTextLayer, runOcr, findImageRegions, recognizeRegions } from "./text-layer.js";
import { showStatusBar } from "./status-bar.js";
import { buildThumbnails, highlightActiveThumbnail } from "./thumbnails.js";
import { queueOverlay, setFullDocTranslation } from "./full-doc-overlay.js";
import { showHome, showReader } from "./home.js";
import { syncViewControlButtons } from "./view-controls.js";
import { warmEngine, adoptDocumentLanguage } from "./lang.js";

// pdf.js et son worker sont servis depuis notre propre origine (vendor/).
pdfjsLib.GlobalWorkerOptions.workerSrc = new URL("../vendor/pdf.worker.min.js", import.meta.url).href;

// Ouvre un PDF avec les options de sécurité voulues.
// isEvalSupported: false — pdf.js 3.x compile sinon certaines polices avec
// `new Function`, ce qui permettait à un PDF piégé d'exécuter du JavaScript
// dans la page (CVE-2024-4367). C'est la parade recommandée par Mozilla, et
// elle rend aussi pdf.js compatible avec une CSP sans 'unsafe-eval'.
function loadPdf(data) {
  return pdfjsLib.getDocument({ data, isEvalSupported: false, enableXfa: false }).promise;
}

// Largeur idéale : la page occupe la largeur disponible, sans dépasser
// 1.5× sa taille native (au-delà, une page A4 devient inconfortable à lire).
const FIT_SCALE_CAP = 1.5;
// Plafond de pixels par page : au-delà, un téléphone manque de mémoire.
const MAX_CANVAS_PIXELS = 12_000_000;

// ─── Ouverture ─────────────────────────────────────────────────────────

dom.fileInput.addEventListener("change", async (event) => {
  const file = event.target.files[0];
  event.target.value = ""; // permet de rouvrir le même fichier ensuite
  if (file) await openPdfFile(file);
});

export async function openPdfFile(file) {
  const isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
  if (!isPdf) {
    toast("Ce fichier n'est pas un PDF.", { isError: true });
    return;
  }

  try {
    const arrayBuffer = await file.arrayBuffer();
    // pdf.js peut transférer (vider) le buffer qu'on lui passe : une copie
    // pour lui, une copie indépendante pour la bibliothèque.
    const bufferForPdf = arrayBuffer.slice(0);
    const bufferForStorage = arrayBuffer.slice(0);

    const pdfDoc = await loadPdf(bufferForPdf);
    const title = file.name.replace(/\.pdf$/i, "");

    // Même fichier déjà dans la bibliothèque ? On le rouvre (progression et
    // carnet conservés) au lieu d'empiler des doublons.
    const known = (await listDocuments().catch(() => [])).find(
      (doc) => doc.size === file.size && doc.numPages === pdfDoc.numPages && doc.title === title
    );

    await closeCurrentDocument();
    state.pdfDoc = pdfDoc;

    if (known) {
      state.currentDocumentId = known.id;
      state.currentDocMeta = { ...known, lastOpenedAt: Date.now() };
      await adoptDocumentLanguage(pdfDoc, state.currentDocMeta);
      await openViewer(known.lastPage || 1);
      saveMeta();
      return;
    }

    state.currentDocumentId = crypto.randomUUID();
    state.currentDocMeta = {
      id: state.currentDocumentId,
      title,
      size: file.size,
      numPages: pdfDoc.numPages,
      lastPage: 1,
      createdAt: Date.now(),
      lastOpenedAt: Date.now(),
    };

    await adoptDocumentLanguage(pdfDoc, state.currentDocMeta);
    await openViewer(1);

    state.currentDocMeta.cover = await renderCover(pdfDoc).catch(() => null);
    saveMeta();
    // Demande au navigateur de ne pas effacer la bibliothèque s'il manque de
    // place (sans effet visible ; accordé ou non selon le navigateur).
    navigator.storage?.persist?.().catch(() => {});
    saveDocumentFile(state.currentDocumentId, bufferForStorage).catch((err) => {
      console.error("Sauvegarde du fichier PDF dans la bibliothèque impossible :", err);
      toast("Le document est ouvert, mais n'a pas pu être rangé dans la bibliothèque (espace insuffisant ?).", {
        isError: true,
      });
    });
  } catch (err) {
    console.error("Erreur de lecture du PDF :", err);
    toast(
      err?.name === "PasswordException"
        ? "Ce PDF est protégé par un mot de passe — Lectio ne peut pas l'ouvrir."
        : "Ce PDF n'a pas pu être lu. Il est peut-être endommagé.",
      { isError: true }
    );
  }
}

// Lit, en arrière-plan, le texte contenu dans les images d'une page qui a
// par ailleurs du texte natif. Le résultat est gardé pour la page.
async function readImagesOfPage({ doc, page, num, pState, pdfCanvas, textLayerEl, cssWidth, scale, lang }) {
  const stillThere = () => doc === state.pdfDoc && pState.canvas === pdfCanvas && textLayerEl.isConnected;
  try {
    const regions = await findImageRegions(page, pState.paragraphs, scale);
    if (!regions.length) {
      pState.imageOcr = [];
      return;
    }
    const message = `Lecture du texte des images — page ${num}…`;
    if (dom.engineStatus.hidden) showStatusBar(message, 30);
    const found = await recognizeRegions(page, regions, lang);
    if (dom.engineStatusText.textContent === message) hideStatusBar();
    if (doc !== state.pdfDoc) return;
    pState.imageOcr = found;
    if (!found.length || !stillThere()) return;

    renderOcrTextLayer(found, cssWidth, textLayerEl, lang, pState.paragraphs, pState.nativeCount);
    // De nouveaux paragraphes : la traduction complète de la page est à refaire
    // (celle du texte déjà traduit revient aussitôt, elle est en mémoire).
    pState.translated = null;
    pState.overlayLangKey = null;
    if (state.fullDocTranslationEnabled) queueOverlay(num);
  } catch (err) {
    console.warn(`Images de la page ${num} non lues :`, err);
    pState.imageOcr = [];
  }
}

export async function openDocumentFromLibrary(id) {
  try {
    const meta = await getDocument(id);
    const buffer = await getDocumentFile(id);
    if (!meta || !buffer) {
      toast("Ce document n'est plus disponible sur cet appareil.", { isError: true });
      return;
    }

    const pdfDoc = await loadPdf(buffer.slice(0));
    await closeCurrentDocument();
    state.pdfDoc = pdfDoc;
    state.currentDocumentId = id;
    state.currentDocMeta = { ...meta, lastOpenedAt: Date.now() };

    await adoptDocumentLanguage(pdfDoc, state.currentDocMeta);
    await openViewer(meta.lastPage || 1);
    if (!meta.cover) state.currentDocMeta.cover = await renderCover(pdfDoc).catch(() => null);
    saveMeta();
  } catch (err) {
    console.error("Erreur d'ouverture du document depuis la bibliothèque :", err);
    toast("Ce document n'a pas pu être rouvert.", { isError: true });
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
  const dataUrl = canvas.toDataURL("image/jpeg", 0.72);
  canvas.width = 0;
  return dataUrl;
}

function saveMeta() {
  if (!state.currentDocMeta) return;
  saveDocument(state.currentDocMeta).catch((err) =>
    console.error("Sauvegarde du document dans la bibliothèque impossible :", err)
  );
}

async function closeCurrentDocument() {
  const previous = state.pdfDoc;
  teardownObservers();
  state.pdfDoc = null;
  state.pageState = new Map();
  dom.pagesScroll.textContent = "";
  dom.thumbnailRail.textContent = "";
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
export async function openViewer(startPage, { keepTranslations = false } = {}) {
  const doc = state.pdfDoc;
  if (!doc) return;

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
    });
  } else {
    hideStatusBar();
    setFullDocTranslation(false);
    warmEngine();
  }
  previousState.forEach(releaseCanvas);

  dom.pagesScroll.textContent = "";
  showReader();
  dom.docTitle.textContent = state.currentDocMeta?.title || "Document";
  dom.docTitle.title = dom.docTitle.textContent;
  dom.translateDocBtn.disabled = false;
  dom.pageTotal.textContent = String(doc.numPages);
  syncViewControlButtons();

  state.currentPage = clamp(startPage, 1, doc.numPages);

  const firstPage = await doc.getPage(1);
  if (doc !== state.pdfDoc) return; // un autre document a été ouvert entre-temps
  const native = firstPage.getViewport({ scale: 1 });
  state.basePageSize = { width: native.width, height: native.height };

  if (state.readingMode === "scroll") {
    const fragment = document.createDocumentFragment();
    for (let num = 1; num <= doc.numPages; num += 1) fragment.appendChild(buildPageWrapper(num));
    dom.pagesScroll.appendChild(fragment);

    const startWrapper = getPageState(state.currentPage).wrapper;
    if (state.currentPage > 1) scrollToWrapper(startWrapper, "auto");
    else window.scrollTo({ top: 0, behavior: "auto" });
    await renderPageIntoWrapper(state.currentPage, startWrapper);
    setupScrollModeObserver();
  } else {
    const wrapper = buildPageWrapper(state.currentPage);
    dom.pagesScroll.appendChild(wrapper);
    window.scrollTo({ top: 0, behavior: "auto" });
    await renderPageIntoWrapper(state.currentPage, wrapper);
  }

  if (state.showThumbnails) buildThumbnails();
  updatePageUi();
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

function computeRenderScale(availableWidth = dom.pagesScroll.clientWidth) {
  const nativeWidth = state.basePageSize?.width || 612;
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

    state.currentPage = target;
    updatePageUi();
    saveReadingProgress();

    const wrapper = buildPageWrapper(target);
    dom.pagesScroll.replaceChildren(wrapper);
    window.scrollTo({ top: 0, behavior: "auto" });
    // La page arrive du côté vers lequel on tourne.
    animate(wrapper, { opacity: [0, 1], x: [28 * direction, 0] }, spring(380, 34));
    await renderPageIntoWrapper(target, wrapper);
    return;
  }

  const wrapper = getPageState(target).wrapper;
  if (!wrapper) return;
  scrollToWrapper(wrapper, Math.abs(target - state.currentPage) > 3 ? "auto" : "smooth");
  setCurrentPage(target);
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
// dès qu'on remonte (effet visible sur téléphone uniquement, voir style.css).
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
    pState.canvas.width = 0; // rend la mémoire tout de suite
    pState.canvas.height = 0;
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
    { root: null, rootMargin: "1400px 0px", threshold: 0 }
  );
  dom.pagesScroll.querySelectorAll(".page-wrapper").forEach((wrapper) => state.renderObserver.observe(wrapper));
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

    const scale = computeRenderScale();
    const viewport = page.getViewport({ scale });
    const cssWidth = Math.floor(viewport.width);
    const cssHeight = Math.floor(viewport.height);

    // Rendu net sur écrans haute densité (téléphones, Retina) : le canvas
    // contient plus de pixels que sa taille d'affichage.
    const dpr = window.devicePixelRatio || 1;
    const outputScale = Math.max(1, Math.min(dpr, Math.sqrt(MAX_CANVAS_PIXELS / (cssWidth * cssHeight))));

    const pdfCanvas = document.createElement("canvas");
    pdfCanvas.className = "pdf-canvas";
    pdfCanvas.width = Math.floor(cssWidth * outputScale);
    pdfCanvas.height = Math.floor(cssHeight * outputScale);
    pdfCanvas.style.width = `${cssWidth}px`;
    pdfCanvas.style.height = `${cssHeight}px`;

    await page.render({
      canvasContext: pdfCanvas.getContext("2d"),
      viewport,
      transform: outputScale !== 1 ? [outputScale, 0, 0, outputScale, 0, 0] : null,
    }).promise;
    if (isStale()) {
      pdfCanvas.width = 0;
      return;
    }

    const overlayEl = document.createElement("div");
    overlayEl.className = "overlay-layer";
    overlayEl.hidden = true;
    const inkEl = document.createElement("div");
    inkEl.className = "page-ink";
    inkEl.append(pdfCanvas, overlayEl);
    const textLayerEl = document.createElement("div");
    textLayerEl.className = "text-layer";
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
      // Page scannée : OCR une seule fois, puis réutilisé à chaque re-rendu.
      if (pState.ocr === undefined) {
        const result = await runOcr(page, num);
        if (result !== null) pState.ocr = result;
        if (isStale()) return;
      }
      pState.paragraphs = pState.ocr?.length
        ? renderOcrTextLayer(pState.ocr, cssWidth, textLayerEl, lang)
        : [];
    }

    pState.rendered = true;
    pState.renderToken = null;
    if (state.fullDocTranslationEnabled) queueOverlay(num);
    if (imagesPending) readImagesOfPage({ doc, page, num, pState, pdfCanvas, textLayerEl, cssWidth, scale, lang });
  } catch (err) {
    if (isStale()) return;
    console.error(`Erreur de rendu de la page ${num} :`, err);
    pState.renderToken = null;
    wrapper.innerHTML = `<div class="page-error">La page ${num} n'a pas pu être affichée.</div>`;
  }
}
