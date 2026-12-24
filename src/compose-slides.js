// Diapositives (read-pptx.js) → PDF : une page par diapositive, chaque forme à
// sa place, avec un vrai texte que Lectio peut lire et traduire.
import { PdfWriter } from "./pdf-writer.js";
import { drawChart } from "./compose-charts.js";
import { breakLines, fontOf, jpegOf, widthOf } from "./typeset.js";

const LINK = "0.1 0.3 0.7";
const SMALLEST = 0.7; // un texte trop long pour son cadre rétrécit, sans excès

export async function composeSlides(slides, title, onStep) {
  const writer = new PdfWriter();
  const images = new Map();
  const picture = ({ key, blob, crop }) => {
    const id = `${key} ${crop}`;
    if (!images.has(id)) images.set(id, jpegOf(blob, { crop, see: true }).catch(() => null));
    return images.get(id);
  };
  for (const [i, slide] of slides.entries()) {
    onStep(i / slides.length);
    if (i % 5 === 0) await new Promise((resolve) => setTimeout(resolve));
    const page = { items: [], links: [] };
    const { width, height } = slide;
    page.items.push({ type: "path", ops: rectangle(0, 0, width, height), fill: slide.paper });
    for (const shape of slide.shapes) {
      if (shape.image) {
        const image = await picture(shape.image);
        if (image) page.items.push({ type: "image", ...image, x: shape.x, y: shape.y, width: shape.w, height: shape.h, turn: turnOf(shape) });
      } else if (shape.ops) page.items.push({ type: "path", ops: shape.ops, fill: shape.fill, stroke: shape.stroke, width: shape.line });
      else if (shape.table) drawTable(page, shape);
      else if (shape.chart) drawChart(page, shape);
      else if (shape.text) drawTurned(page, shape.text, shape);
    }
    writer.addTextPage({ widthPt: width, heightPt: height, ...page, num: i + 1 });
    if (slide.title) writer.outline.push({ title: slide.title.slice(0, 200), page: i + 1, items: [] });
  }
  return writer.finish(title);
}

const rectangle = (x, y, w, h) => [["m", x, y], ["l", x + w, y], ["l", x + w, y + h], ["l", x, y + h], ["h"]];

// Lignes d'un texte dans une largeur, à une échelle donnée.
function layOut({ paragraphs }, width, scale) {
  let y = 0;
  const lines = [];
  paragraphs.forEach((p, i) => {
    const look = { size: p.size * scale, lead: p.lead, sans: true };
    if (i) y += p.before * scale;
    const broken = breakLines(p.runs, look, Math.max(20, width - Math.max(0, p.left)));
    if (!broken.length) y += look.size * look.lead; // paragraphe vide : une ligne blanche
    broken.forEach((line, n) => {
      // Sans puce, le retrait de la première ligne compte.
      const x = Math.max(0, n || p.marker ? p.left : p.first);
      lines.push({ ...line, y, x, look, align: p.align, marker: n ? null : p.marker, markerX: Math.max(0, p.first), tone: p.tone });
      y += look.size * look.lead;
    });
    y += p.after * scale || 0;
  });
  return { lines, height: y };
}

function fitText(text, w, h) {
  let scale = 1;
  let laid = layOut(text, w, scale);
  // Un cadre plus bas qu'une ligne n'a pas été réglé pour son texte.
  while (h > laid.lines[0]?.look.size && laid.height > h * 1.03 && scale > SMALLEST) {
    scale -= 0.05;
    laid = layOut(text, w, scale);
  }
  return laid;
}

// Rotation d'une forme autour de son centre, ou undefined si elle est droite.
const turnOf = ({ x, y, w, h, turn: angle = 0, flipH, flipV }) => (angle || flipH || flipV ? { angle, x: x + w / 2, y: y + h / 2, flipH, flipV } : undefined);

// Texte couché ou forme tournée : composé droit, puis tourné d'un bloc.
function drawTurned(page, text, box) {
  const angle = (box.turn || 0) + text.lean;
  if (!angle) return drawText(page, text, box);
  const [cx, cy] = [box.x + box.w / 2, box.y + box.h / 2];
  const [w, h] = text.lean ? [box.h, box.w] : [box.w, box.h];
  const flat = { items: [], links: [] };
  drawText(flat, text, { x: cx - w / 2, y: cy - h / 2, w, h });
  return page.items.push(...flat.items.map((item) => ({ ...item, turn: { angle, x: cx, y: cy } })));
}

function drawText(page, text, box) {
  const [left, top, right, bottom] = text.inset;
  const w = text.wrap ? Math.max(20, box.w - left - right) : 10_000;
  const h = box.h - top - bottom;
  const { lines, height } = text.wrap ? fitText(text, w, h) : layOut(text, w, 1);
  const y = box.y + top + (text.anchor === "ctr" ? (h - height) / 2 : text.anchor === "b" ? h - height : 0);
  // Sans retour à la ligne, le texte s'étend autour de son cadre.
  const from = text.wrap ? box.x + left : box.x + left + (box.w - left - right) / 2 - w / 2;
  lines.forEach((line) => {
    const loose = !text.wrap && !line.align;
    const free = w - line.x - line.width;
    const x = (loose ? box.x + left : from) + line.x + (line.align === "center" ? free / 2 : line.align === "right" ? free : 0);
    const baseline = y + line.y + line.look.size * (0.5 * line.look.lead + 0.34);
    if (line.marker) {
      const font = fontOf({ sans: true });
      const gap = widthOf(font, line.marker) * line.look.size + 3;
      put(page, { text: line.marker, font, color: line.tone }, Math.min(x - gap, x - line.x + line.markerX), baseline, line.look.size);
    }
    let at = x;
    joined(line.parts).forEach((part) => {
      put(page, part, at, baseline, line.look.size);
      const target = part.url ? { url: part.url } : part.page ? { page: part.page } : null;
      if (target) page.links.push({ ...target, boxes: [{ left: at, top: baseline - line.look.size * 0.8, right: at + part.width, bottom: baseline + line.look.size * 0.25 }] });
      at += part.width;
    });
  });
}

const put = (page, { text, font, color, url }, x, y, size) => page.items.push({ type: "text", text, font, size, x, y, color: color || (url ? LINK : "0 0 0"), widthOf: (char) => widthOf(font, char) });

// Morceaux voisins de même style réunis : un seul texte, espaces compris.
function joined(parts) {
  const out = [];
  parts.forEach((part) => {
    const last = out.at(-1);
    if (last && ["font", "url", "page", "color"].every((key) => last[key] === part[key])) {
      last.text += part.text;
      last.width += part.width;
    } else out.push({ ...part });
  });
  return out;
}

function drawTable(page, { x, y, w, h, table }) {
  const total = table.columns.reduce((a, b) => a + b, 0);
  const edges = table.columns.reduce((list, col) => [...list, list.at(-1) + (col / total) * w], [x]);
  const heights = table.rows.map(({ height }) => height);
  const tall = heights.reduce((a, b) => a + b, 0);
  let top = y;
  table.rows.forEach((row, r) => {
    const high = (heights[r] / tall) * h;
    row.cells.forEach((cell, c) => {
      if (cell.hidden) return;
      const wide = edges[Math.min(edges.length - 1, c + cell.span)] - edges[c];
      page.items.push({ type: "path", ops: rectangle(edges[c], top, wide, high), fill: cell.fill, stroke: "0.72 0.74 0.78", width: 0.6 });
      if (cell.text) drawText(page, cell.text, { x: edges[c], y: top, w: wide, h: high });
    });
    top += high;
  });
}
