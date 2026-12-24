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
import { loadEngine, friendlyTranslationError } from "./translate.js";
import { translateParagraphs } from "./protect.js";
import { saveSetting, getSetting } from "./db.js";
import { showStatusBar, hideStatusBar } from "./status-bar.js";
import { toast } from "./toast.js";
import { onGlossaryChange } from "./glossary.js";
import { findEmphasis } from "./emphasis.js";
import { budget, trackStep } from "./device.js";
import { keepReason } from "./keep.js";
import { buildPageModel } from "./paragraph-model.js";
import { evenSizes, pageGeometry, ensureFonts, hung, coverBox, composeParagraph } from "./overlay-compose.js";
import { appendMarked } from "./formula-chips.js";
const PREFETCH_AHEAD = budget.prefetchPages; // pages préparées en avance (voir device.js)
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
  document.body.classList.toggle("fulldoc-on", Boolean(enabled));
  dom.translateDocBtn.title = enabled ? "Revenir au texte d'origine (T)" : "Traduire toutes les pages (T)";
  dom.translateDocBtn.querySelector(".tool-name").textContent = enabled ? "Original" : "Traduire";

  if (enabled) {
    // Le mot touché en dernier n'est plus à sa place dans le texte traduit.
    if (document.activeElement?.closest(".text-layer")) document.activeElement.blur();
    document.querySelectorAll(".text-block.is-lit, .text-layer .is-lit").forEach((word) => word.classList.remove("is-lit"));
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
    const shown = showStatusBar("Langue modifiée : appuie sur « Traduire » pour retraduire le document.", 100);
    setTimeout(() => hideStatusBar(shown), 3500);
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

/** Traduction d'une page à refaire (mot corrigé, glossaire, texte ajouté) :
 *  une traduction en cours est abandonnée, elle part de l'ancien texte. */
export function invalidateTranslation(num) {
  const pState = state.pageState.get(num);
  if (!pState) return;
  pState.revision = (pState.revision || 0) + 1;
  pState.translated = null;
  pState.overlayLangKey = null;
  if (state.fullDocTranslationEnabled && pState.rendered) queueOverlay(num);
}

// Gras et italiques au milieu des phrases : repris juste après la traduction.
async function restyle(num, langKey, stillWanted) {
  const pState = state.pageState.get(num);
  const changed = await findEmphasis(pState.paragraphs, pState.translated, ...langKey.split(":"), stillWanted);
  if (!changed || !stillWanted()) return;
  evenSizes(pState, pageGeometry(pState), pState.translated);
  drawOverlay(num, false);
}

async function applyFullPageOverlay(num) {
  const doc = state.pdfDoc;
  const pState = state.pageState.get(num);
  if (!state.fullDocTranslationEnabled || !pState?.rendered || !pState.paragraphs.length) return;

  const langKey = overlayLangKey();
  const paragraphs = pState.paragraphs;
  const revision = pState.revision || 0;
  const stillWanted = () =>
    (pState.revision || 0) === revision && state.fullDocTranslationEnabled && doc === state.pdfDoc && overlayLangKey() === langKey && pState.rendered;

  await ensureFonts(paragraphs);
  if (!stillWanted()) return;

  // Déjà traduite dans cette paire de langues (retour sur la page, zoom,
  // changement de couleur) : simple re-dessin, sans repasser par le moteur.
  if (pState.overlayLangKey === langKey && pState.translated?.length === paragraphs.length) {
    evenSizes(pState, pageGeometry(pState), pState.translated);
    drawOverlay(num, false);
    await restyle(num, langKey, stillWanted);
    return;
  }

  const [sourceLang, targetLang] = langKey.split(":");
  let statusTimer = null;

  try {
    // Le traducteur n'est chargé que si une phrase n'a encore jamais été
    // traduite : un document déjà lu se rouvre traduit aussitôt.
    const onEngineNeeded = async () => {
      showStatusBar("Préparation du traducteur…", 0);
      await loadEngine(sourceLang, targetLang, (progress) =>
        showStatusBar(`Préparation du traducteur… ${Math.round(progress)} %`, progress)
      );
    };

    const page = pageGeometry(pState);
    pState.overlayEl.textContent = "";
    pState.overlayEl.hidden = false;
    // Un léger balayage signale tout de suite ce qui est en cours de
    // traduction, paragraphe par paragraphe.
    // Formules, code, tableaux de chiffres… restent tels quels : rien n'est
    // posé dessus (voir protect.js).
    paragraphs.forEach((paragraph, i) => {
      if (!keepReason(paragraph)) drawPending(pState, paragraph, i);
    });

    const translated = [];
    statusTimer = setTimeout(() => showStatusBar(`Traduction de la page ${num}…`, 0), 600);
    await trackStep(
      `traduction de la page ${num}`,
      translateParagraphs(paragraphs, sourceLang, targetLang, {
        onEngineNeeded,
        wanted: stillWanted, // désactivé, page libérée ou langue changée : on s'arrête proprement
        // Chaque paragraphe s'écrit dès qu'il est prêt.
        onEach: (text, i) => {
          translated.push(text);
          if (!dom.engineStatus.hidden) showStatusBar(`Traduction de la page ${num}…`, ((i + 1) / paragraphs.length) * 100);
          if (text != null) drawParagraph(pState, page, i, text, true);
        },
      })
    );
    clearTimeout(statusTimer);
    if (!stillWanted()) return;
    pState.translated = translated;
    pState.overlayLangKey = langKey;
    if (evenSizes(pState, page, translated)) drawOverlay(num, false);
    hideStatusBar();
    offerDownload();
    await restyle(num, langKey, stillWanted);
  } catch (err) {
    clearTimeout(statusTimer);
    console.error("Traduction plein document impossible :", err);
    setFullDocTranslation(false);
    showStatusBar(friendlyTranslationError(err), null, true);
  } finally {
    clearTimeout(statusTimer);
  }
}

// Une fois la première page traduite, on signale qu'on peut emporter le
// document traduit (sur téléphone, le bouton est petit) — une fois par document.
const offered = new Set();
function offerDownload() {
  const key = state.currentDocumentId || state.pdfDoc;
  if (offered.has(key)) return;
  offered.add(key);
  toast("Appui long : voir l'original", {
    action: "Télécharger",
    onAction: () => dom.exportBtn.click(),
    duration: 7000,
  });
}

// Glossaire modifié : les pages déjà traduites sont refaites (le moteur
// garde ses traductions en mémoire, seul le terme changé est remplacé).
onGlossaryChange(() => {
  prefetched.clear();
  state.pageState.forEach((_, num) => invalidateTranslation(num));
});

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
      if (!(await translateParagraphs(model, sourceLang, targetLang, { wanted }))) return;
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

function removeParagraphElements(pState, index) {
  pState.overlayEl.querySelectorAll(`[data-p="${index}"]`).forEach((el) => el.remove());
}

function drawPending(pState, original, index) {
  const paragraph = hung(original);
  paragraph.lines.forEach((line) => {
    const { padTop, height } = coverBox(line, paragraph.scanned && !paragraph.exact);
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
      if (op.chips) appendMarked(inner, op);
      else inner.textContent = op.text;
      inner.style.font = op.font;
      if (op.optical) inner.style.fontVariationSettings = `"opsz" ${op.optical}`;
      // Le navigateur arrondit la hauteur de police et cale chaque ligne sur
      // un pixel entier : interlignes inégaux sur une page réduite. On lui
      // donne donc une place entière, et le reste en `transform`.
      const ascent = Math.round(op.ascent);
      inner.style.lineHeight = `${ascent + Math.round(op.descent)}px`;
      const y = op.baseline - ascent;
      inner.style.top = `${Math.floor(y) - op.top}px`;
      const shift = `translateY(${(y - Math.floor(y)).toFixed(3)}px)`;
      inner.style.left = `${op.textLeft - op.left}px`;
      if (!animated) inner.style.animation = "none";
      inner.style.transform = op.scaleX !== 1 ? `${shift} scaleX(${op.scaleX})` : shift;
      if (op.wordSpacing) inner.style.wordSpacing = `${op.wordSpacing}px`;
      el.appendChild(inner);
    }
    pState.overlayEl.appendChild(el);
  });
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
