// Étape 1 (lecteur PDF de base) + Étape 2 (traduction interactive) +
// Étape 3 (OCR) + Étape 4 (bibliothèque, surlignages, réglages) —
// voir docs/handoff-technique.md pour la roadmap complète.
//
// Traduction : 100% côté client via src/translate.js. Quatre modes :
// mot / phrase / paragraphe (au survol) et sélection libre (surligner un
// passage puis cliquer "Traduire").

import { translateText, loadEngine, isEngineReady, LANGUAGES } from "./translate.js";
import { recognizeCanvas } from "./ocr.js";
import {
  saveDocument,
  getDocument,
  listDocuments,
  deleteDocument,
  clearLibrary,
  saveDocumentFile,
  getDocumentFile,
  addHighlight,
  listHighlights,
  deleteHighlight,
  getSetting,
  saveSetting,
} from "./db.js";

// Sous ce seuil : mot OCR marqué "incertain" (abaissé de 70 à 60 le
// 09/09/2026 : Tesseract donne des scores de confiance assez conservateurs
// même sur du texte correctement reconnu, surtout sur des photos — 70
// soulignait presque tout. Vraie limite de qualité d'image à part, pas un
// bug — voir "Verdict de faisabilité" dans docs/handoff-technique.md.)
// Rendu réglable par l'utilisateur à l'étape 4 (panneau "Réglages") — valeur
// initiale restaurée depuis IndexedDB juste après, dès que possible.
let OCR_CONFIDENCE_THRESHOLD = 60;
getSetting("ocrConfidenceThreshold", OCR_CONFIDENCE_THRESHOLD).then((value) => {
  OCR_CONFIDENCE_THRESHOLD = value;
});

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
const bubbleText = document.getElementById("bubble-text");
const bubbleHighlightBtn = document.getElementById("bubble-highlight-btn");
const sourceLangSelect = document.getElementById("source-lang");
const targetLangSelect = document.getElementById("target-lang");
const modeSelect = document.getElementById("hover-mode");
const loadEngineBtn = document.getElementById("load-engine-btn");
const engineStatus = document.getElementById("engine-status");
const engineProgressBar = document.getElementById("engine-progress-bar");
const engineStatusText = document.getElementById("engine-status-text");
const selectionButton = document.getElementById("selection-button");
const libraryBtn = document.getElementById("library-btn");
const highlightsBtn = document.getElementById("highlights-btn");
const settingsBtn = document.getElementById("settings-btn");
const sidePanel = document.getElementById("side-panel");
const sidePanelTitle = document.getElementById("side-panel-title");
const sidePanelBody = document.getElementById("side-panel-body");
const sidePanelClose = document.getElementById("side-panel-close");

let pdfDoc = null;
let currentPage = 1;
let hoverTimer = null;
let currentMode = "word";
let currentDocumentId = null; // id du document ouvert (bibliothèque, étape 4)
let currentDocMeta = null; // métadonnées en mémoire, synchronisées avec IndexedDB
let lastTranslation = null; // { sourceText, translatedText, sourceLang, targetLang, page } — pour "☆ Surligner"

populateLanguageSelects();
restoreLanguagePrefs();

// --- PWA : installabilité + préchargement hors-ligne (étape 5) -----------
// L'enregistrement échoue silencieusement si l'app est ouverte en simple
// double-clic (file://) plutôt que servie en http(s) — normal, les
// navigateurs interdisent les service workers hors contexte sécurisé.
// Voir "Lancer le projet" dans README.md (Live Server, ou le vrai
// déploiement web) et docs/handoff-technique.md — section "Étape 5".
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker
      .register("./sw.js")
      .catch((err) => console.warn("Service worker non enregistré (normal en file://) :", err));
  });
}

// Précharge silencieusement les modèles anglais↔français dès que l'app
// tourne réellement installée (comme les packs de langue téléchargés une
// fois à l'installation dans les apps de lecture hors-ligne — voir
// docs/handoff-technique.md, "Étape 5"). Volontairement PAS déclenché sur
// une simple visite web classique : quelqu'un qui ouvre juste la page
// n'a pas forcément envie de télécharger ~150 Mo sans le demander — voir
// "Mise à jour 1" dans docs/handoff-technique.md sur le coût du
// téléchargement à la demande.
let modelsPrewarmed = false;
async function prewarmDefaultModels() {
  if (modelsPrewarmed) return;
  modelsPrewarmed = true;

  try {
    if (!isEngineReady("en", "fr")) {
      showStatusBar("Préparation du mode hors-ligne (anglais ↔ français)…", 0);
      await loadEngine("en", "fr", (progress) =>
        showStatusBar(`Préparation du mode hors-ligne (anglais ↔ français)… ${Math.round(progress)}%`, progress)
      );
    }
    if (!isEngineReady("fr", "en")) {
      showStatusBar("Préparation du mode hors-ligne (français ↔ anglais)…", 0);
      await loadEngine("fr", "en", (progress) =>
        showStatusBar(`Préparation du mode hors-ligne (français ↔ anglais)… ${Math.round(progress)}%`, progress)
      );
    }
    hideStatusBar();
  } catch (err) {
    console.error("Préchargement des modèles hors-ligne impossible :", err);
    hideStatusBar();
  }
}

// L'app est déjà installée et tourne en mode autonome (fenêtre sans barre
// d'adresse) : on précharge dès l'ouverture.
if (window.matchMedia("(display-mode: standalone)").matches) {
  prewarmDefaultModels();
}
// L'utilisateur vient d'installer l'app : signal explicite qu'il compte
// s'en servir sérieusement (hors-ligne compris).
window.addEventListener("appinstalled", prewarmDefaultModels);

// --- Import PDF -----------------------------------------------------------
fileInput.addEventListener("change", async (event) => {
  const file = event.target.files[0];
  if (!file) return;

  try {
    const arrayBuffer = await file.arrayBuffer();
    // Deux copies indépendantes : pdf.js peut transférer/détacher le buffer
    // qu'on lui passe (transfert vers son worker) — on ne réutilise donc
    // jamais le même ArrayBuffer pour l'affichage et pour la sauvegarde.
    const bufferForPdf = arrayBuffer.slice(0);
    const bufferForStorage = arrayBuffer.slice(0);

    pdfDoc = await pdfjsLib.getDocument({ data: bufferForPdf }).promise;
    currentPage = 1;

    currentDocumentId = crypto.randomUUID();
    currentDocMeta = {
      id: currentDocumentId,
      title: file.name,
      numPages: pdfDoc.numPages,
      lastPage: 1,
      createdAt: Date.now(),
      lastOpenedAt: Date.now(),
    };

    emptyState.hidden = true;
    pageContainer.hidden = false;
    prevBtn.disabled = false;
    nextBtn.disabled = false;

    await renderPage(currentPage);

    // Sauvegarde en bibliothèque (étape 4) — en arrière-plan, ne bloque pas
    // la lecture : un échec ici (quota, mode privé…) ne doit pas empêcher
    // de lire le document qu'on vient d'ouvrir.
    saveDocument(currentDocMeta).catch((err) =>
      console.error("Sauvegarde du document dans la bibliothèque impossible :", err)
    );
    saveDocumentFile(currentDocumentId, bufferForStorage).catch((err) =>
      console.error("Sauvegarde du fichier PDF dans la bibliothèque impossible :", err)
    );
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
  hideStatusBar();

  const page = await pdfDoc.getPage(num);
  const scale = 1.5;
  const viewport = page.getViewport({ scale });

  canvas.width = viewport.width;
  canvas.height = viewport.height;
  pageContainer.style.width = viewport.width + "px";
  pageContainer.style.height = viewport.height + "px";

  await page.render({ canvasContext: ctx, viewport }).promise;

  const textContent = await page.getTextContent();
  const hasNativeText = textContent.items.some((item) => item.str && item.str.trim());

  textLayer.innerHTML = "";
  textLayer.style.width = viewport.width + "px";
  textLayer.style.height = viewport.height + "px";

  if (hasNativeText) {
    renderNativeTextLayer(textContent, viewport);
  } else {
    // Pas de texte natif → probablement une page scannée : on passe à
    // l'OCR (étape 3, voir docs/handoff-technique.md).
    await renderOcrTextLayer();
  }

  pageInfo.textContent = `Page ${num} / ${pdfDoc.numPages}`;

  // Progression de lecture (bibliothèque, étape 4) — couvre les trois cas
  // d'appel de renderPage() : import, navigation ◀/▶, ouverture depuis la
  // bibliothèque, puisque currentDocMeta est déjà à jour dans chaque cas.
  if (currentDocMeta && currentDocumentId) {
    currentDocMeta.lastPage = num;
    currentDocMeta.lastOpenedAt = Date.now();
    saveDocument(currentDocMeta).catch((err) =>
      console.error("Mise à jour de la progression de lecture impossible :", err)
    );
  }
}

// --- Couche de texte (PDF avec texte natif) : mots réels (transparents)
// positionnés sur le canvas, regroupés en phrases et paragraphes pour les
// 3 modes de survol ---------------------------------------------------------
function renderNativeTextLayer(textContent, viewport) {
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
          textLayer.appendChild(span);
        }

        withinLineOffset += token.length;
        cursorX += tokenWidth;
      });
    });
  });
}

// --- Couche de texte (page scannée, sans texte natif) : OCR via
// Tesseract.js, avec confiance par mot et correction manuelle -------------
async function renderOcrTextLayer() {
  showStatusBar("Reconnaissance de texte (OCR) en cours…", 0);

  let paragraphs = [];
  try {
    paragraphs = await recognizeCanvas(canvas, sourceLangSelect.value, (progress) => {
      showStatusBar(`Reconnaissance de texte (OCR) en cours… ${Math.round(progress)}%`, progress);
    });
  } catch (err) {
    console.error("Échec de l'OCR :", err);
    showStatusBar("Échec de la reconnaissance de texte (OCR) — détail dans la console (F12).", 100, true);
    return;
  }

  if (!paragraphs.length) {
    showStatusBar(
      "Aucun texte détecté sur cette page (image sans texte, ou reconnaissance trop incertaine).",
      100,
      true
    );
    return;
  }

  hideStatusBar();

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
      line.words.forEach((word) => {
        const wordStart = cursor;
        const sentence = findSentenceAt(sentences, wordStart);

        const span = document.createElement("span");
        span.className = "text-block";
        if (word.confidence < OCR_CONFIDENCE_THRESHOLD) {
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
        textLayer.appendChild(span);

        // Avance le curseur exactement comme paragraph.text a été
        // construit (lines.map(l => l.text).join(" "), et
        // l.text = words.map(w => w.text).join(" ")) : un espace après
        // chaque mot, sauf après le tout dernier mot du paragraphe.
        wordIndex += 1;
        cursor += word.text.length;
        if (wordIndex < totalWords) cursor += 1;
      });
    });
  });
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
function splitIntoSentencesWithOffsets(text) {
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
function findSentenceAt(sentences, offset) {
  return sentences.find((s) => offset >= s.start && offset < s.end) || sentences[sentences.length - 1] || null;
}

// Déclenche la traduction au survol (souris, PC) ET au clic/tap (souris ET
// tactile — voir "Support tactile" dans docs/handoff-technique.md : sur
// téléphone/tablette il n'y a pas de "survol" possible, mouseenter/mouseleave
// ne se déclenchent pas de façon fiable (souvent jamais) sur un tap. "click"
// se déclenche de façon uniforme aussi bien pour un clic souris que pour un
// tap tactile — c'est donc lui qui sert de déclencheur universel, en plus
// (et pas à la place) du survol qui reste utile sur PC.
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
  // Déclencheur tactile/clic : en mode "sélection", on laisse la sélection
  // de texte native faire son travail (voir plus bas et style.css) plutôt
  // que de traduire un mot isolé au tap.
  span.addEventListener("click", (event) => {
    if (currentMode === "selection") return;
    event.stopPropagation(); // ne pas déclencher aussi le listener "click" global qui ferme la bulle
    clearTimeout(hoverTimer);
    triggerTranslation(getTextForMode(span), span);
  });
  if (span.dataset.source === "ocr") {
    span.addEventListener("dblclick", (event) => {
      event.stopPropagation();
      startWordCorrection(span);
    });
  }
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
// "selectionchange" (plutôt que "mouseup") est l'événement fiable pour
// détecter la fin d'une sélection de texte quel que soit l'appareil :
// souris (glisser-déposer), tactile (appui long puis glisser les poignées
// de sélection), ou clavier (Maj + flèches). "mouseup" ne se déclenche pas
// du tout pour une sélection tactile — c'est ce qui empêchait le mode
// "sélection libre" de fonctionner sur téléphone. "selectionchange" se
// déclenche en continu pendant qu'on ajuste la sélection : on debounce
// pour ne réagir qu'une fois le geste terminé — voir "Support tactile"
// dans docs/handoff-technique.md.
let selectionCheckTimer = null;
document.addEventListener("selectionchange", () => {
  if (currentMode !== "selection") return;
  clearTimeout(selectionCheckTimer);
  selectionCheckTimer = setTimeout(() => {
    const selection = window.getSelection();
    const text = selection.toString().trim();

    if (!text || !selection.anchorNode || !textLayer.contains(selection.anchorNode)) {
      hideSelectionButton();
      return;
    }
    showSelectionButton(selection, text);
  }, 150);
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
  if (event.key === "Escape") {
    hideBubble();
    closeSidePanel();
  }
});

// --- Traduction (avec filet de sécurité : jamais bloqué indéfiniment) -----
async function triggerTranslation(text, anchorEl) {
  if (!text || !text.trim()) return;
  const sourceLang = sourceLangSelect.value;
  const targetLang = targetLangSelect.value;

  positionBubbleNear(anchorEl);
  bubble.hidden = false;
  bubble.classList.remove("bubble-error");
  bubbleText.textContent = "Traduction…";
  // Réinitialisé à chaque traduction — le bouton ne réapparaît que si
  // celle-ci réussit vraiment (voir plus bas) et qu'un document est ouvert.
  bubbleHighlightBtn.hidden = true;
  bubbleHighlightBtn.disabled = false;
  bubbleHighlightBtn.textContent = "☆ Surligner";
  lastTranslation = null;

  try {
    if (!isEngineReady(sourceLang, targetLang)) {
      bubbleText.textContent = "Chargement du moteur de traduction (une seule fois)…";
      await loadEngine(sourceLang, targetLang, (progress) => {
        setEngineStatus(progress);
        bubbleText.textContent = `Téléchargement du moteur de traduction… ${Math.round(progress)}%`;
      });
      engineStatusText.textContent = "Moteur de traduction prêt ✅";
      setTimeout(() => (engineStatus.hidden = true), 1500);
    }

    bubbleText.textContent = "Traduction…";
    const translated = await withTimeout(
      translateText(text, sourceLang, targetLang),
      TRANSLATE_TIMEOUT_MS,
      `La traduction dépasse ${TRANSLATE_TIMEOUT_MS / 1000}s — vérifie la console (F12) pour le détail.`
    );
    bubbleText.textContent = translated || "(traduction vide)";

    // Surlignage (étape 4) : seulement si la traduction a vraiment abouti
    // et qu'elle appartient à un document (pas de surlignage "hors sol").
    if (translated && currentDocumentId) {
      lastTranslation = {
        sourceText: text,
        translatedText: translated,
        sourceLang,
        targetLang,
        page: currentPage,
      };
      bubbleHighlightBtn.hidden = false;
    }
  } catch (err) {
    console.error("Traduction indisponible :", err);
    bubbleText.textContent = err?.message || "Traduction indisponible pour le moment.";
    bubble.classList.add("bubble-error");
  }
}

// Bouton "☆ Surligner" dans la bulle — enregistre la traduction affichée
// comme surlignage du document courant (voir "Surlignages" dans
// docs/handoff-technique.md).
bubbleHighlightBtn.addEventListener("click", async (event) => {
  event.stopPropagation(); // ne pas fermer la bulle (voir listener "click" sur document)
  if (!lastTranslation || !currentDocumentId) return;

  bubbleHighlightBtn.disabled = true;
  try {
    await addHighlight({
      id: crypto.randomUUID(),
      documentId: currentDocumentId,
      page: lastTranslation.page,
      sourceText: lastTranslation.sourceText,
      translatedText: lastTranslation.translatedText,
      sourceLang: lastTranslation.sourceLang,
      targetLang: lastTranslation.targetLang,
      createdAt: Date.now(),
    });
    bubbleHighlightBtn.textContent = "★ Surligné";
  } catch (err) {
    console.error("Impossible d'enregistrer le surlignage :", err);
    bubbleHighlightBtn.disabled = false;
  }
});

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

// Barre de statut générique (réutilisée par l'OCR — voir renderOcrTextLayer)
function showStatusBar(message, progress = null, isError = false) {
  engineStatus.hidden = false;
  engineStatus.classList.toggle("status-error", isError);
  if (progress !== null) {
    engineProgressBar.style.width = `${Math.min(100, Math.max(0, progress))}%`;
  }
  engineStatusText.textContent = message;
}

function hideStatusBar() {
  engineStatus.hidden = true;
  engineStatus.classList.remove("status-error");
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

// --- Panneau latéral : bibliothèque, surlignages, réglages (étape 4) ------
// Un seul panneau générique, dont le contenu est reconstruit selon le
// bouton cliqué — plutôt que trois panneaux séparés, pour rester proche du
// "Panneau d'actions" unique visible dans la maquette "App Shell".
sidePanelClose.addEventListener("click", closeSidePanel);
libraryBtn.addEventListener("click", () => openSidePanel("library"));
highlightsBtn.addEventListener("click", () => openSidePanel("highlights"));
settingsBtn.addEventListener("click", () => openSidePanel("settings"));

function closeSidePanel() {
  sidePanel.hidden = true;
}

async function openSidePanel(kind) {
  sidePanel.hidden = false;
  if (kind === "library") {
    sidePanelTitle.textContent = "Bibliothèque";
    await renderLibraryPanel();
  } else if (kind === "highlights") {
    sidePanelTitle.textContent = "Surlignages";
    await renderHighlightsPanel();
  } else {
    sidePanelTitle.textContent = "Réglages";
    renderSettingsPanel();
  }
}

// Échappe le texte inséré via innerHTML (titres de fichiers, contenu
// traduit) — évite qu'un nom de fichier ou une traduction contenant des
// caractères spéciaux ne casse le balisage du panneau.
function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str ?? "";
  return div.innerHTML;
}

async function renderLibraryPanel() {
  sidePanelBody.innerHTML = "";
  const docs = await listDocuments();

  if (!docs.length) {
    sidePanelBody.innerHTML =
      '<p class="panel-empty">Aucun document pour l\'instant. Importe un PDF pour qu\'il apparaisse ici.</p>';
    return;
  }

  docs.forEach((doc) => {
    const item = document.createElement("div");
    item.className = "library-item";
    item.innerHTML = `
      <div class="library-item-info">
        <p class="library-item-title">${escapeHtml(doc.title)}</p>
        <p class="library-item-meta">Page ${doc.lastPage || 1} / ${doc.numPages}</p>
      </div>
      <div class="library-item-actions">
        <button type="button" class="panel-btn" data-action="open">Ouvrir</button>
        <button type="button" class="panel-btn panel-btn-danger" data-action="delete">Supprimer</button>
      </div>
    `;
    item.querySelector('[data-action="open"]').addEventListener("click", () => openDocumentFromLibrary(doc.id));
    item.querySelector('[data-action="delete"]').addEventListener("click", async () => {
      await deleteDocument(doc.id);
      if (currentDocumentId === doc.id) {
        currentDocumentId = null;
        currentDocMeta = null;
      }
      await renderLibraryPanel();
    });
    sidePanelBody.appendChild(item);
  });
}

async function openDocumentFromLibrary(id) {
  try {
    const meta = await getDocument(id);
    const buffer = await getDocumentFile(id);
    if (!meta || !buffer) return;

    pdfDoc = await pdfjsLib.getDocument({ data: buffer.slice(0) }).promise;
    currentDocumentId = id;
    currentDocMeta = meta;
    currentPage = meta.lastPage || 1;
    if (currentPage > pdfDoc.numPages) currentPage = 1;

    emptyState.hidden = true;
    pageContainer.hidden = false;
    prevBtn.disabled = false;
    nextBtn.disabled = false;

    closeSidePanel();
    await renderPage(currentPage); // met aussi à jour lastOpenedAt (voir renderPage)
  } catch (err) {
    console.error("Erreur d'ouverture du document depuis la bibliothèque :", err);
  }
}

async function renderHighlightsPanel() {
  sidePanelBody.innerHTML = "";

  if (!currentDocumentId) {
    sidePanelBody.innerHTML = '<p class="panel-empty">Ouvre un document pour voir ses surlignages.</p>';
    return;
  }

  const highlights = await listHighlights(currentDocumentId);
  if (!highlights.length) {
    sidePanelBody.innerHTML =
      '<p class="panel-empty">Aucun surlignage pour l\'instant. Traduis un passage puis clique sur "☆ Surligner" dans la bulle.</p>';
    return;
  }

  highlights.forEach((highlight) => {
    const item = document.createElement("div");
    item.className = "highlight-item";
    item.innerHTML = `
      <p class="highlight-source">${escapeHtml(highlight.sourceText)}</p>
      <p class="highlight-translated">${escapeHtml(highlight.translatedText)}</p>
      <div class="highlight-meta">
        <span>Page ${highlight.page}</span>
        <div class="library-item-actions">
          <button type="button" class="panel-btn" data-action="goto">Aller à la page</button>
          <button type="button" class="panel-btn panel-btn-danger" data-action="delete">Supprimer</button>
        </div>
      </div>
    `;
    item.querySelector('[data-action="goto"]').addEventListener("click", async () => {
      currentPage = highlight.page;
      closeSidePanel();
      await renderPage(currentPage);
    });
    item.querySelector('[data-action="delete"]').addEventListener("click", async () => {
      await deleteHighlight(highlight.id);
      await renderHighlightsPanel();
    });
    sidePanelBody.appendChild(item);
  });
}

function renderSettingsPanel() {
  sidePanelBody.innerHTML = "";

  const wrapper = document.createElement("div");
  wrapper.className = "settings-block";
  wrapper.innerHTML = `
    <label class="settings-label" for="ocr-threshold-input">
      Seuil de confiance OCR
    </label>
    <div class="settings-row">
      <input type="range" id="ocr-threshold-input" min="0" max="100" step="5" value="${OCR_CONFIDENCE_THRESHOLD}" />
      <span id="ocr-threshold-value">${OCR_CONFIDENCE_THRESHOLD}</span>
    </div>
    <p class="settings-hint">
      Sous ce seuil, un mot reconnu par OCR est souligné en pointillés comme "incertain".
      Diminue-le si l'OCR souligne trop de mots pourtant corrects ; augmente-le pour être plus strict.
    </p>
    <hr class="settings-divider" />
    <button type="button" id="clear-library-btn" class="panel-btn panel-btn-danger">
      Vider toute la bibliothèque
    </button>
    <p class="settings-hint">Supprime tous les documents, fichiers et surlignages sauvegardés sur cet appareil.</p>
  `;
  sidePanelBody.appendChild(wrapper);

  const input = wrapper.querySelector("#ocr-threshold-input");
  const valueLabel = wrapper.querySelector("#ocr-threshold-value");
  input.addEventListener("input", () => {
    valueLabel.textContent = input.value;
  });
  input.addEventListener("change", async () => {
    OCR_CONFIDENCE_THRESHOLD = Number(input.value);
    try {
      await saveSetting("ocrConfidenceThreshold", OCR_CONFIDENCE_THRESHOLD);
    } catch (err) {
      console.error("Sauvegarde du réglage OCR impossible :", err);
    }
  });

  wrapper.querySelector("#clear-library-btn").addEventListener("click", async () => {
    const confirmed = window.confirm(
      "Supprimer tous les documents, fichiers et surlignages de la bibliothèque ? Cette action est irréversible."
    );
    if (!confirmed) return;

    await clearLibrary();
    currentDocumentId = null;
    currentDocMeta = null;
    renderSettingsPanel();
  });
}
