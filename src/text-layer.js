// Couche de texte transparente posée sur chaque page (mots réels
// positionnés par-dessus le canvas du PDF), pour le texte natif ET pour
// l'OCR — plus le rattachement mot → phrase/paragraphe et le déclenchement
// de la traduction au survol/tap. Extrait de main.js le 10/09/2026 (voir
// "Modularisation" dans docs/handoff-technique.md).

import { dom } from "./dom.js";
import { state, HOVER_DEBOUNCE_MS } from "./state.js";
import { recognizeCanvas } from "./ocr.js";
import { showStatusBar, hideStatusBar } from "./status-bar.js";
import { getTextForMode, triggerTranslation } from "./hover-translate.js";

// --- Couche de texte (PDF avec texte natif) : mots réels (transparents)
// positionnés sur le canvas, regroupés en phrases et paragraphes pour les
// 3 modes de survol. Retourne aussi une liste "à plat" des lignes (texte +
// position) — utilisée par la traduction plein document (étape 6, voir
// full-doc-overlay.js). -------------------------------------------------
export function renderNativeTextLayer(textContent, viewport, textLayerEl) {
  const rawItems = textContent.items.filter((item) => item.str && item.str.trim());

  const lines = rawItems.map((item) => {
    const transform = pdfjsLib.Util.transform(viewport.transform, item.transform);
    const fontHeight = Math.hypot(transform[2], transform[3]);
    return {
      str: item.str,
      left: transform[4],
      top: transform[5] - fontHeight,
      width: item.width * viewport.scale,
      height: fontHeight,
      baseline: transform[5],
    };
  });

  // Regroupement en paragraphes : un grand écart vertical entre deux lignes
  // (par rapport à la hauteur de ligne) signale un nouveau paragraphe.
  const paragraphs = [];
  let prevBaseline = null;
  let prevHeight = null;
  lines.forEach((line) => {
    const isNewParagraph =
      prevBaseline === null ||
      Math.abs(line.baseline - prevBaseline) > (prevHeight || line.height) * 1.6;
    if (isNewParagraph) paragraphs.push({ lines: [] });
    paragraphs[paragraphs.length - 1].lines.push(line);
    prevBaseline = line.baseline;
    prevHeight = line.height;
  });

  paragraphs.forEach((paragraph) => {
    // Construction du texte du paragraphe ET de la position exacte (en
    // caractères) de chaque mot dans ce texte, dans la même passe — voir
    // "Fiabilité mot/phrase/paragraphe" dans docs/handoff-technique.md.
    // L'ancienne version comptait les mots un par un pour deviner à quelle
    // phrase chacun appartenait ; un simple point dans un nombre ou une
    // abréviation suffisait à décaler ce compte et à rattacher un mot à
    // la mauvaise phrase (parfois une ligne entière plus haut).
    // Rattacher par position exacte élimine ce décalage.
    let paragraphText = "";
    const lineStarts = [];
    paragraph.lines.forEach((line, i) => {
      lineStarts.push(paragraphText.length);
      paragraphText += line.str;
      if (i < paragraph.lines.length - 1) paragraphText += " ";
    });

    const sentences = splitIntoSentencesWithOffsets(paragraphText);
    const paragraphDisplayText = paragraphText.trim();

    paragraph.lines.forEach((line, lineIndex) => {
      const tokens = line.str.split(/(\s+)/); // on garde les espaces pour le positionnement
      const totalChars = line.str.length || 1;
      let cursorX = line.left;
      let withinLineOffset = 0;

      tokens.forEach((token) => {
        const tokenWidth = (token.length / totalChars) * line.width;

        if (token.trim()) {
          const tokenStart = lineStarts[lineIndex] + withinLineOffset;
          const sentence = findSentenceAt(sentences, tokenStart);

          const span = document.createElement("span");
          span.className = "text-block";
          span.textContent = token;
          span.tabIndex = 0;
          span.dataset.word = token;
          span.dataset.sentence = sentence ? sentence.text : paragraphDisplayText;
          span.dataset.paragraph = paragraphDisplayText;
          span.style.left = `${cursorX}px`;
          span.style.top = `${line.top}px`;
          span.style.width = `${tokenWidth}px`;
          span.style.height = `${line.height}px`;
          span.style.fontSize = `${line.height}px`;
          span.style.lineHeight = `${line.height}px`;

          attachHoverHandlers(span);
          textLayerEl.appendChild(span);
        }

        withinLineOffset += token.length;
        cursorX += tokenWidth;
      });
    });
  });

  return lines.map((line) => ({
    text: line.str,
    left: line.left,
    top: line.top,
    width: line.width,
    height: line.height,
  }));
}

// --- Couche de texte (page scannée, sans texte natif) : OCR via
// Tesseract.js, avec confiance par mot et correction manuelle. Retourne, là
// aussi, une liste à plat des lignes pour la traduction plein document. ---
export async function renderOcrTextLayer(pdfCanvas, textLayerEl, pageNum) {
  showStatusBar(`Reconnaissance de texte (OCR) — page ${pageNum} en cours…`, 0);

  let paragraphs = [];
  try {
    paragraphs = await recognizeCanvas(pdfCanvas, dom.sourceLangSelect.value, (progress) => {
      showStatusBar(`Reconnaissance de texte (OCR) — page ${pageNum} en cours… ${Math.round(progress)}%`, progress);
    });
  } catch (err) {
    console.error("Échec de l'OCR :", err);
    showStatusBar(`Échec de la reconnaissance de texte (OCR) — page ${pageNum} (détail dans la console, F12).`, 100, true);
    return [];
  }

  if (!paragraphs.length) {
    showStatusBar(
      `Aucun texte détecté sur la page ${pageNum} (image sans texte, ou reconnaissance trop incertaine).`,
      100,
      true
    );
    return [];
  }

  hideStatusBar();

  const overlayLines = [];

  paragraphs.forEach((paragraph) => {
    // Même principe que renderNativeTextLayer() : position exacte en
    // caractères plutôt que comptage de mots. paragraph.text (voir ocr.js)
    // est la concaténation, dans l'ordre, de tous les mots de toutes les
    // lignes, séparés par un espace simple — donc facile à reconstruire ici
    // avec un curseur qu'on avance mot par mot.
    const sentences = splitIntoSentencesWithOffsets(paragraph.text);
    const paragraphDisplayText = paragraph.text.trim();

    let cursor = 0;
    const totalWords = paragraph.lines.reduce((sum, line) => sum + line.words.length, 0);
    let wordIndex = 0;

    paragraph.lines.forEach((line) => {
      // Boîte englobante de la ligne (min/max des mots) — pour la
      // traduction plein document, qui recouvre une ligne entière plutôt
      // qu'un mot à la fois.
      let lineLeft = Infinity;
      let lineTop = Infinity;
      let lineRight = -Infinity;
      let lineBottom = -Infinity;

      line.words.forEach((word) => {
        const wordStart = cursor;
        const sentence = findSentenceAt(sentences, wordStart);

        const span = document.createElement("span");
        span.className = "text-block";
        if (word.confidence < state.ocrConfidenceThreshold) {
          span.classList.add("text-block-uncertain");
          span.title = "Reconnaissance incertaine — double-clique pour corriger le mot";
        }
        span.textContent = word.text;
        span.tabIndex = 0;
        span.dataset.word = word.text;
        span.dataset.sentence = sentence ? sentence.text : paragraphDisplayText;
        span.dataset.paragraph = paragraphDisplayText;
        span.dataset.source = "ocr";
        span.dataset.confidence = String(word.confidence);
        span.style.left = `${word.left}px`;
        span.style.top = `${word.top}px`;
        span.style.width = `${word.width}px`;
        span.style.height = `${word.height}px`;
        span.style.fontSize = `${word.height}px`;
        span.style.lineHeight = `${word.height}px`;

        attachHoverHandlers(span);
        textLayerEl.appendChild(span);

        lineLeft = Math.min(lineLeft, word.left);
        lineTop = Math.min(lineTop, word.top);
        lineRight = Math.max(lineRight, word.left + word.width);
        lineBottom = Math.max(lineBottom, word.top + word.height);

        // Avance le curseur exactement comme paragraph.text a été
        // construit (lines.map(l => l.text).join(" "), et
        // l.text = words.map(w => w.text).join(" ")) : un espace après
        // chaque mot, sauf après le tout dernier mot du paragraphe.
        wordIndex += 1;
        cursor += word.text.length;
        if (wordIndex < totalWords) cursor += 1;
      });

      if (line.words.length) {
        overlayLines.push({
          text: line.text,
          left: lineLeft,
          top: lineTop,
          width: lineRight - lineLeft,
          height: lineBottom - lineTop,
        });
      }
    });
  });

  return overlayLines;
}

// Correction manuelle d'un mot OCR incertain (double-clic) — voir
// "traduction incertaine avec correction manuelle" dans docs/handoff-technique.md.
function startWordCorrection(span) {
  const input = document.createElement("input");
  input.type = "text";
  input.className = "word-correction-input";
  input.value = span.dataset.word;
  input.style.left = span.style.left;
  input.style.top = span.style.top;
  input.style.width = `${Math.max(parseFloat(span.style.width) || 0, 48)}px`;
  input.style.height = span.style.height;
  input.style.fontSize = span.style.fontSize;

  const commit = () => {
    const corrected = input.value.trim() || span.dataset.word;
    span.textContent = corrected;
    span.dataset.word = corrected;
    span.classList.remove("text-block-uncertain");
    span.removeAttribute("title");
    input.replaceWith(span);
  };
  const cancel = () => input.replaceWith(span);

  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      commit();
    } else if (event.key === "Escape") {
      event.preventDefault();
      cancel();
    }
  });
  input.addEventListener("blur", commit);

  span.replaceWith(input);
  input.focus();
  input.select();
}

// Découpe un texte en phrases en gardant la position exacte (début/fin en
// caractères) de chacune dans ce texte — condition nécessaire pour pouvoir
// ensuite rattacher n'importe quel mot à SA phrase par simple comparaison
// de position, sans dérive possible. Voir "Fiabilité mot/phrase/paragraphe"
// dans docs/handoff-technique.md.
export function splitIntoSentencesWithOffsets(text) {
  const sentences = [];
  const boundaryRegex = /[.!?]+(?=\s|$)/g;
  let start = 0;
  let match;
  while ((match = boundaryRegex.exec(text)) !== null) {
    const end = match.index + match[0].length;
    sentences.push({ text: text.slice(start, end).trim(), start, end });
    start = end;
  }
  if (start < text.length) {
    sentences.push({ text: text.slice(start).trim(), start, end: text.length });
  }
  return sentences.length ? sentences : [{ text: text.trim(), start: 0, end: text.length }];
}

// Retrouve la phrase à laquelle appartient une position (en caractères)
// donnée — dernier repli sur la dernière phrase si l'arrondi de fin de
// texte ne tombe pas exactement dans un intervalle.
export function findSentenceAt(sentences, offset) {
  return sentences.find((s) => offset >= s.start && offset < s.end) || sentences[sentences.length - 1] || null;
}

// Déclenche la traduction au survol (souris, PC) ET au clic/tap (souris ET
// tactile — voir "Support tactile" dans docs/handoff-technique.md : sur
// téléphone/tablette il n'y a pas de "survol" possible, mouseenter/mouseleave
// ne se déclenchent pas de façon fiable (souvent jamais) sur un tap. "click"
// se déclenche de façon uniforme aussi bien pour un clic souris que pour un
// tap tactile — c'est donc lui qui sert de déclencheur universel, en plus
// (et pas à la place) du survol qui reste utile sur PC.
export function attachHoverHandlers(span) {
  span.addEventListener("mouseenter", () => {
    if (state.currentMode === "selection") return;
    clearTimeout(state.hoverTimer);
    state.hoverTimer = setTimeout(() => triggerTranslation(getTextForMode(span), span), HOVER_DEBOUNCE_MS);
  });
  span.addEventListener("mouseleave", () => clearTimeout(state.hoverTimer));
  span.addEventListener("keydown", (event) => {
    if (state.currentMode === "selection") return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      triggerTranslation(getTextForMode(span), span);
    }
  });
  // Déclencheur tactile/clic : en mode "sélection", on laisse la sélection
  // de texte native faire son travail (voir plus bas et style.css) plutôt
  // que de traduire un mot isolé au tap.
  span.addEventListener("click", (event) => {
    if (state.currentMode === "selection") return;
    event.stopPropagation(); // ne pas déclencher aussi le listener "click" global qui ferme la bulle
    clearTimeout(state.hoverTimer);
    triggerTranslation(getTextForMode(span), span);
  });
  if (span.dataset.source === "ocr") {
    span.addEventListener("dblclick", (event) => {
      event.stopPropagation();
      startWordCorrection(span);
    });
  }
}
