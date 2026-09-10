// Panneau latéral : bibliothèque, surlignages, réglages (étape 4). Un seul
// panneau générique, dont le contenu est reconstruit selon le bouton
// cliqué — plutôt que trois panneaux séparés, pour rester proche du
// "Panneau d'actions" unique visible dans la maquette "App Shell". Extrait
// de main.js le 10/09/2026 (voir "Modularisation" dans
// docs/handoff-technique.md).

import { dom } from "./dom.js";
import { renderLibraryPanel } from "./library-panel.js";
import { renderHighlightsPanel } from "./highlights-panel.js";
import { renderSettingsPanel } from "./settings-panel.js";

dom.sidePanelClose.addEventListener("click", closeSidePanel);
dom.libraryBtn.addEventListener("click", () => openSidePanel("library"));
dom.highlightsBtn.addEventListener("click", () => openSidePanel("highlights"));
dom.settingsBtn.addEventListener("click", () => openSidePanel("settings"));

export function closeSidePanel() {
  dom.sidePanel.hidden = true;
}

export async function openSidePanel(kind) {
  dom.sidePanel.hidden = false;
  if (kind === "library") {
    dom.sidePanelTitle.textContent = "Bibliothèque";
    await renderLibraryPanel();
  } else if (kind === "highlights") {
    dom.sidePanelTitle.textContent = "Surlignages";
    await renderHighlightsPanel();
  } else {
    dom.sidePanelTitle.textContent = "Réglages";
    renderSettingsPanel();
  }
}
