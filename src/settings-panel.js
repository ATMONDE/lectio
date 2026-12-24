// Réglages : apparence (thème, encre), lecture, traduction complète, OCR,
// données. Tout est appliqué immédiatement, sans bouton « Enregistrer ».
import { dom } from "./dom.js";
import { state } from "./state.js";
import { saveSetting, getSetting, clearLibrary } from "./db.js";
import { forgetEverything } from "./memory.js";
import { confirmDialog, icon, escapeHtml } from "./utils.js";
import { toast } from "./toast.js";
import { initSegmented } from "./segmented.js";
import { THEMES, INKS, getAppearance, setAppearance } from "./appearance.js";
// Dépendances circulaires volontaires (utilisées seulement dans des fonctions).
import { switchReadingMode } from "./view-controls.js";
import { toggleThumbnailRail } from "./thumbnails.js";
import { updateOverlayBackgroundColor, setOverlayAutoColor } from "./full-doc-overlay.js";
import { closeDocument } from "./pdf-viewer.js";
import { renderShelf } from "./home.js";
import { openExportDialog } from "./export-pdf.js";
import { isSafeMode, setSafeMode, lastIncident, sendCrashReport } from "./device.js";
import { showInstallCard, isInstalled } from "./install.js";
import { closeSidePanel } from "./side-panel.js";
import { GLOSS_SIZES, getGlossSize, setGlossSize } from "./hover-translate.js";
import { glossarySectionHtml, bindGlossarySection } from "./glossary-ui.js";

getSetting("ocrConfidenceThreshold", state.ocrConfidenceThreshold).then((value) => {
  state.ocrConfidenceThreshold = value;
});

const switchHtml = (id, checked, label) => `
  <label class="switch">
    <input type="checkbox" id="${id}" ${checked ? "checked" : ""} aria-label="${label}" />
    <span></span>
  </label>`;

// Dernier arrêt forcé de l'onglet : utile pour signaler un problème.
function incidentHtml() {
  const incident = lastIncident();
  if (!incident) return "";
  const when = new Date(incident.t).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" });
  return `<p class="settings-hint incident-note">Dernier arrêt forcé (${escapeHtml(when)}) pendant : <strong>${escapeHtml(incident.label)}</strong>.
    <button type="button" id="send-report-btn" class="link-btn">Envoyer le rapport au développeur</button></p>`;
}

export function renderSettingsPanel() {
  const appearance = getAppearance();
  dom.sidePanelBody.textContent = "";

  const root = document.createElement("div");
  root.innerHTML = `
    <section class="settings-section">
      <h3 class="settings-heading">Apparence</h3>
      <fieldset class="segmented" id="theme-group">
        <legend class="visually-hidden">Thème</legend>
        <span class="seg-thumb" aria-hidden="true"></span>
        ${THEMES.map(
          (t) => `<label><input type="radio" name="theme" value="${t.value}" ${
            appearance.theme === t.value ? "checked" : ""
          } /><span>${t.label}</span></label>`
        ).join("")}
      </fieldset>
      <div class="settings-row">
        <div>
          <p class="settings-label">Encre</p>
          <p class="settings-hint" id="ink-name"></p>
        </div>
        <div class="ink-swatches" role="radiogroup" aria-label="Couleur de l'encre">
          ${INKS.map(
            (ink) => `<button type="button" class="ink-swatch" role="radio" data-ink="${ink.value}"
              aria-checked="${appearance.ink === ink.value}" aria-label="${ink.label}" title="${ink.label}"></button>`
          ).join("")}
        </div>
      </div>
      <p class="settings-label">Taille de la bulle de traduction</p>
      <fieldset class="segmented" id="gloss-size-group">
        <legend class="visually-hidden">Taille de la bulle de traduction</legend>
        <span class="seg-thumb" aria-hidden="true"></span>
        ${GLOSS_SIZES.map(
          (size) => `<label><input type="radio" name="gloss-size" value="${size.value}" ${
            getGlossSize() === size.value ? "checked" : ""
          } /><span>${size.label}</span></label>`
        ).join("")}
      </fieldset>
      <div class="settings-row">
        <div>
          <p class="settings-label">Teinter les pages du PDF</p>
          <p class="settings-hint">En sépia et en nuit, les pages prennent la couleur du thème au lieu de rester blanches.</p>
        </div>
        ${switchHtml("tint-toggle", appearance.tint, "Teinter les pages du PDF")}
      </div>
    </section>

    <section class="settings-section">
      <h3 class="settings-heading">Lecture</h3>
      <fieldset class="segmented" id="reading-mode-group">
        <legend class="visually-hidden">Mode de lecture</legend>
        <span class="seg-thumb" aria-hidden="true"></span>
        <label><input type="radio" name="reading-mode" value="paged" ${
          state.readingMode === "paged" ? "checked" : ""
        } /><span>Page par page</span></label>
        <label><input type="radio" name="reading-mode" value="scroll" ${
          state.readingMode === "scroll" ? "checked" : ""
        } /><span>Défilement continu</span></label>
      </fieldset>
      <p class="settings-hint">Changer de mode revient au début du document ouvert.</p>
      <div class="settings-row">
        <div>
          <p class="settings-label">Colonne de miniatures</p>
          <p class="settings-hint">Toutes les pages d'un coup d'œil, même celles pas encore lues.</p>
        </div>
        ${switchHtml("thumbnail-rail-toggle", state.showThumbnails, "Afficher la colonne de miniatures")}
      </div>
    </section>

    <section class="settings-section">
      <h3 class="settings-heading">Traduction du document entier</h3>
      <div class="settings-row">
        <div>
          <p class="settings-label">Fond assorti à la page</p>
          <p class="settings-hint">La traduction reprend la couleur du papier sous le texte d'origine.</p>
        </div>
        ${switchHtml("overlay-auto-toggle", state.overlayAutoColor, "Fond assorti à la page")}
      </div>
      <div>
        <button type="button" id="settings-export-btn" class="btn btn-outline btn-small" ${state.pdfDoc ? "" : "disabled"}>
          ${icon("download")} Exporter le document traduit en PDF
        </button>
      </div>
      <p class="settings-hint">Un fichier PDF traduit, mis en page comme l'original. Créé sur ton appareil ; compte quelques secondes par page.</p>
      <div class="settings-row" id="overlay-color-row">
        <p class="settings-label">Ou une couleur de fond fixe</p>
        <input type="color" id="overlay-color-input" value="${state.overlayBackgroundColor}" aria-label="Couleur de fond de la traduction" />
      </div>
    </section>

    ${glossarySectionHtml()}

    <section class="settings-section">
      <h3 class="settings-heading">Pages scannées</h3>
      <label class="settings-label" for="ocr-threshold-input">Exigence de la reconnaissance de texte</label>
      <div class="settings-row">
        <input type="range" id="ocr-threshold-input" min="0" max="100" step="5" value="${state.ocrConfidenceThreshold}" />
        <span class="range-value" id="ocr-threshold-value">${state.ocrConfidenceThreshold}</span>
      </div>
      <p class="settings-hint">
        En dessous de ce score de confiance, un mot reconnu est souligné en pointillés : double-clique dessus pour le corriger.
        Baisse la valeur si trop de mots corrects sont soulignés.
      </p>
    </section>

    <section class="settings-section">
      <h3 class="settings-heading">Tes données</h3>
      <p class="settings-hint">
        Documents, carnet et réglages sont stockés uniquement dans ce navigateur. Rien n'est envoyé sur un serveur.
      </p>
      <div>
        <button type="button" id="clear-library-btn" class="btn btn-outline btn-danger-quiet btn-small">
          ${icon("trash")} Vider toute la bibliothèque
        </button>
      </div>
    </section>

    <section class="settings-section">
      <h3 class="settings-heading">Application</h3>
      <div class="settings-row">
        <div>
          <p class="settings-label">Mode économe</p>
          <p class="settings-hint">Pages un peu moins nettes, moins de calculs en avance : pour les téléphones à court de mémoire ou les très gros PDF. Prend effet au rechargement.</p>
        </div>
        ${switchHtml("safe-mode-toggle", isSafeMode(), "Mode économe")}
      </div>
      ${incidentHtml()}
      <div>
        <button type="button" id="settings-install-btn" class="btn btn-outline btn-small">
          ${icon("download")} Installer Lectio sur cet appareil
        </button>
      </div>
      <p class="settings-hint">Une icône, sa propre fenêtre, et la lecture même sans connexion.</p>
      <button type="button" id="settings-shortcuts-btn" class="link-btn">${icon("keyboard")} Raccourcis clavier</button>
      <button type="button" id="settings-legal-btn" class="link-btn">Mentions et crédits</button>
      <p class="settings-credit">Conçu et développé par Mamadou Djouldé DIALLO.<br />© 2026 Mamadou Djouldé DIALLO — logiciel libre, licence AGPL 3.0.</p>
    </section>
  `;
  dom.sidePanelBody.append(...root.children);
  const $ = (selector) => dom.sidePanelBody.querySelector(selector);

  // Glossaire : la section se redessine seule après chaque changement.
  const bindGlossary = (section) =>
    bindGlossarySection(section, () => {
      const current = dom.sidePanelBody.querySelector("#glossary-section");
      if (!current) return;
      const tmp = document.createElement("div");
      tmp.innerHTML = glossarySectionHtml();
      const fresh = tmp.firstElementChild;
      current.replaceWith(fresh);
      bindGlossary(fresh);
    });
  bindGlossary($("#glossary-section"));

  // Apparence
  initSegmented($("#theme-group"), (theme) => setAppearance({ theme }));
  const inkName = $("#ink-name");
  const syncInk = (value) => {
    inkName.textContent = INKS.find((ink) => ink.value === value)?.label || "";
    dom.sidePanelBody.querySelectorAll(".ink-swatch").forEach((swatch) => {
      swatch.setAttribute("aria-checked", String(swatch.dataset.ink === value));
    });
  };
  syncInk(appearance.ink);
  dom.sidePanelBody.querySelectorAll(".ink-swatch").forEach((swatch) => {
    swatch.addEventListener("click", () => {
      setAppearance({ ink: swatch.dataset.ink });
      syncInk(swatch.dataset.ink);
    });
  });
  initSegmented($("#gloss-size-group"), (size) => setGlossSize(size));
  $("#tint-toggle").addEventListener("change", (event) => setAppearance({ tint: event.target.checked }));

  // Lecture
  initSegmented($("#reading-mode-group"), (mode) => switchReadingMode(mode));
  $("#thumbnail-rail-toggle").addEventListener("change", (event) => toggleThumbnailRail(event.target.checked));

  // Traduction complète
  const colorRow = $("#overlay-color-row");
  colorRow.hidden = state.overlayAutoColor;
  $("#overlay-auto-toggle").addEventListener("change", (event) => {
    colorRow.hidden = event.target.checked;
    setOverlayAutoColor(event.target.checked);
  });
  $("#overlay-color-input").addEventListener("input", (event) => updateOverlayBackgroundColor(event.target.value));

  // OCR
  const threshold = $("#ocr-threshold-input");
  const thresholdValue = $("#ocr-threshold-value");
  threshold.addEventListener("input", () => {
    thresholdValue.textContent = threshold.value;
  });
  threshold.addEventListener("change", () => {
    state.ocrConfidenceThreshold = Number(threshold.value);
    saveSetting("ocrConfidenceThreshold", state.ocrConfidenceThreshold).catch((err) =>
      console.error("Sauvegarde du réglage OCR impossible :", err)
    );
  });

  // Données
  $("#clear-library-btn").addEventListener("click", async () => {
    const confirmed = await confirmDialog({
      title: "Vider toute la bibliothèque ?",
      text: "Tous les documents et tous les carnets seront supprimés de cet appareil. Cette action est définitive.",
      okLabel: "Tout supprimer",
    });
    if (!confirmed) return;
    try {
      await clearLibrary();
      await forgetEverything();
      if (state.pdfDoc) await closeDocument();
      renderShelf();
      toast("Bibliothèque vidée");
    } catch (err) {
      console.error("Impossible de vider la bibliothèque :", err);
      toast("La bibliothèque n'a pas pu être vidée.", { isError: true });
    }
  });

  $("#send-report-btn")?.addEventListener("click", () =>
    sendCrashReport().then(
      () => toast("Rapport envoyé, merci."),
      () => toast("Le rapport n'a pas pu être envoyé (connexion ?).", { isError: true })
    )
  );
  $("#safe-mode-toggle").addEventListener("change", (event) => {
    setSafeMode(event.target.checked);
    toast(event.target.checked ? "Mode économe activé — recharge la page pour l'appliquer." : "Mode économe désactivé — recharge la page pour l'appliquer.", {
      action: "Recharger",
      onAction: () => window.location.reload(),
      duration: 6000,
    });
  });
  $("#settings-export-btn").addEventListener("click", () => {
    closeSidePanel();
    openExportDialog();
  });
  const installBtn = $("#settings-install-btn");
  installBtn.hidden = isInstalled();
  installBtn.addEventListener("click", () => {
    closeSidePanel();
    showInstallCard();
  });

  $("#settings-shortcuts-btn").addEventListener("click", () => dom.shortcutsDialog.showModal());
  $("#settings-legal-btn").addEventListener("click", () => document.getElementById("legal-dialog").showModal());
}
