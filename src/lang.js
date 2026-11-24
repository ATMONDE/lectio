// Paire de langues : la pastille de la barre du haut, son popover (choix
// des deux langues, inversion) et l'état du traducteur correspondant.
import { dom } from "./dom.js";
import { LANGUAGES, isEngineReady, loadEngine, onEngineReady } from "./translate.js";
import { setEngineStatus, showStatusBar, hideStatusBar } from "./status-bar.js";
import { animate, spring } from "./fx.js";
import { clamp } from "./utils.js";
import { hideBubble } from "./hover-translate.js";

const PREFS_KEY = "lectio:lang-prefs";
let loading = false;

function populate() {
  Object.entries(LANGUAGES).forEach(([code, { label }]) => {
    dom.sourceLangSelect.appendChild(new Option(label, code));
    dom.targetLangSelect.appendChild(new Option(label, code));
  });
  dom.sourceLangSelect.value = "en";
  dom.targetLangSelect.value = "fr";
  try {
    const { source, target } = JSON.parse(localStorage.getItem(PREFS_KEY) || "{}");
    if (source in LANGUAGES) dom.sourceLangSelect.value = source;
    if (target in LANGUAGES) dom.targetLangSelect.value = target;
  } catch {
    // préférences illisibles : on garde anglais → français
  }
}

function savePrefs() {
  try {
    localStorage.setItem(
      PREFS_KEY,
      JSON.stringify({ source: dom.sourceLangSelect.value, target: dom.targetLangSelect.value })
    );
  } catch {
    // stockage indisponible : non bloquant
  }
}

export function syncLangUi() {
  const source = dom.sourceLangSelect.value;
  const target = dom.targetLangSelect.value;
  const same = source === target;
  const ready = !same && isEngineReady(source, target);

  dom.langChipSource.textContent = LANGUAGES[source].label;
  dom.langChipSource.dataset.short = source.toUpperCase();
  dom.langChipTarget.textContent = LANGUAGES[target].label;
  dom.langChipTarget.dataset.short = target.toUpperCase();
  dom.langBtn.setAttribute(
    "aria-label",
    `Langues : ${LANGUAGES[source].label} vers ${LANGUAGES[target].label}. Modifier.`
  );
  dom.langChipDot.classList.toggle("is-ready", ready);
  dom.langChipDot.classList.toggle("is-loading", loading);

  dom.loadEngineBtn.hidden = ready || same;
  dom.loadEngineBtn.disabled = loading;
  if (same) {
    dom.engineState.textContent = "Choisis deux langues différentes pour traduire.";
  } else if (ready) {
    dom.engineState.innerHTML = "<strong>Traducteur prêt.</strong> Il fonctionne aussi hors connexion.";
  } else if (loading) {
    dom.engineState.textContent = "Téléchargement en cours…";
  } else {
    dom.engineState.textContent =
      "Le traducteur se télécharge au premier usage (environ 100 Mo, une seule fois), puis fonctionne hors connexion.";
  }
}

function onLanguageChange() {
  savePrefs();
  hideBubble();
  syncLangUi();
  if (document.body.dataset.view === "reader") warmEngine();
}

dom.swapLangBtn.addEventListener("click", () => {
  const source = dom.sourceLangSelect.value;
  dom.sourceLangSelect.value = dom.targetLangSelect.value;
  dom.targetLangSelect.value = source;
  animate(dom.swapLangBtn.querySelector(".icon"), { rotate: [0, 180] }, spring(300, 22));
  // Les autres modules (traduction du document entier…) écoutent "change".
  dom.sourceLangSelect.dispatchEvent(new Event("change", { bubbles: true }));
});

dom.loadEngineBtn.addEventListener("click", async () => {
  const source = dom.sourceLangSelect.value;
  const target = dom.targetLangSelect.value;
  loading = true;
  syncLangUi();
  setEngineStatus(0, source, target);
  try {
    await loadEngine(source, target, (progress) => setEngineStatus(progress, source, target));
    showStatusBar("Traducteur prêt — il reste disponible hors connexion.", 100);
    setTimeout(hideStatusBar, 2200);
  } catch (err) {
    console.error("Échec du chargement du moteur de traduction :", err);
    showStatusBar(
      navigator.onLine
        ? "Le traducteur n'a pas pu être téléchargé. Vérifie ta connexion, puis réessaie."
        : "Tu es hors connexion : le traducteur ne peut pas être téléchargé pour l'instant.",
      null,
      true
    );
  } finally {
    loading = false;
    syncLangUi();
  }
});

// ─── Popover ───────────────────────────────────────────────────────────

function positionPopover() {
  const rect = dom.langBtn.getBoundingClientRect();
  const width = dom.langPopover.offsetWidth;
  dom.langPopover.style.top = `${rect.bottom + 10}px`;
  dom.langPopover.style.left = `${clamp(rect.left + rect.width / 2 - width / 2, 12, window.innerWidth - width - 12)}px`;
}

export function closeLangPopover() {
  if (dom.langPopover.hidden) return false;
  dom.langPopover.hidden = true;
  dom.langBtn.setAttribute("aria-expanded", "false");
  return true;
}

function openLangPopover() {
  syncLangUi();
  dom.langPopover.hidden = false;
  dom.langBtn.setAttribute("aria-expanded", "true");
  positionPopover();
  animate(dom.langPopover, { opacity: [0, 1], y: [-8, 0], scale: [0.97, 1] }, spring(520, 34));
  dom.sourceLangSelect.focus({ preventScroll: true });
}

dom.langBtn.addEventListener("click", (event) => {
  event.stopPropagation();
  if (!closeLangPopover()) openLangPopover();
});
document.addEventListener("click", (event) => {
  if (!dom.langPopover.hidden && !dom.langPopover.contains(event.target)) closeLangPopover();
});
window.addEventListener("resize", () => {
  if (!dom.langPopover.hidden) positionPopover();
});

// ─── Traducteur prêt dès l'ouverture d'un document ─────────────────────
// Une paire déjà téléchargée sur cet appareil est rechargée en mémoire en
// arrière-plan quand on ouvre un document : la première traduction arrive
// alors sans attente. Jamais de téléchargement non demandé — seulement les
// paires que l'utilisateur a déjà utilisées ici.
const KNOWN_KEY = "lectio:known-pairs";

function knownPairs() {
  try {
    return new Set(JSON.parse(localStorage.getItem(KNOWN_KEY) || "[]"));
  } catch {
    return new Set();
  }
}

function rememberCurrentPair() {
  const source = dom.sourceLangSelect.value;
  const target = dom.targetLangSelect.value;
  if (!isEngineReady(source, target)) return;
  const pairs = knownPairs().add(`${source}:${target}`);
  try {
    localStorage.setItem(KNOWN_KEY, JSON.stringify([...pairs]));
  } catch {
    // non bloquant
  }
}

export function warmEngine() {
  const source = dom.sourceLangSelect.value;
  const target = dom.targetLangSelect.value;
  if (loading || isEngineReady(source, target) || !knownPairs().has(`${source}:${target}`)) return;
  loading = true;
  syncLangUi();
  loadEngine(source, target)
    .catch((err) => console.warn("Préchauffage du traducteur impossible :", err))
    .finally(() => {
      loading = false;
      syncLangUi();
    });
}

populate();
dom.sourceLangSelect.addEventListener("change", onLanguageChange);
dom.targetLangSelect.addEventListener("change", onLanguageChange);
onEngineReady(() => {
  rememberCurrentPair();
  syncLangUi();
});
syncLangUi();
