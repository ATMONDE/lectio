// PWA : installabilité, bandeau "nouvelle version", préchargement
// hors-ligne (étapes 5 et 6) — extrait de main.js le 10/09/2026 (voir
// "Modularisation" dans docs/handoff-technique.md). L'enregistrement échoue
// silencieusement si l'app est ouverte en simple double-clic (file://)
// plutôt que servie en http(s) — normal, les navigateurs interdisent les
// service workers hors contexte sécurisé. Voir "Lancer le projet" dans
// README.md et "Étape 5" dans docs/handoff-technique.md.

import { dom } from "./dom.js";
import { isEngineReady, loadEngine } from "./translate.js";
import { showStatusBar, hideStatusBar } from "./status-bar.js";

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker
      .register("./sw.js")
      .then((registration) => {
        // Filet de sécurité en plus du passage à "network-first" dans
        // sw.js (voir "Correction du cache" dans docs/handoff-technique.md) :
        // si un onglet reste ouvert longtemps, le navigateur peut détecter
        // un sw.js mis à jour en arrière-plan sans que la page recharge
        // d'elle-même — on propose alors un rechargement explicite plutôt
        // que de laisser tourner une version de l'app potentiellement
        // périmée sans que personne ne s'en rende compte.
        registration.addEventListener("updatefound", () => {
          const installingWorker = registration.installing;
          if (!installingWorker) return;
          installingWorker.addEventListener("statechange", () => {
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

// Précharge silencieusement les modèles anglais↔français dès que l'app
// tourne réellement installée (comme les packs de langue téléchargés une
// fois à l'installation dans les apps de lecture hors-ligne — voir
// docs/handoff-technique.md, "Étape 5"). Volontairement PAS déclenché sur
// une simple visite web classique : quelqu'un qui ouvre juste la page
// n'a pas forcément envie de télécharger ~150 Mo sans le demander — voir
// "Mise à jour 1" dans docs/handoff-technique.md sur le coût du
// téléchargement à la demande.
let modelsPrewarmed = false;
async function prewarmDefaultModels() {
  if (modelsPrewarmed) return;
  modelsPrewarmed = true;

  try {
    if (!isEngineReady("en", "fr")) {
      showStatusBar("Préparation du mode hors-ligne (anglais ↔ français)…", 0);
      await loadEngine("en", "fr", (progress) =>
        showStatusBar(`Préparation du mode hors-ligne (anglais ↔ français)… ${Math.round(progress)}%`, progress)
      );
    }
    if (!isEngineReady("fr", "en")) {
      showStatusBar("Préparation du mode hors-ligne (français ↔ anglais)…", 0);
      await loadEngine("fr", "en", (progress) =>
        showStatusBar(`Préparation du mode hors-ligne (français ↔ anglais)… ${Math.round(progress)}%`, progress)
      );
    }
    hideStatusBar();
  } catch (err) {
    console.error("Préchargement des modèles hors-ligne impossible :", err);
    hideStatusBar();
  }
}

// L'app est déjà installée et tourne en mode autonome (fenêtre sans barre
// d'adresse) : on précharge dès l'ouverture.
if (window.matchMedia("(display-mode: standalone)").matches) {
  prewarmDefaultModels();
}
// L'utilisateur vient d'installer l'app : signal explicite qu'il compte
// s'en servir sérieusement (hors-ligne compris).
window.addEventListener("appinstalled", prewarmDefaultModels);
