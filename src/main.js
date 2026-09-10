// Point d'entrée de l'application — Étape 1 (lecteur PDF de base) +
// Étape 2 (traduction interactive) + Étape 3 (OCR) + Étape 4 (bibliothèque,
// surlignages, réglages) + Étape 5 (PWA) + Étape 6 (lecture au défilement,
// miniatures, traduction plein document) — voir docs/handoff-technique.md
// pour la roadmap complète.
//
// Modularisation du 10/09/2026 (voir "Modularisation" dans
// docs/handoff-technique.md) : ce fichier ne contient plus TOUT le code de
// l'application (il dépassait 1700 lignes et devenait difficile à
// maintenir — exactement le seuil annoncé dans le tableau "Stack
// technique" du README.md). Chaque fonctionnalité vit maintenant dans son
// propre module ES sous src/ ; ce fichier se limite à : importer chaque
// module (ce qui déclenche l'enregistrement de ses propres écouteurs
// d'évènements, exactement comme avant), et porter les quelques bouts de
// code réellement transverses qui ne rentrent proprement dans aucun module
// dédié (préférences de langue, touche Échap qui ferme à la fois la bulle
// de traduction et le panneau latéral — deux modules différents).
//
// Traduction : 100% côté client via src/translate.js. Quatre modes :
// mot / phrase / paragraphe (au survol) et sélection libre (surligner un
// passage puis cliquer "Traduire"), plus un mode "traduire tout le
// document" qui recouvre chaque ligne du PDF de sa traduction (étape 6).

import { dom } from "./dom.js";
import { LANGUAGES } from "./translate.js";
import { hideBubble } from "./hover-translate.js";
import { closeSidePanel } from "./side-panel.js";

// Chaque import ci-dessous déclenche l'enregistrement des écouteurs
// d'évènements de son module (comme le faisait autrefois le code
// correspondant, directement dans ce fichier). L'ordre n'a pas
// d'importance fonctionnelle : aucun de ces modules n'appelle une fonction
// d'un autre module au moment du chargement, seulement depuis des
// gestionnaires d'évènements ou des callbacks asynchrones, une fois que
// tous les modules ont fini de se charger.
import "./pwa-update.js";
import "./pdf-viewer.js";
import "./text-layer.js";
import "./hover-translate.js";
import "./full-doc-overlay.js";
import "./thumbnails.js";
import "./view-controls.js";
import "./side-panel.js";
import "./library-panel.js";
import "./highlights-panel.js";
import "./settings-panel.js";
import "./status-bar.js";

// --- Préférences de langue (localStorage — voir UserSettings dans
// docs/handoff-technique.md) ------------------------------------------------
function populateLanguageSelects() {
  Object.entries(LANGUAGES).forEach(([code, { label }]) => {
    dom.sourceLangSelect.appendChild(new Option(label, code));
    dom.targetLangSelect.appendChild(new Option(label, code));
  });
  dom.sourceLangSelect.value = "en";
  dom.targetLangSelect.value = "fr";

  dom.sourceLangSelect.addEventListener("change", saveLanguagePrefs);
  dom.targetLangSelect.addEventListener("change", saveLanguagePrefs);
}

function saveLanguagePrefs() {
  try {
    localStorage.setItem(
      "lectio:lang-prefs",
      JSON.stringify({ source: dom.sourceLangSelect.value, target: dom.targetLangSelect.value })
    );
  } catch {
    // localStorage indisponible (mode privé, etc.) : préférence de confort
    // seulement, on ignore l'erreur.
  }
}

function restoreLanguagePrefs() {
  try {
    const raw = localStorage.getItem("lectio:lang-prefs");
    if (!raw) return;
    const { source, target } = JSON.parse(raw);
    if (source in LANGUAGES) dom.sourceLangSelect.value = source;
    if (target in LANGUAGES) dom.targetLangSelect.value = target;
  } catch {
    // idem
  }
}

populateLanguageSelects();
restoreLanguagePrefs();

// Touche Échap : ferme la bulle de traduction (hover-translate.js) ET le
// panneau latéral (side-panel.js) — les deux vivent dans des modules
// différents, donc ce geste reste ici plutôt que de forcer un lien entre
// deux modules qui n'ont sinon rien à faire l'un de l'autre.
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    hideBubble();
    closeSidePanel();
  }
});
