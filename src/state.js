// État partagé de l'application — un seul objet mutable, importé par tous
// les modules (voir "Modularisation" dans docs/handoff-technique.md).
export const state = {
  pdfDoc: null,
  currentPage: 1,
  currentMode: "word", // "word" | "sentence" | "paragraph" | "selection"
  currentDocumentId: null,
  currentDocMeta: null,
  lastTranslation: null, // { sourceText, translatedText, sourceLang, targetLang, page }

  // Par page : { rendered, renderToken, wrapper, paragraphs, translated,
  // overlayLangKey, overlayEl, canvas, outputScale, ocr }
  pageState: new Map(),
  basePageSize: null, // { width, height } de la page 1 à l'échelle 1 — gabarit des pages pas encore rendues
  fullDocTranslationEnabled: false,
  overlayChain: Promise.resolve(), // sérialise les traductions plein document

  readingMode: "paged", // "paged" | "scroll"
  showThumbnails: false,
  zoom: 1, // multiplicateur appliqué à la largeur idéale
  overlayAutoColor: true, // la sur-couche reprend la couleur réelle de la page
  overlayBackgroundColor: "#ffffff",

  ocrConfidenceThreshold: 60,

  renderObserver: null,
  thumbObserver: null,
  suppressVisibilityTracking: false,

  hoverTimer: null,
  selectionCheckTimer: null,
};

export const HOVER_DEBOUNCE_MS = 220;
export const TRANSLATE_TIMEOUT_MS = 30000; // filet de sécurité : jamais bloqué en silence
export const ZOOM_MIN = 0.5;
export const ZOOM_MAX = 3;
