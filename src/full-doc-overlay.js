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
import { translateParagraphs, keepReason, paragraphRanges, plainText, MARK_RE } from "./protect.js";
import { saveSetting, getSetting } from "./db.js";
import { showStatusBar, hideStatusBar } from "./status-bar.js";
import { toast } from "./toast.js";
import { onGlossaryChange } from "./glossary.js";
import { BOLD, ITALIC, STYLE_MARKS, embolden, findEmphasis, markStyles, styledPart } from "./emphasis.js";
import { buildPageModel } from "./text-layer.js";
import { budget, trackStep } from "./device.js";

const measureCtx = document.createElement("canvas").getContext("2d");
const FONT_STACKS = {
  serif: '"Newsreader", Georgia, "Times New Roman", serif',
  sans: '"Karla", system-ui, "Helvetica Neue", Arial, sans-serif',
  mono: '"DM Mono", ui-monospace, Menlo, monospace',
};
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
  dom.translateDocBtn.title = enabled
    ? "Revenir au texte d'origine (T)"
    : "Recouvrir chaque paragraphe de sa traduction (T)";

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
    const shown = showStatusBar("Langue modifiée : relance « Tout traduire » pour retraduire le document.", 100);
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

// ─── Revoir l'original ─────────────────────────────────────────────────
// Appui long (doigt ou souris) sur un paragraphe traduit : sa traduction
// s'efface tant qu'on appuie, l'original réapparaît dessous — pour vérifier
// un passage sans quitter la lecture. Touche Alt maintenue : toute la page.
const PEEK_DELAY_MS = 380;
let peekTimer = null;
let peeking = null; // éléments masqués
let peekStart = null;
let swallowClick = false;

function endPeek() {
  clearTimeout(peekTimer);
  peekTimer = null;
  peekStart = null;
  if (!peeking) return;
  peeking.forEach((el) => el.classList.remove("is-peeking"));
  peeking = null;
}

document.addEventListener("pointerdown", (event) => {
  swallowClick = false; // un appui long sans clic ne doit pas avaler le geste suivant
  if (!state.fullDocTranslationEnabled || event.button > 0) return;
  const span = event.target.closest?.(".text-block");
  const wrapper = span?.closest(".page-wrapper");
  if (!span || !wrapper) return;
  const overlay = wrapper.querySelector(".overlay-layer");
  const lines = overlay ? [...overlay.querySelectorAll(`.overlay-line[data-p="${span.dataset.p}"]`)] : [];
  if (!lines.length) return;
  endPeek();
  peekStart = { x: event.clientX, y: event.clientY };
  peekTimer = setTimeout(() => {
    peeking = lines;
    lines.forEach((el) => el.classList.add("is-peeking"));
    swallowClick = true; // le relâchement ne doit pas ouvrir la glose
    navigator.vibrate?.(8);
  }, PEEK_DELAY_MS);
});
document.addEventListener("pointermove", (event) => {
  if (peekStart && !peeking && Math.hypot(event.clientX - peekStart.x, event.clientY - peekStart.y) > 10) endPeek();
});
["pointerup", "pointercancel", "blur"].forEach((type) => window.addEventListener(type, endPeek));
document.addEventListener(
  "click",
  (event) => {
    if (!swallowClick) return;
    swallowClick = false;
    event.stopPropagation();
    event.preventDefault();
  },
  true
);
// Le menu « copier / rechercher » de l'appui long ne doit pas gêner.
document.addEventListener("contextmenu", (event) => {
  if (peeking || peekTimer) event.preventDefault();
});
window.addEventListener("keydown", (event) => {
  if (event.key === "Alt" && state.fullDocTranslationEnabled) document.body.classList.add("peek-all");
});
window.addEventListener("keyup", (event) => {
  if (event.key === "Alt") document.body.classList.remove("peek-all");
});
window.addEventListener("blur", () => document.body.classList.remove("peek-all"));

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

function pageGeometry(pState) {
  let right = 0;
  let left = Infinity;
  pState.paragraphs.forEach((paragraph) =>
    paragraph.lines.forEach((line) => {
      right = Math.max(right, line.left + line.width);
      left = Math.min(left, line.left);
    })
  );
  if (!Number.isFinite(left)) left = 0;
  const width = pState.wrapper?.clientWidth || pState.width || right;
  const height = pState.wrapper?.clientHeight || pState.height || 0;
  return { paragraphs: pState.paragraphs, left, right, width, height, pState };
}

function fontSpec(paragraph, size, bold = paragraph.bold) {
  return `${paragraph.italic ? "italic " : ""}${bold ? 700 : 400} ${size}px ${FONT_STACKS[paragraph.kind] || FONT_STACKS.sans}`;
}

// Newsreader change de dessin avec la taille : sous 16 px, Chrome (Android,
// ordinateur) l'élargit jusqu'à 26 %, et la traduction devait rétrécir pour
// tenir. Les pages gardent donc le dessin d'un corps de texte (24), quel que
// soit le zoom. Un canvas ne sait pas le choisir : on y mesure et on y peint
// en 24 px, ramené à la bonne taille. Safari n'a pas ce comportement.
const OPTICAL_SIZE = 24;
let optical = null;
function detectOptical() {
  if (optical !== null || !document.fonts.check(`16px "Newsreader"`)) return;
  const perEm = (size) => {
    measureCtx.font = `${size}px "Newsreader"`;
    return measureCtx.measureText("Lire lentement, une page après l'autre").width / size;
  };
  optical = perEm(8) > perEm(OPTICAL_SIZE) * 1.03;
}
const drawnSize = (size) => (optical ? Math.max(OPTICAL_SIZE, size) : size);

// Prépare la mesure ; ce que mesure le canvas est à multiplier par le retour.
// Même police, avec le gras ou l'italique inversé : pour les mots marqués.
let styledFonts = {};
function measureAs(paragraph, size, bold) {
  const drawn = drawnSize(size);
  if (paragraph.boldLead || paragraph.styled) {
    const slanted = { ...paragraph, italic: !paragraph.italic };
    styledFonts = { [BOLD]: fontSpec(paragraph, drawn, !bold), [ITALIC]: fontSpec(slanted, drawn, bold), [BOLD + ITALIC]: fontSpec(slanted, drawn, !bold) };
  }
  measureCtx.font = fontSpec(paragraph, drawn, bold);
  return size / drawn;
}

// Paragraphe centré (titre, légende, citation) : ses lignes partagent le
// même axe au lieu du même bord gauche.
function isCentered(paragraph, page) {
  const lines = paragraph.lines;
  const centers = lines.map((l) => l.left + l.width / 2);
  const tolerance = Math.max(3, lines[0].height * 0.6);
  if (lines.length > 1) {
    const lefts = lines.map((l) => l.left);
    const sameAxis = Math.max(...centers) - Math.min(...centers) < tolerance;
    return sameAxis && Math.max(...lefts) - Math.min(...lefts) > lines[0].height * 0.8;
  }
  const textWidth = page.right - page.left;
  if (textWidth <= 0) return false;
  const line = lines[0];
  // Titre centré sur la page (diapositive), même si le texte de la page
  // n'occupe pas toute la largeur.
  // (Réservé aux gros corps : une étiquette ordinaire posée par hasard au
  // milieu de la page reste alignée à gauche, sinon elle déborderait à gauche
  // sur le cadre qui l'entoure.)
  if (page.bodyHeight === undefined) {
    page.bodyHeight = median(page.paragraphs.flatMap((p) => p.lines.map((l) => l.height)));
  }
  const big = line.height > page.bodyHeight * 1.25;
  if (big && page.width && Math.abs(centers[0] - page.width / 2) < Math.max(tolerance, page.width * 0.01) && line.left > page.width * 0.08) return true;
  const margin = textWidth * 0.06;
  return (
    Math.abs(centers[0] - (page.left + page.right) / 2) < Math.max(tolerance, textWidth * 0.012) &&
    line.left - page.left > margin &&
    page.right - (line.left + line.width) > margin
  );
}

// Sur une page scannée, on ne connaît pas la police : un paragraphe dont
// l'encre est nettement plus dense que le reste de la page est en gras.
function looksBold(paragraph, page) {
  if (!paragraph.scanned || !state.overlayAutoColor) return false;
  const pState = page.pState;
  if (page.bodyDensity === undefined) {
    const densities = page.paragraphs
      .filter((p) => p.scanned)
      .map((p) => paragraphLook(pState, p).density)
      .filter((d) => d > 0)
      .sort((a, b) => a - b);
    page.bodyDensity = densities.length >= 3 ? densities[Math.floor(densities.length / 2)] : 0;
  }
  const density = paragraphLook(pState, paragraph).density;
  return page.bodyDensity > 0 && density > page.bodyDensity * 1.4;
}

// Les polices web doivent être chargées AVANT de mesurer le texte, sinon
// les lignes seraient calculées avec une police de remplacement.
const fontLoads = new Map();
function ensureFonts(paragraphs) {
  const specs = new Set(paragraphs.map((paragraph) => fontSpec(paragraph, 16)));
  // Une page scannée peut révéler du gras après analyse de l'encre.
  paragraphs.filter((p) => p.scanned || p.boldLead).forEach((p) => specs.add(fontSpec(p, 16, true)));
  paragraphs.flatMap((p) => (p.emphasis || []).map((e) => [p, e.marks])).forEach(([p, marks]) =>
    specs.add(fontSpec(marks.includes(ITALIC) ? { ...p, italic: !p.italic } : p, 16, marks.includes(BOLD) ? !p.bold : p.bold))
  );
  return Promise.all(
    [...specs].map((spec) => {
      if (!fontLoads.has(spec)) fontLoads.set(spec, document.fonts.load(spec).catch(() => {}));
      return fontLoads.get(spec);
    })
  ).then(detectOptical);
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] || 10;
}

// Hauteur de « papier vide » sous une ligne : distance (en pixels d'affichage)
// jusqu'à la première rangée presque entièrement occupée par autre chose —
// trait, cadre, image. Un jambage ne remplit qu'une petite part de la rangée
// et ne compte donc pas.
function paperBelow(pState, [r, g, b], left, top, width, maxHeight) {
  const canvas = pState.canvas;
  if (!canvas?.width || maxHeight <= 0) return maxHeight;
  try {
    const k = pState.outputScale;
    const x0 = Math.max(0, Math.round(left * k));
    const y0 = Math.max(0, Math.round(top * k));
    const w = Math.max(1, Math.min(canvas.width - x0, Math.round(width * k)));
    const rows = Math.min(canvas.height - y0, Math.ceil(maxHeight * k));
    if (rows < 1) return 0;
    const data = canvas.getContext("2d", { willReadFrequently: true }).getImageData(x0, y0, w, rows).data;
    const step = Math.max(1, Math.floor(w / 300)); // un pixel sur « step » suffit
    for (let row = 0; row < rows; row += 1) {
      let different = 0;
      let seen = 0;
      for (let x = 0; x < w; x += step) {
        const i = (row * w + x) * 4;
        if (Math.abs(data[i] - r) + Math.abs(data[i + 1] - g) + Math.abs(data[i + 2] - b) > 24) different += 1;
        seen += 1;
      }
      if (different > seen * 0.6) return row / k;
    }
  } catch {
    // pixels illisibles : on suppose la place libre
  }
  return maxHeight;
}

// Largeur de « papier vide » à droite d'une ligne : distance jusqu'à la
// première colonne de pixels où quelque chose est dessiné (encre, trait,
// image). Une petite marge est gardée avant l'obstacle.
function paperRight(pState, [r, g, b], left, top, height, maxWidth) {
  const canvas = pState.canvas;
  if (!canvas?.width || maxWidth <= 0) return Math.max(0, maxWidth);
  try {
    const k = pState.outputScale || 1;
    const x0 = Math.max(0, Math.round(left * k));
    const y0 = Math.max(0, Math.round(top * k));
    const w = Math.min(canvas.width - x0, Math.ceil(maxWidth * k));
    const h = Math.max(1, Math.min(canvas.height - y0, Math.round(height * k)));
    if (w < 1) return 0;
    const data = canvas.getContext("2d", { willReadFrequently: true }).getImageData(x0, y0, w, h).data;
    for (let x = 0; x < w; x += 1) {
      for (let y = 0; y < h; y += 1) {
        const i = (y * w + x) * 4;
        if (Math.abs(data[i] - r) + Math.abs(data[i + 1] - g) + Math.abs(data[i + 2] - b) > 60) {
          return Math.max(0, x / k - height * 0.45);
        }
      }
    }
  } catch {
    // pixels illisibles : on garde la largeur prévue
  }
  return maxWidth;
}

const paperOf = (page, paragraph) => {
  const rgb = page.pState && state.overlayAutoColor && paragraphLook(page.pState, paragraph).rgb?.[0];
  return rgb ? rgb.map((c) => Math.round(c / 12)).join() : "";
};

// Bord droit de la colonne : le plus loin où finissent les paragraphes de même
// corps qui commencent au même endroit. Un texte non justifié s'arrête
// souvent avant, faute d'un mot assez court pour finir la ligne.
function columnEdge(paragraph, page) {
  const { left, height } = paragraph.lines[0];
  let edge = 0;
  page.paragraphs.forEach((other) => {
    const [first] = other.lines;
    if (other.lines.length < 2 || Math.abs(first.height - height) > height * 0.15 || Math.abs(first.left - left) > height * 3) return;
    // En retrait : même colonne seulement si le fond est le même (encadré).
    if (Math.abs(first.left - left) > height * 0.6 && paperOf(page, other) !== paperOf(page, paragraph)) return;
    other.lines.forEach((line) => {
      edge = Math.max(edge, line.left + line.width);
    });
  });
  return edge;
}

// Emplacements où la traduction peut s'écrire : les lignes d'origine, la
// fin de la dernière ligne, puis l'espace libre sous le paragraphe.
function buildSlots(paragraph, page) {
  const lines = paragraph.lines;
  const self = paragraph.self || paragraph;
  const colLeft = Math.min(...lines.map((l) => l.left));
  const ownRight = Math.max(...lines.map((l) => l.left + l.width));
  const single = lines.length === 1;
  const colRight = single ? ownRight : Math.max(ownRight, columnEdge(paragraph, page));
  const last = lines[lines.length - 1];
  const pitch = single
    ? last.height * 1.3
    : median(lines.slice(1).map((line, i) => line.top - lines[i].top).filter((d) => d > 0)) || last.height * 1.3;

  const centered = isCentered(paragraph, page);
  const slots = lines.map((line) => ({ ...line, maxWidth: line.width }));
  if (centered) {
    // Chaque ligne garde son axe et peut s'étendre de part et d'autre,
    // jusqu'aux marges du texte.
    slots.forEach((slot) => {
      slot.center = slot.left + slot.width / 2;
      const pageRoom = page.width ? 2 * Math.min(slot.center - page.left, page.width - page.left - slot.center) : 0;
      const room = Math.max(2 * Math.min(slot.center - page.left, page.right - slot.center), pageRoom);
      slot.maxWidth = Math.max(slot.width, single ? room : Math.min(room, (colRight - colLeft) * 1.15));
      if (page.width) slot.maxWidth = Math.max(slot.width, Math.min(slot.maxWidth, 2 * Math.min(slot.center, page.width - slot.center) - slot.height));
    });
  } else {
    // Un titre d'une ligne peut s'allonger jusqu'à la marge du texte ; la
    // dernière ligne d'un paragraphe, jusqu'au bord de sa colonne.
    // (Ligne seule : jusqu'à la marge droite de la page, symétrique de la
    // gauche — les obstacles sont écartés juste après.)
    const pageEdge = page.width ? page.width - page.left : page.right;
    let edge = single ? Math.max(colRight, page.right, pageEdge) : colRight;
    // Jamais au-delà du bord de la page.
    if (page.width) edge = Math.min(edge, Math.max(colRight, page.width - Math.min(page.left, last.height)));
    slots.forEach((slot, i) => {
      slot.maxWidth = Math.max(slot.width, (i === slots.length - 1 ? edge : colRight) - slot.left);
    });
  }
  // …sans jamais déborder sur ce qui suit à droite : autre bloc de texte
  // (colonne, étiquette) ou dessin (formule en image, schéma, cadre).
  slots.forEach((slot) => {
    const end = slot.left + slot.width;
    if (slot.maxWidth <= slot.width + 1) return;
    let limit = slot.left + slot.maxWidth;
    // Titre d'un sommaire : il peut avancer sur ses points de conduite.
    if (paragraph.leaderRight) {
      slot.maxWidth = Math.max(slot.width, paragraph.leaderRight - slot.left - slot.height);
      return;
    }
    page.paragraphs.forEach((other) => {
      if (other === self) return;
      other.lines.forEach((line) => {
        const sameBand = line.top < slot.top + slot.height * 1.2 && line.top + line.height > slot.top - slot.height * 0.2;
        if (sameBand && line.left >= end - 1) limit = Math.min(limit, line.left - slot.height * 0.4);
      });
    });
    const lookRight = page.pState && state.overlayAutoColor ? paragraphLook(page.pState, paragraph) : null;
    if (lookRight?.rgb && limit > end) {
      // (À mi-hauteur : les jambages de la ligne du dessus ne sont pas des obstacles.)
      limit = end + paperRight(page.pState, lookRight.rgb[0], end + 1, slot.top + slot.height * 0.22, slot.height * 0.9, limit - end - 1);
    }
    if (slot.center == null) slot.maxWidth = Math.max(slot.width, limit - slot.left);
  });

  // Place libre sous le paragraphe, avant le bloc de texte suivant.
  const lastBottom = last.top + last.height;
  let nextTop = page.height ? page.height - last.height * 2 : lastBottom;
  page.paragraphs.forEach((other) => {
    if (other === self) return;
    other.lines.forEach((line) => {
      const overlaps = line.left < colRight && line.left + line.width > colLeft;
      if (overlaps && line.top > last.top + last.height * 0.5) nextTop = Math.min(nextTop, line.top);
    });
  });
  // … et avant toute image, cadre ou trait (que seule la page elle-même révèle).
  const look = page.pState && !paragraph.scanned && state.overlayAutoColor ? paragraphLook(page.pState, paragraph) : null;
  if (look?.rgb && nextTop > lastBottom) {
    nextTop = lastBottom + paperBelow(page.pState, look.rgb[look.rgb.length - 1], colLeft, lastBottom, colRight - colLeft, nextTop - lastBottom);
  }
  const extraCount = Math.max(0, Math.min(3, Math.floor((nextTop - lastBottom - last.height * 0.3) / pitch)));
  const extraLeft = single ? last.left : colLeft;
  const extras = [];
  for (let k = 1; k <= extraCount; k += 1) {
    const width = (single ? Math.max(colRight, page.right) : colRight) - extraLeft;
    const extra = { left: extraLeft, top: last.top + pitch * k, width, maxWidth: width, height: last.height, extra: true };
    if (centered) {
      const ref = slots[slots.length - 1];
      extra.center = ref.center;
      extra.maxWidth = ref.maxWidth;
    }
    extras.push(extra);
  }
  return { slots, extras, centered };
}

function fillSlots(words, slots, measure) {
  const space = measure(" ");
  const out = slots.map(() => ({ text: "", width: 0 }));
  let index = 0;

  for (const word of words) {
    const width = measure(word);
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
function compose(paragraph, page, text, baseSize, bold, chips = []) {
  const words = text.split(/\s+/).filter(Boolean);
  const { slots, extras, centered } = buildSlots(paragraph, page);
  const attempt = (size, extraCount) => {
    const used = slots.concat(extras.slice(0, extraCount));
    const scale = size / baseSize;
    const unit = measureAs(paragraph, size, bold);
    const measure = (word) => measureMarked(word, chips, scale, unit);
    return { size, centered, slots: used, ...fillSlots(words, used, measure) };
  };

  // Interligne un peu resserré : une à trois lignes de plus dans la même
  // hauteur, plutôt qu'un corps bien plus petit. Les lignes d'origine ne
  // servent alors plus que de cache.
  const { lines } = paragraph;
  const roomy = lines.length >= 4 && !centered && !(paragraph.scanned && !paragraph.exact);
  const squeeze = (size, more) => {
    const count = lines.length + extras.length + more;
    const top = lines[0].top;
    const bottom = (extras[extras.length - 1] || lines[lines.length - 1]).top;
    const pitch = (bottom - top) / (count - 1);
    if (pitch < size * 1.18) return null;
    const left = median(lines.slice(1).map((line) => line.left));
    const right = Math.max(...slots.map((slot) => slot.left + slot.maxWidth));
    const fresh = Array.from({ length: count }, (_, i) => {
      const from = i ? left : lines[0].left;
      return { left: from, top: top + pitch * i, width: 0, height: lines[0].height, maxWidth: right - from, extra: true, bare: true };
    });
    const unit = measureAs(paragraph, size, bold);
    const filled = fillSlots(words, fresh, (word) => measureMarked(word, chips, size / baseSize, unit));
    return { size, centered, slots: [...slots, ...fresh], ...filled, lines: [...slots.map(() => ({ text: "", width: 0 })), ...filled.lines] };
  };

  const candidates = [[1, 0], [0.95, 0]];
  // Titre ou étiquette d'une ligne : un corps un peu plus petit vaut mieux
  // qu'une seconde ligne qui irait se poser sur le texte voisin.
  // (Une vraie phrase, elle, passe à la ligne quand la place est libre.)
  if (paragraph.lines.length === 1 && paragraph.text.length <= 60) candidates.push([0.9, 0], [0.85, 0]);
  for (let k = 1; k <= extras.length; k += 1) candidates.push([1, k], [0.95, k]);
  for (let ratio = 0.92; ratio >= 0.68; ratio -= 0.04) {
    candidates.push([ratio, extras.length]);
    if (roomy) for (let more = 1; more <= 3; more += 1) candidates.push([ratio, extras.length, more]);
  }

  // Taille commune aux paragraphes de même corps (voir evenSizes).
  const cap = paragraph.maxRatio || 1;
  let result = null;
  for (const [ratio, extraCount, more] of cap < 1 ? [[cap, 0], ...candidates.map(([r, ...rest]) => [Math.min(r, cap), ...rest])] : candidates) {
    const next = more ? squeeze(baseSize * ratio, more) : attempt(baseSize * ratio, extraCount);
    if (!next) continue;
    result = next;
    if (!result.overflow) break;
  }
  return result;
}

function removeParagraphElements(pState, index) {
  pState.overlayEl.querySelectorAll(`[data-p="${index}"]`).forEach((el) => el.remove());
}

function coverBox(line, loose) {
  // La boîte d'une ligne va de la hauteur de police à la ligne de base : on
  // déborde au-dessus (accents) et surtout en dessous (jambages de g, p, y…).
  // Pour une ligne reconnue par OCR, la boîte englobe déjà les jambages.
  const padTop = Math.max(1, line.height * (loose ? 0.1 : 0.14));
  const padBottom = Math.max(1, line.height * (loose ? 0.12 : 0.3));
  return { padTop, height: line.height + padTop + padBottom };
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

// Élément de liste : la puce (ou le numéro) d'origine reste en place, seul le
// texte qui la suit est recouvert et recomposé.
function hung(paragraph) {
  if (!paragraph.marker) return paragraph;
  paragraph._hung ||= {
    ...paragraph,
    self: paragraph,
    lines: paragraph.lines.map((line, i) => (i ? line : { ...line, left: paragraph.marker.left, width: line.left + line.width - paragraph.marker.left })),
  };
  return paragraph._hung;
}
function withoutMarker(text, paragraph) {
  const { marker } = paragraph;
  if (!marker) return null;
  const start = text.trimStart();
  if (start.startsWith(marker.text)) return start.slice(marker.text.length).trimStart();
  const mark = /^\uE000\d+\uE001\s*/u.exec(start);
  return mark && plainText(mark[0], paragraph).trim() === marker.text ? start.slice(mark[0].length) : null;
}

/**
 * Compose la traduction d'un paragraphe : la liste des lignes à dessiner
 * (cache + texte), en coordonnées de la page. Sert à l'affichage (éléments
 * HTML) comme à l'export PDF (dessin sur un canvas) — même rendu partout.
 */
export function composeParagraph(pState, page, index, text) {
  let paragraph = pState.paragraphs[index];
  if (!paragraph?.lines.length) return [];
  text = markStyles(text, paragraph);
  const body = withoutMarker(text || "", paragraph);
  const bullet = body ? `${paragraph.marker.text} ` : ""; // pour le texte de l'export PDF
  if (body) {
    paragraph = hung(paragraph);
    text = body;
  }
  // Formules, code… : recopiés en image depuis la page quand c'est possible,
  // sinon remis en texte.
  const chips = formulaChips(pState, paragraph);
  text = (text || "").replace(MARK_RE, (mark, i) => (chips[Number(i)] ? mark : plainText(mark, paragraph)));

  // `loose` : ligne reconnue par OCR dont on n'a que la boîte des mots (pas
  // de corps ni de ligne de base fiables) — elle englobe hampes et jambages.
  const loose = Boolean(paragraph.scanned && !paragraph.exact);
  const look = paragraphLook(pState, paragraph);
  const bold = paragraph.bold || looksBold(paragraph, page);
  const baseSize = median(paragraph.lines.map((line) => line.height)) * (loose ? 0.84 : 0.97);
  if (!bold) text = embolden(text, paragraph.boldLead);
  const layout = compose(paragraph, page, text, baseSize, bold, chips);
  const chipScale = layout.size / baseSize;
  const font = fontSpec(paragraph, layout.size, bold);

  const unit = measureAs(paragraph, layout.size, bold);
  const drawnFont = measureCtx.font;
  const fonts = styledFonts;
  const metrics = measureCtx.measureText("Hg");
  const ascent = metrics.fontBoundingBoxAscent * unit || layout.size * 0.8;
  const descent = metrics.fontBoundingBoxDescent * unit || layout.size * 0.2;
  const lastWithText = layout.lines.reduce((acc, line, i) => (line.text ? i : acc), 0);
  const ops = [];

  layout.slots.forEach((slot, i) => {
    const content = layout.lines[i];
    if (slot.extra && !content.text) return; // ligne supplémentaire inutilisée : rien à masquer

    let { padTop, height } = coverBox(slot, loose);
    // Un trait, un cadre ou une image passe juste sous la ligne : le cache
    // s'arrête avant, pour ne pas l'entamer.
    const limit = slot.extra ? null : look.tightBelow?.[i];
    if (limit != null) height = slot.height + padTop + Math.max(0, limit - 0.5);
    const background = slot.bare ? "transparent" : look.backgrounds[Math.min(i, look.backgrounds.length - 1)];
    // Le cache couvre toujours toute la ligne d'origine, et s'élargit si la
    // traduction va plus loin.
    const textWidth = Math.min(content.width, slot.maxWidth);
    const textLeft = layout.centered ? slot.center - textWidth / 2 : slot.left;
    const coverLeft = slot.extra ? textLeft : Math.min(slot.left, textLeft);
    const coverRight = Math.max(slot.extra ? textLeft : slot.left + slot.width, textLeft + textWidth);
    const op = {
      left: coverLeft - 2,
      top: slot.top - padTop,
      width: coverRight - coverLeft + 4,
      height,
      background,
      // Fond non uni (scan, photo) : bords estompés, pas de rectangle net.
      blur: look.uneven && !slot.bare ? Math.max(2, slot.height * 0.3) : 0,
      color: look.color,
      font,
      styledFonts: fonts,
      bold: Boolean(bold),
      italic: Boolean(paragraph.italic),
      drawnFont, // pour un canvas : à peindre à l'échelle `unit`
      unit,
      optical: optical ? drawnSize(layout.size) : 0,
      ascent,
      descent,
      text: content.text,
      textWidth,
      textLeft,
      // Même ligne de base que le texte d'origine.
      baseline: slot.top + slot.height * (loose ? 0.78 : 1),
      scaleX: 1,
      wordSpacing: 0,
      // Formules recopiées de l'original, à l'échelle du texte traduit.
      chips: content.text && /[\uE000\u2063\u2064]/u.test(content.text) ? chips : null,
      chipScale,
      plain: (i === 0 && content.text ? bullet : "") + (plainText(content.text, paragraph)?.replace(STYLE_MARKS, "") ?? ""),
    };
    if (content.text) {
      if (content.width > slot.maxWidth) {
        // Dernier recours : resserrer plutôt que déborder sur la page.
        op.scaleX = slot.maxWidth / content.width;
      } else if (!op.chips && paragraph.justified && !layout.centered && i < lastWithText && content.width > slot.maxWidth * 0.78) {
        // Paragraphe justifié à l'origine : la traduction l'est aussi.
        const gaps = content.text.split(" ").length - 1;
        if (gaps > 0) {
          op.wordSpacing = (slot.maxWidth - content.width) / gaps;
          op.textWidth = slot.maxWidth;
          op.width = Math.max(op.width, op.textLeft + op.textWidth - op.left + 2);
        }
      }
    }
    ops.push(op);
  });
  return ops;
}

/**
 * Une page, un corps : sans cela, un paragraphe dont la traduction s'allonge
 * était écrit en petit à côté d'un autre resté en grand. Les paragraphes de
 * même corps d'origine s'accordent sur une taille proche des plus petits,
 * sans jamais descendre pour cela sous 86 %. Retourne vrai si une taille change.
 */
export function evenSizes(pState, page, texts) {
  const groups = [];
  texts.forEach((text, i) => {
    const paragraph = pState.paragraphs[i];
    if (!text || !paragraph?.lines.length || paragraph.scanned) return;
    const own = hung(paragraph);
    paragraph.maxRatio = own.maxRatio = 1;
    const height = median(paragraph.lines.map((line) => line.height));
    const [op] = composeParagraph(pState, page, i, text).filter((o) => o.text);
    if (!op) return;
    const group = groups.find((g) => Math.abs(g.height - height) < g.height * 0.04 && g.kind === paragraph.kind && g.bold === paragraph.bold);
    const member = { paragraph, own, ratio: op.chipScale, weight: paragraph.text.length };
    if (group) group.members.push(member);
    else groups.push({ height, kind: paragraph.kind, bold: paragraph.bold, members: [member] });
  });
  let changed = false;
  groups.forEach(({ members }) => {
    // Seuls les vrais paragraphes décident ; un mot isolé, trop serré dans sa
    // case, ne rapetisse pas toute la page.
    const ratios = members.filter((m) => m.weight > 60).map((m) => m.ratio).sort((a, b) => a - b);
    if (ratios.length < 2) return;
    const common = Math.max(0.86, ratios[Math.floor(ratios.length / 4)]);
    if (common > 0.985) return;
    members.forEach((m) => {
      if (m.ratio <= common + 0.005) return;
      m.paragraph.maxRatio = m.own.maxRatio = common;
      changed = true;
    });
  });
  return changed;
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

// ─── Formules recopiées de l'original ──────────────────────────────────
// Une formule, un bout de code, une adresse ne sont pas retapés dans la
// police de la traduction (symboles perdus, exposants aplatis) : leur image
// exacte est découpée sur la page d'origine et posée dans la ligne traduite,
// sur la même ligne de base, à l'échelle du texte. Les passages coupés sur
// deux lignes, trop larges, ou sans position connue (scans) restent en texte.

// Colonne la moins encrée autour de `x` (à `reach` près) ; à égalité, la plus proche.
function nearestGap(canvas, k, x, top, height, reach) {
  try {
    const sx = Math.max(0, Math.round((x - reach) * k));
    const sy = Math.max(0, Math.round(top * k));
    const w = Math.min(canvas.width - sx, Math.max(3, Math.round(reach * 2 * k)));
    const h = Math.min(canvas.height - sy, Math.max(1, Math.round(height * k)));
    const { data } = canvas.getContext("2d", { willReadFrequently: true }).getImageData(sx, sy, w, h);
    const paper = [data[0], data[1], data[2]];
    let best = null;
    for (let col = 0; col < w; col += 1) {
      let ink = 0;
      for (let row = 0; row < h; row += 1) {
        const i = (row * w + col) * 4;
        if (Math.abs(data[i] - paper[0]) + Math.abs(data[i + 1] - paper[1]) + Math.abs(data[i + 2] - paper[2]) > 90) ink += 1;
      }
      const far = Math.abs(col - w / 2);
      if (!best || ink < best.ink || (ink === best.ink && far < best.far)) best = { ink, far, col };
    }
    return best ? (sx + best.col + 0.5) / k : x;
  } catch {
    return x;
  }
}

function formulaChips(pState, paragraph) {
  const canvas = pState.canvas;
  if (!canvas || !paragraph.boxes?.length) return [];
  if (paragraph._chips?.canvas === canvas && paragraph._chips.text === paragraph.text) return paragraph._chips.list;
  const ranges = paragraphRanges(paragraph);
  const maxWidth = Math.max(...paragraph.lines.map((line) => line.width));
  const k = pState.outputScale || 1;
  const list = ranges.map(([a, b]) => {
    const boxes = paragraph.boxes.filter((box) => box.b > a && box.a < b);
    if (!boxes.length) return null;
    const tallest = Math.max(...boxes.map((box) => box.height));
    const tops = boxes.map((box) => box.top);
    if (Math.max(...tops) - Math.min(...tops) > tallest * 0.75) return null; // sur deux lignes
    let x0 = Infinity;
    let x1 = -Infinity;
    // Début et fin exacts dans un mot coupé (« [12, » … « 14], ») : mesurés
    // sur les caractères, pas au prorata de leur nombre.
    boxes.forEach((box) => {
      const word = paragraph.text.slice(box.a, box.b);
      const at = (n) => {
        if (n <= 0) return 0;
        if (n >= word.length) return box.width;
        measureCtx.font = `${box.height}px ${FONT_STACKS[paragraph.kind] || FONT_STACKS.sans}`;
        const whole = measureCtx.measureText(word).width || 1;
        return (box.width * measureCtx.measureText(word.slice(0, n)).width) / whole;
      };
      x0 = Math.min(x0, box.left + at(a - box.a));
      x1 = Math.max(x1, box.left + at(b - box.a));
    });
    // Coupe au milieu d'un mot (« 14] » suivi d'une virgule) : ajustée au
    // blanc le plus proche, la police mesurée n'étant pas celle du PDF.
    const firstBox = boxes.find((box) => box.a < a && box.b > a);
    const lastBox = boxes.find((box) => box.a < b && box.b > b);
    const bandTop = Math.min(...tops);
    if (firstBox) x0 = nearestGap(canvas, k, x0, bandTop, tallest * 1.3, tallest * 0.22);
    if (lastBox) x1 = nearestGap(canvas, k, x1, bandTop, tallest * 1.3, tallest * 0.22);
    if (!(x1 > x0) || x1 - x0 > maxWidth * 0.6) return null;
    const main = boxes.filter((box) => box.height >= tallest * 0.85);
    const baseline = Math.max(...main.map((box) => box.top + box.height));
    const top = Math.min(...tops) - tallest * 0.14;
    const bottom = Math.max(baseline + tallest * 0.3, ...boxes.map((box) => box.top + box.height + tallest * 0.08));
    const sx = Math.max(0, Math.floor((x0 - 0.5) * k));
    const sy = Math.max(0, Math.floor(top * k));
    const sw = Math.min(canvas.width - sx, Math.ceil((x1 - x0 + 1) * k));
    const sh = Math.min(canvas.height - sy, Math.ceil((bottom - top) * k));
    if (sw < 1 || sh < 1) return null;
    try {
      const crop = document.createElement("canvas");
      crop.width = sw;
      crop.height = sh;
      crop.getContext("2d").drawImage(canvas, sx, sy, sw, sh, 0, 0, sw, sh);
      // `pad` : un peu d'air de chaque côté, comme une espace fine.
      return { canvas: crop, w: sw / k, h: sh / k, above: baseline - sy / k, pad: tallest * 0.08, url: null };
    } catch {
      return null;
    }
  });
  paragraph._chips = { canvas, text: paragraph.text, list };
  return list;
}

function splitMarked(text) {
  return text.split(/(\uE000\d+\uE001|[\u2063\u2064]+[^\s\uE000\u2063\u2064]+)/u).filter(Boolean);
}

function chipOf(part, chips) {
  const m = /^\uE000(\d+)\uE001$/u.exec(part);
  return m ? chips[Number(m[1])] : null;
}

function measureMarked(word, chips, scale, unit) {
  if (!/[\uE000\u2063\u2064]/u.test(word)) return measureCtx.measureText(word).width * unit;
  return splitMarked(word).reduce((sum, part) => {
    const chip = chipOf(part, chips);
    const styled = styledPart(part);
    if (styled) {
      const font = measureCtx.font;
      measureCtx.font = styledFonts[styled.marks] || font;
      const width = measureCtx.measureText(styled.word).width * unit;
      measureCtx.font = font;
      return sum + width;
    }
    return sum + (chip ? (chip.w + 2 * chip.pad) * scale : measureCtx.measureText(part).width * unit);
  }, 0);
}

// À l'écran : texte et images de formules, alignés sur la ligne de base.
function appendMarked(inner, op) {
  splitMarked(op.text).forEach((part) => {
    const chip = chipOf(part, op.chips);
    const styled = styledPart(part);
    if (styled) {
      const strong = document.createElement(styled.marks.includes(BOLD) ? "b" : "i");
      strong.style.fontWeight = op.bold !== styled.marks.includes(BOLD) ? "700" : "400";
      strong.style.fontStyle = op.italic !== styled.marks.includes(ITALIC) ? "italic" : "normal";
      strong.textContent = styled.word;
      inner.append(strong);
      return;
    }
    if (!chip) {
      inner.append(part);
      return;
    }
    chip.url ||= chip.canvas.toDataURL();
    const holder = document.createElement("span");
    holder.className = "overlay-chip";
    holder.style.width = `${chip.w * op.chipScale}px`;
    holder.style.margin = `0 ${chip.pad * op.chipScale}px`;
    const img = document.createElement("img");
    img.src = chip.url;
    img.alt = "";
    img.style.width = `${chip.w * op.chipScale}px`;
    img.style.height = `${chip.h * op.chipScale}px`;
    img.style.bottom = `${-(chip.h - chip.above) * op.chipScale}px`;
    holder.appendChild(img);
    inner.appendChild(holder);
  });
}

// Export PDF : même chose sur le canvas de la page.
function paintMarked(ctx, op) {
  const scale = op.chipScale / op.unit;
  let x = 0;
  splitMarked(op.text).forEach((part) => {
    const chip = chipOf(part, op.chips);
    const styled = styledPart(part);
    if (styled) {
      ctx.font = op.styledFonts[styled.marks] || op.drawnFont;
      ctx.fillText(styled.word, x, 0);
      x += ctx.measureText(styled.word).width;
      ctx.font = op.drawnFont;
      return;
    }
    if (!chip) {
      ctx.fillText(part, x, 0);
      x += ctx.measureText(part).width;
      return;
    }
    const w = chip.w * scale;
    const pad = chip.pad * scale;
    ctx.drawImage(chip.canvas, x + pad, -chip.above * scale, w, chip.h * scale);
    x += w + 2 * pad;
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
    ctx.font = op.drawnFont;
    ctx.fillStyle = op.color;
    ctx.textBaseline = "alphabetic";
    if (op.wordSpacing && "wordSpacing" in ctx) ctx.wordSpacing = `${op.wordSpacing / op.unit}px`;
    ctx.translate(op.textLeft, op.baseline);
    ctx.scale(op.unit * op.scaleX, op.unit);
    if (op.chips) paintMarked(ctx, op);
    else ctx.fillText(op.text, 0, 0);
    ctx.restore();
  });
}

export { pageGeometry, ensureFonts, formulaChips, splitMarked, chipOf };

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
      let min = 255;
      let max = 0;
      // Couleur la plus fréquente de la colonne (et non la moyenne) : un
      // trait, une barre « | » ou un bout de lettre voisine ne teintent
      // plus le cache.
      const buckets = new Map();
      for (let i = 0; i < data.length; i += 4) {
        const lum = (data[i] + data[i + 1] + data[i + 2]) / 3;
        min = Math.min(min, lum);
        max = Math.max(max, lum);
        const key = (data[i] >> 3) * 1024 + (data[i + 1] >> 3) * 32 + (data[i + 2] >> 3);
        const bucket = buckets.get(key) || { n: 0, r: 0, g: 0, b: 0 };
        bucket.n += 1;
        bucket.r += data[i];
        bucket.g += data[i + 1];
        bucket.b += data[i + 2];
        buckets.set(key, bucket);
      }
      let top = { n: 0, r: 255, g: 255, b: 255 };
      buckets.forEach((bucket) => {
        if (bucket.n > top.n) top = bucket;
      });
      const n = top.n || 1;
      // « Inégal » (scan, photo) : seulement si la couleur dominante ne
      // couvre pas l'essentiel de la colonne.
      if (max - min > 14 && top.n < (data.length / 4) * 0.8) uneven = true;
      return [top.r / n, top.g / n, top.b / n];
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
    // Part de la ligne couverte d'encre (sert à repérer le gras sur un scan).
    let inked = 0;
    if (far > 120) {
      for (let i = 0; i < data.length; i += 4) {
        if (Math.abs(data[i] - br) + Math.abs(data[i + 1] - bg) + Math.abs(data[i + 2] - bb) > far * 0.5) inked += 1;
      }
    }
    const density = inked / (data.length / 4);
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

    // Un trait, un cadre ou une image commence-t-il juste sous une ligne ? Le
    // cache s'arrêtera avant, pour ne pas l'entamer.
    const tightBelow = paragraph.scanned
      ? []
      : paragraph.lines.map((line, index) => {
          const reach = line.height * 0.34;
          const free = paperBelow(pState, samples[index], line.left, line.top + line.height, line.width, reach);
          return free < reach ? free : null;
        });

    paragraph.look = { backgrounds: samples.map(([r, g, b]) => hex(r, g, b)), rgb: samples, color, uneven, density, tightBelow };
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
