// Pastille d'état des tâches longues : téléchargement d'un traducteur, OCR,
// traduction du document entier. Elle flotte au-dessus de la réglette.
import { dom } from "./dom.js";
import { LANGUAGES } from "./translate.js";
import { animate, spring } from "./fx.js";

// `dismissible` : affiche la croix sur une tâche longue qu'on peut annuler.
export function showStatusBar(message, progress = null, isError = false, dismissible = false) {
  const wasHidden = dom.engineStatus.hidden;
  dom.engineStatus.hidden = false;
  dom.engineStatus.classList.toggle("status-error", isError);
  dom.engineStatusClose.hidden = !isError && !dismissible;
  dom.engineStatusClose.setAttribute("aria-label", isError ? "Fermer ce message" : "Annuler");
  if (progress !== null) {
    dom.engineProgressBar.style.width = `${Math.min(100, Math.max(0, progress))}%`;
  }
  dom.engineStatusText.textContent = message;
  if (wasHidden) animate(dom.engineStatus, { opacity: [0, 1], y: [12, 0] }, spring(480, 34));
}

export function hideStatusBar() {
  dom.engineStatus.hidden = true;
  dom.engineStatus.classList.remove("status-error");
}

export function setEngineStatus(progress, sourceLang, targetLang) {
  const pair =
    sourceLang && targetLang ? ` ${LANGUAGES[sourceLang].label.toLowerCase()} → ${LANGUAGES[targetLang].label.toLowerCase()}` : "";
  showStatusBar(`Téléchargement du traducteur${pair}… ${Math.round(progress)} %`, progress);
}

dom.engineStatusClose.addEventListener("click", hideStatusBar);
