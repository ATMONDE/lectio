// Ce qu'il y a sur une page, dans l'ordre de lecture : textes (titres,
// paragraphes, notes) et découpes (formules, code, tableaux, figures).
// Partagé par la liseuse et l'export EPUB.
import { keepReason } from "./keep.js";
import { paragraphRanges, translateParagraph } from "./protect.js";
import { findImageRegions } from "./scan-text.js";
import { pageGeometry, ensureFonts, composeParagraph } from "./overlay-compose.js";
import { paintParagraph } from "./formula-chips.js";
import { styledSource } from "./emphasis.js";
import { freeCanvas } from "./device.js";

// ─── Lecture de la mise en page ────────────────────────────────────────

export const boxOf = (paragraph) => {
  const left = Math.min(...paragraph.lines.map((l) => l.left));
  const top = Math.min(...paragraph.lines.map((l) => l.top));
  const right = Math.max(...paragraph.lines.map((l) => l.left + l.width));
  // Une ligne va du haut du corps à la ligne de base : on ajoute les jambages.
  const bottom = Math.max(...paragraph.lines.map((l) => l.top + l.height * 1.28));
  return { left, top, width: right - left, height: bottom - top };
};
export const inside = (a, b) => {
  const x = a.left + a.width / 2;
  const y = a.top + a.height / 2;
  return x >= b.left && x <= b.left + b.width && y >= b.top && y <= b.top + b.height;
};
export const union = (a, b) => {
  const left = Math.min(a.left, b.left);
  const top = Math.min(a.top, b.top);
  return {
    left,
    top,
    width: Math.max(a.left + a.width, b.left + b.width) - left,
    height: Math.max(a.top + a.height, b.top + b.height) - top,
  };
};
export const median = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)] || 1;

/** Suite de blocs dans l'ordre de lecture : textes et découpes de la page. */
export async function layoutOf({ page, model, canvas, ctx, scale }) {
  const full = { left: 0, top: 0, width: canvas.width, height: canvas.height };
  const items = model.map((paragraph) => ({ paragraph, box: boxOf(paragraph), keep: keepReason(paragraph) === "référence" ? null : keepReason(paragraph) }));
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
  const drawings = findDrawings(ink, items, tables, canvas, body);

  const blocks = [];
  let previousKeep = null;
  for (const item of items) {
    const table = tables.find((t) => inside(item.box, t));
    if (table) {
      if (!blocks.some((b) => b.box === table)) blocks.push({ type: "figure", box: table, live: true, look: "table" });
      previousKeep = null;
      continue;
    }
    // Étiquette d'un schéma : elle reste dans le dessin, traduite à sa place.
    const drawing = drawings.find((d) => inside(item.box, d));
    if (drawing) {
      if (!blocks.some((b) => b.box === drawing)) blocks.push({ type: "figure", box: drawing, live: true, look: "image" });
      previousKeep = null;
      continue;
    }
    if (item.paragraph.folio) continue; // numéro de page d'un sommaire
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
    inked,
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

// Schémas : de l'encre qui n'est pas du texte, d'un seul tenant en hauteur, et
// qui n'entoure que de courtes étiquettes (un encadré de texte n'en est pas un).
const isLabel = ({ paragraph }) =>
  paragraph.lines.length <= 2 && paragraph.text.length <= 40 && !/^(?:fig|tab|abb|рис)\p{L}*\.?\s*\d/iu.test(paragraph.text.trim());
function findDrawings(ink, items, tables, canvas, body) {
  if (!items.some(isLabel)) return [];
  const gap = body * 1.5;
  const runs = [];
  for (let y = Math.round(canvas.height * 0.04); y < canvas.height * 0.94; y += 1) {
    const covers = items.map(({ box }) => box).filter((b) => y >= b.top - 3 && y <= b.top + b.height + 3);
    const free = (x) => !covers.some((b) => x >= b.left - 4 && x <= b.left + b.width + 4);
    let left = 0;
    while (left < canvas.width && !(ink.inked(left, y) && free(left))) left += 1;
    if (left >= canvas.width) continue;
    let right = canvas.width - 1;
    while (right > left && !(ink.inked(right, y) && free(right))) right -= 1;
    const last = runs[runs.length - 1];
    if (last && y - last.bottom <= gap) Object.assign(last, { bottom: y, left: Math.min(last.left, left), right: Math.max(last.right, right) });
    else runs.push({ top: y, bottom: y, left, right });
  }
  return runs
    .filter((r) => r.bottom - r.top > body * 5 && r.right - r.left > body * 8)
    .map((r) => ({ left: Math.max(0, r.left - 6), top: r.top - 6, width: r.right - r.left + 12, height: r.bottom - r.top + 12 }))
    .filter((box) => {
      if (box.width * box.height > canvas.width * canvas.height * 0.6 || tables.some((t) => inside(t, box) || inside(box, t))) return false;
      const within = items.filter((item) => inside(item.box, box));
      return within.length > 0 && within.every(isLabel);
    });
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

/** Découpe d'une page : Blob d'image, ou null si elle est vide. */
export async function cropBlob(canvas, box) {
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
  return blob;
}

/**
 * Tableaux et diapositives : traduits sur le dessin de la page. Retourne,
 * pour chaque bloc, la zone à découper (une case traduite plus longue que
 * l'original l'élargit), ou null si `alive()` est devenu faux.
 */
export async function translateOnPage({ blocks, model, canvas, ctx, from, to, alive = () => true, onEngineNeeded }) {
  const pseudo = { paragraphs: model, canvas, outputScale: 1, width: canvas.width, height: canvas.height };
  await ensureFonts(model);
  const geometry = pageGeometry(pseudo);
  const painted = [];
  for (let i = 0; i < model.length; i += 1) {
    if (!alive()) return null;
    if (!blocks.some((block) => inside(boxOf(model[i]), block.box))) continue;
    const text = await translateParagraph(model[i], from, to, { onEngineNeeded });
    if (text != null) painted.push(composeParagraph(pseudo, geometry, i, text));
  }
  if (!alive()) return null;
  paintParagraph(ctx, painted.flat());
  return blocks.map((block) =>
    painted
      .flat()
      .filter((op) => op.text && inside(op, block.box))
      .map(({ left, top, width, height }) => ({ left, top, width, height }))
      .reduce(union, block.box)
  );
}

/** Texte d'origine où chaque passage protégé est remplacé par sa marque. */
export function markedOriginal(paragraph) {
  let out = "";
  let cursor = 0;
  paragraphRanges(paragraph).forEach(([a, b], i) => {
    out += `${styledSource(paragraph, cursor, a)}\uE000${i}\uE001`;
    cursor = b;
  });
  return out + styledSource(paragraph, cursor, paragraph.text.length);
}
