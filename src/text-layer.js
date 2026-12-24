// Couche de texte transparente, positionnée par-dessus le rendu de chaque
// page : texte natif du PDF, ou résultat de l'OCR pour une page scannée.
// Elle porte le survol, le tap, le clavier et la sélection libre.
//
// Chaque page produit un « modèle » : la liste de ses paragraphes, avec
// leur texte, leurs phrases et la géométrie de leurs lignes. Les mots
// (<span>) ne stockent que deux indices (paragraphe, phrase) — le texte
// d'une phrase n'est plus recopié sur chacun de ses mots — et le même
// modèle sert à la traduction du document entier (full-doc-overlay.js).
// Dépendance circulaire volontaire (utilisée seulement dans des fonctions).
import { state } from "./state.js";
import { onWordEnter, onWordLeave, onWordActivate } from "./hover-translate.js";
import { buildPageModel, isJustified } from "./paragraph-model.js";
import { sentenceIndexAt, splitIntoSentencesWithOffsets } from "./sentences.js";
// Rapport entre la hauteur de ligne mesurée par Tesseract (x_size) et le
// corps de police équivalent — étalonné sur des pages réelles.
const OCR_SIZE_TO_FONT = 1;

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

// ─── Couche de mots issue de l'OCR ─────────────────────────────────────

/**
 * Ajoute à la couche les mots reconnus par OCR. Sur une page scannée, ils
 * constituent toute la couche ; sur une page mixte, ils s'ajoutent après le
 * texte natif (`keep` = nombre de paragraphes natifs à conserver).
 */
export function renderOcrTextLayer(ocrParagraphs, pageWidth, textLayerEl, lang, model = [], keep = 0) {
  model.length = keep;
  if (keep > 0) {
    // Un encadré dessiné en image peut porter du texte natif par-dessus : ce
    // texte lu une seconde fois serait traduit deux fois, l'un sur l'autre.
    const native = model.flatMap((paragraph) => paragraph.lines);
    const inside = (x, y) => native.some((line) => x >= line.left - 2 && x <= line.left + line.width + 2 && y >= line.top - line.height * 0.4 && y <= line.top + line.height * 1.4);
    ocrParagraphs = ocrParagraphs.filter((paragraph) => {
      const words = paragraph.lines.flatMap((line) => line.words);
      const doubled = words.filter((w) => inside((w.left + w.width / 2) * pageWidth, (w.top + w.height / 2) * pageWidth)).length;
      return doubled < words.length * 0.5;
    });
  }
  textLayerEl.querySelectorAll('.text-block[data-source="ocr"]').forEach((span) => span.remove());

  // Corps « courant » de la page : les lignes dont le corps en est proche y
  // sont ramenées, pour que la traduction n'ait pas une taille différente à
  // chaque ligne.
  const sizes = ocrParagraphs.flatMap((p) => p.lines.map((line) => line.size).filter(Boolean)).sort((a, b) => a - b);
  const bodySize = sizes[Math.floor(sizes.length / 2)] || 0;

  ocrParagraphs.forEach((paragraph, index) => {
    const pIndex = keep + index;
    const text = paragraph.lines.map((line) => line.words.map((w) => w.text).join(" ")).join(" ");
    const sentences = splitIntoSentencesWithOffsets(text, lang);
    const lineBoxes = [];
    let exact = true;
    let cursor = 0;
    const places = []; // place de chaque mot (repère du texte)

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
        places.push({ a: cursor, b: cursor + word.text.length, ...box });
        cursor += word.text.length + 1;
      });

      if (line.size && line.baseline) {
        // Même convention que le texte natif : la boîte va du haut du corps
        // à la ligne de base.
        let size = line.size;
        if (bodySize && Math.abs(size - bodySize) / bodySize < 0.2) size = bodySize;
        const fontSize = size * OCR_SIZE_TO_FONT * pageWidth;
        lineBoxes.push({ left, top: line.baseline * pageWidth - fontSize, width: right - left, height: fontSize });
      } else {
        exact = false;
        lineBoxes.push({ left, top, width: right - left, height: bottom - top });
      }
    });

    const words = paragraph.lines.flatMap((line) => line.words);
    model.push({
      text,
      sentences,
      lines: lineBoxes,
      // Texte lu dans une image d'une page qui a aussi du texte (figure,
      // capture) : traduit seulement si ce sont de vraies phrases bien lues.
      fromImage: keep > 0,
      confidence: words.reduce((sum, w) => sum + (w.confidence ?? 100), 0) / (words.length || 1),
      kind: "serif",
      bold: false,
      italic: false,
      justified: isJustified(lineBoxes),
      scanned: true,
      places,
      // `exact` : corps et ligne de base connus (sinon, simple boîte des mots).
      exact,
    });
  });

  // Après correction d'un mot, on reconstruit : le texte des phrases et
  // paragraphes doit refléter la correction.
  textLayerEl._rebuild = () => renderOcrTextLayer(ocrParagraphs, pageWidth, textLayerEl, lang, model, keep);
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
    const changed = save && corrected && corrected !== span._ocrWord.text;
    if (save && corrected) {
      span._ocrWord.text = corrected;
      span._ocrWord.confidence = 100;
    }
    input.remove();
    layer._rebuild?.();
    if (changed) layer.dispatchEvent(new CustomEvent("lectio:ocr-corrected", { bubbles: true }));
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
  if (first) {
    first.tabIndex = 0;
    first.setAttribute("role", "button");
  }
  bindTextLayer(textLayerEl);
  // Prévient les modules qui décorent la page (passages gardés du carnet).
  textLayerEl.dispatchEvent(new CustomEvent("lectio:textlayer", { bubbles: true }));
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
    if (state.currentMode === "selection") return;
    // Au doigt, on tombe souvent entre deux mots ou juste à côté : on prend
    // alors le mot le plus proche, s'il est vraiment tout près.
    const span = wordOf(event) || nearestWord(textLayerEl, event.clientX, event.clientY);
    if (!span) return;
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
    if (event.key === "F2" && span._ocrWord) {
      event.preventDefault();
      startWordCorrection(span);
    } else if (event.key === "Enter" || event.key === " ") {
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
      span.removeAttribute("role");
      target.tabIndex = 0;
      target.setAttribute("role", "button"); // « Entrée » traduit le mot
      target.focus();
    }
  });
}

function nearestWord(textLayerEl, x, y) {
  const reach = window.matchMedia("(pointer: coarse)").matches ? 22 : 10;
  let best = null;
  let bestDistance = reach;
  textLayerEl.querySelectorAll(".text-block").forEach((span) => {
    const rect = span.getBoundingClientRect();
    const dx = Math.max(rect.left - x, 0, x - rect.right);
    const dy = Math.max(rect.top - y, 0, y - rect.bottom);
    const distance = Math.hypot(dx, dy);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = span;
    }
  });
  return best;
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
