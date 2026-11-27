// Contrôles d'affichage de la réglette : mode de lecture, miniatures, zoom.
import { dom } from "./dom.js";
import { state } from "./state.js";
import { saveSetting, getSetting } from "./db.js";
// Dépendance circulaire volontaire (utilisée seulement dans des fonctions).
import { openViewer, setZoom } from "./pdf-viewer.js";

getSetting("readingMode", state.readingMode).then((value) => {
  state.readingMode = value;
  syncViewControlButtons();
});

// Changer de mode revient toujours à la page 1 du document (consigne
// explicite, voir "Étape 6" dans docs/handoff-technique.md).
export function switchReadingMode(newMode) {
  if (newMode === state.readingMode) return;
  state.readingMode = newMode;
  saveSetting("readingMode", newMode).catch((err) => console.error("Sauvegarde du mode de lecture impossible :", err));
  syncViewControlButtons();
  if (state.pdfDoc) openViewer(1);
}

export function syncViewControlButtons() {
  const scroll = state.readingMode === "scroll";
  dom.scrollModeToggleBtn.setAttribute("aria-pressed", String(scroll));
  dom.scrollModeToggleBtn.title = scroll ? "Passer en page par page" : "Passer en défilement continu";
  dom.thumbnailsToggleBtn.setAttribute("aria-pressed", String(state.showThumbnails));
  dom.zoomResetBtn.textContent = `${Math.round(state.zoom * 100)} %`;
  dom.zoomResetBtn.setAttribute("aria-label", `Zoom ${Math.round(state.zoom * 100)} % — revenir à la largeur idéale`);
}

dom.scrollModeToggleBtn.addEventListener("click", () => {
  switchReadingMode(state.readingMode === "scroll" ? "paged" : "scroll");
});

const ZOOM_STEPS = [0.5, 0.67, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];
export function zoomIn() {
  setZoom(ZOOM_STEPS.find((step) => step > state.zoom + 0.001) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1]);
}
export function zoomOut() {
  setZoom([...ZOOM_STEPS].reverse().find((step) => step < state.zoom - 0.001) ?? ZOOM_STEPS[0]);
}
export function zoomReset() {
  setZoom(1);
}

dom.zoomInBtn.addEventListener("click", zoomIn);
dom.zoomOutBtn.addEventListener("click", zoomOut);
dom.zoomResetBtn.addEventListener("click", zoomReset);

syncViewControlButtons();
