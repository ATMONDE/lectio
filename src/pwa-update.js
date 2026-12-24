// PWA : enregistrement du service worker, bandeau « nouvelle version »,
// préchargement des traducteurs par défaut une fois l'app installée.
// Voir "Étape 5" et "Correction du cache" dans docs/handoff-technique.md.
import { dom } from "./dom.js";
import { isEngineReady, loadEngine } from "./translate.js";
import { showStatusBar, hideStatusBar } from "./status-bar.js";

// Ignoré en file:// (double-clic direct sur index.html) : les service
// workers exigent http(s) ou localhost.
// Ignoré en file:// (double-clic direct sur index.html) : les service
// workers exigent http(s) ou localhost.
let registration = null;
let reloading = false;
let updateRequested = false;

function offerUpdate() {
  dom.updateBanner.hidden = false;
}

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    // Première visite : l'installation hors connexion attend que la page soit au repos.
    const whenIdle = navigator.serviceWorker.controller ? (fn) => fn() : (fn) => setTimeout(fn, 2500);
    whenIdle(() =>
      navigator.serviceWorker
      .register("./sw.js")
      .then((reg) => {
        registration = reg;
        // Une nouvelle version déjà téléchargée lors d'une visite précédente.
        if (reg.waiting && navigator.serviceWorker.controller) offerUpdate();
        reg.addEventListener("updatefound", () => {
          const installingWorker = reg.installing;
          if (!installingWorker) return;
          installingWorker.addEventListener("statechange", () => {
            // Un contrôleur existait déjà : c'est une vraie mise à jour, pas
            // la toute première installation.
            if (installingWorker.state === "installed" && navigator.serviceWorker.controller) offerUpdate();
          });
        });
      })
      .catch((err) => console.warn("Service worker non enregistré (normal en file://) :", err)));

    // La nouvelle version a pris la main (après « Recharger ») : on recharge.
    // (Seulement à la demande de l'utilisateur : à la toute première visite,
    // le service worker prend aussi la main, et il ne faut pas recharger.)
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (!updateRequested || reloading) return;
      reloading = true;
      window.location.reload();
    });
  });
}

dom.updateReloadBtn.addEventListener("click", () => {
  const waiting = registration?.waiting;
  if (waiting) {
    updateRequested = true;
    waiting.postMessage("skip-waiting"); // le rechargement suit, voir « controllerchange »
  }
  else window.location.reload();
});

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
