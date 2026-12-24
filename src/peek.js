// Revoir l'original sous sa traduction : appui long sur un paragraphe, touche Alt pour la page.
import { state } from "./state.js";

// ─── Revoir l'original ─────────────────────────────────────────────────
// Appui long (doigt ou souris) sur un paragraphe traduit : sa traduction
// s'efface tant qu'on appuie, l'original réapparaît dessous — pour vérifier
// un passage sans quitter la lecture. Touche Alt maintenue : toute la page.
const PEEK_DELAY_MS = 380;
let peekTimer = null;
let peeking = null; // éléments masqués
let peekStart = null;
let swallowClick = false;

function endPeek() {
  clearTimeout(peekTimer);
  peekTimer = null;
  peekStart = null;
  if (!peeking) return;
  peeking.forEach((el) => el.classList.remove("is-peeking"));
  peeking = null;
}

document.addEventListener("pointerdown", (event) => {
  swallowClick = false; // un appui long sans clic ne doit pas avaler le geste suivant
  if (!state.fullDocTranslationEnabled || event.button > 0) return;
  const span = event.target.closest?.(".text-block");
  const wrapper = span?.closest(".page-wrapper");
  if (!span || !wrapper) return;
  const overlay = wrapper.querySelector(".overlay-layer");
  const lines = overlay ? [...overlay.querySelectorAll(`.overlay-line[data-p="${span.dataset.p}"]`)] : [];
  if (!lines.length) return;
  endPeek();
  peekStart = { x: event.clientX, y: event.clientY };
  peekTimer = setTimeout(() => {
    peeking = lines;
    lines.forEach((el) => el.classList.add("is-peeking"));
    swallowClick = true; // le relâchement ne doit pas ouvrir la glose
    navigator.vibrate?.(8);
  }, PEEK_DELAY_MS);
});
document.addEventListener("pointermove", (event) => {
  if (peekStart && !peeking && Math.hypot(event.clientX - peekStart.x, event.clientY - peekStart.y) > 10) endPeek();
});
["pointerup", "pointercancel", "blur"].forEach((type) => window.addEventListener(type, endPeek));
document.addEventListener(
  "click",
  (event) => {
    if (!swallowClick) return;
    swallowClick = false;
    event.stopPropagation();
    event.preventDefault();
  },
  true
);
// Le menu « copier / rechercher » de l'appui long ne doit pas gêner.
document.addEventListener("contextmenu", (event) => {
  if (peeking || peekTimer) event.preventDefault();
});
window.addEventListener("keydown", (event) => {
  if (event.key === "Alt" && state.fullDocTranslationEnabled) document.body.classList.add("peek-all");
});
window.addEventListener("keyup", (event) => {
  if (event.key === "Alt") document.body.classList.remove("peek-all");
});
window.addEventListener("blur", () => document.body.classList.remove("peek-all"));
