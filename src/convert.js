// Documents qui ne sont pas des PDF (Word, LibreOffice, RTF, EPUB, HTML, texte) : composés en un
// vrai PDF — texte, titres, listes, tableaux, images, liens et sommaire — sur
// l'appareil. Lectio les lit ensuite comme n'importe quel document.
//
// Chaque lecteur (read-*.js) rend une suite de blocs :
//   { type: "text", kind, runs: [{ text, bold, italic, code, url }], marker, level, align }
//   { type: "table", rows: [[runs, …], …] }   { type: "image", blob, width? }
//   { type: "rule" }   { type: "break" }
import { PdfWriter } from "./pdf-writer.js";
import { decode } from "./photos.js";
import { freeCanvas } from "./device.js";

const PAGE = { width: 595, height: 842, side: 68, top: 66, bottom: 70 };
const COLUMN = PAGE.width - 2 * PAGE.side;
// Corps, interligne, espace avant et après, selon le rôle du bloc.
const LOOK = {
  title: { size: 24, lead: 1.2, before: 0, after: 16, bold: true },
  h1: { size: 19, lead: 1.22, before: 22, after: 10, bold: true },
  h2: { size: 15, lead: 1.25, before: 17, after: 7, bold: true },
  h3: { size: 12.5, lead: 1.3, before: 13, after: 5, bold: true },
  body: { size: 11.5, lead: 1.42, before: 0, after: 8 },
  quote: { size: 11.5, lead: 1.42, before: 2, after: 10, italic: true, inset: 24 },
  code: { size: 9.5, lead: 1.35, before: 2, after: 8, code: true },
  note: { size: 9, lead: 1.35, before: 0, after: 4 },
};
const KINDS = /\.(?:docx|odt|rtf|epub|html?|xhtml|txt|md|markdown)$/iu;
export const isConvertible = (file) => KINDS.test(file.name) || /^text\/(?:plain|markdown|html)$|epub\+zip|wordprocessingml|opendocument\.text$|(?:application|text)\/(?:x-)?rtf$/u.test(file.type);

const ctx = document.createElement("canvas").getContext("2d");
const widths = new Map();
function widthOf(font, text) {
  const key = `${font}\n${text}`;
  if (widths.has(key)) return widths.get(key);
  const family = font.startsWith("Courier") ? '"Courier New", Courier, monospace' : '"Times New Roman", Times, serif';
  ctx.font = `${/Italic|Oblique/.test(font) ? "italic " : ""}${/Bold/.test(font) ? "700 " : ""}100px ${family}`;
  // Lettre à lettre : le PDF n'a pas les rapprochements (AV) du navigateur.
  const width = [...text].length > 1 ? [...text].reduce((sum, char) => sum + widthOf(font, char), 0) : ctx.measureText(text).width / 100;
  if (widths.size > 20_000) widths.clear();
  widths.set(key, width);
  return width;
}

const fontOf = ({ bold, italic, code }) =>
  code ? `Courier${bold || italic ? "-" : ""}${bold ? "Bold" : ""}${italic ? "Oblique" : ""}` : `Times-${bold ? "Bold" : ""}${italic ? "Italic" : ""}${bold || italic ? "" : "Roman"}`;

/** Coupe des morceaux de texte en lignes de largeur donnée. */
function breakLines(runs, look, width) {
  const lines = [];
  let line = [];
  let used = 0;
  const flush = () => {
    while (line.length && !line.at(-1).text.trim()) used -= line.pop().width;
    lines.push({ parts: line, width: used });
    line = [];
    used = 0;
  };
  let word = []; // un mot peut changer de style en route : « **gras**, »
  const place = () => {
    const wide = word.reduce((sum, p) => sum + p.width, 0);
    if (used + wide > width && line.length) flush();
    word.forEach((part) => {
      // Mot plus long que la ligne (adresse…) : coupé où il faut.
      let { text } = part;
      while (used + widthOf(part.font, text) * look.size > width && [...text].length > 1) {
        const chars = [...text];
        let n = 0;
        let sum = used;
        while (n < chars.length && sum + widthOf(part.font, chars[n]) * look.size <= width) sum += widthOf(part.font, chars[n++]) * look.size;
        if (!n && !line.length) n = 1;
        if (n) line.push({ ...part, text: chars.slice(0, n).join(""), width: sum - used });
        used = sum;
        flush();
        text = chars.slice(n).join("");
      }
      const rest = widthOf(part.font, text) * look.size;
      line.push({ ...part, text, width: rest });
      used += rest;
    });
    word = [];
  };
  runs.forEach((run) => {
    const font = fontOf({ bold: look.bold ? !run.plain : run.bold, italic: Boolean(look.italic) !== Boolean(run.italic), code: look.code || run.code });
    (run.text.match(/\n|[^\S\n\u00a0]+|[^\s\u00a0]+(?:\u00a0[^\s\u00a0]*)*|\u00a0+/gu) || []).forEach((text) => {
      if (text === "\n") {
        place();
        flush();
        return;
      }
      const space = !/[^\s]/u.test(text) && !text.includes("\u00a0");
      const shown = space ? (look.code ? text.replace(/\t/gu, "    ") : " ") : text;
      const part = { text: shown, font, url: run.url, width: widthOf(font, shown) * look.size };
      if (!space) {
        word.push(part);
        return;
      }
      place();
      if (line.length || look.code) {
        line.push(part);
        used += part.width;
      }
    });
  });
  place();
  if (line.length) flush();
  return lines;
}

async function jpegOf(blob) {
  const source = await decode(blob);
  const [w, h] = [source.naturalWidth || source.width, source.naturalHeight || source.height];
  const scale = Math.min(1, 1400 / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const paper = canvas.getContext("2d");
  paper.fillStyle = "#fff";
  paper.fillRect(0, 0, canvas.width, canvas.height);
  paper.drawImage(source, 0, 0, canvas.width, canvas.height);
  source.close?.();
  const out = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.88));
  const result = { jpeg: new Uint8Array(await out.arrayBuffer()), widthPx: canvas.width, heightPx: canvas.height, natural: w };
  freeCanvas(canvas);
  return result;
}

/** Compose les blocs en PDF. */
async function compose(blocks, title, onStep) {
  const writer = new PdfWriter();
  const outline = [];
  let page = { items: [], links: [] };
  let num = 1;
  let y = PAGE.top;
  const limit = PAGE.height - PAGE.bottom;
  const turn = () => {
    writer.addTextPage({ widthPt: PAGE.width, heightPt: PAGE.height, ...page, num });
    page = { items: [], links: [] };
    num += 1;
    y = PAGE.top;
  };
  const draw = (line, x, baseline, look) => {
    let at = x;
    // Morceaux voisins de même style réunis : un seul texte, espaces compris.
    const joined = [];
    line.parts.forEach((part) => {
      const last = joined.at(-1);
      if (last && last.font === part.font && last.url === part.url) {
        last.text += part.text;
        last.width += part.width;
      } else joined.push({ ...part });
    });
    joined.forEach((part) => {
      page.items.push({ type: "text", text: part.text, font: part.font, size: look.size, x: at, y: baseline, color: part.url ? "0.16 0.29 0.53" : "0.1 0.1 0.1", widthOf: (char) => widthOf(part.font, char) });
      if (part.url) page.links.push({ url: part.url, boxes: [{ left: at, top: baseline - look.size * 0.8, right: at + part.width, bottom: baseline + look.size * 0.25 }] });
      at += part.width;
    });
  };

  for (const [i, block] of blocks.entries()) {
    if (i % 200 === 0) {
      onStep(i / blocks.length);
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    if (block.type === "break") {
      if (page.items.length) turn();
      continue;
    }
    if (block.type === "rule") {
      if (y + 20 > limit) turn();
      page.items.push({ type: "rule", x: PAGE.side + COLUMN * 0.35, y: y + 8, x2: PAGE.side + COLUMN * 0.65, y2: y + 8 });
      y += 22;
      continue;
    }
    if (block.type === "image") {
      const image = await jpegOf(block.blob).catch(() => null);
      if (!image) continue; // format inconnu (EMF…) : le texte continue
      let width = Math.min(COLUMN, block.width || image.natural * 0.75);
      let height = (width * image.heightPx) / image.widthPx;
      const room = limit - PAGE.top;
      if (height > room) [width, height] = [(width * room) / height, room];
      if (y + height > limit) turn();
      page.items.push({ type: "image", ...image, x: PAGE.side + (COLUMN - width) / 2, y, width, height });
      y += height + 12;
      continue;
    }
    if (block.type === "table") {
      y = table(block, y);
      continue;
    }

    const look = LOOK[block.kind] || LOOK.body;
    const inset = (look.inset || 0) + (block.marker ? 20 + 18 * (block.level || 0) : 0);
    const lines = breakLines(block.runs, look, COLUMN - inset - (look.inset || 0));
    if (!lines.length) continue;
    const pitch = look.size * look.lead;
    if (page.items.length) y += look.before;
    const heading = /^(?:title|h\d)$/u.test(block.kind);
    // Un titre n'est jamais laissé seul en bas de page, ni une première ligne.
    const needed = heading ? pitch * lines.length + 40 : pitch * Math.min(2, lines.length);
    if (y + needed > limit && page.items.length) turn();
    if (heading) outline.push({ title: block.runs.map((r) => r.text).join("").replace(/\s+/gu, " ").trim(), page: num, level: block.kind === "title" ? 0 : Number(block.kind[1]) - 1 });
    lines.forEach((line, n) => {
      if (y + pitch > limit) turn();
      const baseline = y + look.size * 0.95;
      const free = COLUMN - inset - (look.inset || 0) - line.width;
      const x = PAGE.side + inset + (block.align === "center" ? free / 2 : block.align === "right" ? free : 0);
      if (!n && block.marker) {
        const wide = widthOf("Times-Roman", block.marker) * look.size;
        draw({ parts: [{ text: block.marker, font: "Times-Roman", width: wide }] }, x - Math.max(12, wide + 5), baseline, look);
      }
      draw(line, x, baseline, look);
      y += pitch;
    });
    const next = blocks[i + 1];
    y += block.marker && next?.marker ? 3 : look.after;
  }

  function table({ rows }, start) {
    y = start + 4;
    const cols = Math.max(...rows.map((row) => row.length));
    const look = { size: cols > 5 ? 8.5 : 10, lead: 1.3 };
    const pad = 5;
    // Largeur de colonne : selon le texte le plus long, sans qu'une seule prenne tout.
    const want = Array.from({ length: cols }, (_, c) =>
      Math.max(28, ...rows.map((row) => Math.min(COLUMN * 0.6, (row[c] || []).reduce((sum, run) => sum + widthOf(fontOf(run), run.text) * look.size, 0) + 2 * pad + 2)))
    );
    const total = want.reduce((a, b) => a + b, 0);
    // Toute la largeur, comme dans Word : les cases restent bien séparées.
    const spare = Math.max(0, COLUMN - total) / cols;
    const wide = want.map((w) => (total > COLUMN ? (w / total) * COLUMN : w + spare));
    const edges = wide.reduce((list, w) => [...list, list.at(-1) + w], [PAGE.side]);
    const right = edges.at(-1);
    const pitch = look.size * look.lead;
    rows.forEach((row, r) => {
      const cells = wide.map((w, c) => breakLines(row[c] || [], look, w - 2 * pad));
      let from = 0;
      const tallest = Math.max(1, ...cells.map((lines) => lines.length));
      // Rangée plus haute que la page : poursuivie sur la suivante.
      while (from < tallest) {
        let fit = Math.floor((limit - y - 2 * pad) / pitch);
        if (fit < Math.min(3, tallest - from)) {
          turn();
          fit = Math.floor((limit - y - 2 * pad) / pitch);
        }
        const count = Math.min(fit, tallest - from);
        const height = count * pitch + 2 * pad;
        const rule = (x, y1, x2, y2) => page.items.push({ type: "rule", x, y: y1, x2, y2 });
        if (!r || y === PAGE.top || from) rule(PAGE.side, y, right, y);
        rule(PAGE.side, y + height, right, y + height);
        edges.forEach((x) => rule(x, y, x, y + height));
        cells.forEach((lines, c) => lines.slice(from, from + count).forEach((line, n) => draw(line, edges[c] + pad, y + pad + n * pitch + look.size * 0.92, look)));
        y += height;
        from += count;
      }
    });
    return y + 14;
  }

  if (page.items.length || num === 1) turn();
  // Titres → sommaire du PDF, emboîtés selon leur niveau.
  const roots = [];
  const stack = [];
  outline.filter((o) => o.title).slice(0, 2000).forEach((item) => {
    const node = { title: item.title.slice(0, 200), page: item.page, items: [] };
    while (stack.length && stack.at(-1).level >= item.level) stack.pop();
    (stack.at(-1)?.node.items || roots).push(node);
    stack.push({ level: item.level, node });
  });
  writer.outline = roots;
  return writer.finish(title);
}

/** Convertit un fichier ; lève une erreur au message lisible s'il ne peut pas l'être. */
export async function convertToPdf(file, onStep = () => {}) {
  const name = file.name.replace(/\.\w+$/u, "");
  const kind = /\.(\w+)$/u.exec(file.name)?.[1].toLowerCase() || "";
  let read;
  if (kind === "docx" || /wordprocessingml/u.test(file.type)) read = await (await import("./read-docx.js")).readDocx(file);
  else if (kind === "odt" || /opendocument\.text$/u.test(file.type)) read = await (await import("./read-odt.js")).readOdt(file);
  else if (kind === "rtf" || /rtf$/u.test(file.type)) read = await (await import("./read-rtf.js")).readRtf(file);
  else if (kind === "epub" || /epub/u.test(file.type)) read = await (await import("./read-html.js")).readEpub(file);
  else if (/^x?html?$/u.test(kind) || file.type === "text/html") read = await (await import("./read-html.js")).readHtml(file);
  else read = await (await import("./read-text.js")).readText(file, /^(?:md|markdown)$/u.test(kind) || file.type === "text/markdown");
  const filled = read.blocks.some((block) => block.type !== "break" && block.type !== "rule");
  if (!filled) throw Object.assign(new Error("Ce document est vide."), { friendly: true });
  const title = read.title?.trim() || name;
  const blob = await compose(read.blocks, title, onStep);
  return new File([blob], `${title.replace(/[\\/:*?"<>|]+/gu, " ").slice(0, 120)}.pdf`, { type: "application/pdf" });
}
