// Panneau "Réglages" (étapes 4 et 6) — extrait de main.js le 10/09/2026
// (voir "Modularisation" dans docs/handoff-technique.md).

import { dom } from "./dom.js";
import { state } from "./state.js";
import { saveSetting, getSetting, clearLibrary } from "./db.js";
import { switchReadingMode } from "./view-controls.js";
import { toggleThumbnailRail } from "./thumbnails.js";
import { updateOverlayBackgroundColor } from "./full-doc-overlay.js";

// Sous ce seuil : mot OCR marqué "incertain" (abaissé de 70 à 60 le
// 09/09/2026 : Tesseract donne des scores de confiance assez conservateurs
// même sur du texte correctement reconnu, surtout sur des photos — 70
// soulignait presque tout. Vraie limite de qualité d'image à part, pas un
// bug — voir "Verdict de faisabilité" dans docs/handoff-technique.md.)
// Rendu réglable par l'utilisateur à l'étape 4 (panneau "Réglages") — valeur
// initiale restaurée depuis IndexedDB juste après, dès que possible.
getSetting("ocrConfidenceThreshold", state.ocrConfidenceThreshold).then((value) => {
  state.ocrConfidenceThreshold = value;
});

export function renderSettingsPanel() {
  dom.sidePanelBody.innerHTML = "";

  const wrapper = document.createElement("div");
  wrapper.className = "settings-block";
  wrapper.innerHTML = `
    <p class="settings-label">Mode de lecture</p>
    <div class="settings-radio-group">
      <label class="settings-radio-option">
        <input type="radio" name="reading-mode" value="paged" ${state.readingMode === "paged" ? "checked" : ""} />
        Page par page (flèches ◀ ▶)
      </label>
      <label class="settings-radio-option">
        <input type="radio" name="reading-mode" value="scroll" ${state.readingMode === "scroll" ? "checked" : ""} />
        Défilement continu (comme une page web)
      </label>
    </div>
    <p class="settings-hint">Changer de mode revient au début du document ouvert.</p>

    <hr class="settings-divider" />

    <label class="settings-checkbox-option">
      <input type="checkbox" id="thumbnail-rail-toggle" ${state.showThumbnails ? "checked" : ""} />
      Afficher la colonne de miniatures (toutes les pages, même non visitées)
    </label>

    <hr class="settings-divider" />

    <p class="settings-label">Traduction plein document — couleur de fond</p>
    <div class="settings-color-row">
      <input type="color" id="overlay-color-input" value="${state.overlayBackgroundColor}" />
      <span>Recouvre chaque ligne traduite (bouton "Traduire tout le document")</span>
    </div>

    <hr class="settings-divider" />

    <label class="settings-label" for="ocr-threshold-input">
      Seuil de confiance OCR
    </label>
    <div class="settings-row">
      <input type="range" id="ocr-threshold-input" min="0" max="100" step="5" value="${state.ocrConfidenceThreshold}" />
      <span id="ocr-threshold-value">${state.ocrConfidenceThreshold}</span>
    </div>
    <p class="settings-hint">
      Sous ce seuil, un mot reconnu par OCR est souligné en pointillés comme "incertain".
      Diminue-le si l'OCR souligne trop de mots pourtant corrects ; augmente-le pour être plus strict.
    </p>
    <hr class="settings-divider" />
    <button type="button" id="clear-library-btn" class="panel-btn panel-btn-danger">
      Vider toute la bibliothèque
    </button>
    <p class="settings-hint">Supprime tous les documents, fichiers et surlignages sauvegardés sur cet appareil.</p>
  `;
  dom.sidePanelBody.appendChild(wrapper);

  wrapper.querySelectorAll('input[name="reading-mode"]').forEach((radio) => {
    radio.addEventListener("change", () => {
      if (radio.checked) switchReadingMode(radio.value);
    });
  });

  wrapper.querySelector("#thumbnail-rail-toggle").addEventListener("change", (event) => {
    toggleThumbnailRail(event.target.checked);
  });

  wrapper.querySelector("#overlay-color-input").addEventListener("input", (event) => {
    updateOverlayBackgroundColor(event.target.value);
  });

  const input = wrapper.querySelector("#ocr-threshold-input");
  const valueLabel = wrapper.querySelector("#ocr-threshold-value");
  input.addEventListener("input", () => {
    valueLabel.textContent = input.value;
  });
  input.addEventListener("change", async () => {
    state.ocrConfidenceThreshold = Number(input.value);
    try {
      await saveSetting("ocrConfidenceThreshold", state.ocrConfidenceThreshold);
    } catch (err) {
      console.error("Sauvegarde du réglage OCR impossible :", err);
    }
  });

  wrapper.querySelector("#clear-library-btn").addEventListener("click", async () => {
    const confirmed = window.confirm(
      "Supprimer tous les documents, fichiers et surlignages de la bibliothèque ? Cette action est irréversible."
    );
    if (!confirmed) return;

    await clearLibrary();
    state.currentDocumentId = null;
    state.currentDocMeta = null;
    renderSettingsPanel();
  });
}
