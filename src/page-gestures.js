// Gestes du lecteur sur téléphone : tourner la page, effacer la barre du haut.
import { dom } from "./dom.js";
import { state } from "./state.js";
import { goToPage } from "./pdf-viewer.js";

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
