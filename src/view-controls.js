// Contrôles de mode d'affichage visibles dans la barre d'outils (étape 6) —
// extrait de main.js le 10/09/2026 (voir "Modularisation" dans
// docs/handoff-technique.md) : basculer entre "page par page" et
// "défilement continu", et garder la barre d'outils synchronisée avec le
// panneau "Réglages" dans les deux sens (voir "Visibilité des réglages"
// dans docs/handoff-technique.md).

import { dom } from "./dom.js";
import { state } from "./state.js";
import { saveSetting, getSetting } from "./db.js";
// Dépendance circulaire volontaire avec pdf-viewer.js — voir le commentaire
// équivalent dans thumbnails.js, même raisonnement (aucun appel avant la
// fin du chargement de tous les modules).
import { openViewer } from "./pdf-viewer.js";

// La colonne de miniatures est "sticky" sous la barre d'outils — sa
// position et sa hauteur dépendent de la vraie hauteur de <header>, qui
// change selon la largeur d'écran (les contrôles passent à la ligne). On la
// republie dans une variable CSS à chaque changement de taille plutôt que
// de deviner une valeur fixe — voir docs/handoff-technique.md.
function syncHeaderHeightVar() {
  document.documentElement.style.setProperty("--header-height", `${dom.header.offsetHeight}px`);
}
new ResizeObserver(syncHeaderHeightVar).observe(dom.header);
syncHeaderHeightVar();

getSetting("readingMode", state.readingMode).then((value) => {
  state.readingMode = value;
  syncViewControlButtons();
});

// Change le mode de lecture (réglages, voir settings-panel.js). Consigne
// explicite du 10/09/2026 : changer de mode doit revenir au début du
// document plutôt que d'essayer de préserver la position de lecture dans
// une mise en page complètement différente.
export function switchReadingMode(newMode) {
  if (newMode === state.readingMode) return;
  state.readingMode = newMode;
  saveSetting("readingMode", state.readingMode).catch((err) =>
    console.error("Sauvegarde du mode de lecture impossible :", err)
  );
  syncViewControlButtons();
  if (state.pdfDoc) openViewer(1);
}

// Reflète l'état courant (mode de lecture, miniatures) sur les boutons de
// la barre d'outils.
export function syncViewControlButtons() {
  dom.scrollModeToggleBtn.setAttribute("aria-pressed", String(state.readingMode === "scroll"));
  dom.thumbnailsToggleBtn.setAttribute("aria-pressed", String(state.showThumbnails));
}

dom.scrollModeToggleBtn.addEventListener("click", () => {
  switchReadingMode(state.readingMode === "scroll" ? "paged" : "scroll");
});
