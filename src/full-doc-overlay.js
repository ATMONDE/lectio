// Traduction du document entier — sur-couche non destructive : chaque
// paragraphe est recouvert par sa traduction, le PDF d'origine n'est jamais
// modifié (désactiver l'option le fait réapparaître aussitôt).
//
// Principes :
//  - on traduit par PARAGRAPHE, phrase par phrase (une ligne seule est un
//    fragment de phrase, traduit hors contexte) ;
//  - la traduction est recomposée dans la forme de l'original : même
//    famille de police, graisse, italique, couleur d'encre, justification,
//    ligne de base ; si elle est plus longue, elle utilise d'abord la fin de
//    la dernière ligne puis l'espace libre sous le paragraphe, avant de
//    réduire le corps ;
//  - le cache qui masque l'ancien texte reprend la couleur réelle du papier
//    à cet endroit, et s'estompe sur les bords quand le fond n'est pas uni
//    (pages scannées, photos) ;
//  - les traductions sont gardées par page, indépendamment du zoom, et les
//    pages suivantes sont préparées en avance.
import { dom } from "./dom.js";
import { state } from "./state.js";
import { translateLongText, loadEngine, isEngineReady, friendlyTranslationError } from "./translate.js";
import { saveSetting, getSetting } from "./db.js";
import { showStatusBar, hideStatusBar } from "./status-bar.js";
import { buildPageModel } from "./text-layer.js";

const measureCtx = document.createElement("canvas").getContext("2d");
const FONT_STACKS = {
  serif: '"Newsreader", Georgia, "Times New Roman", serif',
  sans: '"Karla", system-ui, "Helvetica Neue", Arial, sans-serif',
  mono: '"DM Mono", ui-monospace, Menlo, monospace',
};
const PREFETCH_AHEAD = 2; // pages préparées en avance
let activeJobs = 0; // pages en cours ou en attente de traduction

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
    // La page qu'on regarde d'abord, les autres ensuite.
    const pages = [...state.pageState.entries()].filter(([, pState]) => pState.rendered).map(([num]) => num);
    pages.sort((a, b) => Math.abs(a - state.currentPage) - Math.abs(b - state.currentPage));
    pages.forEach((num) => queueOverlay(num));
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
  activeJobs += 1;
  state.overlayChain = state.overlayChain
    .then(() => applyFullPageOverlay(num))
    .catch((err) => console.error("Traduction plein document impossible pour la page", num, err))
    .finally(() => {
      activeJobs -= 1;
      if (activeJobs === 0) prefetchAhead(num);
    });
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

  await ensureFonts(paragraphs);
  if (!stillWanted()) return;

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
      if (!stillWanted()) return;
    }

    const page = pageGeometry(pState);
    pState.overlayEl.textContent = "";
    pState.overlayEl.hidden = false;
    // Un léger balayage signale tout de suite ce qui est en cours de
    // traduction, paragraphe par paragraphe.
    paragraphs.forEach((paragraph, i) => drawPending(pState, paragraph, i));

    const translated = [];
    let statusTimer = setTimeout(() => showStatusBar(`Traduction de la page ${num}…`, 0), 600);
    for (let i = 0; i < paragraphs.length; i += 1) {
      if (!stillWanted()) {
        clearTimeout(statusTimer);
        return; // désactivé, page libérée ou langue changée : on s'arrête proprement
      }
      const text = await translateLongText(paragraphs[i].text, sourceLang, targetLang);
      translated.push(text);
      if (!dom.engineStatus.hidden) showStatusBar(`Traduction de la page ${num}…`, ((i + 1) / paragraphs.length) * 100);
      // Chaque paragraphe s'écrit dès qu'il est prêt.
      if (stillWanted()) drawParagraph(pState, page, i, text, true);
    }
    clearTimeout(statusTimer);
    statusTimer = null;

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

// ─── Préparation des pages suivantes ───────────────────────────────────
// Pendant que tu lis la page affichée, les suivantes sont traduites en
// arrière-plan : leur texte traduit attend en mémoire, et tourner la page
// l'affiche aussitôt. S'interrompt dès qu'une page visible a besoin du
// traducteur.
const prefetched = new Set();

async function prefetchAhead(fromPage) {
  const doc = state.pdfDoc;
  const langKey = overlayLangKey();
  const [sourceLang, targetLang] = langKey.split(":");
  const wanted = () =>
    state.fullDocTranslationEnabled && doc === state.pdfDoc && activeJobs === 0 && overlayLangKey() === langKey;

  for (let num = fromPage + 1; num <= Math.min(doc?.numPages || 0, fromPage + PREFETCH_AHEAD); num += 1) {
    const key = `${state.currentDocumentId}:${langKey}:${num}`;
    if (prefetched.has(key) || state.pageState.get(num)?.translated) continue;
    if (!wanted()) return;
    try {
      const page = await doc.getPage(num);
      const textContent = await page.getTextContent();
      const model = buildPageModel(textContent, page.getViewport({ scale: 1 }), sourceLang, null);
      for (const paragraph of model) {
        if (!wanted()) return;
        await translateLongText(paragraph.text, sourceLang, targetLang);
      }
      prefetched.add(key);
    } catch (err) {
      console.warn(`Préparation de la page ${num} interrompue :`, err);
      return;
    }
  }
}

// ─── Dessin ────────────────────────────────────────────────────────────

/** (Re)dessine toute la sur-couche d'une page à partir des traductions en cache. */
export function drawOverlay(num, animated = false) {
  const pState = state.pageState.get(num);
  if (!pState?.overlayEl || !pState.translated) return;
  const page = pageGeometry(pState);
  pState.overlayEl.textContent = "";
  pState.translated.forEach((text, i) => {
    if (text != null && pState.paragraphs[i]) drawParagraph(pState, page, i, text, animated);
  });
  pState.overlayEl.hidden = false;
}

function pageGeometry(pState) {
  let right = 0;
  pState.paragraphs.forEach((paragraph) =>
    paragraph.lines.forEach((line) => {
      right = Math.max(right, line.left + line.width);
    })
  );
  const width = pState.wrapper?.clientWidth || pState.width || right;
  const height = pState.wrapper?.clientHeight || pState.height || 0;
  return { paragraphs: pState.paragraphs, right, width, height };
}

function fontSpec(paragraph, size) {
  return `${paragraph.italic ? "italic " : ""}${paragraph.bold ? 700 : 400} ${size}px ${FONT_STACKS[paragraph.kind] || FONT_STACKS.sans}`;
}

// Les polices web doivent être chargées AVANT de mesurer le texte, sinon
// les lignes seraient calculées avec une police de remplacement.
const fontLoads = new Map();
function ensureFonts(paragraphs) {
  const specs = new Set(paragraphs.map((paragraph) => fontSpec(paragraph, 16)));
  return Promise.all(
    [...specs].map((spec) => {
      if (!fontLoads.has(spec)) fontLoads.set(spec, document.fonts.load(spec).catch(() => {}));
      return fontLoads.get(spec);
    })
  );
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] || 10;
}

// Emplacements où la traduction peut s'écrire : les lignes d'origine, la
// fin de la dernière ligne, puis l'espace libre sous le paragraphe.
function buildSlots(paragraph, page) {
  const lines = paragraph.lines;
  const colLeft = Math.min(...lines.map((l) => l.left));
  const colRight = Math.max(...lines.map((l) => l.left + l.width));
  const single = lines.length === 1;
  const last = lines[lines.length - 1];
  const pitch = single
    ? last.height * 1.3
    : median(lines.slice(1).map((line, i) => line.top - lines[i].top).filter((d) => d > 0)) || last.height * 1.3;

  const slots = lines.map((line) => ({ ...line, maxWidth: line.width }));
  // Un titre d'une ligne peut s'allonger jusqu'à la marge du texte ; la
  // dernière ligne d'un paragraphe, jusqu'au bord de sa colonne.
  slots[slots.length - 1].maxWidth = Math.max(last.width, (single ? Math.max(colRight, page.right) : colRight) - last.left);

  // Place libre sous le paragraphe, avant le bloc de texte suivant.
  const lastBottom = last.top + last.height;
  let nextTop = page.height ? page.height - last.height * 2 : lastBottom;
  page.paragraphs.forEach((other) => {
    if (other === paragraph) return;
    other.lines.forEach((line) => {
      const overlaps = line.left < colRight && line.left + line.width > colLeft;
      if (overlaps && line.top > last.top + last.height * 0.5) nextTop = Math.min(nextTop, line.top);
    });
  });
  const extraCount = Math.max(0, Math.min(3, Math.floor((nextTop - lastBottom - last.height * 0.3) / pitch)));
  const extraLeft = single ? last.left : colLeft;
  const extras = [];
  for (let k = 1; k <= extraCount; k += 1) {
    const width = (single ? Math.max(colRight, page.right) : colRight) - extraLeft;
    extras.push({ left: extraLeft, top: last.top + pitch * k, width, maxWidth: width, height: last.height, extra: true });
  }
  return { slots, extras };
}

function fillSlots(words, slots, font) {
  measureCtx.font = font;
  const space = measureCtx.measureText(" ").width;
  const out = slots.map(() => ({ text: "", width: 0 }));
  let index = 0;

  for (const word of words) {
    const width = measureCtx.measureText(word).width;
    const current = out[index];
    if (current.width > 0 && current.width + space + width > slots[index].maxWidth && index < slots.length - 1) {
      index += 1;
    }
    const target = out[index];
    target.text += (target.width > 0 ? " " : "") + word;
    target.width += (target.width > 0 ? space : 0) + width;
  }
  const last = slots.length - 1;
  return { lines: out, used: index + 1, overflow: out[last].width > slots[last].maxWidth * 1.01 };
}

// Cherche la composition la plus fidèle : corps d'origine si possible, puis
// léger resserrement, puis lignes supplémentaires, puis réduction du corps.
function compose(paragraph, page, text, baseSize) {
  const words = text.split(/\s+/).filter(Boolean);
  const { slots, extras } = buildSlots(paragraph, page);
  const attempt = (size, extraCount) => {
    const used = slots.concat(extras.slice(0, extraCount));
    return { size, slots: used, ...fillSlots(words, used, fontSpec(paragraph, size)) };
  };

  const candidates = [[1, 0], [0.95, 0]];
  for (let k = 1; k <= extras.length; k += 1) candidates.push([1, k], [0.95, k]);
  for (let ratio = 0.9; ratio >= 0.68; ratio -= 0.04) candidates.push([ratio, extras.length]);

  let result = null;
  for (const [ratio, extraCount] of candidates) {
    result = attempt(baseSize * ratio, extraCount);
    if (!result.overflow) break;
  }
  return result;
}

function removeParagraphElements(pState, index) {
  pState.overlayEl.querySelectorAll(`[data-p="${index}"]`).forEach((el) => el.remove());
}

function coverBox(line, scanned) {
  // La boîte d'une ligne va de la hauteur de police à la ligne de base : on
  // déborde au-dessus (accents) et surtout en dessous (jambages de g, p, y…).
  // Pour une ligne reconnue par OCR, la boîte englobe déjà les jambages.
  const padTop = Math.max(1, line.height * (scanned ? 0.1 : 0.14));
  const padBottom = Math.max(1, line.height * (scanned ? 0.12 : 0.34));
  return { padTop, height: line.height + padTop + padBottom };
}

function drawPending(pState, paragraph, index) {
  paragraph.lines.forEach((line) => {
    const { padTop, height } = coverBox(line, paragraph.scanned);
    const el = document.createElement("div");
    el.className = "overlay-line is-pending";
    el.dataset.p = String(index);
    el.style.left = `${line.left - 2}px`;
    el.style.top = `${line.top - padTop}px`;
    el.style.width = `${line.width + 4}px`;
    el.style.height = `${height}px`;
    pState.overlayEl.appendChild(el);
  });
}

/**
 * Compose la traduction d'un paragraphe : la liste des lignes à dessiner
 * (cache + texte), en coordonnées de la page. Sert à l'affichage (éléments
 * HTML) comme à l'export PDF (dessin sur un canvas) — même rendu partout.
 */
export function composeParagraph(pState, page, index, text) {
  const paragraph = pState.paragraphs[index];
  if (!paragraph?.lines.length) return [];

  const scanned = Boolean(paragraph.scanned);
  const look = paragraphLook(pState, paragraph);
  // Corps : celui de l'original. Une boîte OCR mesure toute la hauteur des
  // lettres (hampes + jambages), donc un peu plus que le corps réel.
  const baseSize = median(paragraph.lines.map((line) => line.height)) * (scanned ? 0.84 : 0.97);
  const layout = compose(paragraph, page, text, baseSize);
  const font = fontSpec(paragraph, layout.size);

  measureCtx.font = font;
  const metrics = measureCtx.measureText("Hg");
  const ascent = metrics.fontBoundingBoxAscent ?? layout.size * 0.8;
  const descent = metrics.fontBoundingBoxDescent ?? layout.size * 0.2;
  const lastWithText = layout.lines.reduce((acc, line, i) => (line.text ? i : acc), 0);
  const ops = [];

  layout.slots.forEach((slot, i) => {
    const content = layout.lines[i];
    if (slot.extra && !content.text) return; // ligne supplémentaire inutilisée : rien à masquer

    const { padTop, height } = coverBox(slot, scanned);
    const background = look.backgrounds[Math.min(i, look.backgrounds.length - 1)];
    // Le cache couvre toujours toute la ligne d'origine, et s'élargit si la
    // traduction va plus loin.
    const coverWidth = Math.max(slot.extra ? 0 : slot.width, Math.min(content.width, slot.maxWidth));
    const op = {
      left: slot.left - 2,
      top: slot.top - padTop,
      width: coverWidth + 4,
      height,
      background,
      // Fond non uni (scan, photo) : bords estompés, pas de rectangle net.
      blur: look.uneven ? Math.max(2, slot.height * 0.3) : 0,
      color: look.color,
      font,
      ascent,
      descent,
      text: content.text,
      textWidth: Math.min(content.width, slot.maxWidth),
      textLeft: slot.left,
      // Même ligne de base que le texte d'origine.
      baseline: slot.top + slot.height * (scanned ? 0.78 : 1),
      scaleX: 1,
      wordSpacing: 0,
    };
    if (content.text) {
      if (content.width > slot.maxWidth) {
        // Dernier recours : resserrer plutôt que déborder sur la page.
        op.scaleX = slot.maxWidth / content.width;
      } else if (paragraph.justified && i < lastWithText && content.width > slot.maxWidth * 0.78) {
        // Paragraphe justifié à l'origine : la traduction l'est aussi.
        const gaps = content.text.split(" ").length - 1;
        if (gaps > 0) {
          op.wordSpacing = (slot.maxWidth - content.width) / gaps;
          op.textWidth = slot.maxWidth;
        }
      }
    }
    ops.push(op);
  });
  return ops;
}

function drawParagraph(pState, page, index, text, animated) {
  if (!pState.overlayEl) return;
  removeParagraphElements(pState, index);

  composeParagraph(pState, page, index, text).forEach((op, i) => {
    const el = document.createElement("div");
    el.className = "overlay-line";
    el.dataset.p = String(index);
    el.style.left = `${op.left}px`;
    el.style.top = `${op.top}px`;
    el.style.width = `${op.width}px`;
    el.style.height = `${op.height}px`;
    el.style.background = op.background;
    el.style.color = op.color;
    if (op.blur) {
      el.style.boxShadow = `0 0 ${op.blur}px ${op.blur * 0.5}px ${op.background}`;
      el.style.borderRadius = `${op.blur * 0.5}px`;
    }
    if (animated) el.style.animationDelay = `${Math.min(i * 30, 300)}ms`;

    if (op.text) {
      const inner = document.createElement("span");
      inner.textContent = op.text;
      inner.style.font = op.font;
      inner.style.lineHeight = `${op.ascent + op.descent}px`;
      inner.style.top = `${op.baseline - op.top - op.ascent}px`;
      inner.style.left = `${op.textLeft - op.left}px`;
      if (!animated) inner.style.animation = "none";
      if (op.scaleX !== 1) inner.style.transform = `scaleX(${op.scaleX})`;
      if (op.wordSpacing) inner.style.wordSpacing = `${op.wordSpacing}px`;
      el.appendChild(inner);
    }
    pState.overlayEl.appendChild(el);
  });
}

/** Dessine les mêmes lignes sur un canvas (export PDF). */
export function paintParagraph(ctx, ops) {
  ops.forEach((op) => {
    ctx.save();
    ctx.fillStyle = op.background;
    if (op.blur) {
      ctx.shadowColor = op.background;
      ctx.shadowBlur = op.blur * 1.5;
    }
    ctx.fillRect(op.left, op.top, op.width, op.height);
    if (op.blur) ctx.fillRect(op.left, op.top, op.width, op.height); // seconde passe : cache bien opaque au centre
    ctx.restore();
  });
  ops.forEach((op) => {
    if (!op.text) return;
    ctx.save();
    ctx.font = op.font;
    ctx.fillStyle = op.color;
    ctx.textBaseline = "alphabetic";
    if (op.wordSpacing && "wordSpacing" in ctx) ctx.wordSpacing = `${op.wordSpacing}px`;
    ctx.translate(op.textLeft, op.baseline);
    if (op.scaleX !== 1) ctx.scale(op.scaleX, 1);
    ctx.fillText(op.text, 0, 0);
    ctx.restore();
  });
}

export { pageGeometry, ensureFonts };

// ─── Couleurs relevées sur la page ─────────────────────────────────────

const hex = (r, g, b) => `#${[r, g, b].map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;

// Couleur du papier à gauche de chaque ligne, régularité du fond, et
// couleur de l'encre du paragraphe. Calculé une fois par paragraphe et par
// rendu de page.
function paragraphLook(pState, paragraph) {
  if (!state.overlayAutoColor) {
    const background = state.overlayBackgroundColor;
    return { backgrounds: paragraph.lines.map(() => background), color: pickReadableTextColor(background), uneven: false };
  }
  if (paragraph.look) return paragraph.look;

  const fallback = { backgrounds: paragraph.lines.map(() => "#ffffff"), color: "#1a1a1a", uneven: false };
  const canvas = pState.canvas;
  if (!canvas?.width) return fallback;

  try {
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const k = pState.outputScale;
    let uneven = Boolean(paragraph.scanned);
    const samples = paragraph.lines.map((line) => {
      // Fine colonne de pixels juste à gauche de la ligne.
      const x = Math.max(0, Math.min(canvas.width - 1, Math.round((line.left - 4) * k)));
      const y = Math.max(0, Math.round(line.top * k));
      const h = Math.max(1, Math.min(canvas.height - y, Math.round(line.height * k)));
      const data = ctx.getImageData(x, y, 1, h).data;
      let r = 0;
      let g = 0;
      let b = 0;
      let min = 255;
      let max = 0;
      for (let i = 0; i < data.length; i += 4) {
        r += data[i];
        g += data[i + 1];
        b += data[i + 2];
        const lum = (data[i] + data[i + 1] + data[i + 2]) / 3;
        min = Math.min(min, lum);
        max = Math.max(max, lum);
      }
      const n = data.length / 4;
      if (max - min > 14) uneven = true;
      return [r / n, g / n, b / n];
    });

    // Encre : les pixels de la première ligne les plus éloignés du papier.
    const first = paragraph.lines[0];
    const [br, bg, bb] = samples[0];
    const x = Math.max(0, Math.round(first.left * k));
    const y = Math.max(0, Math.round(first.top * k));
    const w = Math.max(1, Math.min(canvas.width - x, Math.round(Math.min(first.width, 420) * k)));
    const h = Math.max(1, Math.min(canvas.height - y, Math.round(first.height * k)));
    const data = ctx.getImageData(x, y, w, h).data;
    let far = 0;
    for (let i = 0; i < data.length; i += 4) {
      far = Math.max(far, Math.abs(data[i] - br) + Math.abs(data[i + 1] - bg) + Math.abs(data[i + 2] - bb));
    }
    let color = pickReadableTextColor(hex(br, bg, bb));
    if (far > 120) {
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;
      for (let i = 0; i < data.length; i += 4) {
        const d = Math.abs(data[i] - br) + Math.abs(data[i + 1] - bg) + Math.abs(data[i + 2] - bb);
        if (d >= far * 0.8) {
          r += data[i];
          g += data[i + 1];
          b += data[i + 2];
          n += 1;
        }
      }
      color = hex(r / n, g / n, b / n);
    }

    paragraph.look = { backgrounds: samples.map(([r, g, b]) => hex(r, g, b)), color, uneven };
    return paragraph.look;
  } catch (err) {
    console.warn("Couleurs de la page illisibles, valeurs par défaut :", err);
    return fallback;
  }
}

// Texte noir ou blanc selon la luminance perçue du fond.
function pickReadableTextColor(hexColor) {
  const value = hexColor.replace("#", "");
  if (value.length !== 6) return "#1a1a1a";
  const r = parseInt(value.slice(0, 2), 16) / 255;
  const g = parseInt(value.slice(2, 4), 16) / 255;
  const b = parseInt(value.slice(4, 6), 16) / 255;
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
