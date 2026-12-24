// Raccourcis clavier globaux (liste visible dans le dialogue « ? »).
import { dom } from "./dom.js";
import { state } from "./state.js";
import { goToPage } from "./pdf-viewer.js";
import { zoomIn, zoomOut, zoomReset } from "./view-controls.js";
import { hideBubble, hideSelectionButton, setMode } from "./hover-translate.js";
import { closeSidePanel, isSidePanelOpen, toggleSidePanel, openSidePanel } from "./side-panel.js";
import { setFullDocTranslation } from "./full-doc-overlay.js";
import { closeLangPopover } from "./lang.js";
import { pageHits } from "./search-panel.js";
import { openLiseuse } from "./liseuse.js";

const MODES = { 1: "word", 2: "sentence", 3: "paragraph", 4: "selection" };

dom.shortcutsBtn.addEventListener("click", () => dom.shortcutsDialog.showModal());
document.getElementById("legal-btn").addEventListener("click", () => document.getElementById("legal-dialog").showModal());

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    // Du plus « proche » au plus « lointain » : un seul niveau par appui.
    if (document.querySelector("dialog[open]")) return; // géré nativement
    if (closeLangPopover()) return;
    if (!dom.bubble.hidden) return hideBubble();
    if (isSidePanelOpen()) return closeSidePanel();
    if (pageHits.close()) return;
    hideSelectionButton();
    return;
  }

  // Ctrl+F / Cmd+F : notre recherche (elle voit aussi le texte des pages
  // pas encore affichées et des pages scannées), pas celle du navigateur.
  if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "f" && state.pdfDoc) {
    event.preventDefault();
    openSidePanel("search");
    return;
  }
  if (!document.querySelector("dialog[open]") && pageHits.key(event)) return;
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.target.closest?.("input, textarea, select, [contenteditable]")) return;
  if (document.querySelector("dialog[open]")) return;

  const inReader = Boolean(state.pdfDoc);
  const key = event.key.toLowerCase();

  if (key === "?") return dom.shortcutsDialog.showModal();
  if (key === "o") return dom.fileInput.click();
  if (key === "b") return toggleSidePanel("library");
  if (key === ",") return toggleSidePanel("settings");
  if (!inReader || isSidePanelOpen()) return;

  if (key === "c") return toggleSidePanel("highlights");
  if (key === "/") {
    event.preventDefault();
    return openSidePanel("search");
  }
  if (key === "t") return setFullDocTranslation(!state.fullDocTranslationEnabled);
  if (key === "l") return openLiseuse();
  if (key in MODES) return setMode(MODES[key]);
  if (key === "+" || key === "=") return zoomIn();
  if (key === "-") return zoomOut();
  if (key === "0") return zoomReset();
  if (key === "arrowright" || key === "arrowleft") {
    // En défilement continu, ← → passent aussi d'une page à l'autre.
    event.preventDefault();
    goToPage(state.currentPage + (key === "arrowright" ? 1 : -1));
  }
});
