// Étape 1 (lecteur PDF de base) + Étape 2 (traduction interactive) +
// Étape 3 (OCR) + Étape 4 (bibliothèque, surlignages, réglages) +
// Étape 5 (PWA) + Étape 6 (lecture au défilement, miniatures, traduction
// plein document) — voir docs/handoff-technique.md pour la roadmap complète.
//
// Traduction : 100% côté client via src/translate.js. Quatre modes :
// mot / phrase / paragraphe (au survol) et sélection libre (surligner un
// passage puis cliquer "Traduire"), plus un mode "traduire tout le
// document" qui recouvre chaque ligne du PDF de sa traduction (étape 6).

import { translateText, loadEngine, isEngineReady, LANGUAGES } from "./translate.js";
import { recognizeCanvas } from "./ocr.js";
import {
  saveDocument,
  getDocument,
  listDocuments,
  deleteDocument,
  clearLibrary,
  saveDocumentFile,
  getDocumentFile,
  addHighlight,
  listHighlights,
  deleteHighlight,
  getSetting,
  saveSetting,
} from "./db.js";

// Sous ce seuil : mot OCR marqué "incertain" (abaissé de 70 à 60 le
// 09/09/2026 : Tesseract donne des scores de confiance assez conservateurs
// même sur du texte correctement reconnu, surtout sur des photos — 70
// soulignait presque tout. Vraie limite de qualité d'image à part, pas un
// bug — voir "Verdict de faisabilité" dans docs/handoff-technique.md.)
// Rendu réglable par l'utilisateur à l'étape 4 (panneau "Réglages") — valeur
// initiale restaurée depuis IndexedDB juste après, dès que possible.
let OCR_CONFIDENCE_THRESHOLD = 60;
getSetting("ocrConfidenceThreshold", OCR_CONFIDENCE_THRESHOLD).then((value) => {
  OCR_CONFIDENCE_THRESHOLD = value;
});

// --- Réglages d'interface (étape 6) — voir "Réglages d'interface" dans
// docs/handoff-technique.md. Restaurés depuis IndexedDB dès que possible,
// comme le seuil OCR ci-dessus ; des valeurs par défaut raisonnables sont
// utilisées en attendant (et si aucun réglage n'a jamais été sauvegardé). ---
let readingMode = "paged"; // "paged" (page par page, flèches) | "scroll" (défilement continu)
let showThumbnails = false; // colonne de miniatures à gauche
let overlayBackgroundColor = "#f4f1f2"; // couleur de fond de la traduction plein document — même défaut que --bg

getSetting("readingMode", readingMode).then((value) => {
  readingMode = value;
  syncViewControlButtons();
});
getSetting("showThumbnails", showThumbnails).then((value) => {
  showThumbnails = value;
  thumbnailRail.hidden = !showThumbnails;
  syncViewControlButtons();
});
getSetting("overlayBackgroundColor", overlayBackgroundColor).then((value) => {
  overlayBackgroundColor = value;
});

pdfjsLib.GlobalWorkerOptions.workerSrc =
  "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";

const HOVER_DEBOUNCE_MS = 200;
const TRANSLATE_TIMEOUT_MS = 20000; // filet de sécurité : jamais bloqué en silence

const header = document.querySelector("header");
const fileInput = document.getElementById("file-input");
const prevBtn = document.getElementById("prev");
const nextBtn = document.getElementById("next");
const pageInfo = document.getElementById("page-info");
const emptyState = document.getElementById("empty-state");
const viewer = document.getElementById("viewer");
const thumbnailRail = document.getElementById("thumbnail-rail");
const pagesScroll = document.getElementById("pages-scroll");
const bubble = document.getElementById("translation-bubble");
const bubbleText = document.getElementById("bubble-text");
const bubbleHighlightBtn = document.getElementById("bubble-highlight-btn");
const sourceLangSelect = document.getElementById("source-lang");
const targetLangSelect = document.getElementById("target-lang");
const modeSelect = document.getElementById("hover-mode");
const loadEngineBtn = document.getElementById("load-engine-btn");
const translateDocBtn = document.getElementById("translate-doc-btn");
const scrollModeToggleBtn = document.getElementById("scroll-mode-toggle-btn");
const thumbnailsToggleBtn = document.getElementById("thumbnails-toggle-btn");
const engineStatus = document.getElementById("engine-status");
const engineProgressBar = document.getElementById("engine-progress-bar");
const engineStatusText = document.getElementById("engine-status-text");
const selectionButton = document.getElementById("selection-button");
const libraryBtn = document.getElementById("library-btn");
const highlightsBtn = document.getElementById("highlights-btn");
const settingsBtn = document.getElementById("settings-btn");
const sidePanel = document.getElementById("side-panel");
const sidePanelTitle = document.getElementById("side-panel-title");
const sidePanelBody = document.getElementById("side-panel-body");
const sidePanelClose = document.getElementById("side-panel-close");

let pdfDoc = null;
let currentPage = 1;
let hoverTimer = null;
let currentMode = "word";
let currentDocumentId = null; // id du document ouvert (bibliothèque, étape 4)
let currentDocMeta = null; // métadonnées en mémoire, synchronisées avec IndexedDB
let lastTranslation = null; // { sourceText, translatedText, sourceLang, targetLang, page } — pour "☆ Surligner"

// État par page (étape 6) : Map<numéro de page, { rendered, lines, overlayCanvas,
// translatedLines, overlayLangKey }> — voir "Lecture au défilement continu" et
// "Traduction plein document" dans docs/handoff-technique.md. Réinitialisé à
// chaque ouverture de document (openViewer()), pas à chaque navigation, pour
// que la traduction plein document reste en cache quand on revient sur une
// page déjà traduite.
let pageState = new Map();
let fullDocTranslationEnabled = false;
let overlayChain = Promise.resolve(); // sérialise les traductions plein document (une page/ligne à la fois)

let renderObserver = null; // déclenche le rendu d'une page qui approche de l'écran (mode défilement)
let visibleObserver = null; // détecte quelle page est actuellement affichée (mode défilement)
let thumbObserver = null; // rend chaque miniature seulement quand elle approche de la colonne
// Pendant un défilement programmatique (clic sur une miniature, ◀/▶,
// "Aller à la page"…), la page cible traverse temporairement l'écran —
// visibleObserver la croiserait sinon en cours de route et écraserait la
// page qu'on vient de demander avec une page intermédiaire, juste avant
// que l'animation n'arrive à destination. Ce drapeau fait taire
// visibleObserver le temps du défilement ; voir scrollToWrapper().
let suppressVisibilityTracking = false;

populateLanguageSelects();
restoreLanguagePrefs();

// La colonne de miniatures est "sticky" sous la barre d'outils — sa
// position et sa hauteur dépendent de la vraie hauteur de <header>, qui
// change selon la largeur d'écran (les contrôles passent à la ligne). On la
// republie dans une variable CSS à chaque changement de taille plutôt que
// de deviner une valeur fixe — voir docs/handoff-technique.md.
function syncHeaderHeightVar() {
  document.documentElement.style.setProperty("--header-height", `${header.offsetHeight}px`);
}
new ResizeObserver(syncHeaderHeightVar).observe(header);
syncHeaderHeightVar();

// --- PWA : installabilité + préchargement hors-ligne (étape 5) -----------
// L'enregistrement échoue silencieusement si l'app est ouverte en simple
// double-clic (file://) plutôt que servie en http(s) — normal, les
// navigateurs interdisent les service workers hors contexte sécurisé.
// Voir "Lancer le projet" dans README.md (Live Server, ou le vrai
// déploiement web) et docs/handoff-technique.md — section "Étape 5".
const updateBanner = document.getElementById("update-banner");
const updateReloadBtn = document.getElementById("update-reload-btn");

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker
      .register("./sw.js")
      .then((registration) => {
        // Filet de sécurité en plus du passage à "network-first" dans
        // sw.js (voir "Correction du cache" dans docs/handoff-technique.md) :
        // si un onglet reste ouvert longtemps, le navigateur peut détecter
        // un sw.js mis à jour en arrière-plan sans que la page recharge
        // d'elle-même — on propose alors un rechargement explicite plutôt
        // que de laisser tourner une version de l'app potentiellement
        // périmée sans que personne ne s'en rende compte.
        registration.addEventListener("updatefound", () => {
          const installingWorker = registration.installing;
          if (!installingWorker) return;
          installingWorker.addEventListener("statechange", () => {
            if (installingWorker.state === "installed" && navigator.serviceWorker.controller) {
              updateBanner.hidden = false;
            }
          });
        });
      })
      .catch((err) => console.warn("Service worker non enregistré (normal en file://) :", err));
  });
}

updateReloadBtn.addEventListener("click", () => window.location.reload());

// Précharge silencieusement les modèles anglais↔français dès que l'app
// tourne réellement installée (comme les packs de langue téléchargés une
// fois à l'installation dans les apps de lecture hors-ligne — voir
// docs/handoff-technique.md, "Étape 5"). Volontairement PAS déclenché sur
// une simple visite web classique : quelqu'un qui ouvre juste la page
// n'a pas forcément envie de télécharger ~150 Mo sans le demander — voir
// "Mise à jour 1" dans docs/handoff-technique.md sur le coût du
// téléchargement à la demande.
let modelsPrewarmed = false;
async function prewarmDefaultModels() {
  if (modelsPrewarmed) return;
  modelsPrewarmed = true;

  try {
    if (!isEngineReady("en", "fr")) {
      showStatusBar("Préparation du mode hors-ligne (anglais ↔ français)…", 0);
      await loadEngine("en", "fr", (progress) =>
        showStatusBar(`Préparation du mode hors-ligne (anglais ↔ français)… ${Math.round(progress)}%`, progress)
      );
    }
    if (!isEngineReady("fr", "en")) {
      showStatusBar("Préparation du mode hors-ligne (français ↔ anglais)…", 0);
      await loadEngine("fr", "en", (progress) =>
        showStatusBar(`Préparation du mode hors-ligne (français ↔ anglais)… ${Math.round(progress)}%`, progress)
      );
    }
    hideStatusBar();
  } catch (err) {
    console.error("Préchargement des modèles hors-ligne impossible :", err);
    hideStatusBar();
  }
}

// L'app est déjà installée et tourne en mode autonome (fenêtre sans barre
// d'adresse) : on précharge dès l'ouverture.
if (window.matchMedia("(display-mode: standalone)").matches) {
  prewarmDefaultModels();
}
// L'utilisateur vient d'installer l'app : signal explicite qu'il compte
// s'en servir sérieusement (hors-ligne compris).
window.addEventListener("appinstalled", prewarmDefaultModels);

// --- Import PDF -----------------------------------------------------------
fileInput.addEventListener("change", async (event) => {
  const file = event.target.files[0];
  if (!file) return;

  try {
    const arrayBuffer = await file.arrayBuffer();
    // Deux copies indépendantes : pdf.js peut transférer/détacher le buffer
    // qu'on lui passe (transfert vers son worker) — on ne réutilise donc
    // jamais le même ArrayBuffer pour l'affichage et pour la sauvegarde.
    const bufferForPdf = arrayBuffer.slice(0);
    const bufferForStorage = arrayBuffer.slice(0);

    pdfDoc = await pdfjsLib.getDocument({ data: bufferForPdf }).promise;

    currentDocumentId = crypto.randomUUID();
    currentDocMeta = {
      id: currentDocumentId,
      title: file.name,
      numPages: pdfDoc.numPages,
      lastPage: 1,
      createdAt: Date.now(),
      lastOpenedAt: Date.now(),
    };

    await openViewer(1);

    // Sauvegarde en bibliothèque (étape 4) — en arrière-plan, ne bloque pas
    // la lecture : un échec ici (quota, mode privé…) ne doit pas empêcher
    // de lire le document qu'on vient d'ouvrir.
    saveDocument(currentDocMeta).catch((err) =>
      console.error("Sauvegarde du document dans la bibliothèque impossible :", err)
    );
    saveDocumentFile(currentDocumentId, bufferForStorage).catch((err) =>
      console.error("Sauvegarde du fichier PDF dans la bibliothèque impossible :", err)
    );
  } catch (err) {
    console.error("Erreur de lecture du PDF :", err);
    pageInfo.textContent = "Erreur de lecture du PDF (détail dans la console, F12)";
  }
});

prevBtn.addEventListener("click", () => goToPage(currentPage - 1));
nextBtn.addEventListener("click", () => goToPage(currentPage + 1));

// --- Étape 6 : ouverture/reconstruction complète du visualiseur -----------
// Point d'entrée commun à l'import d'un PDF et à l'ouverture depuis la
// bibliothèque, ET au changement de mode de lecture (qui doit repartir de
// zéro à la page 1 — consigne explicite du 10/09/2026, voir
// "Lecture au défilement continu" dans docs/handoff-technique.md). Construit
// soit une seule page (mode "paged"), soit toutes les pages du document en
// rendu différé (mode "scroll").
async function openViewer(startPage) {
  teardownObservers();
  pageState = new Map();
  pagesScroll.innerHTML = "";
  thumbnailRail.innerHTML = "";
  hideBubble();
  hideSelectionButton();
  hideStatusBar();

  emptyState.hidden = true;
  viewer.hidden = false;

  // La traduction plein document est spécifique au document ouvert (les
  // traductions en cache ne concernent que lui) — on repart désactivé à
  // chaque nouvelle ouverture plutôt que de laisser une sur-couche d'un
  // autre PDF potentiellement encore visible en mémoire.
  fullDocTranslationEnabled = false;
  translateDocBtn.disabled = false;
  translateDocBtn.setAttribute("aria-pressed", "false");

  currentPage = Math.min(Math.max(1, startPage), pdfDoc.numPages);

  if (readingMode === "scroll") {
    for (let num = 1; num <= pdfDoc.numPages; num += 1) {
      pagesScroll.appendChild(buildPageWrapper(num));
    }
    setupScrollModeObservers();

    const startWrapper = pagesScroll.querySelector(`.page-wrapper[data-page-num="${currentPage}"]`);
    if (startWrapper) {
      renderObserver.unobserve(startWrapper);
      await renderPageIntoWrapper(currentPage, startWrapper);
      if (currentPage > 1) scrollToWrapper(startWrapper, { behavior: "auto" });
    }
  } else {
    const wrapper = buildPageWrapper(currentPage);
    pagesScroll.appendChild(wrapper);
    await renderPageIntoWrapper(currentPage, wrapper);
  }

  if (showThumbnails) buildThumbnails();

  updatePageInfo();
  updateNavButtons();
  highlightActiveThumbnail(currentPage);
}

// Change de page : navigation ◀/▶, clic sur une miniature, ou "Aller à la
// page" depuis un surlignage. Fonctionne pareil dans les deux modes de
// lecture — en mode "défilement continu", ça défile jusqu'à la page plutôt
// que de reconstruire l'affichage.
async function goToPage(num) {
  if (!pdfDoc) return;
  const clamped = Math.min(Math.max(1, num), pdfDoc.numPages);
  hideBubble();
  hideSelectionButton();

  if (readingMode === "paged") {
    if (clamped === currentPage && pagesScroll.childElementCount) return;
    currentPage = clamped;
    pagesScroll.innerHTML = "";
    const wrapper = buildPageWrapper(clamped);
    pagesScroll.appendChild(wrapper);
    await renderPageIntoWrapper(clamped, wrapper);
    updatePageInfo();
    updateNavButtons();
    highlightActiveThumbnail(clamped);
    saveReadingProgress(clamped);
    return;
  }

  const wrapper = pagesScroll.querySelector(`.page-wrapper[data-page-num="${clamped}"]`);
  if (!wrapper) return;
  if (!getPageState(clamped).rendered) {
    renderObserver?.unobserve(wrapper);
    await renderPageIntoWrapper(clamped, wrapper);
  }
  scrollToWrapper(wrapper, { behavior: "smooth" });
  setCurrentPage(clamped);
}

// Défile jusqu'à une page en mettant visibleObserver en pause le temps du
// geste — voir le commentaire sur suppressVisibilityTracking plus haut.
// Sans ça, un clic sur la miniature de la page 4 pouvait afficher "Page 3"
// juste après le clic : pendant que l'animation de défilement traverse la
// page 3, son intersection dépasse encore 50% l'espace d'un instant, et
// visibleObserver écrasait alors la page qu'on venait de demander.
function scrollToWrapper(wrapper, { behavior }) {
  suppressVisibilityTracking = true;
  wrapper.scrollIntoView({ behavior, block: "start" });

  const clearSuppress = () => {
    suppressVisibilityTracking = false;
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
  if (num === currentPage) return;
  currentPage = num;
  updatePageInfo();
  updateNavButtons();
  highlightActiveThumbnail(num);
  saveReadingProgress(num);
}

function saveReadingProgress(num) {
  if (!currentDocMeta || !currentDocumentId) return;
  currentDocMeta.lastPage = num;
  currentDocMeta.lastOpenedAt = Date.now();
  saveDocument(currentDocMeta).catch((err) =>
    console.error("Mise à jour de la progression de lecture impossible :", err)
  );
}

function updatePageInfo() {
  pageInfo.textContent = pdfDoc ? `Page ${currentPage} / ${pdfDoc.numPages}` : "Aucun document";
}

function updateNavButtons() {
  prevBtn.disabled = !pdfDoc || currentPage <= 1;
  nextBtn.disabled = !pdfDoc || currentPage >= pdfDoc.numPages;
}

function getPageState(num) {
  if (!pageState.has(num)) {
    pageState.set(num, {
      rendered: false,
      lines: [],
      overlayCanvas: null,
      translatedLines: null,
      overlayLangKey: null,
    });
  }
  return pageState.get(num);
}

function teardownObservers() {
  renderObserver?.disconnect();
  visibleObserver?.disconnect();
  thumbObserver?.disconnect();
  renderObserver = null;
  visibleObserver = null;
  thumbObserver = null;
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
  renderObserver = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        const num = Number(entry.target.dataset.pageNum);
        renderObserver.unobserve(entry.target);
        renderPageIntoWrapper(num, entry.target);
      });
    },
    { root: null, rootMargin: "800px 0px", threshold: 0.01 }
  );

  visibleObserver = new IntersectionObserver(
    (entries) => {
      if (suppressVisibilityTracking) return; // défilement programmatique en cours — voir scrollToWrapper()
      entries.forEach((entry) => {
        if (entry.isIntersecting && entry.intersectionRatio >= 0.5) {
          setCurrentPage(Number(entry.target.dataset.pageNum));
        }
      });
    },
    { root: null, rootMargin: "0px", threshold: [0.5] }
  );

  pagesScroll.querySelectorAll(".page-wrapper").forEach((wrapper) => {
    renderObserver.observe(wrapper);
    visibleObserver.observe(wrapper);
  });
}

// Change le mode de lecture (réglages, voir renderSettingsPanel()).
// Consigne explicite du 10/09/2026 : changer de mode doit revenir au début
// du document plutôt que d'essayer de préserver la position de lecture
// dans une mise en page complètement différente.
function switchReadingMode(newMode) {
  if (newMode === readingMode) return;
  readingMode = newMode;
  saveSetting("readingMode", readingMode).catch((err) =>
    console.error("Sauvegarde du mode de lecture impossible :", err)
  );
  syncViewControlButtons();
  if (pdfDoc) openViewer(1);
}

// Reflète l'état courant (mode de lecture, miniatures) sur les boutons de
// la barre d'outils — voir "Visibilité des réglages" dans
// docs/handoff-technique.md : ces deux réglages doivent être accessibles
// en un clic, sans passer par le panneau "Réglages", donc rester
// synchronisés avec lui dans les deux sens (l'un ou l'autre peut changer
// l'état en premier).
function syncViewControlButtons() {
  scrollModeToggleBtn.setAttribute("aria-pressed", String(readingMode === "scroll"));
  thumbnailsToggleBtn.setAttribute("aria-pressed", String(showThumbnails));
}

scrollModeToggleBtn.addEventListener("click", () => {
  switchReadingMode(readingMode === "scroll" ? "paged" : "scroll");
});
thumbnailsToggleBtn.addEventListener("click", () => {
  toggleThumbnailRail(!showThumbnails);
});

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
  const availableWidth = pagesScroll.clientWidth || window.innerWidth || nativePageWidth;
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
  textLayerEl.classList.toggle("selection-mode", currentMode === "selection");

  wrapper.append(pdfCanvas, overlayCanvas, textLayerEl);

  const state = getPageState(num);

  try {
    const page = await pdfDoc.getPage(num);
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

    state.rendered = true;
    state.lines = overlayLines;
    state.overlayCanvas = overlayCanvas;

    // Traduction plein document déjà activée (ex. : une nouvelle page qui
    // vient d'apparaître pendant qu'on défile) — on l'applique
    // automatiquement, en réutilisant le cache si cette page a déjà été
    // traduite pour la même paire de langues (voir applyFullPageOverlay()).
    if (fullDocTranslationEnabled) queueOverlay(num);
  } catch (err) {
    console.error(`Erreur de rendu de la page ${num} :`, err);
    wrapper.innerHTML = `<div class="page-loading">Erreur de rendu de la page ${num} (détail dans la console, F12).</div>`;
  }
}

// --- Couche de texte (PDF avec texte natif) : mots réels (transparents)
// positionnés sur le canvas, regroupés en phrases et paragraphes pour les
// 3 modes de survol. Retourne aussi une liste "à plat" des lignes (texte +
// position) — utilisée par la traduction plein document (étape 6, voir
// applyFullPageOverlay()). -------------------------------------------------
function renderNativeTextLayer(textContent, viewport, textLayerEl) {
  const rawItems = textContent.items.filter((item) => item.str && item.str.trim());

  const lines = rawItems.map((item) => {
    const transform = pdfjsLib.Util.transform(viewport.transform, item.transform);
    const fontHeight = Math.hypot(transform[2], transform[3]);
    return {
      str: item.str,
      left: transform[4],
      top: transform[5] - fontHeight,
      width: item.width * viewport.scale,
      height: fontHeight,
      baseline: transform[5],
    };
  });

  // Regroupement en paragraphes : un grand écart vertical entre deux lignes
  // (par rapport à la hauteur de ligne) signale un nouveau paragraphe.
  const paragraphs = [];
  let prevBaseline = null;
  let prevHeight = null;
  lines.forEach((line) => {
    const isNewParagraph =
      prevBaseline === null ||
      Math.abs(line.baseline - prevBaseline) > (prevHeight || line.height) * 1.6;
    if (isNewParagraph) paragraphs.push({ lines: [] });
    paragraphs[paragraphs.length - 1].lines.push(line);
    prevBaseline = line.baseline;
    prevHeight = line.height;
  });

  paragraphs.forEach((paragraph) => {
    // Construction du texte du paragraphe ET de la position exacte (en
    // caractères) de chaque mot dans ce texte, dans la même passe — voir
    // "Fiabilité mot/phrase/paragraphe" dans docs/handoff-technique.md.
    // L'ancienne version comptait les mots un par un pour deviner à quelle
    // phrase chacun appartenait ; un simple point dans un nombre ou une
    // abréviation suffisait à décaler ce compte et à rattacher un mot à
    // la mauvaise phrase (parfois une ligne entière plus haut).
    // Rattacher par position exacte élimine ce décalage.
    let paragraphText = "";
    const lineStarts = [];
    paragraph.lines.forEach((line, i) => {
      lineStarts.push(paragraphText.length);
      paragraphText += line.str;
      if (i < paragraph.lines.length - 1) paragraphText += " ";
    });

    const sentences = splitIntoSentencesWithOffsets(paragraphText);
    const paragraphDisplayText = paragraphText.trim();

    paragraph.lines.forEach((line, lineIndex) => {
      const tokens = line.str.split(/(\s+)/); // on garde les espaces pour le positionnement
      const totalChars = line.str.length || 1;
      let cursorX = line.left;
      let withinLineOffset = 0;

      tokens.forEach((token) => {
        const tokenWidth = (token.length / totalChars) * line.width;

        if (token.trim()) {
          const tokenStart = lineStarts[lineIndex] + withinLineOffset;
          const sentence = findSentenceAt(sentences, tokenStart);

          const span = document.createElement("span");
          span.className = "text-block";
          span.textContent = token;
          span.tabIndex = 0;
          span.dataset.word = token;
          span.dataset.sentence = sentence ? sentence.text : paragraphDisplayText;
          span.dataset.paragraph = paragraphDisplayText;
          span.style.left = `${cursorX}px`;
          span.style.top = `${line.top}px`;
          span.style.width = `${tokenWidth}px`;
          span.style.height = `${line.height}px`;
          span.style.fontSize = `${line.height}px`;
          span.style.lineHeight = `${line.height}px`;

          attachHoverHandlers(span);
          textLayerEl.appendChild(span);
        }

        withinLineOffset += token.length;
        cursorX += tokenWidth;
      });
    });
  });

  return lines.map((line) => ({
    text: line.str,
    left: line.left,
    top: line.top,
    width: line.width,
    height: line.height,
  }));
}

// --- Couche de texte (page scannée, sans texte natif) : OCR via
// Tesseract.js, avec confiance par mot et correction manuelle. Retourne, là
// aussi, une liste à plat des lignes pour la traduction plein document. ---
async function renderOcrTextLayer(pdfCanvas, textLayerEl, pageNum) {
  showStatusBar(`Reconnaissance de texte (OCR) — page ${pageNum} en cours…`, 0);

  let paragraphs = [];
  try {
    paragraphs = await recognizeCanvas(pdfCanvas, sourceLangSelect.value, (progress) => {
      showStatusBar(`Reconnaissance de texte (OCR) — page ${pageNum} en cours… ${Math.round(progress)}%`, progress);
    });
  } catch (err) {
    console.error("Échec de l'OCR :", err);
    showStatusBar(`Échec de la reconnaissance de texte (OCR) — page ${pageNum} (détail dans la console, F12).`, 100, true);
    return [];
  }

  if (!paragraphs.length) {
    showStatusBar(
      `Aucun texte détecté sur la page ${pageNum} (image sans texte, ou reconnaissance trop incertaine).`,
      100,
      true
    );
    return [];
  }

  hideStatusBar();

  const overlayLines = [];

  paragraphs.forEach((paragraph) => {
    // Même principe que renderNativeTextLayer() : position exacte en
    // caractères plutôt que comptage de mots. paragraph.text (voir ocr.js)
    // est la concaténation, dans l'ordre, de tous les mots de toutes les
    // lignes, séparés par un espace simple — donc facile à reconstruire ici
    // avec un curseur qu'on avance mot par mot.
    const sentences = splitIntoSentencesWithOffsets(paragraph.text);
    const paragraphDisplayText = paragraph.text.trim();

    let cursor = 0;
    const totalWords = paragraph.lines.reduce((sum, line) => sum + line.words.length, 0);
    let wordIndex = 0;

    paragraph.lines.forEach((line) => {
      // Boîte englobante de la ligne (min/max des mots) — pour la
      // traduction plein document, qui recouvre une ligne entière plutôt
      // qu'un mot à la fois.
      let lineLeft = Infinity;
      let lineTop = Infinity;
      let lineRight = -Infinity;
      let lineBottom = -Infinity;

      line.words.forEach((word) => {
        const wordStart = cursor;
        const sentence = findSentenceAt(sentences, wordStart);

        const span = document.createElement("span");
        span.className = "text-block";
        if (word.confidence < OCR_CONFIDENCE_THRESHOLD) {
          span.classList.add("text-block-uncertain");
          span.title = "Reconnaissance incertaine — double-clique pour corriger le mot";
        }
        span.textContent = word.text;
        span.tabIndex = 0;
        span.dataset.word = word.text;
        span.dataset.sentence = sentence ? sentence.text : paragraphDisplayText;
        span.dataset.paragraph = paragraphDisplayText;
        span.dataset.source = "ocr";
        span.dataset.confidence = String(word.confidence);
        span.style.left = `${word.left}px`;
        span.style.top = `${word.top}px`;
        span.style.width = `${word.width}px`;
        span.style.height = `${word.height}px`;
        span.style.fontSize = `${word.height}px`;
        span.style.lineHeight = `${word.height}px`;

        attachHoverHandlers(span);
        textLayerEl.appendChild(span);

        lineLeft = Math.min(lineLeft, word.left);
        lineTop = Math.min(lineTop, word.top);
        lineRight = Math.max(lineRight, word.left + word.width);
        lineBottom = Math.max(lineBottom, word.top + word.height);

        // Avance le curseur exactement comme paragraph.text a été
        // construit (lines.map(l => l.text).join(" "), et
        // l.text = words.map(w => w.text).join(" ")) : un espace après
        // chaque mot, sauf après le tout dernier mot du paragraphe.
        wordIndex += 1;
        cursor += word.text.length;
        if (wordIndex < totalWords) cursor += 1;
      });

      if (line.words.length) {
        overlayLines.push({
          text: line.text,
          left: lineLeft,
          top: lineTop,
          width: lineRight - lineLeft,
          height: lineBottom - lineTop,
        });
      }
    });
  });

  return overlayLines;
}

// Correction manuelle d'un mot OCR incertain (double-clic) — voir
// "traduction incertaine avec correction manuelle" dans docs/handoff-technique.md.
function startWordCorrection(span) {
  const input = document.createElement("input");
  input.type = "text";
  input.className = "word-correction-input";
  input.value = span.dataset.word;
  input.style.left = span.style.left;
  input.style.top = span.style.top;
  input.style.width = `${Math.max(parseFloat(span.style.width) || 0, 48)}px`;
  input.style.height = span.style.height;
  input.style.fontSize = span.style.fontSize;

  const commit = () => {
    const corrected = input.value.trim() || span.dataset.word;
    span.textContent = corrected;
    span.dataset.word = corrected;
    span.classList.remove("text-block-uncertain");
    span.removeAttribute("title");
    input.replaceWith(span);
  };
  const cancel = () => input.replaceWith(span);

  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      commit();
    } else if (event.key === "Escape") {
      event.preventDefault();
      cancel();
    }
  });
  input.addEventListener("blur", commit);

  span.replaceWith(input);
  input.focus();
  input.select();
}

// Découpe un texte en phrases en gardant la position exacte (début/fin en
// caractères) de chacune dans ce texte — condition nécessaire pour pouvoir
// ensuite rattacher n'importe quel mot à SA phrase par simple comparaison
// de position, sans dérive possible. Voir "Fiabilité mot/phrase/paragraphe"
// dans docs/handoff-technique.md.
function splitIntoSentencesWithOffsets(text) {
  const sentences = [];
  const boundaryRegex = /[.!?]+(?=\s|$)/g;
  let start = 0;
  let match;
  while ((match = boundaryRegex.exec(text)) !== null) {
    const end = match.index + match[0].length;
    sentences.push({ text: text.slice(start, end).trim(), start, end });
    start = end;
  }
  if (start < text.length) {
    sentences.push({ text: text.slice(start).trim(), start, end: text.length });
  }
  return sentences.length ? sentences : [{ text: text.trim(), start: 0, end: text.length }];
}

// Retrouve la phrase à laquelle appartient une position (en caractères)
// donnée — dernier repli sur la dernière phrase si l'arrondi de fin de
// texte ne tombe pas exactement dans un intervalle.
function findSentenceAt(sentences, offset) {
  return sentences.find((s) => offset >= s.start && offset < s.end) || sentences[sentences.length - 1] || null;
}

// Déclenche la traduction au survol (souris, PC) ET au clic/tap (souris ET
// tactile — voir "Support tactile" dans docs/handoff-technique.md : sur
// téléphone/tablette il n'y a pas de "survol" possible, mouseenter/mouseleave
// ne se déclenchent pas de façon fiable (souvent jamais) sur un tap. "click"
// se déclenche de façon uniforme aussi bien pour un clic souris que pour un
// tap tactile — c'est donc lui qui sert de déclencheur universel, en plus
// (et pas à la place) du survol qui reste utile sur PC.
function attachHoverHandlers(span) {
  span.addEventListener("mouseenter", () => {
    if (currentMode === "selection") return;
    clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => triggerTranslation(getTextForMode(span), span), HOVER_DEBOUNCE_MS);
  });
  span.addEventListener("mouseleave", () => clearTimeout(hoverTimer));
  span.addEventListener("keydown", (event) => {
    if (currentMode === "selection") return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      triggerTranslation(getTextForMode(span), span);
    }
  });
  // Déclencheur tactile/clic : en mode "sélection", on laisse la sélection
  // de texte native faire son travail (voir plus bas et style.css) plutôt
  // que de traduire un mot isolé au tap.
  span.addEventListener("click", (event) => {
    if (currentMode === "selection") return;
    event.stopPropagation(); // ne pas déclencher aussi le listener "click" global qui ferme la bulle
    clearTimeout(hoverTimer);
    triggerTranslation(getTextForMode(span), span);
  });
  if (span.dataset.source === "ocr") {
    span.addEventListener("dblclick", (event) => {
      event.stopPropagation();
      startWordCorrection(span);
    });
  }
}

function getTextForMode(span) {
  if (currentMode === "sentence") return span.dataset.sentence;
  if (currentMode === "paragraph") return span.dataset.paragraph;
  return span.dataset.word;
}

// --- Mode de traduction ----------------------------------------------------
modeSelect.addEventListener("change", () => {
  currentMode = modeSelect.value;
  hideBubble();
  hideSelectionButton();
  // Plusieurs ".text-layer" peuvent exister à la fois depuis l'étape 6
  // (mode "défilement continu" : une par page) — on les met toutes à jour,
  // et renderPageIntoWrapper() applique déjà le bon état aux pages
  // rendues plus tard pendant qu'on est en mode "sélection".
  document.querySelectorAll(".text-layer").forEach((el) => {
    el.classList.toggle("selection-mode", currentMode === "selection");
  });
});

// --- Mode "sélection libre" -------------------------------------------------
// "selectionchange" (plutôt que "mouseup") est l'événement fiable pour
// détecter la fin d'une sélection de texte quel que soit l'appareil :
// souris (glisser-déposer), tactile (appui long puis glisser les poignées
// de sélection), ou clavier (Maj + flèches). "mouseup" ne se déclenche pas
// du tout pour une sélection tactile — c'est ce qui empêchait le mode
// "sélection libre" de fonctionner sur téléphone. "selectionchange" se
// déclenche en continu pendant qu'on ajuste la sélection : on debounce
// pour ne réagir qu'une fois le geste terminé — voir "Support tactile"
// dans docs/handoff-technique.md.
let selectionCheckTimer = null;
document.addEventListener("selectionchange", () => {
  if (currentMode !== "selection") return;
  clearTimeout(selectionCheckTimer);
  selectionCheckTimer = setTimeout(() => {
    const selection = window.getSelection();
    const text = selection.toString().trim();
    const anchorNode = selection.anchorNode;
    const anchorEl = anchorNode && (anchorNode.nodeType === 1 ? anchorNode : anchorNode.parentElement);
    const insideTextLayer = anchorEl && anchorEl.closest(".text-layer");

    if (!text || !insideTextLayer) {
      hideSelectionButton();
      return;
    }
    showSelectionButton(selection, text);
  }, 150);
});

function showSelectionButton(selection, text) {
  const range = selection.getRangeAt(0);
  const rect = range.getBoundingClientRect();

  // position: fixed (voir style.css) : coordonnées écran directement, pas
  // besoin de soustraire la position d'un conteneur — ça marche pareil
  // qu'il y ait une page ou cent (étape 6).
  selectionButton.style.left = `${rect.left}px`;
  selectionButton.style.top = `${rect.bottom + 6}px`;
  selectionButton.hidden = false;
  selectionButton.onclick = () => {
    triggerTranslation(text, selectionButton);
    hideSelectionButton();
  };
}

function hideSelectionButton() {
  selectionButton.hidden = true;
}

// Fermeture de la bulle : clic ailleurs, touche Échap, ou survol d'un
// autre bloc (triggerTranslation() remplace alors le contenu de la bulle).
document.addEventListener("click", (event) => {
  const clickedInsideBubble = bubble.contains(event.target);
  const clickedTextBlock = event.target.classList?.contains("text-block");
  const clickedSelectionBtn = event.target === selectionButton;
  if (!clickedInsideBubble && !clickedTextBlock && !clickedSelectionBtn) {
    hideBubble();
  }
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    hideBubble();
    closeSidePanel();
  }
});

// Changer de langue rend caduques les traductions plein document déjà en
// cache pour l'ancienne paire — plutôt que de les mélanger avec la
// nouvelle langue, on désactive simplement le mode (le cache par page reste
// disponible si on revient à cette paire de langues, voir
// applyFullPageOverlay()).
[sourceLangSelect, targetLangSelect].forEach((select) => {
  select.addEventListener("change", () => {
    if (!fullDocTranslationEnabled) return;
    fullDocTranslationEnabled = false;
    translateDocBtn.setAttribute("aria-pressed", "false");
    hideAllOverlays();
    showStatusBar(
      "Changement de langue : traduction plein document désactivée — réactive-la pour retraduire.",
      100
    );
    setTimeout(hideStatusBar, 3000);
  });
});

// --- Traduction (avec filet de sécurité : jamais bloqué indéfiniment) -----
async function triggerTranslation(text, anchorEl) {
  if (!text || !text.trim()) return;
  const sourceLang = sourceLangSelect.value;
  const targetLang = targetLangSelect.value;

  positionBubbleNear(anchorEl);
  bubble.hidden = false;
  bubble.classList.remove("bubble-error");
  bubbleText.textContent = "Traduction…";
  // Réinitialisé à chaque traduction — le bouton ne réapparaît que si
  // celle-ci réussit vraiment (voir plus bas) et qu'un document est ouvert.
  bubbleHighlightBtn.hidden = true;
  bubbleHighlightBtn.disabled = false;
  bubbleHighlightBtn.textContent = "☆ Surligner";
  lastTranslation = null;

  try {
    if (!isEngineReady(sourceLang, targetLang)) {
      bubbleText.textContent = "Chargement du moteur de traduction (une seule fois)…";
      await loadEngine(sourceLang, targetLang, (progress) => {
        setEngineStatus(progress);
        bubbleText.textContent = `Téléchargement du moteur de traduction… ${Math.round(progress)}%`;
      });
      engineStatusText.textContent = "Moteur de traduction prêt ✅";
      setTimeout(() => (engineStatus.hidden = true), 1500);
    }

    bubbleText.textContent = "Traduction…";
    const translated = await withTimeout(
      translateText(text, sourceLang, targetLang),
      TRANSLATE_TIMEOUT_MS,
      `La traduction dépasse ${TRANSLATE_TIMEOUT_MS / 1000}s — vérifie la console (F12) pour le détail.`
    );
    bubbleText.textContent = translated || "(traduction vide)";

    // Surlignage (étape 4) : seulement si la traduction a vraiment abouti
    // et qu'elle appartient à un document (pas de surlignage "hors sol").
    if (translated && currentDocumentId) {
      lastTranslation = {
        sourceText: text,
        translatedText: translated,
        sourceLang,
        targetLang,
        page: currentPage,
      };
      bubbleHighlightBtn.hidden = false;
    }
  } catch (err) {
    console.error("Traduction indisponible :", err);
    bubbleText.textContent = err?.message || "Traduction indisponible pour le moment.";
    bubble.classList.add("bubble-error");
  }
}

// Bouton "☆ Surligner" dans la bulle — enregistre la traduction affichée
// comme surlignage du document courant (voir "Surlignages" dans
// docs/handoff-technique.md).
bubbleHighlightBtn.addEventListener("click", async (event) => {
  event.stopPropagation(); // ne pas fermer la bulle (voir listener "click" sur document)
  if (!lastTranslation || !currentDocumentId) return;

  bubbleHighlightBtn.disabled = true;
  try {
    await addHighlight({
      id: crypto.randomUUID(),
      documentId: currentDocumentId,
      page: lastTranslation.page,
      sourceText: lastTranslation.sourceText,
      translatedText: lastTranslation.translatedText,
      sourceLang: lastTranslation.sourceLang,
      targetLang: lastTranslation.targetLang,
      createdAt: Date.now(),
    });
    bubbleHighlightBtn.textContent = "★ Surligné";
  } catch (err) {
    console.error("Impossible d'enregistrer le surlignage :", err);
    bubbleHighlightBtn.disabled = false;
  }
});

function withTimeout(promise, ms, timeoutMessage) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(timeoutMessage)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function positionBubbleNear(el) {
  // position: fixed (voir style.css) : coordonnées écran directement.
  const rect = el.getBoundingClientRect();
  bubble.style.left = `${rect.left}px`;
  bubble.style.top = `${rect.bottom + 6}px`;
}

function hideBubble() {
  bubble.hidden = true;
}

// --- Chargement explicite du moteur (bouton "Activer la traduction") ------
loadEngineBtn.addEventListener("click", async () => {
  loadEngineBtn.disabled = true;
  engineStatus.hidden = false;
  engineStatusText.textContent = "Démarrage du téléchargement…";
  engineProgressBar.style.width = "0%";

  try {
    await loadEngine(sourceLangSelect.value, targetLangSelect.value, (progress) =>
      setEngineStatus(progress)
    );
    engineStatusText.textContent = "Moteur de traduction prêt ✅";
    setTimeout(() => (engineStatus.hidden = true), 2000);
  } catch (err) {
    console.error("Échec du chargement du moteur de traduction :", err);
    engineStatusText.textContent = "Échec du chargement — détail dans la console (F12).";
  } finally {
    loadEngineBtn.disabled = false;
  }
});

function setEngineStatus(progress) {
  engineStatus.hidden = false;
  const pct = Math.min(100, Math.max(0, progress));
  engineProgressBar.style.width = `${pct}%`;
  engineStatusText.textContent = `Téléchargement du moteur de traduction… ${Math.round(pct)}%`;
}

// Barre de statut générique (réutilisée par l'OCR et la traduction plein
// document — voir renderOcrTextLayer() et applyFullPageOverlay())
function showStatusBar(message, progress = null, isError = false) {
  engineStatus.hidden = false;
  engineStatus.classList.toggle("status-error", isError);
  if (progress !== null) {
    engineProgressBar.style.width = `${Math.min(100, Math.max(0, progress))}%`;
  }
  engineStatusText.textContent = message;
}

function hideStatusBar() {
  engineStatus.hidden = true;
  engineStatus.classList.remove("status-error");
}

// --- Étape 6 : traduction plein document (sur-couche non destructive) -----
// Principe validé le 10/09/2026 : on ne modifie jamais le PDF source. On
// dessine, par-dessus le canvas du PDF, un rectangle opaque (couleur
// réglable dans "Réglages") suivi du texte traduit, ligne par ligne — d'où
// "canvas overlay" plutôt qu'un vrai remplacement de contenu PDF, jugé trop
// fragile pour ce MVP (mises en page à réajuster, polices non intégrées,
// PDF protégés…). Voir "Traduction plein document" dans
// docs/handoff-technique.md pour l'analyse complète.
translateDocBtn.addEventListener("click", () => {
  if (!pdfDoc) return;
  fullDocTranslationEnabled = !fullDocTranslationEnabled;
  translateDocBtn.setAttribute("aria-pressed", String(fullDocTranslationEnabled));

  if (fullDocTranslationEnabled) {
    pageState.forEach((state, num) => {
      if (state.rendered) queueOverlay(num);
    });
  } else {
    hideAllOverlays();
    hideStatusBar();
  }
});

function overlayLangKey() {
  return `${sourceLangSelect.value}:${targetLangSelect.value}`;
}

// Sérialise les traductions plein document (une page à la fois, chaque
// page traduisant ses lignes une à une) — évite de bombarder le moteur de
// traduction de dizaines d'appels en parallèle si plusieurs pages
// deviennent visibles d'un coup pendant qu'on défile vite.
function queueOverlay(num) {
  overlayChain = overlayChain.then(() => applyFullPageOverlay(num)).catch((err) => {
    console.error("Traduction plein document impossible pour la page", num, err);
  });
  return overlayChain;
}

async function applyFullPageOverlay(num) {
  if (!fullDocTranslationEnabled) return;
  const state = pageState.get(num);
  if (!state || !state.rendered || !state.lines.length) return;

  const langKey = overlayLangKey();

  // Déjà traduite pour cette paire de langues (page déjà vue avec la
  // traduction plein document active) : on redessine juste depuis le
  // cache, aucun nouvel appel de traduction nécessaire.
  if (state.translatedLines && state.overlayLangKey === langKey) {
    drawOverlayFromCache(num);
    return;
  }

  const sourceLang = sourceLangSelect.value;
  const targetLang = targetLangSelect.value;

  try {
    if (!isEngineReady(sourceLang, targetLang)) {
      showStatusBar("Traduction du document — chargement du moteur de traduction…", 0);
      await loadEngine(sourceLang, targetLang, (progress) =>
        showStatusBar(`Traduction du document — chargement du moteur… ${Math.round(progress)}%`, progress)
      );
    }

    const translatedLines = [];
    for (let i = 0; i < state.lines.length; i += 1) {
      if (!fullDocTranslationEnabled) return; // désactivé pendant la boucle : on arrête proprement
      const line = state.lines[i];
      showStatusBar(
        `Traduction du document — page ${num}, ligne ${i + 1}/${state.lines.length}…`,
        ((i + 1) / state.lines.length) * 100
      );

      let translated = line.text;
      try {
        translated = (await translateText(line.text, sourceLang, targetLang)) || line.text;
      } catch (err) {
        // On garde le texte original plutôt que de laisser un rectangle
        // vide — une ligne non traduite reste lisible, un trou ne l'est pas.
        console.error(`Ligne non traduite (page ${num}) :`, err);
      }
      translatedLines.push({ ...line, translated });
    }

    state.translatedLines = translatedLines;
    state.overlayLangKey = langKey;
    hideStatusBar();
    drawOverlayFromCache(num);
  } catch (err) {
    console.error("Traduction plein document impossible :", err);
    hideStatusBar();
  }
}

// Dessine (ou redessine) la sur-couche d'une page à partir des traductions
// déjà en cache — utilisé aussi bien après une traduction fraîche que
// lorsqu'on change juste la couleur de fond dans les réglages (pas besoin
// de retraduire pour ça, voir renderSettingsPanel()).
function drawOverlayFromCache(num) {
  const state = pageState.get(num);
  if (!state || !state.translatedLines || !state.overlayCanvas) return;

  const canvas = state.overlayCanvas;
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  const textColor = pickReadableTextColor(overlayBackgroundColor);

  state.translatedLines.forEach((line) => {
    const padY = 2;
    ctx.fillStyle = overlayBackgroundColor;
    ctx.fillRect(line.left - 1, line.top - padY, line.width + 2, line.height + padY * 2);

    // La traduction n'a presque jamais la même longueur que l'original : on
    // réduit la taille de police jusqu'à ce qu'elle rentre dans la largeur
    // de la ligne (repli MVP plutôt qu'un retour à la ligne, qui déplacerait
    // le texte des lignes suivantes).
    let fontSize = Math.max(6, Math.round(line.height));
    ctx.font = `${fontSize}px Karla, sans-serif`;
    while (fontSize > 6 && ctx.measureText(line.translated).width > line.width) {
      fontSize -= 1;
      ctx.font = `${fontSize}px Karla, sans-serif`;
    }

    ctx.fillStyle = textColor;
    ctx.textBaseline = "top";
    const verticalOffset = Math.max(0, (line.height - fontSize) / 2);
    ctx.fillText(line.translated, line.left, line.top + verticalOffset);
  });

  canvas.hidden = false;
}

// Choix simple noir/blanc selon la luminance perçue de la couleur de fond
// choisie dans les réglages — pas un vrai calcul de contraste WCAG (pas
// nécessaire ici, juste garder le texte traduit lisible quelle que soit la
// couleur choisie).
function pickReadableTextColor(hexColor) {
  const hex = hexColor.replace("#", "");
  if (hex.length !== 6) return "#1a1a1a";
  const r = parseInt(hex.slice(0, 2), 16) / 255;
  const g = parseInt(hex.slice(2, 4), 16) / 255;
  const b = parseInt(hex.slice(4, 6), 16) / 255;
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return luminance > 0.55 ? "#1a1a1a" : "#ffffff";
}

function hideAllOverlays() {
  pageState.forEach((state) => {
    if (state.overlayCanvas) state.overlayCanvas.hidden = true;
  });
}

// --- Étape 6 : colonne de miniatures --------------------------------------
// Toutes les pages du document apparaissent ici, y compris celles jamais
// visitées ("voir toutes les pages même si pas sélectionnées" — consigne du
// 10/09/2026) : chaque miniature se rend en différé, seulement quand elle
// approche de la colonne (même logique de rendu différé que le mode
// "défilement continu", à plus petite échelle). Voir "Colonne de
// miniatures" dans docs/handoff-technique.md.
function buildThumbnails() {
  if (!pdfDoc) return;
  thumbnailRail.innerHTML = "";
  thumbObserver?.disconnect();

  thumbObserver = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        const num = Number(entry.target.dataset.pageNum);
        thumbObserver.unobserve(entry.target);
        renderThumbnail(num, entry.target.querySelector(".thumb-canvas"));
      });
    },
    { root: thumbnailRail, rootMargin: "200px 0px", threshold: 0.01 }
  );

  for (let num = 1; num <= pdfDoc.numPages; num += 1) {
    const item = document.createElement("button");
    item.type = "button";
    item.className = "thumb-item";
    item.dataset.pageNum = String(num);
    if (num === currentPage) item.classList.add("thumb-active");

    const canvasEl = document.createElement("canvas");
    canvasEl.className = "thumb-canvas";
    const label = document.createElement("span");
    label.textContent = String(num);

    item.append(canvasEl, label);
    item.addEventListener("click", () => goToPage(num));
    thumbnailRail.appendChild(item);
    thumbObserver.observe(item);
  }
}

async function renderThumbnail(num, canvasEl) {
  if (!canvasEl || !pdfDoc) return;
  try {
    const page = await pdfDoc.getPage(num);
    const nativeViewport = page.getViewport({ scale: 1 });
    const scale = 100 / nativeViewport.width;
    const viewport = page.getViewport({ scale });

    canvasEl.width = viewport.width;
    canvasEl.height = viewport.height;
    await page.render({ canvasContext: canvasEl.getContext("2d"), viewport }).promise;
  } catch (err) {
    console.error(`Miniature de la page ${num} impossible :`, err);
  }
}

function highlightActiveThumbnail(num) {
  thumbnailRail.querySelectorAll(".thumb-item").forEach((item) => {
    item.classList.toggle("thumb-active", Number(item.dataset.pageNum) === num);
  });
}

// Réglage "Afficher la colonne de miniatures" (voir renderSettingsPanel()).
function toggleThumbnailRail(show) {
  showThumbnails = show;
  saveSetting("showThumbnails", showThumbnails).catch((err) =>
    console.error("Sauvegarde du réglage miniatures impossible :", err)
  );
  thumbnailRail.hidden = !show;
  syncViewControlButtons();
  if (show && pdfDoc && thumbnailRail.childElementCount === 0) {
    buildThumbnails();
  }
}

// Réglage "Couleur de fond de la traduction plein document" (voir
// renderSettingsPanel()) — un changement de couleur redessine juste les
// pages déjà traduites depuis le cache, sans retraduire.
function updateOverlayBackgroundColor(newColor) {
  overlayBackgroundColor = newColor;
  saveSetting("overlayBackgroundColor", overlayBackgroundColor).catch((err) =>
    console.error("Sauvegarde de la couleur de traduction plein document impossible :", err)
  );
  if (fullDocTranslationEnabled) {
    pageState.forEach((state, num) => {
      if (state.translatedLines) drawOverlayFromCache(num);
    });
  }
}

// --- Préférences de langue (localStorage — voir UserSettings dans
// docs/handoff-technique.md) ------------------------------------------------
function populateLanguageSelects() {
  Object.entries(LANGUAGES).forEach(([code, { label }]) => {
    sourceLangSelect.appendChild(new Option(label, code));
    targetLangSelect.appendChild(new Option(label, code));
  });
  sourceLangSelect.value = "en";
  targetLangSelect.value = "fr";

  sourceLangSelect.addEventListener("change", saveLanguagePrefs);
  targetLangSelect.addEventListener("change", saveLanguagePrefs);
}

function saveLanguagePrefs() {
  try {
    localStorage.setItem(
      "lectio:lang-prefs",
      JSON.stringify({ source: sourceLangSelect.value, target: targetLangSelect.value })
    );
  } catch {
    // localStorage indisponible (mode privé, etc.) : préférence de confort
    // seulement, on ignore l'erreur.
  }
}

function restoreLanguagePrefs() {
  try {
    const raw = localStorage.getItem("lectio:lang-prefs");
    if (!raw) return;
    const { source, target } = JSON.parse(raw);
    if (source in LANGUAGES) sourceLangSelect.value = source;
    if (target in LANGUAGES) targetLangSelect.value = target;
  } catch {
    // idem
  }
}

// --- Panneau latéral : bibliothèque, surlignages, réglages (étape 4) ------
// Un seul panneau générique, dont le contenu est reconstruit selon le
// bouton cliqué — plutôt que trois panneaux séparés, pour rester proche du
// "Panneau d'actions" unique visible dans la maquette "App Shell".
sidePanelClose.addEventListener("click", closeSidePanel);
libraryBtn.addEventListener("click", () => openSidePanel("library"));
highlightsBtn.addEventListener("click", () => openSidePanel("highlights"));
settingsBtn.addEventListener("click", () => openSidePanel("settings"));

function closeSidePanel() {
  sidePanel.hidden = true;
}

async function openSidePanel(kind) {
  sidePanel.hidden = false;
  if (kind === "library") {
    sidePanelTitle.textContent = "Bibliothèque";
    await renderLibraryPanel();
  } else if (kind === "highlights") {
    sidePanelTitle.textContent = "Surlignages";
    await renderHighlightsPanel();
  } else {
    sidePanelTitle.textContent = "Réglages";
    renderSettingsPanel();
  }
}

// Échappe le texte inséré via innerHTML (titres de fichiers, contenu
// traduit) — évite qu'un nom de fichier ou une traduction contenant des
// caractères spéciaux ne casse le balisage du panneau.
function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str ?? "";
  return div.innerHTML;
}

async function renderLibraryPanel() {
  sidePanelBody.innerHTML = "";
  const docs = await listDocuments();

  if (!docs.length) {
    sidePanelBody.innerHTML =
      '<p class="panel-empty">Aucun document pour l\'instant. Importe un PDF pour qu\'il apparaisse ici.</p>';
    return;
  }

  docs.forEach((doc) => {
    const item = document.createElement("div");
    item.className = "library-item";
    item.innerHTML = `
      <div class="library-item-info">
        <p class="library-item-title">${escapeHtml(doc.title)}</p>
        <p class="library-item-meta">Page ${doc.lastPage || 1} / ${doc.numPages}</p>
      </div>
      <div class="library-item-actions">
        <button type="button" class="panel-btn" data-action="open">Ouvrir</button>
        <button type="button" class="panel-btn panel-btn-danger" data-action="delete">Supprimer</button>
      </div>
    `;
    item.querySelector('[data-action="open"]').addEventListener("click", () => openDocumentFromLibrary(doc.id));
    item.querySelector('[data-action="delete"]').addEventListener("click", async () => {
      await deleteDocument(doc.id);
      if (currentDocumentId === doc.id) {
        currentDocumentId = null;
        currentDocMeta = null;
      }
      await renderLibraryPanel();
    });
    sidePanelBody.appendChild(item);
  });
}

async function openDocumentFromLibrary(id) {
  try {
    const meta = await getDocument(id);
    const buffer = await getDocumentFile(id);
    if (!meta || !buffer) return;

    pdfDoc = await pdfjsLib.getDocument({ data: buffer.slice(0) }).promise;
    currentDocumentId = id;
    currentDocMeta = meta;
    let startPage = meta.lastPage || 1;
    if (startPage > pdfDoc.numPages) startPage = 1;

    closeSidePanel();
    await openViewer(startPage); // met aussi à jour lastOpenedAt (voir saveReadingProgress)
  } catch (err) {
    console.error("Erreur d'ouverture du document depuis la bibliothèque :", err);
  }
}

async function renderHighlightsPanel() {
  sidePanelBody.innerHTML = "";

  if (!currentDocumentId) {
    sidePanelBody.innerHTML = '<p class="panel-empty">Ouvre un document pour voir ses surlignages.</p>';
    return;
  }

  const highlights = await listHighlights(currentDocumentId);
  if (!highlights.length) {
    sidePanelBody.innerHTML =
      '<p class="panel-empty">Aucun surlignage pour l\'instant. Traduis un passage puis clique sur "☆ Surligner" dans la bulle.</p>';
    return;
  }

  highlights.forEach((highlight) => {
    const item = document.createElement("div");
    item.className = "highlight-item";
    item.innerHTML = `
      <p class="highlight-source">${escapeHtml(highlight.sourceText)}</p>
      <p class="highlight-translated">${escapeHtml(highlight.translatedText)}</p>
      <div class="highlight-meta">
        <span>Page ${highlight.page}</span>
        <div class="library-item-actions">
          <button type="button" class="panel-btn" data-action="goto">Aller à la page</button>
          <button type="button" class="panel-btn panel-btn-danger" data-action="delete">Supprimer</button>
        </div>
      </div>
    `;
    item.querySelector('[data-action="goto"]').addEventListener("click", async () => {
      closeSidePanel();
      await goToPage(highlight.page);
    });
    item.querySelector('[data-action="delete"]').addEventListener("click", async () => {
      await deleteHighlight(highlight.id);
      await renderHighlightsPanel();
    });
    sidePanelBody.appendChild(item);
  });
}

function renderSettingsPanel() {
  sidePanelBody.innerHTML = "";

  const wrapper = document.createElement("div");
  wrapper.className = "settings-block";
  wrapper.innerHTML = `
    <p class="settings-label">Mode de lecture</p>
    <div class="settings-radio-group">
      <label class="settings-radio-option">
        <input type="radio" name="reading-mode" value="paged" ${readingMode === "paged" ? "checked" : ""} />
        Page par page (flèches ◀ ▶)
      </label>
      <label class="settings-radio-option">
        <input type="radio" name="reading-mode" value="scroll" ${readingMode === "scroll" ? "checked" : ""} />
        Défilement continu (comme une page web)
      </label>
    </div>
    <p class="settings-hint">Changer de mode revient au début du document ouvert.</p>

    <hr class="settings-divider" />

    <label class="settings-checkbox-option">
      <input type="checkbox" id="thumbnail-rail-toggle" ${showThumbnails ? "checked" : ""} />
      Afficher la colonne de miniatures (toutes les pages, même non visitées)
    </label>

    <hr class="settings-divider" />

    <p class="settings-label">Traduction plein document — couleur de fond</p>
    <div class="settings-color-row">
      <input type="color" id="overlay-color-input" value="${overlayBackgroundColor}" />
      <span>Recouvre chaque ligne traduite (bouton "Traduire tout le document")</span>
    </div>

    <hr class="settings-divider" />

    <label class="settings-label" for="ocr-threshold-input">
      Seuil de confiance OCR
    </label>
    <div class="settings-row">
      <input type="range" id="ocr-threshold-input" min="0" max="100" step="5" value="${OCR_CONFIDENCE_THRESHOLD}" />
      <span id="ocr-threshold-value">${OCR_CONFIDENCE_THRESHOLD}</span>
    </div>
    <p class="settings-hint">
      Sous ce seuil, un mot reconnu par OCR est souligné en pointillés comme "incertain".
      Diminue-le si l'OCR souligne trop de mots pourtant corrects ; augmente-le pour être plus strict.
    </p>
    <hr class="settings-divider" />
    <button type="button" id="clear-library-btn" class="panel-btn panel-btn-danger">
      Vider toute la bibliothèque
    </button>
    <p class="settings-hint">Supprime tous les documents, fichiers et surlignages sauvegardés sur cet appareil.</p>
  `;
  sidePanelBody.appendChild(wrapper);

  wrapper.querySelectorAll('input[name="reading-mode"]').forEach((radio) => {
    radio.addEventListener("change", () => {
      if (radio.checked) switchReadingMode(radio.value);
    });
  });

  wrapper.querySelector("#thumbnail-rail-toggle").addEventListener("change", (event) => {
    toggleThumbnailRail(event.target.checked);
  });

  wrapper.querySelector("#overlay-color-input").addEventListener("input", (event) => {
    updateOverlayBackgroundColor(event.target.value);
  });

  const input = wrapper.querySelector("#ocr-threshold-input");
  const valueLabel = wrapper.querySelector("#ocr-threshold-value");
  input.addEventListener("input", () => {
    valueLabel.textContent = input.value;
  });
  input.addEventListener("change", async () => {
    OCR_CONFIDENCE_THRESHOLD = Number(input.value);
    try {
      await saveSetting("ocrConfidenceThreshold", OCR_CONFIDENCE_THRESHOLD);
    } catch (err) {
      console.error("Sauvegarde du réglage OCR impossible :", err);
    }
  });

  wrapper.querySelector("#clear-library-btn").addEventListener("click", async () => {
    const confirmed = window.confirm(
      "Supprimer tous les documents, fichiers et surlignages de la bibliothèque ? Cette action est irréversible."
    );
    if (!confirmed) return;

    await clearLibrary();
    currentDocumentId = null;
    currentDocMeta = null;
    renderSettingsPanel();
  });
}
