// Point d'entrée de l'application. Chaque module enregistre lui-même ses
// écouteurs d'évènements à l'import (voir "Modularisation" dans
// docs/handoff-technique.md) ; ce fichier ne fait que les charger et
// afficher l'écran d'accueil.
import { scrollMode } from "./fx.js";
import "./appearance.js";
import "./lang.js";
import "./pwa-update.js";
import "./pdf-viewer.js";
import "./text-layer.js";
import "./hover-translate.js";
import "./full-doc-overlay.js";
import "./thumbnails.js";
import "./view-controls.js";
import "./side-panel.js";
import "./kept-marks.js";
import "./tips.js";
import "./liseuse.js";
import "./library-panel.js";
import "./highlights-panel.js";
import "./settings-panel.js";
import "./status-bar.js";
import "./shortcuts.js";
import "./export-pdf.js";
import "./install.js";

import { dom } from "./dom.js";
import { state } from "./state.js";
import { showHome, playHomeIntro } from "./home.js";
import { closeDocument } from "./pdf-viewer.js";
import { recoveredFromCrash, crashStep, sendCrashReport } from "./device.js";
import { toast } from "./toast.js";

// La lettrine de la barre du haut ramène au pupitre.
dom.homeBtn.addEventListener("click", () => {
  if (state.pdfDoc) closeDocument();
  else window.scrollTo({ top: 0, behavior: scrollMode() });
});

showHome();
playHomeIntro();

// L'onglet a été fermé par le navigateur pendant l'ouverture d'un document
// (mémoire de l'appareil dépassée) : Lectio est passé en mode économe.
if (recoveredFromCrash) {
  toast(`Lectio a dû s'arrêter (mémoire du téléphone dépassée) pendant : ${crashStep}. Mode économe activé.`, {
    duration: 20000,
    action: "Envoyer le rapport",
    onAction: () =>
      sendCrashReport().then(
        () => toast("Rapport envoyé, merci. Tu peux réessayer."),
        () => toast("Le rapport n'a pas pu être envoyé (connexion ?).", { isError: true })
      ),
  });
}

