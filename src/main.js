// Étape 1 (lecteur PDF de base) + Étape 2 (traduction interactive) —
// voir docs/handoff-technique.md pour la roadmap complète.
//
// Traduction : 100% côté client via src/translate.js. Quatre modes :
// mot / phrase / paragraphe (au survol) et sélection libre (surligner un
// passage puis cliquer "Traduire").

import { translateText, loadEngine, isEngineReady, LANGUAGES } from "./translate.js";

pdfjsLib.GlobalWorkerOptions.workerSrc =
  "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";

const HOVER_DEBOUNCE_MS = 200;
const TRANSLATE_TIMEOUT_MS = 20000; // filet de sécurité : jamais bloqué en silence

const fileInput = document.getElementById("file-input");
const canvas = document.getElementById("pdf-canvas");
const ctx = canvas.getContext("2d");
const prevBtn = document.getElementById("prev");
const nextBtn = document.getElementById("next");
const pageInfo = document.getElementById("page-info");
const emptyState = document.getElementById("empty-state");
const pageContainer = document.getElementById("page-container");
const textLayer = document.getElementById("text-layer");
const bubble = document.getElementById("translation-bubble");
const sourceLangSelect = document.getElementById("source-lang");
const targetLangSelect = document.getElementById("target-lang");
const modeSelect = document.getElementById("hover-mode");
const loadEngineBtn = document.getElementById("load-engine-btn");
const engineStatus = document.getElementById("engine-status");
const engineProgressBar = document.getElementById("engine-progress-bar");
const engineStatusText = document.getElementById("engine-status-text");
const selectionButton = document.getElementById("selection-button");

let pdfDoc = null;
let currentPage = 1;
let hoverTimer = null;
let currentMode = "word";

populateLanguageSelects();
restoreLanguagePrefs();

// --- Import PDF -----------------------------------------------------------
fileInput.addEventListener("change", async (event) => {
  const file = event.target.files[0];
  if (!file) return;

  try {
    const arrayBuffer = await file.arrayBuffer();
    pdfDoc = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
    currentPage = 1;

    emptyState.hidden = true;
    pageContainer.hidden = false;
    prevBtn.disabled = false;
    nextBtn.disabled = false;

    await renderPage(currentPage);
  } catch (err) {
    console.error("Erreur de lecture du PDF :", err);
    pageInfo.textContent = "Erreur de lecture du PDF (détail dans la console, F12)";
  }
});

prevBtn.addEventListener("click", () => {
  if (pdfDoc && currentPage > 1) {
    currentPage -= 1;
    renderPage(currentPage);
  }
});
nextBtn.addEventListener("click", () => {
  if (pdfDoc && currentPage < pdfDoc.numPages) {
    currentPage += 1;
    renderPage(currentPage);
  }
});

async function renderPage(num) {
  hideBubble();
  hideSelectionButton();

  const page = await pdfDoc.getPage(num);
  const scale = 1.5;
  const viewport = page.getViewport({ scale });

  canvas.width = viewport.width;
  canvas.height = viewport.height;
  pageContainer.style.width = viewport.width + "px";
  pageContainer.style.height = viewport.height + "px";

  await page.render({ canvasContext: ctx, viewport }).promise;
  await renderTextLayer(page, viewport);

  pageInfo.textContent = `Page ${num} / ${pdfDoc.numPages}`;
}

// --- Couche de texte : mots réels (transparents) positionnés sur le canvas,
// regroupés en phrases et paragraphes pour les 3 modes de survol -----------
async function renderTextLayer(page, viewport) {
  textLayer.innerHTML = "";
  textLayer.style.width = viewport.width + "px";
  textLayer.style.height = viewport.height + "px";

  const textContent = await page.getTextContent();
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
    const paragraphText = paragraph.lines
      .map((l) => l.str)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
    const sentences = splitIntoSentences(paragraphText);

    let sentenceIndex = 0;
    let wordsLeftInSentence = countWords(sentences[0]);

    paragraph.lines.forEach((line) => {
      const tokens = line.str.split(/(\s+)/); // on garde les espaces pour le positionnement
      const totalChars = line.str.length || 1;
      let cursorX = line.left;

      tokens.forEach((token) => {
        const tokenWidth = (token.length / totalChars) * line.width;

        if (token.trim()) {
          while (wordsLeftInSentence <= 0 && sentenceIndex < sentences.length - 1) {
            sentenceIndex += 1;
            wordsLeftInSentence = countWords(sentences[sentenceIndex]);
          }

          const span = document.createElement("span");
          span.className = "text-block";
          span.textContent = token;
          span.tabIndex = 0;
          span.dataset.word = token;
          span.dataset.sentence = sentences[sentenceIndex] || paragraphText;
          span.dataset.paragraph = paragraphText;
          span.style.left = `${cursorX}px`;
          span.style.top = `${line.top}px`;
          span.style.width = `${tokenWidth}px`;
          span.style.height = `${line.height}px`;
          span.style.fontSize = `${line.height}px`;
          span.style.lineHeight = `${line.height}px`;

          attachHoverHandlers(span);
          textLayer.appendChild(span);

          wordsLeftInSentence -= 1;
        }

        cursorX += tokenWidth;
      });
    });
  });
}

function splitIntoSentences(text) {
  const parts = text
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return parts.length ? parts : [text];
}

function countWords(text) {
  return text ? text.split(/\s+/).filter(Boolean).length : 0;
}

function attachHoverHandlers(span) {
  span.addEventListener("mouseenter", () => {
    if (currentMode === "selection") return;
    clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => triggerTranslation(getTextForMode(span), span), HOVER_DEBOUNCE_MS);
  });
  span.addEventListener("mouseleave", () => clearTimeout(hoverTimer));
  span.addEventListener("keydown", (event) => {
    if (currentMode === "selection") return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      triggerTranslation(getTextForMode(span), span);
    }
  });
}

function getTextForMode(span) {
  if (currentMode === "sentence") return span.dataset.sentence;
  if (currentMode === "paragraph") return span.dataset.paragraph;
  return span.dataset.word;
}

// --- Mode de traduction ----------------------------------------------------
modeSelect.addEventListener("change", () => {
  currentMode = modeSelect.value;
  hideBubble();
  hideSelectionButton();
  textLayer.classList.toggle("selection-mode", currentMode === "selection");
});

// --- Mode "sélection libre" -------------------------------------------------
document.addEventListener("mouseup", () => {
  if (currentMode !== "selection") return;
  const selection = window.getSelection();
  const text = selection.toString().trim();

  if (!text || !selection.anchorNode || !textLayer.contains(selection.anchorNode)) {
    hideSelectionButton();
    return;
  }
  showSelectionButton(selection, text);
});

function showSelectionButton(selection, text) {
  const range = selection.getRangeAt(0);
  const rect = range.getBoundingClientRect();
  const containerRect = pageContainer.getBoundingClientRect();

  selectionButton.style.left = `${rect.left - containerRect.left}px`;
  selectionButton.style.top = `${rect.bottom - containerRect.top + 6}px`;
  selectionButton.hidden = false;
  selectionButton.onclick = () => {
    triggerTranslation(text, selectionButton);
    hideSelectionButton();
  };
}

function hideSelectionButton() {
  selectionButton.hidden = true;
}

// Fermeture de la bulle : clic ailleurs, touche Échap, ou survol d'un
// autre bloc (triggerTranslation() remplace alors le contenu de la bulle).
document.addEventListener("click", (event) => {
  const clickedInsideBubble = bubble.contains(event.target);
  const clickedTextBlock = event.target.classList?.contains("text-block");
  const clickedSelectionBtn = event.target === selectionButton;
  if (!clickedInsideBubble && !clickedTextBlock && !clickedSelectionBtn) {
    hideBubble();
  }
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") hideBubble();
});

// --- Traduction (avec filet de sécurité : jamais bloqué indéfiniment) -----
async function triggerTranslation(text, anchorEl) {
  if (!text || !text.trim()) return;
  const sourceLang = sourceLangSelect.value;
  const targetLang = targetLangSelect.value;

  positionBubbleNear(anchorEl);
  bubble.hidden = false;
  bubble.classList.remove("bubble-error");
  bubble.textContent = "Traduction…";

  try {
    if (!isEngineReady(sourceLang, targetLang)) {
      bubble.textContent = "Chargement du moteur de traduction (une seule fois)…";
      await loadEngine(sourceLang, targetLang, (progress) => {
        setEngineStatus(progress);
        bubble.textContent = `Téléchargement du moteur de traduction… ${Math.round(progress)}%`;
      });
      engineStatusText.textContent = "Moteur de traduction prêt ✅";
      setTimeout(() => (engineStatus.hidden = true), 1500);
    }

    bubble.textContent = "Traduction…";
    const translated = await withTimeout(
      translateText(text, sourceLang, targetLang),
      TRANSLATE_TIMEOUT_MS,
      `La traduction dépasse ${TRANSLATE_TIMEOUT_MS / 1000}s — vérifie la console (F12) pour le détail.`
    );
    bubble.textContent = translated || "(traduction vide)";
  } catch (err) {
    console.error("Traduction indisponible :", err);
    bubble.textContent = err?.message || "Traduction indisponible pour le moment.";
    bubble.classList.add("bubble-error");
  }
}

function withTimeout(promise, ms, timeoutMessage) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(timeoutMessage)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function positionBubbleNear(el) {
  const rect = el.getBoundingClientRect();
  const containerRect = pageContainer.getBoundingClientRect();
  bubble.style.left = `${rect.left - containerRect.left}px`;
  bubble.style.top = `${rect.bottom - containerRect.top + 6}px`;
}

function hideBubble() {
  bubble.hidden = true;
}

// --- Chargement explicite du moteur (bouton "Activer la traduction") ------
loadEngineBtn.addEventListener("click", async () => {
  loadEngineBtn.disabled = true;
  engineStatus.hidden = false;
  engineStatusText.textContent = "Démarrage du téléchargement…";
  engineProgressBar.style.width = "0%";

  try {
    await loadEngine(sourceLangSelect.value, targetLangSelect.value, (progress) =>
      setEngineStatus(progress)
    );
    engineStatusText.textContent = "Moteur de traduction prêt ✅";
    setTimeout(() => (engineStatus.hidden = true), 2000);
  } catch (err) {
    console.error("Échec du chargement du moteur de traduction :", err);
    engineStatusText.textContent = "Échec du chargement — détail dans la console (F12).";
  } finally {
    loadEngineBtn.disabled = false;
  }
});

function setEngineStatus(progress) {
  engineStatus.hidden = false;
  const pct = Math.min(100, Math.max(0, progress));
  engineProgressBar.style.width = `${pct}%`;
  engineStatusText.textContent = `Téléchargement du moteur de traduction… ${Math.round(pct)}%`;
}

// --- Préférences de langue (localStorage — voir UserSettings dans
// docs/handoff-technique.md) ------------------------------------------------
function populateLanguageSelects() {
  Object.entries(LANGUAGES).forEach(([code, { label }]) => {
    sourceLangSelect.appendChild(new Option(label, code));
    targetLangSelect.appendChild(new Option(label, code));
  });
  sourceLangSelect.value = "en";
  targetLangSelect.value = "fr";

  sourceLangSelect.addEventListener("change", saveLanguagePrefs);
  targetLangSelect.addEventListener("change", saveLanguagePrefs);
}

function saveLanguagePrefs() {
  try {
    localStorage.setItem(
      "lectio:lang-prefs",
      JSON.stringify({ source: sourceLangSelect.value, target: targetLangSelect.value })
    );
  } catch {
    // localStorage indisponible (mode privé, etc.) : préférence de confort
    // seulement, on ignore l'erreur.
  }
}

function restoreLanguagePrefs() {
  try {
    const raw = localStorage.getItem("lectio:lang-prefs");
    if (!raw) return;
    const { source, target } = JSON.parse(raw);
    if (source in LANGUAGES) sourceLangSelect.value = source;
    if (target in LANGUAGES) targetLangSelect.value = target;
  } catch {
    // idem
  }
}
