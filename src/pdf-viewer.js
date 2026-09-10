// Lecteur PDF : ouverture, navigation, rendu des pages (page par page ou
// défilement continu, étape 6). Extrait de main.js le 10/09/2026 (voir
// "Modularisation" dans docs/handoff-technique.md).

import { dom } from "./dom.js";
import { state } from "./state.js";
import { saveDocument, saveDocumentFile, getDocument, getDocumentFile } from "./db.js";
import { hideBubble, hideSelectionButton } from "./hover-translate.js";
import { hideStatusBar } from "./status-bar.js";
import { renderNativeTextLayer, renderOcrTextLayer } from "./text-layer.js";
// Dépendances circulaires volontaires avec thumbnails.js et
// full-doc-overlay.js/view-controls.js — voir le commentaire dans
// thumbnails.js : aucun appel avant la fin du chargement de tous les
// modules (uniquement dans des fonctions et gestionnaires d'évènements).
import { buildThumbnails, highlightActiveThumbnail } from "./thumbnails.js";
import { queueOverlay } from "./full-doc-overlay.js";

pdfjsLib.GlobalWorkerOptions.workerSrc =
  "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";

// --- Import PDF -----------------------------------------------------------
dom.fileInput.addEventListener("change", async (event) => {
  const file = event.target.files[0];
  if (!file) return;

  try {
    const arrayBuffer = await file.arrayBuffer();
    // Deux copies indépendantes : pdf.js peut transférer/détacher le buffer
    // qu'on lui passe (transfert vers son worker) — on ne réutilise donc
    // jamais le même ArrayBuffer pour l'affichage et pour la sauvegarde.
    const bufferForPdf = arrayBuffer.slice(0);
    const bufferForStorage = arrayBuffer.slice(0);

    state.pdfDoc = await pdfjsLib.getDocument({ data: bufferForPdf }).promise;

    state.currentDocumentId = crypto.randomUUID();
    state.currentDocMeta = {
      id: state.currentDocumentId,
      title: file.name,
      numPages: state.pdfDoc.numPages,
      lastPage: 1,
      createdAt: Date.now(),
      lastOpenedAt: Date.now(),
    };

    await openViewer(1);

    // Sauvegarde en bibliothèque (étape 4) — en arrière-plan, ne bloque pas
    // la lecture : un échec ici (quota, mode privé…) ne doit pas empêcher
    // de lire le document qu'on vient d'ouvrir.
    saveDocument(state.currentDocMeta).catch((err) =>
      console.error("Sauvegarde du document dans la bibliothèque impossible :", err)
    );
    saveDocumentFile(state.currentDocumentId, bufferForStorage).catch((err) =>
      console.error("Sauvegarde du fichier PDF dans la bibliothèque impossible :", err)
    );
  } catch (err) {
    console.error("Erreur de lecture du PDF :", err);
    dom.pageInfo.textContent = "Erreur de lecture du PDF (détail dans la console, F12)";
  }
});

dom.prevBtn.addEventListener("click", () => goToPage(state.currentPage - 1));
dom.nextBtn.addEventListener("click", () => goToPage(state.currentPage + 1));

// --- Étape 6 : ouverture/reconstruction complète du visualiseur -----------
// Point d'entrée commun à l'import d'un PDF et à l'ouverture depuis la
// bibliothèque, ET au changement de mode de lecture (qui doit repartir de
// zéro à la page 1 — consigne explicite du 10/09/2026, voir
// "Lecture au défilement continu" dans docs/handoff-technique.md). Construit
// soit une seule page (mode "paged"), soit toutes les pages du document en
// rendu différé (mode "scroll").
export async function openViewer(startPage) {
  teardownObservers();
  state.pageState = new Map();
  dom.pagesScroll.innerHTML = "";
  dom.thumbnailRail.innerHTML = "";
  hideBubble();
  hideSelectionButton();
  hideStatusBar();

  dom.emptyState.hidden = true;
  dom.viewer.hidden = false;

  // La traduction plein document est spécifique au document ouvert (les
  // traductions en cache ne concernent que lui) — on repart désactivé à
  // chaque nouvelle ouverture plutôt que de laisser une sur-couche d'un
  // autre PDF potentiellement encore visible en mémoire.
  state.fullDocTranslationEnabled = false;
  dom.translateDocBtn.disabled = false;
  dom.translateDocBtn.setAttribute("aria-pressed", "false");

  state.currentPage = Math.min(Math.max(1, startPage), state.pdfDoc.numPages);

  if (state.readingMode === "scroll") {
    for (let num = 1; num <= state.pdfDoc.numPages; num += 1) {
      dom.pagesScroll.appendChild(buildPageWrapper(num));
    }
    setupScrollModeObservers();

    const startWrapper = dom.pagesScroll.querySelector(`.page-wrapper[data-page-num="${state.currentPage}"]`);
    if (startWrapper) {
      state.renderObserver.unobserve(startWrapper);
      await renderPageIntoWrapper(state.currentPage, startWrapper);
      if (state.currentPage > 1) scrollToWrapper(startWrapper, { behavior: "auto" });
    }
  } else {
    const wrapper = buildPageWrapper(state.currentPage);
    dom.pagesScroll.appendChild(wrapper);
    await renderPageIntoWrapper(state.currentPage, wrapper);
  }

  if (state.showThumbnails) buildThumbnails();

  updatePageInfo();
  updateNavButtons();
  highlightActiveThumbnail(state.currentPage);
}

// Change de page : navigation ◀/▶, clic sur une miniature, ou "Aller à la
// page" depuis un surlignage. Fonctionne pareil dans les deux modes de
// lecture — en mode "défilement continu", ça défile jusqu'à la page plutôt
// que de reconstruire l'affichage.
export async function goToPage(num) {
  if (!state.pdfDoc) return;
  const clamped = Math.min(Math.max(1, num), state.pdfDoc.numPages);
  hideBubble();
  hideSelectionButton();

  if (state.readingMode === "paged") {
    if (clamped === state.currentPage && dom.pagesScroll.childElementCount) return;
    state.currentPage = clamped;
    dom.pagesScroll.innerHTML = "";
    const wrapper = buildPageWrapper(clamped);
    dom.pagesScroll.appendChild(wrapper);
    await renderPageIntoWrapper(clamped, wrapper);
    updatePageInfo();
    updateNavButtons();
    highlightActiveThumbnail(clamped);
    saveReadingProgress(clamped);
    return;
  }

  const wrapper = dom.pagesScroll.querySelector(`.page-wrapper[data-page-num="${clamped}"]`);
  if (!wrapper) return;
  if (!getPageState(clamped).rendered) {
    state.renderObserver?.unobserve(wrapper);
    await renderPageIntoWrapper(clamped, wrapper);
  }
  scrollToWrapper(wrapper, { behavior: "smooth" });
  setCurrentPage(clamped);
}

// Défile jusqu'à une page en mettant visibleObserver en pause le temps du
// geste — voir le commentaire sur suppressVisibilityTracking dans
// state.js. Sans ça, un clic sur la miniature de la page 4 pouvait afficher
// "Page 3" juste après le clic : pendant que l'animation de défilement
// traverse la page 3, son intersection dépasse encore 50% l'espace d'un
// instant, et visibleObserver écrasait alors la page qu'on venait de
// demander.
function scrollToWrapper(wrapper, { behavior }) {
  state.suppressVisibilityTracking = true;
  wrapper.scrollIntoView({ behavior, block: "start" });

  const clearSuppress = () => {
    state.suppressVisibilityTracking = false;
  };
  if ("onscrollend" in window) {
    window.addEventListener("scrollend", clearSuppress, { once: true });
  } else {
    // Repli pour les navigateurs sans l'évènement "scrollend" : durée
    // généreuse plutôt qu'une estimation précise de l'animation.
    setTimeout(clearSuppress, 700);
  }
}

function setCurrentPage(num) {
  if (num === state.currentPage) return;
  state.currentPage = num;
  updatePageInfo();
  updateNavButtons();
  highlightActiveThumbnail(num);
  saveReadingProgress(num);
}

function saveReadingProgress(num) {
  if (!state.currentDocMeta || !state.currentDocumentId) return;
  state.currentDocMeta.lastPage = num;
  state.currentDocMeta.lastOpenedAt = Date.now();
  saveDocument(state.currentDocMeta).catch((err) =>
    console.error("Mise à jour de la progression de lecture impossible :", err)
  );
}

function updatePageInfo() {
  dom.pageInfo.textContent = state.pdfDoc ? `Page ${state.currentPage} / ${state.pdfDoc.numPages}` : "Aucun document";
}

function updateNavButtons() {
  dom.prevBtn.disabled = !state.pdfDoc || state.currentPage <= 1;
  dom.nextBtn.disabled = !state.pdfDoc || state.currentPage >= state.pdfDoc.numPages;
}

function getPageState(num) {
  if (!state.pageState.has(num)) {
    state.pageState.set(num, {
      rendered: false,
      lines: [],
      overlayCanvas: null,
      translatedLines: null,
      overlayLangKey: null,
    });
  }
  return state.pageState.get(num);
}

function teardownObservers() {
  state.renderObserver?.disconnect();
  state.visibleObserver?.disconnect();
  state.thumbObserver?.disconnect();
  state.renderObserver = null;
  state.visibleObserver = null;
  state.thumbObserver = null;
}

// Élément conteneur d'une page avant son rendu réel (placeholder léger —
// voir renderPageIntoWrapper()). En mode "défilement continu", toutes les
// pages du document en ont un dès l'ouverture ; en mode "page par page",
// une seule existe à la fois.
function buildPageWrapper(num) {
  const wrapper = document.createElement("div");
  wrapper.className = "page-wrapper page-pending";
  wrapper.dataset.pageNum = String(num);
  const loading = document.createElement("div");
  loading.className = "page-loading";
  loading.textContent = `Page ${num}…`;
  wrapper.appendChild(loading);
  return wrapper;
}

// Rendu différé (étape 6) : en mode "défilement continu", rendre les 200
// pages d'un document dès l'ouverture serait lent et gourmand en mémoire —
// on ne rend une page que lorsqu'elle approche réellement de l'écran
// (rootMargin généreux, pour anticiper un peu). Un second observateur,
// séparé, détecte quelle page est actuellement la plus visible pour tenir
// "Page X / Y" et la bibliothèque à jour pendant qu'on défile. Voir
// "Lecture au défilement continu" dans docs/handoff-technique.md.
function setupScrollModeObservers() {
  state.renderObserver = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        const num = Number(entry.target.dataset.pageNum);
        state.renderObserver.unobserve(entry.target);
        renderPageIntoWrapper(num, entry.target);
      });
    },
    { root: null, rootMargin: "800px 0px", threshold: 0.01 }
  );

  state.visibleObserver = new IntersectionObserver(
    (entries) => {
      if (state.suppressVisibilityTracking) return; // défilement programmatique en cours — voir scrollToWrapper()
      entries.forEach((entry) => {
        if (entry.isIntersecting && entry.intersectionRatio >= 0.5) {
          setCurrentPage(Number(entry.target.dataset.pageNum));
        }
      });
    },
    { root: null, rootMargin: "0px", threshold: [0.5] }
  );

  dom.pagesScroll.querySelectorAll(".page-wrapper").forEach((wrapper) => {
    state.renderObserver.observe(wrapper);
    state.visibleObserver.observe(wrapper);
  });
}

// Choisit l'échelle de rendu pdf.js d'après la largeur réellement
// disponible pour la lecture (colonne de miniatures déduite, marges
// comprises) — voir "Alignement mobile" dans docs/handoff-technique.md.
// 1.5 reste le plafond (c'est l'échelle "de conception" utilisée depuis le
// début, cf. les maquettes) : sur un écran large, le rendu est identique
// à avant. Sur un écran plus étroit que ça (n'importe quel téléphone),
// l'échelle diminue pour que le PDF tienne exactement dans l'espace
// disponible — la vraie résolution du canvas correspond alors toujours à
// sa taille affichée, donc la couche de texte transparente (positionnée en
// pixels à cette même échelle) reste parfaitement alignée avec le texte
// visible, contrairement à l'ancienne approche qui laissait le CSS
// (`max-width: 100%`) rétrécir visuellement un canvas plus grand que
// l'écran sans jamais recalculer la position des mots.
const DESIGN_SCALE_CAP = 1.5;
function computeRenderScale(nativePageWidth) {
  const availableWidth = dom.pagesScroll.clientWidth || window.innerWidth || nativePageWidth;
  const usableWidth = Math.max(200, availableWidth - 4);
  return Math.min(DESIGN_SCALE_CAP, usableWidth / nativePageWidth);
}

// --- Rendu d'une page dans son ".page-wrapper" (texte natif ou OCR) -------
async function renderPageIntoWrapper(num, wrapper) {
  wrapper.classList.remove("page-pending");
  wrapper.innerHTML = "";

  const pdfCanvas = document.createElement("canvas");
  pdfCanvas.className = "pdf-canvas";
  const overlayCanvas = document.createElement("canvas");
  overlayCanvas.className = "overlay-canvas";
  overlayCanvas.hidden = true;
  const textLayerEl = document.createElement("div");
  textLayerEl.className = "text-layer";
  textLayerEl.classList.toggle("selection-mode", state.currentMode === "selection");

  wrapper.append(pdfCanvas, overlayCanvas, textLayerEl);

  const pState = getPageState(num);

  try {
    const page = await state.pdfDoc.getPage(num);
    // Échelle de rendu calculée à partir de la largeur réellement
    // disponible (plutôt qu'une échelle fixe suivie d'un rétrécissement en
    // CSS) — voir computeRenderScale() : condition nécessaire pour que la
    // couche de texte transparente reste alignée avec le texte visible sur
    // petit écran (voir "Alignement mobile" dans docs/handoff-technique.md).
    const nativeViewport = page.getViewport({ scale: 1 });
    const scale = computeRenderScale(nativeViewport.width);
    const viewport = page.getViewport({ scale });

    pdfCanvas.width = viewport.width;
    pdfCanvas.height = viewport.height;
    overlayCanvas.width = viewport.width;
    overlayCanvas.height = viewport.height;

    await page.render({ canvasContext: pdfCanvas.getContext("2d"), viewport }).promise;

    const textContent = await page.getTextContent();
    const hasNativeText = textContent.items.some((item) => item.str && item.str.trim());

    const overlayLines = hasNativeText
      ? renderNativeTextLayer(textContent, viewport, textLayerEl)
      : await renderOcrTextLayer(pdfCanvas, textLayerEl, num);

    pState.rendered = true;
    pState.lines = overlayLines;
    pState.overlayCanvas = overlayCanvas;

    // Traduction plein document déjà activée (ex. : une nouvelle page qui
    // vient d'apparaître pendant qu'on défile) — on l'applique
    // automatiquement, en réutilisant le cache si cette page a déjà été
    // traduite pour la même paire de langues (voir full-doc-overlay.js).
    if (state.fullDocTranslationEnabled) queueOverlay(num);
  } catch (err) {
    console.error(`Erreur de rendu de la page ${num} :`, err);
    wrapper.innerHTML = `<div class="page-loading">Erreur de rendu de la page ${num} (détail dans la console, F12).</div>`;
  }
}

// Ouverture d'un document depuis la bibliothèque (étape 4) — même point
// d'entrée que l'import (openViewer), mais à partir de données déjà
// stockées en IndexedDB plutôt que d'un fichier venant d'être choisi.
export async function openDocumentFromLibrary(id) {
  try {
    const meta = await getDocument(id);
    const buffer = await getDocumentFile(id);
    if (!meta || !buffer) return;

    state.pdfDoc = await pdfjsLib.getDocument({ data: buffer.slice(0) }).promise;
    state.currentDocumentId = id;
    state.currentDocMeta = meta;
    let startPage = meta.lastPage || 1;
    if (startPage > state.pdfDoc.numPages) startPage = 1;

    // L'import de closeSidePanel() se ferait ici, mais side-panel.js
    // importe déjà openDocumentFromLibrary() depuis ce module (via
    // library-panel.js) — pour éviter une dépendance circulaire inutile,
    // c'est library-panel.js qui ferme le panneau juste avant d'appeler
    // cette fonction (voir ce fichier).
    await openViewer(startPage); // met aussi à jour lastOpenedAt (voir saveReadingProgress)
  } catch (err) {
    console.error("Erreur d'ouverture du document depuis la bibliothèque :", err);
  }
}
