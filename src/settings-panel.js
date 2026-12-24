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
import { deliver, formatSize } from "./deliver.js";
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

// Une ligne de réglage : icône, nom, commande. L'explication est dans l'infobulle.
const row = (iconName, label, control, tip = "") => `
  <div class="settings-row" ${tip ? `title="${tip}"` : ""}>
    ${icon(iconName)}<span class="settings-label">${label}</span>${control}
  </div>`;
const tile = (id, iconName, label, disabled = false, extra = "") => `
  <button type="button" id="${id}" class="settings-tile ${extra}" ${disabled ? "disabled" : ""}>${icon(iconName)}<span>${label}</span></button>`;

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
  const THEME_ICONS = { auto: "auto", paper: "sun", sepia: "lamp", night: "moon" };
  root.innerHTML = `
    <section class="settings-section" aria-label="Apparence">
      <fieldset class="segmented seg-icons" id="theme-group">
        <legend class="visually-hidden">Thème</legend>
        <span class="seg-thumb" aria-hidden="true"></span>
        ${THEMES.map(
          (t) => `<label title="${t.label}"><input type="radio" name="theme" value="${t.value}" aria-label="${t.label}" ${
            appearance.theme === t.value ? "checked" : ""
          } /><span>${icon(THEME_ICONS[t.value] || "sun")}</span></label>`
        ).join("")}
      </fieldset>
      <div class="ink-swatches" role="group" aria-label="Couleur de l'encre">
        ${INKS.map(
          (ink) => `<button type="button" class="ink-swatch" data-ink="${ink.value}"
            aria-pressed="${appearance.ink === ink.value}" aria-label="${ink.label}" title="${ink.label}"></button>`
        ).join("")}
      </div>
      <fieldset class="segmented seg-icons" id="gloss-size-group">
        <legend class="visually-hidden">Taille de la bulle de traduction</legend>
        <span class="seg-thumb" aria-hidden="true"></span>
        ${GLOSS_SIZES.map(
          (size) => `<label title="Bulle : ${size.label.toLowerCase()}"><input type="radio" name="gloss-size" value="${size.value}" aria-label="Bulle ${size.label.toLowerCase()}" ${
            getGlossSize() === size.value ? "checked" : ""
          } /><span class="seg-aa" data-size="${size.value}">Aa</span></label>`
        ).join("")}
      </fieldset>
      ${row("drop", "Pages teintées", switchHtml("tint-toggle", appearance.tint, "Pages teintées"), "Les pages du PDF prennent la couleur du thème")}
    </section>

    <section class="settings-section" aria-label="Lecture">
      <fieldset class="segmented seg-icons" id="reading-mode-group">
        <legend class="visually-hidden">Mode de lecture</legend>
        <span class="seg-thumb" aria-hidden="true"></span>
        <label title="Page par page"><input type="radio" name="reading-mode" value="paged" aria-label="Page par page" ${state.readingMode === "paged" ? "checked" : ""} /><span>${icon("page")}</span></label>
        <label title="Défilement continu"><input type="radio" name="reading-mode" value="scroll" aria-label="Défilement continu" ${state.readingMode === "scroll" ? "checked" : ""} /><span>${icon("scroll")}</span></label>
      </fieldset>
      ${row("rail", "Miniatures", switchHtml("thumbnail-rail-toggle", state.showThumbnails, "Miniatures"))}
      ${row("gloss", "Fond assorti", switchHtml("overlay-auto-toggle", state.overlayAutoColor, "Fond assorti"), "La traduction reprend la couleur du papier")}
      <div class="settings-row" id="overlay-color-row">
        <span class="settings-label">Couleur du fond</span>
        <input type="color" id="overlay-color-input" value="${state.overlayBackgroundColor}" aria-label="Couleur de fond de la traduction" />
      </div>
      <div class="settings-row" title="Exigence de la lecture des scans : un mot sous ce score est souligné">
        ${icon("scan")}
        <input type="range" id="ocr-threshold-input" min="0" max="100" step="5" value="${state.ocrConfidenceThreshold}" aria-label="Exigence de la lecture des scans" />
        <span class="range-value" id="ocr-threshold-value">${state.ocrConfidenceThreshold}</span>
      </div>
    </section>

    ${glossarySectionHtml()}

    <section class="settings-section" aria-label="Application">
      ${row("leaf", "Mode économe", switchHtml("safe-mode-toggle", isSafeMode(), "Mode économe"), "Moins de mémoire, pages un peu moins nettes")}
      ${incidentHtml()}
      <div class="settings-tiles">
        ${tile("settings-export-btn", "download", "Exporter", !state.pdfDoc)}
        ${tile("backup-btn", "archive", "Sauvegarder")}
        ${tile("restore-btn", "restore", "Restaurer")}
        ${tile("settings-install-btn", "plus", "Installer")}
        ${tile("settings-shortcuts-btn", "keyboard", "Raccourcis")}
        ${tile("settings-legal-btn", "info", "Crédits")}
        ${tile("clear-library-btn", "trash", "Tout effacer", false, "is-danger")}
      </div>
      <input type="file" id="restore-file" accept=".lectio,application/octet-stream,application/zip" hidden />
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
  const syncInk = (value) => {
    dom.sidePanelBody.querySelectorAll(".ink-swatch").forEach((swatch) => {
      swatch.setAttribute("aria-pressed", String(swatch.dataset.ink === value));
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

  // Sauvegarde et restauration (chargées à la demande)
  $("#backup-btn").addEventListener("click", async () => {
    try {
      const { blob, count } = await (await import("./backup.js")).makeBackup();
      const name = `bibliotheque-${new Date().toISOString().slice(0, 10)}.lectio`;
      deliver(blob, name, `${count} document${count > 1 ? "s" : ""} · ${formatSize(blob.size)}`, { type: "application/octet-stream", title: "Sauvegarde prête" });
    } catch (err) {
      console.error("Sauvegarde impossible :", err);
      toast(err.message || "La sauvegarde a échoué.", { isError: true });
    }
  });
  const restoreFile = $("#restore-file");
  $("#restore-btn").addEventListener("click", () => restoreFile.click());
  restoreFile.addEventListener("change", async () => {
    const file = restoreFile.files[0];
    restoreFile.value = "";
    if (!file) return;
    try {
      const { documents, highlights, terms } = await (await import("./backup.js")).restoreBackup(file);
      renderShelf();
      document.dispatchEvent(new CustomEvent("lectio:highlights-changed"));
      const found = [[documents, "document"], [highlights, "passage"], [terms, "terme"]].filter(([n]) => n);
      toast(found.length ? found.map(([n, word]) => `${n} ${word}${n > 1 ? "s" : ""}`).join(" · ") : "Tout était déjà là");
    } catch (err) {
      console.error("Restauration impossible :", err);
      toast(err instanceof SyntaxError ? "Fichier de sauvegarde illisible." : err.message, { isError: true });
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
    toast(event.target.checked ? "Mode économe activé" : "Mode économe désactivé", {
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
