// Tiroir latéral (feuille basse sur téléphone) : bibliothèque, carnet,
// réglages. Un seul tiroir dont le contenu change selon le bouton.
import { dom } from "./dom.js";
import { animate, spring } from "./fx.js";
import { renderLibraryPanel } from "./library-panel.js";
import { renderHighlightsPanel } from "./highlights-panel.js";
import { renderSettingsPanel } from "./settings-panel.js";
import { renderSearchPanel } from "./search-panel.js";

const PANELS = {
  library: { title: "Bibliothèque", render: renderLibraryPanel },
  highlights: { title: "Carnet", render: renderHighlightsPanel },
  settings: { title: "Réglages", render: renderSettingsPanel },
  search: { title: "Rechercher", render: renderSearchPanel },
};
const narrowScreen = window.matchMedia("(max-width: 720px)");

let openKind = null;
let returnFocusTo = null;

dom.sidePanelClose.addEventListener("click", closeSidePanel);
dom.scrim.addEventListener("click", closeSidePanel);
dom.libraryBtn.addEventListener("click", () => toggleSidePanel("library"));
dom.highlightsBtn.addEventListener("click", () => toggleSidePanel("highlights"));
dom.settingsBtn.addEventListener("click", () => toggleSidePanel("settings"));
dom.searchBtn.addEventListener("click", () => toggleSidePanel("search"));

export function isSidePanelOpen() {
  return openKind !== null;
}

export function toggleSidePanel(kind) {
  if (openKind === kind) closeSidePanel();
  else openSidePanel(kind);
}

export async function openSidePanel(kind) {
  const panel = PANELS[kind];
  if (!panel) return;
  const wasClosed = openKind === null;
  openKind = kind;
  if (wasClosed) returnFocusTo = document.activeElement;

  dom.sidePanelTitle.textContent = panel.title;
  dom.sidePanelBody.textContent = "";
  dom.sidePanel.hidden = false;
  dom.scrim.hidden = false;
  setBackgroundInert(true);

  if (wasClosed) {
    animate(dom.scrim, { opacity: [0, 1] }, { duration: 0.2 });
    if (narrowScreen.matches) animate(dom.sidePanel, { y: ["100%", "0%"] }, spring(380, 36));
    else animate(dom.sidePanel, { x: ["100%", "0%"] }, spring(420, 38));
    dom.sidePanelClose.focus({ preventScroll: true });
  }

  await panel.render();
  if (openKind !== kind) return;
  animate(
    dom.sidePanelBody.children,
    { opacity: [0, 1], y: [10, 0] },
    { duration: 0.3, delay: window.Motion?.stagger ? window.Motion.stagger(0.035) : 0 }
  );
}

// Derrière le tiroir ouvert, rien n'est atteignable au clavier.
function setBackgroundInert(inert) {
  [dom.topbar, document.getElementById("main"), dom.dock].forEach((el) => {
    el.inert = inert;
  });
}

export async function closeSidePanel() {
  if (openKind === null) return;
  openKind = null;
  setBackgroundInert(false);
  const focusTarget = returnFocusTo;
  returnFocusTo = null;

  animate(dom.scrim, { opacity: 0 }, { duration: 0.18 });
  if (narrowScreen.matches) await animate(dom.sidePanel, { y: "100%" }, { duration: 0.2, ease: "easeIn" });
  else await animate(dom.sidePanel, { x: "100%" }, { duration: 0.2, ease: "easeIn" });

  if (openKind !== null) return; // rouvert pendant l'animation de fermeture
  dom.sidePanel.hidden = true;
  dom.scrim.hidden = true;
  if (focusTarget?.isConnected) focusTarget.focus({ preventScroll: true });
}

// Le focus clavier reste dans le tiroir tant qu'il est ouvert.
dom.sidePanel.addEventListener("keydown", (event) => {
  if (event.key !== "Tab") return;
  const focusable = dom.sidePanel.querySelectorAll(
    'button:not([disabled]), input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])'
  );
  if (!focusable.length) return;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
});
