// Couche de texte transparente, positionnée par-dessus le rendu de chaque
// page : texte natif du PDF, ou résultat de l'OCR pour une page scannée.
// Elle porte le survol, le tap, le clavier et la sélection libre.
//
// Chaque page produit un « modèle » : la liste de ses paragraphes, avec
// leur texte, leurs phrases et la géométrie de leurs lignes. Les mots
// (<span>) ne stockent que deux indices (paragraphe, phrase) — le texte
// d'une phrase n'est plus recopié sur chacun de ses mots — et le même
// modèle sert à la traduction du document entier (full-doc-overlay.js).
import { dom } from "./dom.js";
import { state } from "./state.js";
import { recognizeCanvas } from "./ocr.js";
import { showStatusBar, hideStatusBar } from "./status-bar.js";
// Dépendance circulaire volontaire et sans risque : utilisée seulement
// depuis des gestionnaires d'évènements, jamais au chargement du module.
import { onWordEnter, onWordLeave, onWordActivate } from "./hover-translate.js";

const measureCtx = document.createElement("canvas").getContext("2d");

// ─── Texte natif ───────────────────────────────────────────────────────

/**
 * Analyse le texte d'une page : paragraphes, phrases, géométrie des lignes.
 * Ne touche pas au DOM — sert aussi à préparer la traduction des pages
 * suivantes avant même qu'elles soient affichées.
 */
export function buildPageModel(textContent, viewport, lang, page) {
  const fonts = new Map();
  const fontOf = (name) => {
    if (!fonts.has(name)) fonts.set(name, describeFont(page, name, textContent.styles?.[name]?.fontFamily));
    return fonts.get(name);
  };
  const runs = textContent.items
    .filter((item) => item.str && item.str.trim())
    .map((item) => {
      const transform = pdfjsLib.Util.transform(viewport.transform, item.transform);
      const height = Math.hypot(transform[2], transform[3]);
      const family = textContent.styles?.[item.fontName]?.fontFamily || "sans-serif";
      return {
        str: item.str,
        left: transform[4],
        top: transform[5] - height,
        width: item.width * viewport.scale,
        height,
        baseline: transform[5],
        family,
        font: fontOf(item.fontName),
      };
    })
    .filter((run) => run.height > 0.5 && run.width > 0);

  return groupIntoParagraphs(runs).map((lines) => buildParagraph(lines, lang));
}

export function renderNativeTextLayer(textContent, viewport, textLayerEl, lang, page) {
  const model = buildPageModel(textContent, viewport, lang, page);

  model.forEach((paragraph, pIndex) => {
    paragraph.tokens.forEach((token) => {
      textLayerEl.appendChild(
        makeSpan({
          display: token.display,
          word: token.word,
          p: pIndex,
          s: sentenceIndexAt(paragraph.sentences, token.start),
          left: token.left,
          top: token.top,
          width: token.width,
          height: token.height,
          gap: token.gap,
          pos: token.pos,
        })
      );
    });
    delete paragraph.tokens; // seulement utile le temps de créer les <span>
  });

  finishLayer(textLayerEl, model);
  return model;
}

// Ce qu'on sait de la police d'un fragment : graisse, italique, grande
// famille. pdf.js ne l'expose qu'après le rendu de la page (commonObjs) ;
// à défaut, on se rabat sur le nom de la police et la famille générique.
function describeFont(page, fontName, genericFamily = "") {
  let name = "";
  let bold = false;
  let italic = false;
  try {
    if (page?.commonObjs?.has(fontName)) {
      const font = page.commonObjs.get(fontName);
      name = font?.name || "";
      bold = Boolean(font?.bold || font?.black);
      italic = Boolean(font?.italic);
    }
  } catch {
    // police pas encore résolue : le nom générique suffira
  }
  bold ||= /bold|black|heavy|semibold|demi/i.test(name);
  italic ||= /ital|oblique/i.test(name);
  let kind = "sans";
  if (/mono|courier|consol|menlo/i.test(`${name} ${genericFamily}`)) kind = "mono";
  else if (/sans|arial|helvet|calibri|verdana|roboto|lato|inter|segoe|tahoma/i.test(name)) kind = "sans";
  else if (/times|georgia|garamond|cambria|roman|minion|palatino|book|serif|cmr|charter|caslon/i.test(name)) kind = "serif";
  else if (/sans/.test(genericFamily)) kind = "sans";
  else if (/serif/.test(genericFamily)) kind = "serif";
  return { bold, italic, kind };
}

// Interligne le plus fréquent de la page (en multiples de la hauteur de
// police) : sert d'étalon pour reconnaître un saut de paragraphe, que le
// document soit en interligne simple ou double.
function typicalLineGap(runs) {
  const counts = new Map();
  for (let i = 1; i < runs.length; i += 1) {
    const dy = (runs[i].baseline - runs[i - 1].baseline) / runs[i].height;
    if (dy < 0.6 || dy > 3) continue;
    const bucket = Math.round(dy * 20) / 20;
    counts.set(bucket, (counts.get(bucket) || 0) + 1);
  }
  let best = 1.2;
  let bestCount = 0;
  counts.forEach((count, bucket) => {
    if (count > bestCount) {
      best = bucket;
      bestCount = count;
    }
  });
  return best;
}

// Regroupe les fragments de pdf.js en lignes visuelles puis en paragraphes.
// Retourne un tableau de paragraphes, chacun étant un tableau de lignes
// ({ runs, height }).
function groupIntoParagraphs(runs) {
  const paragraphBreak = Math.max(1.35, typicalLineGap(runs) * 1.35);
  const paragraphs = [];
  let line = null;
  let prev = null;

  runs.forEach((run) => {
    const dy = prev ? run.baseline - prev.baseline : 0;
    const sameLine = prev && Math.abs(dy) < Math.min(run.height, prev.height) * 0.5;

    if (sameLine) {
      const gap = run.left - (prev.left + prev.width);
      // Grand vide sur une même ligne (colonnes, cellules de tableau) ou
      // retour en arrière : c'est un autre bloc de texte.
      if (gap > run.height * 3.5 || gap < -run.height * 2) {
        line = { runs: [run], height: run.height };
        paragraphs.push([line]);
      } else {
        line.runs.push(run);
        line.height = Math.max(line.height, run.height);
      }
    } else {
      const ratio = line ? run.height / line.height : 1;
      const isNewParagraph =
        !prev || dy < 0 || dy > Math.max(run.height, line.height) * paragraphBreak || ratio > 1.25 || ratio < 0.8;
      line = { runs: [run], height: run.height };
      if (isNewParagraph) paragraphs.push([line]);
      else paragraphs[paragraphs.length - 1].push(line);
    }
    prev = run;
  });

  return paragraphs;
}

function buildParagraph(lines, lang) {
  let text = "";
  const tokens = [];
  const lineBoxes = [];
  const votes = { bold: 0, italic: 0, serif: 0, sans: 0, mono: 0, total: 0 };

  lines.forEach((line, lineIndex) => {
    let left = Infinity;
    let top = Infinity;
    let right = -Infinity;

    line.runs.forEach((run, runIndex) => {
      // Espace entre deux fragments d'une même ligne : seulement s'il y a
      // un vrai vide entre eux (pdf.js coupe parfois au milieu d'un mot).
      if (runIndex > 0) {
        const previous = line.runs[runIndex - 1];
        const gap = run.left - (previous.left + previous.width);
        if (gap > run.height * 0.12 && !/\s$/.test(text) && !/^\s/.test(run.str)) text += " ";
      }
      const runStart = text.length;
      text += run.str;
      const weight = run.str.length;
      votes.total += weight;
      if (run.font?.bold) votes.bold += weight;
      if (run.font?.italic) votes.italic += weight;
      votes[run.font?.kind || "sans"] += weight;

      // Largeur de chaque mot : mesurée avec une police de même famille puis
      // ramenée à la largeur réelle du fragment (plus fidèle qu'un partage
      // au nombre de caractères, faux dès que la police est proportionnelle).
      measureCtx.font = `${Math.max(1, run.height)}px ${run.family}`;
      const parts = run.str.split(/(\s+)/);
      const widths = parts.map((part) => measureCtx.measureText(part).width);
      const measured = widths.reduce((sum, w) => sum + w, 0) || 1;
      const k = run.width / measured;

      let x = run.left;
      let offset = 0;
      parts.forEach((part, i) => {
        const width = widths[i] * k;
        if (part.trim()) {
          tokens.push({
            display: part,
            start: runStart + offset,
            left: x,
            top: run.top,
            width,
            height: run.height,
            gap: i + 1 < parts.length ? widths[i + 1] * k : 0,
          });
        }
        x += width;
        offset += part.length;
      });

      left = Math.min(left, run.left);
      top = Math.min(top, run.top);
      right = Math.max(right, run.left + run.width);
    });

    lineBoxes.push({ left, top, width: right - left, height: line.height });

    if (lineIndex < lines.length - 1) {
      const nextStart = lines[lineIndex + 1].runs[0].str.trimStart();
      // Césure en fin de ligne (« trans- » / « lation ») : on recolle le
      // mot, sans quoi ni le mot ni la phrase ne se traduisent correctement.
      if (/\p{L}-$/u.test(text) && /^\p{Ll}/u.test(nextStart)) text = text.slice(0, -1);
      else if (!/\s$/.test(text)) text += " ";
    }
  });

  const sentences = splitIntoSentencesWithOffsets(text, lang);
  tokens.forEach((token) => {
    token.word = wordAt(text, token.start) || token.display;
    // Position du mot dans sa phrase : sert à le traduire dans son contexte
    // (et à viser la bonne occurrence s'il y apparaît plusieurs fois).
    let wordStart = token.start;
    while (wordStart > 0 && !/\s/.test(text[wordStart - 1])) wordStart -= 1;
    const sentence = sentences[sentenceIndexAt(sentences, token.start)];
    token.pos = Math.max(0, wordStart - sentence.textStart);
  });

  return {
    text: text.trim(),
    sentences,
    lines: lineBoxes,
    // Apparence dominante du paragraphe, pour que sa traduction lui ressemble.
    kind: votes.mono > votes.serif && votes.mono > votes.sans ? "mono" : votes.serif >= votes.sans ? "serif" : "sans",
    bold: votes.bold > votes.total / 2,
    italic: votes.italic > votes.total / 2,
    justified: isJustified(lineBoxes),
    tokens,
  };
}

// Paragraphe justifié : toutes ses lignes (sauf la dernière) finissent au
// même endroit.
function isJustified(lines) {
  if (lines.length < 3) return false;
  const body = lines.slice(0, -1);
  const right = Math.max(...body.map((l) => l.left + l.width));
  return body.every((l) => right - (l.left + l.width) < Math.max(2, l.height * 0.35));
}

// Mot complet autour d'une position du texte du paragraphe, sans la
// ponctuation qui l'entoure (« digested. » → « digested »).
function wordAt(text, offset) {
  let start = offset;
  let end = offset;
  while (start > 0 && !/\s/.test(text[start - 1])) start -= 1;
  while (end < text.length && !/\s/.test(text[end])) end += 1;
  return text.slice(start, end).replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
}

// ─── OCR ───────────────────────────────────────────────────────────────

const ocrCleanup = { timer: null };

/**
 * Reconnaît le texte d'une page scannée. Retourne des paragraphes dont les
 * coordonnées sont exprimées en fractions de la largeur de la page — ainsi
 * le résultat reste valable si la page est re-rendue à un autre zoom.
 */
export async function runOcr(pdfCanvas, pageNum) {
  clearTimeout(ocrCleanup.timer);
  showStatusBar(`Lecture de la page ${pageNum} (reconnaissance du texte)…`, 0);

  let paragraphs = [];
  try {
    paragraphs = await recognizeCanvas(pdfCanvas, dom.sourceLangSelect.value, (progress) => {
      showStatusBar(`Lecture de la page ${pageNum} (reconnaissance du texte)… ${Math.round(progress)} %`, progress);
    });
  } catch (err) {
    console.error("Échec de l'OCR :", err);
    showStatusBar(`La page ${pageNum} n'a pas pu être lue (reconnaissance du texte indisponible).`, null, true);
    return null; // null = échec, on pourra réessayer au prochain rendu
  }

  if (!paragraphs.length) {
    showStatusBar(`Aucun texte trouvé sur la page ${pageNum} — c'est peut-être une image.`, 100);
    ocrCleanup.timer = setTimeout(hideStatusBar, 3500);
    return [];
  }
  hideStatusBar();

  const unit = pdfCanvas.width || 1;
  paragraphs.forEach((paragraph) =>
    paragraph.lines.forEach((line) =>
      line.words.forEach((word) => {
        word.left /= unit;
        word.top /= unit;
        word.width /= unit;
        word.height /= unit;
      })
    )
  );
  return paragraphs;
}

export function renderOcrTextLayer(ocrParagraphs, pageWidth, textLayerEl, lang, model = []) {
  model.length = 0;
  textLayerEl.textContent = "";

  ocrParagraphs.forEach((paragraph, pIndex) => {
    const text = paragraph.lines.map((line) => line.words.map((w) => w.text).join(" ")).join(" ");
    const sentences = splitIntoSentencesWithOffsets(text, lang);
    const lineBoxes = [];
    let cursor = 0;

    paragraph.lines.forEach((line) => {
      let left = Infinity;
      let top = Infinity;
      let right = -Infinity;
      let bottom = -Infinity;

      line.words.forEach((word, i) => {
        const box = {
          left: word.left * pageWidth,
          top: word.top * pageWidth,
          width: word.width * pageWidth,
          height: word.height * pageWidth,
        };
        const next = line.words[i + 1];
        const span = makeSpan({
          display: word.text,
          word: word.text.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "") || word.text,
          p: pIndex,
          s: sentenceIndexAt(sentences, cursor),
          pos: Math.max(0, cursor - sentences[sentenceIndexAt(sentences, cursor)].textStart),
          ...box,
          gap: next ? Math.max(0, (next.left - word.left - word.width) * pageWidth) : 0,
        });
        span.dataset.source = "ocr";
        span._ocrWord = word;
        if (word.confidence < state.ocrConfidenceThreshold) {
          span.classList.add("text-block-uncertain");
          span.title = "Mot incertain — double-clique pour le corriger";
        }
        textLayerEl.appendChild(span);

        left = Math.min(left, box.left);
        top = Math.min(top, box.top);
        right = Math.max(right, box.left + box.width);
        bottom = Math.max(bottom, box.top + box.height);
        cursor += word.text.length + 1;
      });

      lineBoxes.push({ left, top, width: right - left, height: bottom - top });
    });

    model.push({ text, sentences, lines: lineBoxes, kind: "serif", bold: false, italic: false, justified: false, scanned: true });
  });

  // Après correction d'un mot, on reconstruit la couche : le texte des
  // phrases et paragraphes doit refléter la correction.
  textLayerEl._rebuild = () => renderOcrTextLayer(ocrParagraphs, pageWidth, textLayerEl, lang, model);
  finishLayer(textLayerEl, model);
  return model;
}

function startWordCorrection(span) {
  const layer = span.closest(".text-layer");
  const input = document.createElement("input");
  input.type = "text";
  input.className = "word-correction-input";
  input.value = span._ocrWord.text;
  input.setAttribute("aria-label", "Corriger le mot reconnu");
  input.style.left = span.style.left;
  input.style.top = span.style.top;
  input.style.width = `${Math.max(parseFloat(span.style.width) || 0, 56)}px`;
  input.style.height = span.style.height;
  input.style.fontSize = `${Math.max(12, parseFloat(span.style.height) * 0.8)}px`;

  let finished = false;
  const finish = (save) => {
    if (finished) return;
    finished = true;
    const corrected = input.value.trim();
    if (save && corrected) {
      span._ocrWord.text = corrected;
      span._ocrWord.confidence = 100;
    }
    input.remove();
    layer._rebuild?.();
  };

  input.addEventListener("keydown", (event) => {
    event.stopPropagation();
    if (event.key === "Enter") finish(true);
    else if (event.key === "Escape") finish(false);
  });
  input.addEventListener("blur", () => finish(true));
  input.addEventListener("click", (event) => event.stopPropagation());

  layer.appendChild(input);
  input.focus();
  input.select();
}

// ─── Commun ────────────────────────────────────────────────────────────

function makeSpan({ display, word, p, s, left, top, width, height, gap, pos }) {
  const span = document.createElement("span");
  span.className = "text-block";
  span.textContent = display;
  span.tabIndex = -1;
  span.dataset.word = word;
  span.dataset.p = String(p);
  span.dataset.s = String(s);
  span.dataset.o = String(pos ?? 0);
  span.style.left = `${left}px`;
  span.style.top = `${top}px`;
  span.style.width = `${width}px`;
  span.style.height = `${height}px`;
  span.style.fontSize = `${height}px`;
  if (gap > 0.5) span.style.setProperty("--gap", `${gap}px`);
  return span;
}

function finishLayer(textLayerEl, model) {
  textLayerEl._model = model;
  // Un seul arrêt de tabulation par page (puis ← → entre les mots) : avec
  // un arrêt par mot, il fallait des centaines de Tab pour traverser une page.
  const first = textLayerEl.querySelector(".text-block");
  if (first) first.tabIndex = 0;
  bindTextLayer(textLayerEl);
}

// Un seul jeu d'écouteurs par page (délégation) plutôt que quatre par mot.
function bindTextLayer(textLayerEl) {
  if (textLayerEl._bound) return;
  textLayerEl._bound = true;
  const wordOf = (event) => (event.target.classList?.contains("text-block") ? event.target : null);

  textLayerEl.addEventListener("mouseover", (event) => {
    const span = wordOf(event);
    if (span) onWordEnter(span);
  });
  textLayerEl.addEventListener("mouseout", (event) => {
    if (wordOf(event)) onWordLeave();
  });
  textLayerEl.addEventListener("click", (event) => {
    const span = wordOf(event);
    if (!span || state.currentMode === "selection") return;
    event.stopPropagation(); // ne pas déclencher le clic global qui ferme la glose
    onWordActivate(span);
  });
  textLayerEl.addEventListener("dblclick", (event) => {
    const span = wordOf(event);
    if (span?._ocrWord) {
      event.stopPropagation();
      startWordCorrection(span);
    }
  });
  textLayerEl.addEventListener("keydown", (event) => {
    const span = wordOf(event);
    if (!span) return;
    if (event.key === "Enter" || event.key === " ") {
      if (state.currentMode === "selection") return;
      event.preventDefault();
      onWordActivate(span);
    } else if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      let target = span;
      do {
        target = event.key === "ArrowRight" ? target.nextElementSibling : target.previousElementSibling;
      } while (target && !target.classList.contains("text-block"));
      if (!target) return;
      event.preventDefault();
      event.stopPropagation(); // ← → ne doivent pas aussi tourner la page
      span.tabIndex = -1;
      target.tabIndex = 0;
      target.focus();
    }
  });
}

/** Texte à traduire pour un mot donné, selon le mode courant. */
export function getTextForMode(span, mode = state.currentMode) {
  const paragraph = span.closest(".text-layer")?._model?.[Number(span.dataset.p)];
  if (mode === "paragraph" && paragraph) return paragraph.text;
  if (mode === "sentence" && paragraph) {
    return paragraph.sentences[Number(span.dataset.s)]?.text || paragraph.text;
  }
  return span.dataset.word;
}

/** Le mot, sa phrase et sa position dans celle-ci (traduction en contexte). */
export function getWordContext(span) {
  const paragraph = span.closest(".text-layer")?._model?.[Number(span.dataset.p)];
  const sentence = paragraph?.sentences[Number(span.dataset.s)]?.text || "";
  return { word: span.dataset.word, sentence, position: Number(span.dataset.o) || 0 };
}

/** Tous les mots du passage visé (pour le surligner d'un bloc). */
export function getSpansForMode(span, mode = state.currentMode) {
  const layer = span.closest(".text-layer");
  if (!layer || mode === "word" || mode === "selection") return [span];
  const selector =
    mode === "paragraph"
      ? `.text-block[data-p="${span.dataset.p}"]`
      : `.text-block[data-p="${span.dataset.p}"][data-s="${span.dataset.s}"]`;
  return [...layer.querySelectorAll(selector)];
}

const segmenters = new Map();
function getSegmenter(lang) {
  if (!("Segmenter" in Intl)) return null;
  if (!segmenters.has(lang)) {
    try {
      segmenters.set(lang, new Intl.Segmenter(lang || undefined, { granularity: "sentence" }));
    } catch {
      segmenters.set(lang, null);
    }
  }
  return segmenters.get(lang);
}

// Découpe un texte en phrases en conservant la position de début/fin de
// chacune dans le texte d'origine. Intl.Segmenter (règles Unicode, propres
// à chaque langue) gère bien mieux les abréviations et les décimales qu'une
// expression régulière ; celle-ci reste en repli pour les vieux navigateurs.
export function splitIntoSentencesWithOffsets(text, lang) {
  const sentences = [];
  const segmenter = getSegmenter(lang);

  if (segmenter) {
    for (const { segment, index } of segmenter.segment(text)) {
      if (segment.trim()) {
        const lead = segment.length - segment.trimStart().length;
        sentences.push({ text: segment.trim(), start: index, end: index + segment.length, textStart: index + lead });
      }
    }
  } else {
    const boundaryRegex = /[.!?…]+["'»”)\]]*(?=\s|$)/g;
    let start = 0;
    let match;
    while ((match = boundaryRegex.exec(text)) !== null) {
      const end = match.index + match[0].length;
      const piece = text.slice(start, end);
      sentences.push({ text: piece.trim(), start, end, textStart: start + piece.length - piece.trimStart().length });
      start = end;
    }
    if (start < text.length && text.slice(start).trim()) {
      const piece = text.slice(start);
      sentences.push({ text: piece.trim(), start, end: text.length, textStart: start + piece.length - piece.trimStart().length });
    }
  }
  return sentences.length
    ? sentences
    : [{ text: text.trim(), start: 0, end: text.length, textStart: text.length - text.trimStart().length }];
}

function sentenceIndexAt(sentences, offset) {
  const index = sentences.findIndex((s) => offset >= s.start && offset < s.end);
  return index === -1 ? sentences.length - 1 : index;
}
