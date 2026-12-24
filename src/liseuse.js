// La liseuse : le document recomposé en texte confortable. Une page A4 sur
// un téléphone est illisible sans zoomer ; ici, le texte prend la largeur de
// l'écran et la taille voulue — en traduction, en original, ou les deux.
//
// Rien n'est perdu de ce qui n'est pas du texte courant : formules en ligne
// (images exactes posées dans la phrase), formules isolées, code, figures et
// schémas sont découpés sur la page d'origine. Les tableaux et les
// diapositives, dont la disposition fait le sens, restent des images —
// traduites, elles aussi, par le même moteur que « Tout traduire ».
//
// Les pages se préparent une à une, en avance sur la lecture.
import { scrollMode } from "./fx.js";
import { state } from "./state.js";
import { dom } from "./dom.js";
import { LANGUAGES, loadEngine, friendlyTranslationError } from "./translate.js";
import { translateParagraph, translateParagraphs, keepReason, isProtectedWord, paragraphRanges, plainText } from "./protect.js";
import { drawPage, modelOfPage } from "./page-model.js";
import { findImageRegions, splitIntoSentencesWithOffsets } from "./text-layer.js";
import { formulaChips, splitMarked, chipOf, pageGeometry, ensureFonts, composeParagraph, paintParagraph } from "./full-doc-overlay.js";
import { onGlossaryChange } from "./glossary.js";
import { freeCanvas, constrained, trackStep } from "./device.js";
import { getSetting, saveSetting } from "./db.js";
import { goToPage, releasePage, updateMeta } from "./pdf-viewer.js";
import { destinationPage } from "./search-panel.js";
import { hideBubble, triggerTranslation, KEPT_WORD } from "./hover-translate.js";
import { initSegmented } from "./segmented.js";
import { toast } from "./toast.js";

const view = document.getElementById("liseuse");
const scroller = document.getElementById("liseuse-body");
const pageLabel = document.getElementById("liseuse-page");
const statusEl = document.getElementById("liseuse-status");
const listenBtn = document.getElementById("liseuse-listen");
const modeGroup = document.getElementById("liseuse-mode");
const openBtns = document.querySelectorAll("[data-open-liseuse]");

const SIZES = [15, 17, 19, 21, 24, 28];
const RENDER_WIDTH = constrained ? 1600 : 2000; // net même agrandi sur un écran dense
const AHEAD_PX = 1600; // pages préparées avant d'arriver à l'écran

let mode = "translated"; // "translated" | "original" | "both"
let sizeIndex = 2;
let session = null; // { doc, from, to, pages: Map(num → fiche), chain, observer }

getSetting("liseuse", null).then((saved) => {
  if (!saved) return;
  if (["translated", "original", "both"].includes(saved.mode)) mode = saved.mode;
  if (SIZES[saved.size]) sizeIndex = saved.size;
});
const remember = () => saveSetting("liseuse", { mode, size: sizeIndex }).catch(() => {});

// ─── Ouverture, fermeture ──────────────────────────────────────────────

export function openLiseuse() {
  const doc = state.pdfDoc;
  if (!doc || view.open) return;
  hideBubble();
  const from = dom.sourceLangSelect.value;
  const to = dom.targetLangSelect.value;
  session = { doc, from, to, pages: new Map(), chain: Promise.resolve(), observer: null, mark: null };
  // Même page qu'en fermant la liseuse : on reprend au passage exact.
  const mark = state.currentDocMeta?.reading;
  if (mark && mark.page === state.currentPage) session.mark = mark;
  document.getElementById("liseuse-title").textContent = state.currentDocMeta?.title || "Document";
  applyMode();
  applySize();
  scroller.textContent = "";
  for (let num = 1; num <= doc.numPages; num += 1) {
    const section = document.createElement("section");
    section.className = "lis-page is-empty";
    section.dataset.page = String(num);
    section.setAttribute("aria-label", `Page ${num}`);
    scroller.appendChild(section);
    session.pages.set(num, { num, section, state: "empty", blocks: [], urls: [] });
  }
  // Une fenêtre modale est au-dessus de tout : la bulle et les messages y
  // sont accueillis le temps de la lecture.
  view.append(dom.bubble, toasts);
  view.showModal();
  loadOutline(session);
  scroller.focus({ preventScroll: true });
  const start = session.pages.get(state.currentPage)?.section;
  if (start) scroller.scrollTop = start.offsetTop;
  updatePosition();
  session.observer = new IntersectionObserver(
    (entries) => entries.forEach((entry) => entry.isIntersecting && prepare(Number(entry.target.dataset.page))),
    { root: scroller, rootMargin: `${AHEAD_PX}px 0px` }
  );
  // La page de départ d'abord ; les autres suivent dans l'ordre de lecture.
  prepare(state.currentPage);
  session.pages.forEach(({ section }) => session.observer.observe(section));
}

const toasts = document.getElementById("toasts");
// Échap ferme d'abord la bulle, puis la liseuse.
view.addEventListener("cancel", (event) => {
  if (event.target !== view || dom.bubble.hidden) return;
  event.preventDefault();
  hideBubble();
});
view.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || dom.bubble.hidden) return;
  event.preventDefault();
  event.stopPropagation();
  hideBubble();
});
view.addEventListener("close", (closing) => {
  if (closing.target !== view) return;
  saveMark();
  hideBubble();
  document.body.append(dom.bubble, toasts);
  stopListening();
  const ended = session;
  session = null;
  if (!ended) return;
  const page = ended.page || state.currentPage;
  ended.observer?.disconnect();
  ended.pages.forEach(releaseUrls);
  scroller.textContent = "";
  if (ended.doc === state.pdfDoc && page !== state.currentPage) goToPage(page);
});

function releaseUrls(sheet) {
  sheet.urls.forEach((url) => URL.revokeObjectURL(url));
  sheet.urls = [];
}

// ─── Préparation d'une page ────────────────────────────────────────────

const wantsTranslation = () => mode !== "original" && session.from !== session.to;

function prepare(num) {
  const own = session;
  const sheet = own?.pages.get(num);
  if (!sheet) return;
  const complete = sheet.state === "ready" && (!wantsTranslation() || sheet.translated);
  if (complete || sheet.queued) return;
  sheet.queued = true;
  own.chain = own.chain.then(async () => {
    sheet.queued = false;
    if (own !== session) return;
    try {
      if (sheet.state !== "ready" || (wantsTranslation() && !sheet.translated && sheet.blocks.some((b) => b.live))) {
        await trackStep(`liseuse, page ${num}`, buildPage(own, sheet));
      } else if (wantsTranslation() && !sheet.translated) {
        await translateBlocks(own, sheet);
      }
    } catch (err) {
      if (own !== session) return;
      console.error(`Liseuse, page ${num} :`, err);
      showStatus(friendlyTranslationError(err), true);
      if (sheet.state !== "ready") {
        place(() => {
          sheet.section.classList.remove("is-empty");
          sheet.section.innerHTML = '<p class="lis-note">Cette page n\'a pas pu être préparée. Elle reste lisible dans la vue normale.</p>';
        });
        sheet.state = "ready";
        sheet.translated = true;
      }
    }
  });
}

// Change le contenu sans faire sauter le texte sous les yeux : ce qui est en
// haut de l'écran y reste, quoi qui grandisse ou rétrécisse au-dessus.
function place(change) {
  const top = scroller.getBoundingClientRect().top;
  const pages = [...scroller.children];
  const page = pages.find((node) => node.getBoundingClientRect().bottom > top + 1);
  const block = page && [...page.children].find((node) => node.getBoundingClientRect().bottom > top + 1);
  const before = [block, page].map((node) => node?.getBoundingClientRect().top);
  change();
  const node = block?.isConnected ? block : page;
  if (node) scroller.scrollTop += node.getBoundingClientRect().top - before[node === block ? 0 : 1];
}

async function buildPage(own, sheet) {
  const { doc, from } = own;
  const page = await doc.getPage(sheet.num);
  const native = page.getViewport({ scale: 1 });
  const scale = RENDER_WIDTH / native.width;
  const { canvas, ctx, viewport } = await drawPage(page, scale);
  try {
    if (own !== session) return;
    const model = await modelOfPage({ doc, page, num: sheet.num, canvas, viewport, scale, lang: from, images: false });
    if (own !== session) return;
    const layout = await layoutOf({ page, model, canvas, ctx, scale });
    if (own !== session) return;
    const pseudo = { paragraphs: model, canvas, outputScale: 1, width: canvas.width, height: canvas.height };
    const urls = [];
    const keepUrl = async (box) => {
      const url = await cropUrl(canvas, box);
      if (url) urls.push(url);
      return url;
    };
    const blocks = [];
    for (const item of layout) {
      if (item.type === "text") {
        blocks.push({ type: "text", paragraph: item.paragraph, look: item.look, chips: formulaChips(pseudo, item.paragraph) });
      } else {
        blocks.push({ type: "figure", box: item.box, live: item.live, look: item.look, url: await keepUrl(item.box), em: item.box.width / item.body });
      }
    }
    if (own !== session) return urls.forEach((url) => URL.revokeObjectURL(url));
    releaseUrls(sheet);
    Object.assign(sheet, { blocks, urls, state: "ready", translated: false });
    place(() => renderSheet(own, sheet));
    resumeAt(own, sheet);

    // Tableaux et diapositives : traduits sur le dessin de la page, puis
    // découpés de nouveau.
    const live = blocks.filter((block) => block.live);
    if (wantsTranslation() && live.length) {
      await ensureFonts(model);
      const geometry = pageGeometry(pseudo);
      const painted = [];
      for (let i = 0; i < model.length; i += 1) {
        if (own !== session) return;
        if (!live.some((block) => inside(boxOf(model[i]), block.box))) continue;
        const text = await translateParagraph(model[i], own.from, own.to, { onEngineNeeded: () => prepareEngine(own) });
        if (text != null) painted.push(composeParagraph(pseudo, geometry, i, text));
      }
      painted.forEach((ops) => paintParagraph(ctx, ops));
      for (const block of live) {
        // Une case traduite plus longue que l'original élargit la découpe.
        const drawn = painted.flat().filter((op) => op.text && inside(op, block.box));
        const box = drawn.map(({ left, top, width, height }) => ({ left, top, width, height })).reduce(union, block.box);
        block.translatedEm = box.width / (block.box.width / block.em);
        block.translatedUrl = await cropUrl(canvas, box);
        if (block.translatedUrl) sheet.urls.push(block.translatedUrl);
        fillFigure(block);
      }
    }
  } finally {
    freeCanvas(canvas);
    releasePage(page);
  }
  if (own === session && wantsTranslation()) await translateBlocks(own, sheet);
}

async function translateBlocks(own, sheet) {
  const todo = sheet.blocks.filter((block) => block.type === "text" && block.translation == null);
  const complete = await translateParagraphs(todo.map((block) => block.paragraph), own.from, own.to, {
    onEngineNeeded: () => prepareEngine(own),
    wanted: () => own === session && wantsTranslation(),
    onEach: (text, i) => showTranslation(own, sheet, todo[i], text),
  });
  if (!complete) return;
  sheet.translated = true;
  hideStatus();
}

async function translateBlock(own, block) {
  const text = await translateParagraph(block.paragraph, own.from, own.to, { onEngineNeeded: () => prepareEngine(own) });
  if (own !== session) return;
  showTranslation(own, own.pages.get(Number(block.el?.closest(".lis-page")?.dataset.page)), block, text);
}

function showTranslation(own, sheet, block, text) {
  block.translation = text ?? markedOriginal(block.paragraph);
  if (sheet) place(() => fillText(own, block));
}

async function prepareEngine(own) {
  await loadEngine(own.from, own.to, (p) => {
    if (own === session) showStatus(`Préparation du traducteur… ${Math.round(p)} %`);
  });
  if (own === session) hideStatus();
}

// ─── Lecture de la mise en page ────────────────────────────────────────

const boxOf = (paragraph) => {
  const left = Math.min(...paragraph.lines.map((l) => l.left));
  const top = Math.min(...paragraph.lines.map((l) => l.top));
  const right = Math.max(...paragraph.lines.map((l) => l.left + l.width));
  // Une ligne va du haut du corps à la ligne de base : on ajoute les jambages.
  const bottom = Math.max(...paragraph.lines.map((l) => l.top + l.height * 1.28));
  return { left, top, width: right - left, height: bottom - top };
};
const inside = (a, b) => {
  const x = a.left + a.width / 2;
  const y = a.top + a.height / 2;
  return x >= b.left && x <= b.left + b.width && y >= b.top && y <= b.top + b.height;
};
const union = (a, b) => {
  const left = Math.min(a.left, b.left);
  const top = Math.min(a.top, b.top);
  return {
    left,
    top,
    width: Math.max(a.left + a.width, b.left + b.width) - left,
    height: Math.max(a.top + a.height, b.top + b.height) - top,
  };
};
const median = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)] || 1;

/** Suite de blocs dans l'ordre de lecture : textes et découpes de la page. */
async function layoutOf({ page, model, canvas, ctx, scale }) {
  const full = { left: 0, top: 0, width: canvas.width, height: canvas.height };
  const items = model.map((paragraph) => ({ paragraph, box: boxOf(paragraph), keep: keepReason(paragraph) }));
  const heights = items.flatMap(({ paragraph }) => paragraph.lines.map((l) => [l.height, l.width]));
  const body = weightedMedian(heights);

  // Diapositive : la disposition porte le sens, la page entière est gardée.
  // Son texte suit dessous, à une taille lisible sur un petit écran.
  if (canvas.width > canvas.height * 1.12) {
    return [
      { type: "figure", box: full, live: model.length > 0, look: "slide", body },
      ...items
        .filter(({ keep, paragraph }) => !keep && /\p{L}{3}/u.test(paragraph.text))
        .map(({ paragraph, box }) => ({ type: "text", box, paragraph, look: lookOf(paragraph, body) })),
    ];
  }

  const ink = inkRows(ctx, canvas);
  // Tableaux : au moins deux rangées qui se suivent de trois cases ou plus.
  const tables = findTables(items, body);

  const blocks = [];
  let previousKeep = null;
  for (const item of items) {
    const table = tables.find((t) => inside(item.box, t));
    if (table) {
      if (!blocks.some((b) => b.box === table)) blocks.push({ type: "figure", box: table, live: true, look: "table" });
      previousKeep = null;
      continue;
    }
    const edge = item.box.top < canvas.height * 0.07 || item.box.top + item.box.height > canvas.height * 0.93;
    const text = item.paragraph.text.trim();
    // Numéro de page, filet de titre courant : inutiles hors de la page.
    if (edge && text.length <= 8 && !/\p{L}{3}/u.test(text)) continue;
    if (item.keep) {
      // Morceaux voisins d'une même formule ou d'un même bloc de code.
      const near =
        previousKeep &&
        item.box.top < previousKeep.box.top + previousKeep.box.height + body * 1.6 &&
        item.box.top + item.box.height > previousKeep.box.top - body * 1.6;
      if (near) previousKeep.box = union(previousKeep.box, item.box);
      else {
        previousKeep = { type: "figure", box: item.box, look: item.keep === "code" ? "code" : "formula" };
        blocks.push(previousKeep);
      }
      continue;
    }
    previousKeep = null;
    blocks.push({ type: "text", box: item.box, paragraph: item.paragraph, look: lookOf(item.paragraph, body) });
  }
  // Une formule isolée est souvent plus haute que ses lettres (fractions,
  // racines) : on étend la découpe jusqu'au blanc.
  blocks.filter((b) => b.look === "formula" || b.look === "code").forEach((b) => growToBlank(b, ink, items, canvas));

  // Figures : images du PDF, et dessins vectoriels repérés comme de l'encre
  // dans une bande sans texte.
  const figures = [];
  const regions = await findImageRegions(page, [], scale).catch(() => []);
  regions.forEach((r) =>
    figures.push({ left: r.left * canvas.width, top: r.top * canvas.width, width: r.width * canvas.width, height: r.height * canvas.width })
  );
  blankBands(items, canvas, body).forEach((band) => {
    const box = ink.boundsBetween(band.top, band.bottom, band.left, band.right);
    if (box && box.height > body * 2.2 && box.width > body * 3 && !figures.some((f) => inside(box, f) || inside(f, box))) figures.push(box);
  });
  figures
    // Une image de fond (page scannée) n'est pas une figure.
    .filter((f) => f.width * f.height < canvas.width * canvas.height * 0.85)
    .filter((f) => !blocks.some((b) => b.type === "figure" && (inside(f, b.box) || inside(b.box, f))))
    .forEach((box) => {
      const grown = { type: "figure", box, look: "image" };
      const at = blocks.findIndex((b) => b.box.top >= box.top && b.box.left < box.left + box.width && b.box.left + b.box.width > box.left);
      if (at === -1) blocks.push(grown);
      else blocks.splice(at, 0, grown);
    });
  blocks.forEach((block) => {
    block.body = body;
  });
  return blocks;
}

function weightedMedian(pairs) {
  const sorted = [...pairs].sort((a, b) => a[0] - b[0]);
  const half = sorted.reduce((sum, [, w]) => sum + w, 0) / 2;
  let seen = 0;
  for (const [value, weight] of sorted) {
    seen += weight;
    if (seen >= half) return value;
  }
  return 12;
}

function lookOf(paragraph, body) {
  const ratio = median(paragraph.lines.map((l) => l.height)) / body;
  const short = paragraph.text.length < 110 && paragraph.lines.length <= 3;
  if (short && ratio > 1.45) return "title";
  if (short && (ratio > 1.14 || (paragraph.bold && paragraph.lines.length === 1))) return "heading";
  return ratio < 0.86 ? "small" : "body";
}

function findTables(items, body) {
  const cells = items.filter(({ paragraph }) => paragraph.lines.length === 1).sort((a, b) => a.box.top - b.box.top);
  const rows = [];
  cells.forEach((cell) => {
    const middle = cell.box.top + cell.box.height / 2;
    const row = rows.find((r) => Math.abs(r.middle - middle) < body * 0.5);
    if (row) row.cells.push(cell);
    else rows.push({ middle, cells: [cell] });
  });
  const tables = [];
  let run = [];
  const close = () => {
    if (run.length >= 2) {
      let box = run.flatMap((r) => r.cells.map((c) => c.box)).reduce(union);
      // En-tête serré, lu d'un seul tenant : une ligne courte juste au-dessus,
      // dans la largeur du tableau, en fait partie.
      const head = cells.find(
        ({ box: b, paragraph }) =>
          b.top + b.height <= box.top + body * 0.6 &&
          b.top + b.height > box.top - body * 1.8 &&
          b.left > box.left - body * 6 &&
          b.left + b.width < box.left + box.width + body * 6 &&
          !/[.:;!?]$/u.test(paragraph.text.trim())
      );
      if (head) box = union(box, head.box);
      tables.push({ left: box.left - body, top: box.top - body * 0.7, width: box.width + body * 2, height: box.height + body * 1.2 });
    }
    run = [];
  };
  rows
    .sort((a, b) => a.middle - b.middle)
    .forEach((row) => {
      const wide = row.cells.length >= 3;
      if (wide && run.length && row.middle - run[run.length - 1].middle > body * 4) close();
      if (wide) run.push(row);
      else if (run.length && row.middle - run[run.length - 1].middle > body * 2.6) close();
    });
  close();
  return tables;
}

// Encre de la page : ce qui est dessiné, par opposition au papier blanc.
function inkRows(ctx, canvas) {
  const { width, height } = canvas;
  const { data } = ctx.getImageData(0, 0, width, height);
  const inked = (x, y) => {
    const i = (y * width + x) * 4;
    return data[i] + data[i + 1] + data[i + 2] < 690;
  };
  const blank = (y, x0 = 0, x1 = width) => {
    if (y < 0 || y >= height) return true;
    for (let x = Math.max(0, x0); x < Math.min(width, x1); x += 2) if (inked(x, y)) return false;
    return true;
  };
  return {
    blank,
    /** Étendue de l'encre dans une zone, ou null si elle est vide. */
    boundsBetween(top, bottom, x0 = 0, x1 = width) {
      const from = Math.max(0, Math.round(x0));
      const to = Math.min(width, Math.round(x1));
      let y0 = Math.max(0, Math.round(top));
      let y1 = Math.min(height - 1, Math.round(bottom));
      while (y0 < y1 && blank(y0, from, to)) y0 += 1;
      while (y1 > y0 && blank(y1, from, to)) y1 -= 1;
      if (y1 <= y0) return null;
      let left = to;
      let right = from;
      for (let y = y0; y <= y1; y += 1) {
        for (let x = from; x < left; x += 1) if (inked(x, y)) left = x;
        for (let x = to - 1; x > right; x -= 1) if (inked(x, y)) right = x;
      }
      const pad = 6;
      return { left: Math.max(0, left - pad), top: Math.max(0, y0 - pad), width: right - left + 2 * pad, height: y1 - y0 + 2 * pad };
    },
  };
}

function growToBlank(block, ink, items, canvas) {
  const others = items.filter((item) => !item.keep).map((item) => item.box);
  const limit = canvas.height * 0.05;
  let top = Math.floor(block.box.top);
  let bottom = Math.ceil(block.box.top + block.box.height);
  const free = (y) => !others.some((o) => y > o.top - 2 && y < o.top + o.height + 2);
  for (let n = 0; n < limit && !ink.blank(top - 1) && free(top - 1); n += 1) top -= 1;
  for (let n = 0; n < limit && !ink.blank(bottom + 1) && free(bottom + 1); n += 1) bottom += 1;
  const alone = !others.some((o) => o.top < bottom && o.top + o.height > top);
  const wide = alone ? ink.boundsBetween(top, bottom) : null;
  block.box = wide || { ...block.box, top: top - 4, height: bottom - top + 8, left: block.box.left - 6, width: block.box.width + 12 };
}

// Bandes sans texte : sur toute la largeur, ou colonne par colonne quand
// (presque) aucun texte ne traverse le milieu de la page.
function blankBands(items, canvas, body) {
  const middle = canvas.width / 2;
  const crossing = items.filter(({ box }) => box.left < middle - body && box.left + box.width > middle + body);
  const inColumns = items.length >= 6 && crossing.length <= items.length * 0.2;
  const columns = inColumns ? [[0, middle], [middle, canvas.width]] : [[0, canvas.width]];
  return columns.flatMap(([left, right]) => {
    const covered = items
      .filter(({ box }) => box.left < right - body && box.left + box.width > left + body)
      .map(({ box }) => [box.top - body * 0.3, box.top + box.height + body * 0.2])
      .sort((a, b) => a[0] - b[0]);
    const bands = [];
    let cursor = canvas.height * 0.04;
    [...covered, [canvas.height * 0.94, canvas.height]].forEach(([top, bottom]) => {
      if (top - cursor > body * 3) bands.push({ top: cursor, bottom: top, left, right });
      cursor = Math.max(cursor, bottom);
    });
    return bands;
  });
}

async function cropUrl(canvas, box) {
  const left = Math.max(0, Math.floor(box.left));
  const top = Math.max(0, Math.floor(box.top));
  const width = Math.min(canvas.width - left, Math.ceil(box.width));
  const height = Math.min(canvas.height - top, Math.ceil(box.height));
  if (width < 4 || height < 4) return null;
  const crop = document.createElement("canvas");
  crop.width = width;
  crop.height = height;
  crop.getContext("2d").drawImage(canvas, left, top, width, height, 0, 0, width, height);
  const blob = await new Promise((resolve) => crop.toBlob(resolve, width * height > 600_000 ? "image/jpeg" : "image/png", 0.9));
  freeCanvas(crop);
  return blob ? URL.createObjectURL(blob) : null;
}

// ─── Affichage ─────────────────────────────────────────────────────────

function markedOriginal(paragraph) {
  let out = "";
  let cursor = 0;
  paragraphRanges(paragraph).forEach(([a, b], i) => {
    out += `${paragraph.text.slice(cursor, a)}\uE000${i}\uE001`;
    cursor = b;
  });
  return out + paragraph.text.slice(cursor);
}

// Texte et formules : chaque formule est l'image de l'original, à l'échelle
// du corps choisi (dimensions en `em`), posée sur la ligne de base.
function writeMarked(el, text, block) {
  el.textContent = "";
  const size = median(block.paragraph.lines.map((l) => l.height));
  splitMarked(text).forEach((part) => {
    const chip = chipOf(part, block.chips);
    if (!chip) {
      el.append(plainText(part, block.paragraph));
      return;
    }
    chip.url ||= chip.canvas.toDataURL();
    const img = document.createElement("img");
    img.className = "lis-chip";
    img.src = chip.url;
    img.alt = plainText(part, block.paragraph);
    img.style.width = `${chip.w / size}em`;
    img.style.height = `${chip.h / size}em`;
    img.style.verticalAlign = `${-(chip.h - chip.above) / size}em`;
    el.append(img);
  });
}

function renderSheet(own, sheet) {
  const { section } = sheet;
  section.classList.remove("is-empty");
  section.textContent = "";
  const mark = document.createElement("p");
  mark.className = "lis-folio";
  mark.textContent = String(sheet.num);
  section.appendChild(mark);
  if (!sheet.blocks.length) {
    const note = document.createElement("p");
    note.className = "lis-note";
    note.textContent = "Page sans texte.";
    section.appendChild(note);
  }
  sheet.blocks.forEach((block) => {
    if (block.type === "figure") {
      const figure = document.createElement("figure");
      figure.className = `lis-figure is-${block.look}`;
      const img = document.createElement("img");
      img.decoding = "async";
      figure.appendChild(img);
      block.el = figure;
      fillFigure(block);
      section.appendChild(figure);
      return;
    }
    const tag = block.look === "title" ? "h2" : block.look === "heading" ? "h3" : "div";
    const el = document.createElement(tag);
    el.className = `lis-text is-${block.look}`;
    el.tabIndex = 0;
    const original = document.createElement("p");
    original.className = "lis-original";
    original.lang = own.from;
    writeMarked(original, markedOriginal(block.paragraph), block);
    const translated = document.createElement("p");
    translated.className = "lis-translated";
    translated.lang = own.to;
    if (block.paragraph.italic) el.classList.add("is-italic");
    el.append(original, translated);
    block.el = el;
    el._block = block;
    fillText(own, block);
    section.appendChild(el);
  });
}

function fillText(own, block) {
  const target = block.el?.querySelector(".lis-translated");
  if (!target) return;
  const pending = block.translation == null;
  block.el.classList.toggle("is-pending", pending && own.from !== own.to);
  if (own.from === own.to) block.el.classList.add("is-same");
  if (!pending) writeMarked(target, block.translation, block);
}

function fillFigure(block) {
  const img = block.el?.querySelector("img");
  if (!img) return;
  const translated = mode !== "original" && block.translatedUrl;
  const url = translated || block.url;
  const em = translated ? block.translatedEm : block.em;
  if (url) img.src = url;
  img.alt = { table: "Tableau", slide: "Diapositive", code: "Code", formula: "Formule" }[block.look] || "Figure";
  // À l'échelle du texte : une formule a le corps de la phrase qui l'entoure.
  if (block.look !== "slide") img.style.width = `${Math.round(em * (block.look === "code" ? 82 : 100)) / 100}em`;
}

// Toucher un mot de l'original le traduit dans sa phrase, comme sur la page.
// Toucher une traduction montre l'original juste dessous (puis ses mots).
scroller.addEventListener("click", async (event) => {
  const el = event.target.closest(".lis-text");
  if (el && session && event.target.closest(".lis-original") && window.getSelection()?.isCollapsed) {
    if (touchWord(el, event)) return;
  }
  hideBubble();
  if (!el || mode === "both" || !session || !window.getSelection()?.isCollapsed) return;
  revealOther(el);
});
scroller.addEventListener("keydown", (event) => {
  const el = event.target.closest?.(".lis-text");
  if (el && (event.key === "Enter" || event.key === " ")) {
    event.preventDefault();
    revealOther(el);
  }
});
// Mot sous le doigt : { word, sentence, position } et son ancre, ou rien.
function touchWord(el, event) {
  const own = session;
  const spot = document.caretPositionFromPoint?.(event.clientX, event.clientY);
  const legacy = spot ? null : document.caretRangeFromPoint?.(event.clientX, event.clientY);
  const node = spot?.offsetNode || legacy?.startContainer;
  if (node?.nodeType !== 3 || own.from === own.to) return false;
  const text = node.data;
  const inWord = (char) => char !== undefined && /[\p{L}\p{N}'’-]/u.test(char);
  let start = spot ? spot.offset : legacy.startOffset;
  let end = start;
  while (start > 0 && inWord(text[start - 1])) start -= 1;
  while (end < text.length && inWord(text[end])) end += 1;
  while (start < end && /['’-]/u.test(text[start])) start += 1;
  while (end > start && /['’-]/u.test(text[end - 1])) end -= 1;
  const word = text.slice(start, end);
  if (!/[\p{L}\p{N}]/u.test(word)) return false;
  const range = document.createRange();
  range.setStart(node, start);
  range.setEnd(node, end);
  // Le doigt doit être vraiment sur le mot, pas dans la marge en bout de ligne.
  const near = [...range.getClientRects()].some(
    (r) => event.clientX > r.left - 10 && event.clientX < r.right + 10 && event.clientY > r.top - 8 && event.clientY < r.bottom + 8
  );
  if (!near) return false;

  // Sa place dans le paragraphe (une formule compte pour son texte d'origine).
  let offset = start;
  for (let before = node.previousSibling; before; before = before.previousSibling) offset += (before.data ?? before.alt ?? "").length;
  const { paragraph } = el._block;
  const sentence = splitIntoSentencesWithOffsets(paragraph.text, own.from).find((s) => offset < s.end) || { text: paragraph.text, textStart: 0 };
  const page = el.closest(".lis-page").dataset.page;
  const anchor = {
    get isConnected() {
      return node.isConnected;
    },
    getBoundingClientRect: () => range.getBoundingClientRect(),
    closest: (selector) => (selector === ".page-wrapper" ? { dataset: { pageNum: page } } : node.parentElement.closest(selector)),
    focus: () => el.focus({ preventScroll: true }),
  };
  markWord(range);
  triggerTranslation(
    word,
    anchor,
    "word",
    { word, sentence: sentence.text, position: Math.max(0, offset - sentence.textStart) },
    isProtectedWord(word, sentence.text) ? KEPT_WORD : null
  );
  return true;
}

// Mot surligné sans toucher au texte (API CSS Highlight, là où elle existe).
function markWord(range) {
  if (!window.Highlight || !CSS.highlights) return;
  CSS.highlights.set("lis-word", new Highlight(range));
}
new MutationObserver(() => dom.bubble.hidden && window.CSS?.highlights?.delete("lis-word")).observe(dom.bubble, { attributeFilter: ["hidden"] });

async function revealOther(el) {
  const own = session;
  const block = el._block;
  if (!own || !block || own.from === own.to) return;
  el.classList.toggle("shows-both");
  if (block.translation == null && el.classList.contains("shows-both")) {
    try {
      await translateBlock(own, block);
    } catch (err) {
      if (own === session) showStatus(friendlyTranslationError(err), true);
    }
  }
}

// ─── Réglages de lecture ───────────────────────────────────────────────

function applyMode() {
  view.dataset.mode = mode;
  const input = modeGroup.querySelector(`input[value="${mode}"]`);
  if (input) input.checked = true;
}
initSegmented(modeGroup, (value) => {
  if (value === mode) return;
  const anchor = anchorBlock();
  mode = value;
  remember();
  applyMode();
  stopListening();
  if (!session) return;
  session.pages.forEach((sheet) => sheet.blocks.forEach((block) => block.type === "figure" && fillFigure(block)));
  restore(anchor);
  const top = scroller.scrollTop;
  session.pages.forEach(({ num, section }) => {
    if (section.offsetTop < top + scroller.clientHeight + AHEAD_PX && section.offsetTop + section.offsetHeight > top - AHEAD_PX) prepare(num);
  });
});

function applySize() {
  view.style.setProperty("--lis-size", `${SIZES[sizeIndex]}px`);
  document.getElementById("liseuse-smaller").disabled = sizeIndex === 0;
  document.getElementById("liseuse-larger").disabled = sizeIndex === SIZES.length - 1;
}
function changeSize(step) {
  const anchor = anchorBlock();
  sizeIndex = Math.min(SIZES.length - 1, Math.max(0, sizeIndex + step));
  applySize();
  restore(anchor);
  remember();
}
document.getElementById("liseuse-smaller").addEventListener("click", () => changeSize(-1));
document.getElementById("liseuse-larger").addEventListener("click", () => changeSize(1));

// Le passage en haut de l'écran y reste quand la mise en page change.
function anchorBlock() {
  const top = scroller.getBoundingClientRect().top;
  const el = [...scroller.querySelectorAll(".lis-text, .lis-figure")].find((node) => node.getBoundingClientRect().bottom > top + 8);
  return el ? { el, offset: el.getBoundingClientRect().top - top } : null;
}
function restore(anchor) {
  if (!anchor?.el.isConnected) return;
  scroller.scrollTop += anchor.el.getBoundingClientRect().top - scroller.getBoundingClientRect().top - anchor.offset;
}

// ─── Marque-page exact ─────────────────────────────────────────────────
// La place dans la liseuse : page, bloc, et hauteur dans ce bloc.
// Relevée quand le défilement se pose (fermée, la fenêtre n'a plus de
// dimensions) et enregistrée en sortant.
function readMark() {
  const anchor = session && anchorBlock();
  if (!anchor || session.mark) return;
  const section = anchor.el.closest(".lis-page");
  session.last = {
    page: Number(section.dataset.page),
    block: [...section.children].indexOf(anchor.el),
    ratio: Math.min(1, Math.max(-1, -anchor.offset / (anchor.el.offsetHeight || 1))),
  };
}
function saveMark() {
  if (session?.last && session.doc === state.pdfDoc) updateMeta({ reading: session.last });
}
document.addEventListener("visibilitychange", () => document.hidden && view.open && saveMark());
let markTimer = null;

function resumeAt(own, sheet) {
  const { mark } = own;
  if (!mark || mark.page !== sheet.num) return;
  own.mark = null;
  const el = sheet.section.children[mark.block];
  if (el) scroller.scrollTop += el.getBoundingClientRect().top - scroller.getBoundingClientRect().top + el.offsetHeight * mark.ratio;
}
// L'utilisateur a déjà bougé : on ne le ramène pas en arrière.
["wheel", "touchmove", "keydown"].forEach((type) =>
  scroller.addEventListener(type, () => session && (session.mark = null), { passive: true })
);

// ─── Sommaire ──────────────────────────────────────────────────────────
const tocBtn = document.getElementById("liseuse-toc");
const toc = document.getElementById("liseuse-outline");
function showToc(open) {
  toc.hidden = !open;
  tocBtn.setAttribute("aria-expanded", String(open));
}
async function loadOutline(own) {
  tocBtn.hidden = true;
  showToc(false);
  const outline = (await own.doc.getOutline().catch(() => null)) || [];
  if (own !== session || !outline.length) return;
  toc.textContent = "";
  const add = (items, depth) =>
    items.forEach((item) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "outline-item";
      button.style.setProperty("--depth", String(depth));
      button.textContent = item.title || "—";
      button.addEventListener("click", async () => {
        const num = await destinationPage(own.doc, item.dest);
        showToc(false);
        const sheet = own === session && own.pages.get(num);
        if (!sheet) return;
        own.mark = null;
        prepare(num);
        scroller.scrollTop = sheet.section.offsetTop;
      });
      toc.appendChild(button);
      if (item.items?.length && depth < 3) add(item.items, depth + 1);
    });
  add(outline, 0);
  tocBtn.hidden = false;
}
tocBtn.addEventListener("click", () => showToc(toc.hidden));
scroller.addEventListener("pointerdown", () => showToc(false));

function updatePosition() {
  if (!session) return;
  const middle = scroller.scrollTop + scroller.clientHeight * 0.35;
  let current = 1;
  session.pages.forEach(({ num, section }) => {
    if (section.offsetTop <= middle) current = num;
  });
  session.page = current;
  pageLabel.textContent = `${current} / ${session.doc.numPages}`;
}
let ticking = false;
scroller.addEventListener(
  "scroll",
  () => {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(() => {
      ticking = false;
      updatePosition();
      clearTimeout(markTimer);
      markTimer = setTimeout(readMark, 200);
    });
  },
  { passive: true }
);

function showStatus(message, isError = false) {
  statusEl.textContent = message;
  statusEl.classList.toggle("is-error", isError);
  statusEl.hidden = false;
}
function hideStatus() {
  if (!statusEl.classList.contains("is-error")) statusEl.hidden = true;
}
statusEl.addEventListener("click", () => {
  statusEl.hidden = true;
  statusEl.classList.remove("is-error");
});

// Terme du glossaire modifié : les traductions affichées sont refaites.
onGlossaryChange(() => {
  session?.pages.forEach((sheet) => {
    sheet.translated = false;
    sheet.blocks.forEach((block) => {
      block.translation = null;
      block.translatedUrl = null;
    });
    if (sheet.state === "ready") prepare(sheet.num);
  });
});

// ─── Lecture à voix haute ──────────────────────────────────────────────
// Phrase par phrase, dans la langue affichée, en suivant le texte des yeux.
// Les voix sont celles de l'appareil : rien n'est envoyé.

const SPEECH_LANG = { en: "en-US", fr: "fr-FR", es: "es-ES", de: "de-DE", it: "it-IT", nl: "nl-NL", ru: "ru-RU" };
let speaking = null; // { stop }
listenBtn.hidden = !("speechSynthesis" in window);

function stopListening() {
  if (!speaking) return;
  speaking.stopped = true;
  speaking = null;
  window.speechSynthesis.cancel();
  scroller.querySelectorAll(".is-spoken").forEach((el) => el.classList.remove("is-spoken"));
  listenBtn.setAttribute("aria-pressed", "false");
  listenBtn.querySelector("use").setAttribute("href", "#i-speak");
}

function speak(text, lang) {
  return new Promise((resolve, reject) => {
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = SPEECH_LANG[lang] || lang;
    const voice = window.speechSynthesis.getVoices().find((v) => v.lang.toLowerCase().startsWith(lang));
    if (voice) utterance.voice = voice;
    utterance.onend = resolve;
    utterance.onerror = (event) => (event.error === "canceled" || event.error === "interrupted" ? resolve() : reject(new Error(event.error)));
    window.speechSynthesis.speak(utterance);
  });
}

// Morceaux courts : certains navigateurs coupent une lecture trop longue.
function speechParts(text) {
  const sentences = text.match(/[^.!?…]+[.!?…]*\s*/gu) || [text];
  const parts = [];
  sentences.forEach((sentence) => {
    const last = parts[parts.length - 1];
    if (last && last.length + sentence.length < 180) parts[parts.length - 1] += sentence;
    else parts.push(sentence);
  });
  return parts.map((part) => part.trim()).filter((part) => /[\p{L}\p{N}]/u.test(part));
}

async function startListening() {
  const own = session;
  const run = { stopped: false };
  speaking = run;
  listenBtn.setAttribute("aria-pressed", "true");
  listenBtn.querySelector("use").setAttribute("href", "#i-stop");
  const useTranslation = mode !== "original" && own.from !== own.to;
  const lang = useTranslation ? own.to : own.from;
  const alive = () => !run.stopped && own === session;
  let first = anchorBlock()?.el;
  try {
    for (let num = own.page || 1; num <= own.doc.numPages; num += 1) {
      const sheet = own.pages.get(num);
      prepare(num);
      if (num < own.doc.numPages) prepare(num + 1);
      while (alive() && !(sheet.state === "ready" && (!useTranslation || sheet.translated))) await new Promise((r) => setTimeout(r, 150));
      for (const block of sheet.blocks) {
        if (!alive()) return;
        if (first && block.el !== first) continue;
        first = null;
        if (block.type !== "text") continue;
        const text = useTranslation ? block.translation : block.paragraph.text;
        block.el.classList.add("is-spoken");
        const rect = block.el.getBoundingClientRect();
        const frame = scroller.getBoundingClientRect();
        if (rect.top < frame.top + 20 || rect.bottom > frame.bottom - 90) {
          scroller.scrollBy({ top: rect.top - frame.top - frame.height * 0.25, behavior: scrollMode() });
        }
        for (const part of speechParts(plainText(text || "", block.paragraph))) {
          if (!alive()) return;
          await speak(part, lang);
        }
        block.el.classList.remove("is-spoken");
      }
      first = null;
    }
    if (alive()) stopListening();
  } catch (err) {
    if (!alive()) return;
    console.warn("Lecture à voix haute interrompue :", err);
    stopListening();
    showStatus(`Aucune voix ${LANGUAGES[lang]?.label.toLowerCase() || ""} disponible sur cet appareil.`, true);
  }
}
listenBtn.addEventListener("click", () => (speaking ? stopListening() : startListening()));

document.getElementById("liseuse-close").addEventListener("click", () => view.close());
openBtns.forEach((btn) =>
  btn.addEventListener("click", () => {
    if (!state.pdfDoc) return toast("Ouvre d'abord un document.");
    return openLiseuse();
  })
);
