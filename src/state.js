// État partagé de l'application — extrait de main.js le 10/09/2026 pour
// rendre le projet modulaire (voir "Modularisation" dans
// docs/handoff-technique.md). Avant cette étape, toutes ces variables
// étaient de simples `let` au niveau du fichier main.js, lues et modifiées
// directement par toutes les fonctions qui en avaient besoin ; comme
// main.js grossissait à chaque étape (PDF, traduction, OCR, bibliothèque,
// réglages, défilement continu…), le fichier était devenu difficile à
// maintenir (67 Ko, ~1700 lignes) — exactement le seuil annoncé dans le
// tableau "Stack technique" du README.md comme déclencheur d'une
// réorganisation.
//
// Choix : un seul objet mutable exporté, plutôt que des accesseurs
// get/set. Comme un module ES n'est évalué qu'une fois et partagé par tous
// ses importateurs, chaque fichier qui fait `import { state } from
// "./state.js"` reçoit la même référence — modifier `state.currentPage`
// depuis n'importe quel module est donc rigoureusement équivalent à
// l'ancienne variable partagée, sans changer le comportement.

export const state = {
  pdfDoc: null,
  currentPage: 1,
  currentMode: "word",
  currentDocumentId: null, // id du document ouvert (bibliothèque, étape 4)
  currentDocMeta: null, // métadonnées en mémoire, synchronisées avec IndexedDB
  lastTranslation: null, // { sourceText, translatedText, sourceLang, targetLang, page } — pour "☆ Surligner"

  // État par page (étape 6) : Map<numéro de page, { rendered, lines,
  // overlayCanvas, translatedLines, overlayLangKey }> — voir "Lecture au
  // défilement continu" et "Traduction plein document" dans
  // docs/handoff-technique.md. Réinitialisé à chaque ouverture de document
  // (openViewer()), pas à chaque navigation.
  pageState: new Map(),
  fullDocTranslationEnabled: false,
  overlayChain: Promise.resolve(), // sérialise les traductions plein document

  // Réglages d'interface (étape 6) — restaurés depuis IndexedDB dès que
  // possible (voir pdf-viewer.js et le bas de ce fichier).
  readingMode: "paged", // "paged" | "scroll"
  showThumbnails: false,
  overlayBackgroundColor: "#f4f1f2", // même défaut que --bg

  // Sous ce seuil : mot OCR marqué "incertain" — réglable (étape 4,
  // panneau "Réglages").
  ocrConfidenceThreshold: 60,

  // Observateurs du mode "défilement continu" (étape 6).
  renderObserver: null,
  visibleObserver: null,
  thumbObserver: null,
  // Pendant un défilement programmatique (clic sur une miniature, ◀/▶…),
  // met en pause visibleObserver — voir scrollToWrapper() dans
  // pdf-viewer.js.
  suppressVisibilityTracking: false,

  hoverTimer: null,
  selectionCheckTimer: null,
};

export const HOVER_DEBOUNCE_MS = 200;
export const TRANSLATE_TIMEOUT_MS = 20000; // filet de sécurité : jamais bloqué en silence
