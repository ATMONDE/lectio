// Paire de langues : la pastille de la barre du haut, son popover (choix
// des deux langues, inversion) et l'état du traducteur correspondant.
import { dom } from "./dom.js";
import { LANGUAGES, isEngineReady, loadEngine, onEngineReady } from "./translate.js";
import { setEngineStatus, showStatusBar, hideStatusBar } from "./status-bar.js";
import { animate, spring } from "./fx.js";
import { clamp } from "./utils.js";
import { hideBubble } from "./hover-translate.js";
import { detectLanguage } from "./lang-detect.js";
import { state } from "./state.js";
import { saveDocument } from "./db.js";
import { toast } from "./toast.js";
import { budget } from "./device.js";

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
    dom.engineState.innerHTML = "<strong>Traducteur prêt</strong>";
  } else if (loading) {
    dom.engineState.textContent = "Téléchargement en cours…";
  } else {
    dom.engineState.textContent =
      "Le traducteur se télécharge au premier usage (environ 25 Mo par langue, une seule fois), puis fonctionne hors connexion.";
  }
}

function setPair(source, target) {
  dom.sourceLangSelect.value = source;
  dom.targetLangSelect.value = target;
  // Les autres modules (traduction complète, glose…) écoutent "change".
  dom.sourceLangSelect.dispatchEvent(new Event("change", { bubbles: true }));
}

/**
 * Choisit la langue source d'après le document lui-même : celle déjà
 * mémorisée pour ce document, sinon celle détectée dans ses premières
 * pages. Appelée à l'ouverture, avant le premier rendu.
 */
export async function adoptDocumentLanguage(pdfDoc, meta) {
  let lang = meta?.lang;
  let detected = false;
  if (!lang) {
    try {
      let text = "";
      for (let num = 1; num <= Math.min(3, pdfDoc.numPages) && text.length < 3000; num += 1) {
        const content = await (await pdfDoc.getPage(num)).getTextContent();
        text += ` ${content.items.map((item) => item.str).join(" ")}`;
      }
      lang = detectLanguage(text)?.lang;
      detected = Boolean(lang);
    } catch (err) {
      console.warn("Détection de la langue impossible :", err);
    }
    if (!lang || !(lang in LANGUAGES)) return; // page scannée ou texte trop court : on ne touche à rien
    if (meta) meta.lang = lang;
  }

  const previous = { source: dom.sourceLangSelect.value, target: dom.targetLangSelect.value };
  if (lang === previous.source) return;
  // La langue de lecture reste la même, sauf si c'est justement celle du
  // document : on prend alors l'ancienne langue source.
  let target = previous.target;
  if (target === lang) target = previous.source !== lang ? previous.source : lang === "fr" ? "en" : "fr";
  setPair(lang, target);

  if (detected) {
    toast(`Document en ${LANGUAGES[lang].label.toLowerCase()}, traduit en ${LANGUAGES[target].label.toLowerCase()}`, {
      action: "Annuler",
      duration: 5000,
      onAction: () => setPair(previous.source, previous.target),
    });
  }
}

function onLanguageChange() {
  savePrefs();
  // Le choix de l'utilisateur pour ce document est retenu (il prime sur la
  // détection automatique à la prochaine ouverture).
  if (state.currentDocMeta && state.currentDocMeta.lang !== dom.sourceLangSelect.value) {
    state.currentDocMeta.lang = dom.sourceLangSelect.value;
    // La fiche n'est écrite que si le document est bien rangé (sinon elle
    // apparaîtrait dans l'étagère sans son fichier).
    if (state.currentDocMeta.inLibrary) saveDocument(state.currentDocMeta).catch(() => {});
  }
  hideBubble();
  syncLangUi();
  if (document.body.dataset.view === "reader" && budget.warmEngineOnOpen) warmEngine();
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
    const shown = showStatusBar("Traducteur prêt", 100);
    setTimeout(() => hideStatusBar(shown), 2200);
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
  if (dom.langPopover.contains(document.activeElement)) dom.langBtn.focus({ preventScroll: true });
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

/** Traducteur déjà téléchargé pour cette paire. */
export const isPairKnown = (from, to) => knownPairs().has(`${from}:${to}`);

function rememberCurrentPair() {
  const source = dom.sourceLangSelect.value;
  const target = dom.targetLangSelect.value;
  if (!isEngineReady(source, target)) return;
  rememberPair(source, target);
}

/** Note que le traducteur de cette paire est déjà sur l'appareil. */
export function rememberPair(source, target) {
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
