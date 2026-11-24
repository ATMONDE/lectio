// Traduction du document entier — sur-couche non destructive : chaque
// paragraphe est recouvert par sa traduction, le PDF d'origine n'est jamais
// modifié (désactiver l'option le fait réapparaître aussitôt).
//
// Depuis la refonte :
//  - on traduit par PARAGRAPHE (phrase par phrase), plus ligne par ligne :
//    une ligne est un fragment de phrase, que le modèle traduisait hors
//    contexte ; le texte traduit est ensuite réparti sur les lignes du
//    paragraphe d'origine ;
//  - la sur-couche est faite d'éléments HTML (texte net à tout zoom) et
//    reprend automatiquement la couleur réelle de la page ;
//  - les traductions sont gardées par page, indépendamment du zoom.
import { dom } from "./dom.js";
import { state } from "./state.js";
import { translateLongText, loadEngine, isEngineReady, friendlyTranslationError } from "./translate.js";
import { saveSetting, getSetting } from "./db.js";
import { showStatusBar, hideStatusBar } from "./status-bar.js";

const measureCtx = document.createElement("canvas").getContext("2d");
const SERIF_STACK = '"Newsreader", Georgia, serif';
const SANS_STACK = '"Karla", system-ui, sans-serif';

getSetting("overlayBackgroundColor", state.overlayBackgroundColor).then((value) => {
  state.overlayBackgroundColor = value;
});
getSetting("overlayAutoColor", state.overlayAutoColor).then((value) => {
  state.overlayAutoColor = value;
});

dom.translateDocBtn.addEventListener("click", () => {
  if (state.pdfDoc) setFullDocTranslation(!state.fullDocTranslationEnabled);
});

export function setFullDocTranslation(enabled) {
  state.fullDocTranslationEnabled = enabled;
  dom.translateDocBtn.setAttribute("aria-pressed", String(enabled));
  dom.translateDocBtn.title = enabled
    ? "Revenir au texte d'origine (T)"
    : "Recouvrir chaque paragraphe de sa traduction (T)";

  if (enabled) {
    state.pageState.forEach((pState, num) => {
      if (pState.rendered) queueOverlay(num);
    });
  } else {
    hideAllOverlays();
    hideStatusBar();
  }
}

// Changer de langue pendant que l'option est active : on la désactive
// plutôt que de mélanger deux langues sans prévenir.
[dom.sourceLangSelect, dom.targetLangSelect].forEach((select) => {
  select.addEventListener("change", () => {
    if (!state.fullDocTranslationEnabled) return;
    setFullDocTranslation(false);
    showStatusBar("Langue modifiée : relance « Tout traduire » pour retraduire le document.", 100);
    setTimeout(hideStatusBar, 3500);
  });
});

function overlayLangKey() {
  return `${dom.sourceLangSelect.value}:${dom.targetLangSelect.value}`;
}

// Une seule page à la fois : en défilant vite, plusieurs pages deviennent
// visibles d'un coup — on ne lance pas des dizaines de traductions en
// parallèle.
export function queueOverlay(num) {
  state.overlayChain = state.overlayChain
    .then(() => applyFullPageOverlay(num))
    .catch((err) => console.error("Traduction plein document impossible pour la page", num, err));
  return state.overlayChain;
}

async function applyFullPageOverlay(num) {
  const doc = state.pdfDoc;
  const pState = state.pageState.get(num);
  if (!state.fullDocTranslationEnabled || !pState?.rendered || !pState.paragraphs.length) return;

  const langKey = overlayLangKey();
  const paragraphs = pState.paragraphs;
  const stillWanted = () =>
    state.fullDocTranslationEnabled && doc === state.pdfDoc && overlayLangKey() === langKey && pState.rendered;

  // Déjà traduite dans cette paire de langues (retour sur la page, zoom,
  // changement de couleur) : simple re-dessin, sans repasser par le moteur.
  if (pState.overlayLangKey === langKey && pState.translated?.length === paragraphs.length) {
    drawOverlay(num, false);
    return;
  }

  const [sourceLang, targetLang] = langKey.split(":");

  try {
    if (!isEngineReady(sourceLang, targetLang)) {
      showStatusBar("Premier usage : téléchargement du traducteur…", 0);
      await loadEngine(sourceLang, targetLang, (progress) =>
        showStatusBar(`Téléchargement du traducteur… ${Math.round(progress)} %`, progress)
      );
    }

    const translated = [];
    pState.overlayEl.textContent = "";
    pState.overlayEl.hidden = false;

    for (let i = 0; i < paragraphs.length; i += 1) {
      if (!stillWanted()) return; // désactivé, page libérée ou langue changée : on s'arrête proprement
      showStatusBar(`Traduction de la page ${num}…`, (i / paragraphs.length) * 100);

      const text = await translateLongText(paragraphs[i].text, sourceLang, targetLang);
      translated.push(text);
      // Chaque paragraphe s'écrit dès qu'il est prêt.
      if (stillWanted()) drawParagraph(pState, paragraphs[i], text, true);
    }

    if (!stillWanted()) return;
    pState.translated = translated;
    pState.overlayLangKey = langKey;
    hideStatusBar();
  } catch (err) {
    console.error("Traduction plein document impossible :", err);
    setFullDocTranslation(false);
    showStatusBar(friendlyTranslationError(err), null, true);
  }
}

/** (Re)dessine toute la sur-couche d'une page à partir des traductions en cache. */
export function drawOverlay(num, animated = false) {
  const pState = state.pageState.get(num);
  if (!pState?.overlayEl || !pState.translated) return;
  pState.overlayEl.textContent = "";
  pState.paragraphs.forEach((paragraph, i) => {
    if (pState.translated[i] != null) drawParagraph(pState, paragraph, pState.translated[i], animated);
  });
  pState.overlayEl.hidden = false;
}

// Répartit la traduction sur les lignes du paragraphe d'origine : on
// remplit chaque ligne mot après mot, en réduisant un peu le corps si la
// traduction est plus longue que l'original.
function drawParagraph(pState, paragraph, text, animated) {
  const lines = paragraph.lines;
  if (!lines.length || !pState.overlayEl) return;

  const family = paragraph.serif ? SERIF_STACK : SANS_STACK;
  const words = text.split(/\s+/).filter(Boolean);
  const baseSize = median(lines.map((line) => line.height)) * 0.96;
  const background = state.overlayAutoColor ? samplePageColor(pState, lines[0]) : state.overlayBackgroundColor;
  const color = pickReadableTextColor(background);

  let layout = null;
  let size = baseSize;
  for (; size >= baseSize * 0.62; size -= Math.max(0.25, baseSize * 0.04)) {
    layout = fillLines(words, lines, size, family);
    if (!layout.overflow) break;
  }

  lines.forEach((line, i) => {
    const el = document.createElement("div");
    el.className = "overlay-line";
    // La boîte d'une ligne va de la hauteur de police jusqu'à la ligne de
    // base : on déborde au-dessus (accents) et surtout en dessous
    // (jambages de g, p, y…) pour masquer entièrement le texte d'origine.
    const padTop = Math.max(1, line.height * 0.12);
    const padBottom = Math.max(2, line.height * 0.32);
    const boxHeight = line.height + padTop + padBottom;
    el.style.left = `${line.left - 2}px`;
    el.style.top = `${line.top - padTop}px`;
    el.style.width = `${line.width + 4}px`;
    el.style.height = `${boxHeight}px`;
    el.style.paddingLeft = "2px";
    el.style.background = background;
    el.style.color = color;
    el.style.font = `${size}px/${boxHeight}px ${family}`;
    if (animated) el.style.animationDelay = `${Math.min(i * 35, 400)}ms`;
    else el.style.animation = "none";

    const lineText = layout.lines[i] || "";
    if (lineText) {
      const inner = document.createElement("span");
      inner.textContent = lineText;
      // Dernier recours (titre d'une seule ligne, traduction très longue) :
      // on resserre horizontalement plutôt que de déborder sur la page.
      measureCtx.font = `${size}px ${family}`;
      const width = measureCtx.measureText(lineText).width;
      if (width > line.width) inner.style.transform = `scaleX(${line.width / width})`;
      el.appendChild(inner);
    }
    pState.overlayEl.appendChild(el);
  });
}

function fillLines(words, lines, size, family) {
  measureCtx.font = `${size}px ${family}`;
  const space = measureCtx.measureText(" ").width;
  const out = lines.map(() => "");
  let lineIndex = 0;
  let used = 0;

  for (const word of words) {
    const width = measureCtx.measureText(word).width;
    if (used > 0 && used + space + width > lines[lineIndex].width && lineIndex < lines.length - 1) {
      lineIndex += 1;
      used = 0;
    }
    out[lineIndex] += (used > 0 ? " " : "") + word;
    used += (used > 0 ? space : 0) + width;
  }
  const last = lines.length - 1;
  measureCtx.font = `${size}px ${family}`;
  return { lines: out, overflow: measureCtx.measureText(out[last]).width > lines[last].width * 1.02 };
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] || 10;
}

// Couleur réelle de la page juste à gauche du paragraphe : la sur-couche se
// fond dans le document, qu'il soit blanc, crème ou sombre.
function samplePageColor(pState, line) {
  try {
    const k = pState.outputScale;
    const x = Math.max(0, Math.round((line.left - 4) * k));
    const y = Math.max(0, Math.round((line.top + line.height / 2) * k));
    const [r, g, b, a] = pState.canvas.getContext("2d").getImageData(x, y, 1, 1).data;
    if (a < 250) return "#ffffff";
    return `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
  } catch {
    return "#ffffff";
  }
}

// Texte noir ou blanc selon la luminance perçue du fond.
function pickReadableTextColor(hexColor) {
  const hex = hexColor.replace("#", "");
  if (hex.length !== 6) return "#1a1a1a";
  const r = parseInt(hex.slice(0, 2), 16) / 255;
  const g = parseInt(hex.slice(2, 4), 16) / 255;
  const b = parseInt(hex.slice(4, 6), 16) / 255;
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return luminance > 0.55 ? "#1a1a1a" : "#ffffff";
}

function hideAllOverlays() {
  state.pageState.forEach((pState) => {
    if (pState.overlayEl) pState.overlayEl.hidden = true;
  });
}

function redrawAll() {
  if (!state.fullDocTranslationEnabled) return;
  state.pageState.forEach((pState, num) => {
    if (pState.rendered && pState.translated) drawOverlay(num, false);
  });
}

export function updateOverlayBackgroundColor(newColor) {
  state.overlayBackgroundColor = newColor;
  saveSetting("overlayBackgroundColor", newColor).catch((err) =>
    console.error("Sauvegarde de la couleur de traduction impossible :", err)
  );
  redrawAll();
}

export function setOverlayAutoColor(auto) {
  state.overlayAutoColor = auto;
  saveSetting("overlayAutoColor", auto).catch((err) =>
    console.error("Sauvegarde du réglage de couleur impossible :", err)
  );
  redrawAll();
}
