// Barre de statut générique (haut de l'écran) — réutilisée par le
// chargement du moteur de traduction, l'OCR et la traduction plein
// document. Extrait de main.js le 10/09/2026 (voir "Modularisation" dans
// docs/handoff-technique.md).

import { dom } from "./dom.js";
import { loadEngine } from "./translate.js";

export function setEngineStatus(progress) {
  dom.engineStatus.hidden = false;
  const pct = Math.min(100, Math.max(0, progress));
  dom.engineProgressBar.style.width = `${pct}%`;
  dom.engineStatusText.textContent = `Téléchargement du moteur de traduction… ${Math.round(pct)}%`;
}

// Barre de statut générique (réutilisée par l'OCR et la traduction plein
// document — voir text-layer.js et full-doc-overlay.js).
export function showStatusBar(message, progress = null, isError = false) {
  dom.engineStatus.hidden = false;
  dom.engineStatus.classList.toggle("status-error", isError);
  if (progress !== null) {
    dom.engineProgressBar.style.width = `${Math.min(100, Math.max(0, progress))}%`;
  }
  dom.engineStatusText.textContent = message;
}

export function hideStatusBar() {
  dom.engineStatus.hidden = true;
  dom.engineStatus.classList.remove("status-error");
}

// --- Chargement explicite du moteur (bouton "Activer la traduction") ------
dom.loadEngineBtn.addEventListener("click", async () => {
  dom.loadEngineBtn.disabled = true;
  dom.engineStatus.hidden = false;
  dom.engineStatusText.textContent = "Démarrage du téléchargement…";
  dom.engineProgressBar.style.width = "0%";

  try {
    await loadEngine(dom.sourceLangSelect.value, dom.targetLangSelect.value, (progress) =>
      setEngineStatus(progress)
    );
    dom.engineStatusText.textContent = "Moteur de traduction prêt ✅";
    setTimeout(() => (dom.engineStatus.hidden = true), 2000);
  } catch (err) {
    console.error("Échec du chargement du moteur de traduction :", err);
    dom.engineStatusText.textContent = "Échec du chargement — détail dans la console (F12).";
  } finally {
    dom.loadEngineBtn.disabled = false;
  }
});
