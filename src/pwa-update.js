// PWA : enregistrement du service worker, bandeau « nouvelle version »,
// préchargement des traducteurs par défaut une fois l'app installée.
// Voir "Étape 5" et "Correction du cache" dans docs/handoff-technique.md.
import { dom } from "./dom.js";
import { isEngineReady, loadEngine } from "./translate.js";
import { showStatusBar, hideStatusBar } from "./status-bar.js";

// Ignoré en file:// (double-clic direct sur index.html) : les service
// workers exigent http(s) ou localhost.
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker
      .register("./sw.js")
      .then((registration) => {
        registration.addEventListener("updatefound", () => {
          const installingWorker = registration.installing;
          if (!installingWorker) return;
          installingWorker.addEventListener("statechange", () => {
            // Un contrôleur existait déjà : c'est une vraie mise à jour, pas
            // la toute première installation.
            if (installingWorker.state === "installed" && navigator.serviceWorker.controller) {
              dom.updateBanner.hidden = false;
            }
          });
        });
      })
      .catch((err) => console.warn("Service worker non enregistré (normal en file://) :", err));
  });
}

dom.updateReloadBtn.addEventListener("click", () => window.location.reload());

// Installer l'app est un geste explicite : c'est le bon moment pour
// télécharger anglais ↔ français en arrière-plan (jamais sur une simple
// visite — environ 150 Mo sans le demander serait abusif).
let modelsPrewarmed = false;
async function prewarmDefaultModels() {
  if (modelsPrewarmed || !navigator.onLine) return;
  modelsPrewarmed = true;

  try {
    for (const [source, target, label] of [
      ["en", "fr", "anglais → français"],
      ["fr", "en", "français → anglais"],
    ]) {
      if (isEngineReady(source, target)) continue;
      const message = `Préparation du mode hors connexion (${label})…`;
      showStatusBar(message, 0);
      await loadEngine(source, target, (progress) => showStatusBar(`${message} ${Math.round(progress)} %`, progress));
    }
    hideStatusBar();
  } catch (err) {
    console.error("Préchargement des modèles hors-ligne impossible :", err);
    hideStatusBar();
    modelsPrewarmed = false;
  }
}

if (window.matchMedia("(display-mode: standalone)").matches) prewarmDefaultModels();
window.addEventListener("appinstalled", prewarmDefaultModels);
