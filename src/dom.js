// Références DOM partagées — extrait de main.js le 10/09/2026 (voir
// "Modularisation" dans docs/handoff-technique.md). Un seul endroit où
// chaque élément est cherché dans la page ; tous les autres modules
// importent cet objet plutôt que de refaire leurs propres
// `document.getElementById`.

export const dom = {
  header: document.querySelector("header"),
  fileInput: document.getElementById("file-input"),
  prevBtn: document.getElementById("prev"),
  nextBtn: document.getElementById("next"),
  pageInfo: document.getElementById("page-info"),
  emptyState: document.getElementById("empty-state"),
  viewer: document.getElementById("viewer"),
  thumbnailRail: document.getElementById("thumbnail-rail"),
  pagesScroll: document.getElementById("pages-scroll"),
  bubble: document.getElementById("translation-bubble"),
  bubbleText: document.getElementById("bubble-text"),
  bubbleHighlightBtn: document.getElementById("bubble-highlight-btn"),
  sourceLangSelect: document.getElementById("source-lang"),
  targetLangSelect: document.getElementById("target-lang"),
  modeSelect: document.getElementById("hover-mode"),
  loadEngineBtn: document.getElementById("load-engine-btn"),
  translateDocBtn: document.getElementById("translate-doc-btn"),
  scrollModeToggleBtn: document.getElementById("scroll-mode-toggle-btn"),
  thumbnailsToggleBtn: document.getElementById("thumbnails-toggle-btn"),
  engineStatus: document.getElementById("engine-status"),
  engineProgressBar: document.getElementById("engine-progress-bar"),
  engineStatusText: document.getElementById("engine-status-text"),
  selectionButton: document.getElementById("selection-button"),
  libraryBtn: document.getElementById("library-btn"),
  highlightsBtn: document.getElementById("highlights-btn"),
  settingsBtn: document.getElementById("settings-btn"),
  sidePanel: document.getElementById("side-panel"),
  sidePanelTitle: document.getElementById("side-panel-title"),
  sidePanelBody: document.getElementById("side-panel-body"),
  sidePanelClose: document.getElementById("side-panel-close"),
  updateBanner: document.getElementById("update-banner"),
  updateReloadBtn: document.getElementById("update-reload-btn"),
};
