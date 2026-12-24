// Pastille d'état des tâches longues : téléchargement d'un traducteur, OCR,
// traduction du document entier. Elle flotte au-dessus de la réglette.
import { dom } from "./dom.js";
import { LANGUAGES } from "./translate.js";
import { animate, spring } from "./fx.js";
import { announce } from "./utils.js";

// `dismissible` : affiche la croix sur une tâche longue qu'on peut annuler.
// Plusieurs tâches partagent la pastille (téléchargement, lecture d'une page,
// traduction…). Chaque affichage reçoit un numéro : un minuteur qui veut la
// refermer plus tard ne cache que SON message, jamais celui d'une autre tâche.
let shownId = 0;

export function showStatusBar(message, progress = null, isError = false, dismissible = false) {
  shownId += 1;
  const wasHidden = dom.engineStatus.hidden;
  dom.engineStatus.hidden = false;
  dom.engineStatus.classList.toggle("status-error", isError);
  dom.engineStatusClose.hidden = !isError && !dismissible;
  dom.engineStatusClose.setAttribute("aria-label", isError ? "Fermer ce message" : "Annuler");
  if (progress !== null) {
    dom.engineProgressBar.style.width = `${Math.min(100, Math.max(0, progress))}%`;
  }
  dom.engineStatusText.textContent = message;
  announce(message);
  if (wasHidden) animate(dom.engineStatus, { opacity: [0, 1], y: [12, 0] }, spring(480, 34));
  return shownId;
}

/** `id` (facultatif) : ne cache que si ce message est toujours affiché. */
export function hideStatusBar(id) {
  if (id !== undefined && id !== null && id !== shownId) return;
  dom.engineStatus.hidden = true;
  dom.engineStatus.classList.remove("status-error");
}

export function setEngineStatus(progress, sourceLang, targetLang) {
  const pair =
    sourceLang && targetLang ? ` ${LANGUAGES[sourceLang].label.toLowerCase()} → ${LANGUAGES[targetLang].label.toLowerCase()}` : "";
  showStatusBar(`Téléchargement du traducteur${pair}… ${Math.round(progress)} %`, progress);
}

dom.engineStatusClose.addEventListener("click", hideStatusBar);
