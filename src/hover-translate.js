// La glose : la traduction d'un mot, d'une phrase, d'un paragraphe ou
// d'une sélection libre, posée près du passage (ou en feuille basse sur
// téléphone). Survol, tap, clavier.
import { trackStep } from "./device.js";
import { dom } from "./dom.js";
import { state, HOVER_DEBOUNCE_MS, TRANSLATE_TIMEOUT_MS } from "./state.js";
import { translateProtected } from "./protect.js";
import { keepReason, isProtectedWord } from "./keep.js";
import { lookupTerm } from "./glossary.js";
import { openGlossaryDialog } from "./glossary-ui.js";
import { loadEngine, isSuperseded, friendlyTranslationError } from "./translate.js";
import { addHighlight } from "./db.js";
import { setEngineStatus, showStatusBar, hideStatusBar } from "./status-bar.js";
import { pausableTimeout, clamp, announce } from "./utils.js";
import { animate, spring, scrollMode } from "./fx.js";
import { toast } from "./toast.js";
import { initSegmented } from "./segmented.js";
import { linkOf, labelOf, follow } from "./links.js";
import { getTextForMode, getSpansForMode, getWordContext } from "./text-layer.js";
import { translateWordInContext } from "./word-in-context.js";

const MODE_LABELS = { word: "mot", sentence: "phrase", paragraph: "paragraphe", selection: "sélection" };
const SPEECH_LANG = { en: "en-US", fr: "fr-FR", es: "es-ES", de: "de-DE", it: "it-IT", nl: "nl-NL", ru: "ru-RU" };
const narrowScreen = window.matchMedia("(max-width: 720px)");

let requestId = 0; // seule la demande la plus récente a le droit d'écrire dans la glose
let anchor = null; // élément près duquel la glose est posée
let litSpans = []; // mots actuellement surlignés
let pinnedSpans = []; // mots du passage dont la glose est affichée

// ─── Mode de traduction ────────────────────────────────────────────────

const modeControl = initSegmented(dom.modeGroup.querySelector(".segmented"), setMode);

export function setMode(mode) {
  if (!(mode in MODE_LABELS)) return;
  state.currentMode = mode;
  modeControl.set(mode);
  hideBubble();
  hideSelectionButton();
  window.getSelection()?.removeAllRanges();
  document.querySelectorAll(".text-layer").forEach((el) => {
    el.classList.toggle("selection-mode", mode === "selection");
  });
  try {
    localStorage.setItem("lectio:mode", mode);
  } catch {
    // préférence non mémorisée, sans conséquence
  }
}

try {
  const saved = localStorage.getItem("lectio:mode");
  if (saved && saved in MODE_LABELS) {
    state.currentMode = saved;
    modeControl.set(saved);
  }
} catch {
  // stockage indisponible
}

// ─── Surlignage du passage visé ────────────────────────────────────────

function light(spans) {
  if (spans === litSpans) return;
  litSpans.forEach((span) => {
    if (!pinnedSpans.includes(span)) span.classList.remove("is-lit");
  });
  litSpans = spans;
  spans.forEach((span) => span.classList.add("is-lit"));
}

function pin(spans) {
  pinnedSpans.forEach((span) => span.classList.remove("is-lit"));
  pinnedSpans = spans;
  spans.forEach((span) => span.classList.add("is-lit"));
}

// ─── Évènements venus de la couche de texte ────────────────────────────

export function onWordEnter(span) {
  if (state.currentMode === "selection") return;
  // Le passage s'allume tout de suite ; la traduction attend que le
  // curseur se pose vraiment (pas de rafale en traversant la page).
  light(getSpansForMode(span));
  clearTimeout(state.hoverTimer);
  state.hoverTimer = setTimeout(() => translateSpan(span), HOVER_DEBOUNCE_MS);
}

export function onWordLeave() {
  clearTimeout(state.hoverTimer);
  light([]);
}

export function onWordActivate(span) {
  clearTimeout(state.hoverTimer);
  translateSpan(span);
}

function translateSpan(span) {
  if (!span.isConnected) return;
  const spans = getSpansForMode(span);
  // Même passage déjà affiché : inutile de tout relancer.
  if (!dom.bubble.hidden && !dom.bubble.classList.contains("bubble-error") && spans.length === pinnedSpans.length && spans[0] === pinnedSpans[0]) return;
  pin(spans);
  // Un mot se traduit dans le sens de sa phrase, pas isolément.
  const context = state.currentMode === "word" ? getWordContext(span) : null;
  triggerTranslation(getTextForMode(span), span, state.currentMode, context, keptMessage(span, context));
}

export const KEPT_WORD = "Formule, code ou adresse : gardé tel quel, Lectio ne le traduit pas.";
const KEPT_MESSAGES = {
  formule: "Formule mathématique : elle se lit telle quelle, Lectio ne la traduit pas.",
  code: "Code informatique : il reste tel quel, Lectio ne le traduit pas.",
  chiffres: "Chiffres et données : rien à traduire.",
  symboles: "Rien à traduire ici (nombres ou symboles).",
};

// Formule, code, adresse… touchés : on le dit, au lieu d'en livrer une
// « traduction » qui les abîmerait.
function keptMessage(span, context) {
  if (state.currentMode === "word") {
    const word = span.textContent || span.dataset.word;
    return isProtectedWord(word, context?.sentence) ? KEPT_WORD : null;
  }
  const paragraph = span.parentElement?._model?.[Number(span.dataset.p)];
  const reason = paragraph && keepReason(paragraph);
  if (!reason || reason === "image" || reason === "référence") return null; // demandé exprès : on le traduit
  if (state.currentMode === "paragraph") return KEPT_MESSAGES[reason];
  // Une phrase d'un tel paragraphe : seulement si elle-même n'a rien à traduire.
  const text = getTextForMode(span);
  return keepReason({ text }) ? KEPT_MESSAGES[keepReason({ text })] : null;
}

// ─── Sélection libre ───────────────────────────────────────────────────

// "selectionchange" est le seul évènement fiable à la fois à la souris, au
// tactile (poignées de sélection) et au clavier.
document.addEventListener("selectionchange", () => {
  if (state.currentMode !== "selection") return;
  clearTimeout(state.selectionCheckTimer);
  state.selectionCheckTimer = setTimeout(() => {
    const selection = window.getSelection();
    const anchorNode = selection.anchorNode;
    const anchorEl = anchorNode && (anchorNode.nodeType === 1 ? anchorNode : anchorNode.parentElement);
    if (selection.isCollapsed || !selection.rangeCount || !anchorEl?.closest(".text-layer")) {
      hideSelectionButton();
      return;
    }
    const range = selection.getRangeAt(0);
    const text = textOfRange(range);
    if (!text) {
      hideSelectionButton();
      return;
    }
    showSelectionButton(range, text);
  }, 180);
});

// Texte d'une sélection dans la couche de mots. Chaque mot est un élément
// positionné à part, sans espace entre eux dans le DOM : selection.toString()
// renverrait les mots collés (« Studiesservefor… »). On reconstruit donc le
// texte mot par mot, en respectant une sélection qui commence ou finit au
// milieu d'un mot.
function textOfRange(range) {
  const root = range.commonAncestorContainer.nodeType === 1 ? range.commonAncestorContainer : range.commonAncestorContainer.parentElement;
  const scope = root.closest(".text-block") ? root.closest(".text-layer") : root;
  const words = [];
  scope.querySelectorAll(".text-block").forEach((span) => {
    if (!range.intersectsNode(span)) return;
    let word = span.textContent;
    const end = span.contains(range.endContainer) && range.endContainer.nodeType === 3 ? range.endOffset : word.length;
    const start = span.contains(range.startContainer) && range.startContainer.nodeType === 3 ? range.startOffset : 0;
    word = word.slice(start, end);
    if (word.trim()) words.push(word);
  });
  return words.join(" ").trim();
}

function showSelectionButton(range, text) {
  const rect = range.getBoundingClientRect();
  const wasHidden = dom.selectionButton.hidden;
  dom.selectionButton.hidden = false;
  const width = dom.selectionButton.offsetWidth;
  const left = clamp(rect.left + rect.width / 2 - width / 2, 8, window.innerWidth - width - 8);
  // Sous la sélection, sauf s'il n'y a plus la place (bas d'écran).
  const below = rect.bottom + 10;
  const top = below + 44 > window.innerHeight ? Math.max(8, rect.top - 46) : below;
  dom.selectionButton.style.left = `${left}px`;
  dom.selectionButton.style.top = `${top}px`;
  if (wasHidden) animate(dom.selectionButton, { opacity: [0, 1], scale: [0.85, 1] }, spring(560, 30));

  dom.selectionButton.onclick = (event) => {
    event.stopPropagation();
    // La glose s'ancre sur la sélection elle-même, pas sur le bouton.
    const startEl = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
    const virtualAnchor = {
      isConnected: true,
      getBoundingClientRect: () => range.getBoundingClientRect(),
      // Pour retrouver la page de la sélection (carnet, « y retourner »).
      closest: (selector) => startEl?.closest(selector) ?? null,
    };
    hideSelectionButton();
    triggerTranslation(text, virtualAnchor, "selection");
  };
}

export function hideSelectionButton() {
  dom.selectionButton.hidden = true;
}

// ─── La glose ──────────────────────────────────────────────────────────

document.addEventListener("click", (event) => {
  if (dom.bubble.hidden) return;
  const target = event.target;
  if (dom.bubble.contains(target) || target.classList?.contains("text-block") || target.closest?.("dialog:not(#liseuse), .lis-original") || dom.selectionButton.contains(target)) {
    return;
  }
  hideBubble();
});

// La glose suit son passage quand on défile, et s'efface s'il sort de l'écran.
let followFrame = 0;
function followAnchor() {
  if (dom.bubble.hidden || followFrame) return;
  followFrame = requestAnimationFrame(() => {
    followFrame = 0;
    if (dom.bubble.hidden || !anchor) return;
    const rect = anchor.getBoundingClientRect();
    if (!anchor.isConnected || rect.bottom < 0 || rect.top > window.innerHeight) hideBubble();
    else positionBubble();
  });
}
window.addEventListener("scroll", followAnchor, { passive: true, capture: true });
window.addEventListener("resize", followAnchor);

// Au clavier : Tab mène du mot traduit aux actions de sa bulle, Maj+Tab en
// revient (la bulle est loin du mot dans l'ordre de la page).
document.addEventListener("keydown", (event) => {
  if (event.key !== "Tab" || dom.bubble.hidden || dom.bubbleActions.hidden) return;
  const buttons = [...dom.bubbleActions.querySelectorAll("button")].filter((b) => !b.hidden && !b.disabled);
  if (!event.shiftKey && document.activeElement === anchor) {
    event.preventDefault();
    buttons[0]?.focus();
  } else if (event.shiftKey && document.activeElement === buttons[0] && anchor?.focus) {
    event.preventDefault();
    anchor.focus({ preventScroll: true });
  }
});

function positionBubble() {
  if (!anchor || narrowScreen.matches) {
    dom.bubble.style.left = "";
    dom.bubble.style.top = "";
    revealAnchorAboveSheet();
    return;
  }
  const rect = anchor.getBoundingClientRect();
  const margin = 10;
  const bubbleWidth = dom.bubble.offsetWidth;
  const bubbleHeight = dom.bubble.offsetHeight;
  const anchorX = clamp(rect.left + Math.min(rect.width / 2, 60), margin, window.innerWidth - margin);

  const left = clamp(anchorX - 28, margin, Math.max(margin, window.innerWidth - bubbleWidth - margin));
  const topbar = dom.topbar.getBoundingClientRect().bottom;
  const spaceBelow = window.innerHeight - rect.bottom - 90; // la réglette occupe le bas de l'écran
  const spaceAbove = rect.top - topbar;
  // `preferAbove` : ce qui suit le mot est justement sa traduction.
  const above = anchor.preferAbove && spaceAbove >= bubbleHeight + 14;
  const below = !above && (spaceBelow >= bubbleHeight + 14 || spaceBelow >= spaceAbove);
  // Écran trop bas (téléphone couché) : ni dessus ni dessous sans cacher le
  // mot — la bulle se met à côté, du côté le plus large.
  if (Math.max(spaceBelow, spaceAbove) < bubbleHeight + 14) {
    const roomRight = window.innerWidth - rect.right;
    const beside = roomRight >= rect.left ? rect.right + 14 : rect.left - bubbleWidth - 14;
    if (beside >= margin && beside + bubbleWidth <= window.innerWidth - margin) {
      dom.bubble.dataset.side = "beside";
      dom.bubble.style.left = `${beside}px`;
      dom.bubble.style.top = `${clamp(rect.top - bubbleHeight / 2, topbar + 4, Math.max(topbar + 4, window.innerHeight - bubbleHeight - 8))}px`;
      return;
    }
  }
  const top = below ? rect.bottom + 12 : rect.top - bubbleHeight - 12;

  dom.bubble.dataset.side = below ? "below" : "above";
  dom.bubble.style.left = `${left}px`;
  dom.bubble.style.top = `${Math.max(topbar + 4, top)}px`;
  dom.bubble.style.setProperty("--caret-x", `${clamp(anchorX - left, 16, bubbleWidth - 16)}px`);
}

// Sur téléphone, la bulle est une feuille en bas d'écran : si le passage
// touché se retrouve dessous, on fait remonter la page pour qu'il reste
// visible juste au-dessus.
function revealAnchorAboveSheet() {
  if (!anchor || dom.bubble.hidden) return;
  requestAnimationFrame(() => {
    if (!anchor || dom.bubble.hidden) return;
    const sheetTop = dom.bubble.getBoundingClientRect().top;
    const rect = anchor.getBoundingClientRect();
    const hidden = rect.bottom - (sheetTop - 14);
    // Dans la liseuse, c'est son propre cadre qui défile.
    const frame = dom.bubble.closest("dialog")?.querySelector(".lis-body") || window;
    if (hidden > 0) frame.scrollBy({ top: hidden + 10, behavior: scrollMode() });
  });
}

function showBubble() {
  const wasHidden = dom.bubble.hidden;
  dom.bubble.hidden = false;
  positionBubble();
  if (!wasHidden) return;
  if (narrowScreen.matches) {
    animate(dom.bubble, { opacity: [0, 1], y: [24, 0] }, spring(420, 34));
  } else {
    const from = dom.bubble.dataset.side === "above" ? 8 : -8;
    animate(dom.bubble, { opacity: [0, 1], y: [from, 0], scale: [0.96, 1] }, spring(560, 32));
  }
}

// Sous la traduction d'un mot : la phrase traduite, avec le mot repéré
// dedans (ou la phrase seule s'il n'a pas d'équivalent direct).
function showContext(sentenceTranslation, range, lang) {
  dom.bubbleContext.textContent = "";
  dom.bubbleContext.lang = lang;
  if (range) {
    const mark = document.createElement("mark");
    mark.textContent = sentenceTranslation.slice(range.start, range.end);
    dom.bubbleContext.append(sentenceTranslation.slice(0, range.start), mark, sentenceTranslation.slice(range.end));
  } else {
    dom.bubbleContext.textContent = sentenceTranslation;
  }
  dom.bubbleContext.hidden = false;
  positionBubble();
}

function setBubbleLoading(message) {
  dom.bubble.classList.add("is-loading");
  dom.bubble.classList.remove("bubble-error");
  dom.bubbleText.textContent = message;
  dom.bubbleActions.hidden = true;
}

export async function triggerTranslation(text, anchorEl, mode = state.currentMode, context = null, kept = null) {
  if (!text || !text.trim()) return;
  const link = linkOf(anchorEl);
  glossLink.hidden = !link;
  glossLink.onclick = link && (() => {
    hideBubble();
    follow(link);
  });
  if (link) glossLink.querySelector("span").textContent = labelOf(link);
  const id = (requestId += 1);
  const isCurrent = () => id === requestId;
  const sourceLang = dom.sourceLangSelect.value;
  const targetLang = dom.targetLangSelect.value;

  anchor = anchorEl;
  state.lastTranslation = null;
  window.speechSynthesis?.cancel();

  const metaBase = `${sourceLang} → ${targetLang}`;
  dom.bubbleMeta.textContent = metaBase;
  dom.bubbleContext.hidden = true;
  dom.bubbleSource.textContent = text;
  dom.bubbleSource.lang = sourceLang;
  dom.bubbleText.lang = targetLang;
  setBubbleLoading("Traduction");
  showBubble();

  if (kept) {
    dom.bubble.classList.remove("is-loading");
    dom.bubbleText.textContent = kept;
    announce(kept);
    positionBubble();
    return;
  }

  // Terme de ton glossaire : sa traduction fixée, tout de suite.
  const fixed = lookupTerm(text, sourceLang, targetLang);
  if (fixed) {
    dom.bubble.classList.remove("is-loading");
    dom.bubbleMeta.textContent = `${metaBase} · ton glossaire`;
    dom.bubbleText.textContent = fixed;
    announce(fixed);
    state.lastTranslation = { sourceText: text, translatedText: fixed, sourceLang, targetLang, page: pageOf(anchorEl) };
    dom.bubbleHighlightBtn.hidden = !state.currentDocumentId;
    setKeepButton(false);
    dom.bubbleSpeakBtn.hidden = !("speechSynthesis" in window);
    glossFixBtn.hidden = false;
    dom.bubbleActions.hidden = false;
    positionBubble();
    return;
  }

  try {
    const timeoutMessage = `La traduction met plus de ${TRANSLATE_TIMEOUT_MS / 1000} s. Essaie un passage plus court.`;
    const limit = pausableTimeout(TRANSLATE_TIMEOUT_MS, timeoutMessage);
    // Appelé seulement si le passage n'est pas déjà dans la mémoire de
    // l'appareil : le traducteur se charge alors, avec sa progression.
    const onEngineNeeded = async () => {
      limit.pause();
      if (isCurrent()) setBubbleLoading("Préparation du traducteur");
      await loadEngine(sourceLang, targetLang, (progress) => {
        setEngineStatus(progress, sourceLang, targetLang);
        if (isCurrent()) {
          dom.bubbleText.textContent = `Préparation du traducteur… ${Math.round(progress)} %`;
          positionBubble();
        }
      });
      const shown = showStatusBar("Traducteur prêt", 100);
      setTimeout(() => hideStatusBar(shown), 2200);
      if (isCurrent()) setBubbleLoading("Traduction");
      limit.resume();
    };
    let translated;
    if (context?.sentence) {
      const result = await limit.race(
        trackStep("traduction d'un mot", translateWordInContext({
          ...context,
          sourceLang,
          targetLang,
          channel: "gloss",
          order: id,
          onEngineNeeded,
          // La phrase traduite s'affiche dès qu'elle est prête, pendant que
          // le mot est repéré dedans.
          onSentence: (sentenceTranslation) => {
            if (isCurrent()) showContext(sentenceTranslation, null, targetLang);
          },
        }))
      );
      if (!isCurrent()) return;
      translated = result.translation;
      context.onResult?.(result);
      if (result.sentenceTranslation) {
        showContext(result.sentenceTranslation, result.range, targetLang);
        dom.bubbleMeta.textContent = `${metaBase}${result.inContext ? "" : " · sens courant"}`;
      }
    } else {
      translated = await limit.race(
        trackStep("traduction d'un passage", translateProtected(text, sourceLang, targetLang, { channel: "gloss", order: id, onEngineNeeded }))
      );
    }
    if (!isCurrent()) return;

    dom.bubble.classList.remove("is-loading");
    dom.bubbleText.textContent = translated || "(traduction vide)";
    announce(translated || "Pas de traduction.");

    if (translated) {
      state.lastTranslation = { sourceText: text, translatedText: translated, sourceLang, targetLang, page: pageOf(anchorEl) };
      dom.bubbleHighlightBtn.hidden = !state.currentDocumentId;
      setKeepButton(false);
      dom.bubbleSpeakBtn.hidden = !("speechSynthesis" in window);
      // Fixer la traduction d'un terme (pas d'un long passage).
      glossFixBtn.hidden = text.trim().length > 60;
      dom.bubbleActions.hidden = false;
    }
    positionBubble();
    animate(dom.bubbleText, { opacity: [0, 1], y: [4, 0] }, { duration: 0.22 });
  } catch (err) {
    if (isSuperseded(err) || !isCurrent()) return;
    console.error("Traduction indisponible :", err);
    dom.bubble.classList.remove("is-loading");
    dom.bubble.classList.add("bubble-error");
    dom.bubbleText.textContent = friendlyTranslationError(err);
    announce(dom.bubbleText.textContent);
    positionBubble();
  }
}

// Page du passage traduit (en défilement continu, ce n'est pas forcément
// la page « courante » affichée dans la réglette).
function pageOf(el) {
  const wrapper = el?.closest?.(".page-wrapper");
  return wrapper ? Number(wrapper.dataset.pageNum) : state.currentPage;
}

export function hideBubble() {
  requestId += 1; // toute traduction encore en cours n'écrira plus rien
  clearTimeout(state.hoverTimer);
  if (!dom.bubble.hidden) window.speechSynthesis?.cancel();
  // Au clavier, on revient sur le mot traduit.
  if (dom.bubble.contains(document.activeElement) && anchor?.isConnected) anchor.focus?.({ preventScroll: true });
  dom.bubble.hidden = true;
  anchor = null;
  pin([]);
}

// ─── Actions de la glose ───────────────────────────────────────────────

function setKeepButton(kept) {
  dom.bubbleHighlightBtn.disabled = kept;
  dom.bubbleHighlightBtn.classList.toggle("is-done", kept);
  dom.bubbleHighlightBtn.querySelector("use").setAttribute("href", kept ? "#i-bookmark-fill" : "#i-bookmark");
  dom.bubbleHighlightBtn.querySelector("span").textContent = kept ? "Gardé" : "Garder";
}

const glossLink = document.getElementById("gloss-link");
const glossFixBtn = document.getElementById("gloss-fix-btn");
glossFixBtn.addEventListener("click", () => {
  const last = state.lastTranslation;
  if (!last) return;
  openGlossaryDialog({ src: last.sourceText, tgt: last.translatedText });
});

dom.bubbleHighlightBtn.addEventListener("click", async () => {
  if (!state.lastTranslation || !state.currentDocumentId) return;
  setKeepButton(true);
  animate(dom.bubbleHighlightBtn.querySelector(".icon"), { scale: [1, 1.5, 1], rotate: [0, -12, 0] }, { duration: 0.4 });
  try {
    await addHighlight({
      id: crypto.randomUUID(),
      documentId: state.currentDocumentId,
      ...state.lastTranslation,
      note: "",
      createdAt: Date.now(),
    });
    document.dispatchEvent(new CustomEvent("lectio:highlights-changed"));
  } catch (err) {
    console.error("Impossible d'enregistrer dans le carnet :", err);
    setKeepButton(false);
    toast("Ce passage n'a pas pu être ajouté au carnet.", { isError: true });
  }
});

dom.bubbleCopyBtn.addEventListener("click", async () => {
  if (!state.lastTranslation) return;
  try {
    await navigator.clipboard.writeText(state.lastTranslation.translatedText);
    toast("Traduction copiée");
  } catch {
    toast("Copie impossible dans ce navigateur.", { isError: true });
  }
});

dom.bubbleSpeakBtn.addEventListener("click", () => {
  if (!state.lastTranslation || !("speechSynthesis" in window)) return;
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(state.lastTranslation.sourceText);
  utterance.lang = SPEECH_LANG[state.lastTranslation.sourceLang] || state.lastTranslation.sourceLang;
  utterance.rate = 0.95;
  window.speechSynthesis.speak(utterance);
});

// ─── Taille de la bulle ────────────────────────────────────────────────
// Trois tailles, mémorisées : normale, grande, très grande. Réglable depuis
// la bulle elle-même (bouton « Aa ») et depuis les Réglages.
export const GLOSS_SIZES = [
  { value: "1", label: "Normale" },
  { value: "1.25", label: "Grande" },
  { value: "1.55", label: "Très grande" },
];

export function getGlossSize() {
  try {
    const saved = localStorage.getItem("lectio:gloss-size");
    if (GLOSS_SIZES.some((size) => size.value === saved)) return saved;
  } catch {
    // stockage indisponible
  }
  return "1";
}

export function setGlossSize(value) {
  document.documentElement.style.setProperty("--gloss-scale", value);
  try {
    localStorage.setItem("lectio:gloss-size", value);
  } catch {
    // non bloquant
  }
  if (!dom.bubble.hidden) positionBubble();
}

setGlossSize(getGlossSize());

dom.bubbleSizeBtn.addEventListener("click", () => {
  const index = GLOSS_SIZES.findIndex((size) => size.value === getGlossSize());
  const next = GLOSS_SIZES[(index + 1) % GLOSS_SIZES.length];
  setGlossSize(next.value);
  toast(`Taille de la bulle : ${next.label.toLowerCase()}`, { duration: 1400 });
});

// ─── Téléphone : la feuille se ferme en la tirant vers le bas ──────────
let dragStartY = null;
dom.bubble.addEventListener(
  "touchstart",
  (event) => {
    dragStartY = narrowScreen.matches && dom.bubble.scrollTop <= 0 && event.touches.length === 1 ? event.touches[0].clientY : null;
  },
  { passive: true }
);
dom.bubble.addEventListener(
  "touchmove",
  (event) => {
    if (dragStartY === null) return;
    const dy = event.touches[0].clientY - dragStartY;
    if (dy > 0) dom.bubble.style.transform = `translateY(${dy}px)`;
  },
  { passive: true }
);
dom.bubble.addEventListener("touchend", (event) => {
  if (dragStartY === null) return;
  const dy = event.changedTouches[0].clientY - dragStartY;
  dragStartY = null;
  dom.bubble.style.transform = "";
  if (dy > 70) hideBubble();
});
