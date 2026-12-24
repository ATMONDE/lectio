// Le sommaire d'un document : celui du PDF, sinon un sommaire déduit de ses
// titres (lignes nettement plus grandes que le texte courant).
import { destinationPage } from "./links.js";

const MOST_PAGES = 400;
const MOST_TITLES = 300;
const LEVELS = 3;
const cache = new WeakMap(); // pdfDoc -> Promise<sommaire>

/** Sommaire du document : [{ title, dest | page, items }], vide s'il n'y en a pas. */
export function outlineOf(doc) {
  if (!cache.has(doc)) cache.set(doc, read(doc));
  return cache.get(doc);
}

/** Page visée par une entrée, ou null. */
export const pageOfItem = (doc, item) => item.page || destinationPage(doc, item.dest);

async function read(doc) {
  const own = await doc.getOutline().catch(() => null);
  if (own?.length) return own;
  return guess(doc).catch((err) => {
    console.warn("Sommaire non déduit :", err);
    return [];
  });
}

// Lignes d'une page : texte, corps et position.
async function linesOf(doc, num) {
  const page = await doc.getPage(num);
  const { items } = await page.getTextContent();
  const lines = [];
  for (const { str, transform, width } of items) {
    if (!str.trim()) {
      if (str && lines.length) lines.at(-1).text += " ";
      continue;
    }
    const [a, b, , , x, y] = transform;
    if (Math.abs(b) > Math.abs(a) * 0.05) continue; // texte tourné
    const size = Math.hypot(a, b);
    const last = lines.at(-1);
    if (last && Math.abs(last.y - y) < size * 0.5 && x > last.right - size) {
      const gap = x - last.right > size * 0.15 && !/\s$/u.test(last.text) ? " " : "";
      last.text += gap + str;
      last.right = x + width;
      last.size = Math.max(last.size, size);
    } else {
      lines.push({ text: str, size, y, right: x + width, page: num });
    }
  }
  return lines.map((line) => ({ ...line, text: line.text.replace(/\s+/gu, " ").trim() }));
}

async function guess(doc) {
  if (doc.numPages < 3 || doc.numPages > MOST_PAGES) return [];
  const pages = [];
  for (let num = 1; num <= doc.numPages; num += 1) {
    pages.push(await linesOf(doc, num));
    if (num % 8 === 0) await new Promise((resolve) => setTimeout(resolve)); // l'écran reste fluide
  }
  return headingsOf(pages);
}

/** Titres trouvés dans les lignes de chaque page, rangés par niveau. */
export function headingsOf(pages) {
  const round = (size) => Math.round(size * 2) / 2;
  const weight = new Map();
  pages.flat().forEach(({ size, text }) => weight.set(round(size), (weight.get(round(size)) || 0) + text.length));
  const body = [...weight].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (!body) return [];

  const found = [];
  pages.forEach((lines) =>
    lines.forEach((line, i) => {
      if (line.size < body * 1.15) return;
      const last = found.at(-1);
      const before = lines[i - 1];
      // Un titre sur deux lignes n'est qu'un titre.
      if (last && before === last.end && round(last.size) === round(line.size) && last.end.y - line.y < line.size * 1.6 && last.end.y > line.y) {
        last.title += ` ${line.text}`;
        last.end = line;
      } else {
        found.push({ title: line.text, size: line.size, page: line.page, end: line });
      }
    })
  );
  // Répété de page en page, c'est un en-tête ; sans mot, un numéro ou une formule.
  const seen = new Map();
  found.forEach(({ title }) => seen.set(title, (seen.get(title) || 0) + 1));
  const often = Math.max(2, pages.length * 0.1);
  let titles = found.filter(({ title }) => /\p{L}{3}/u.test(title) && title.length <= 140 && seen.get(title) <= often);

  // Les plus grands corps d'abord, tant que la liste reste un sommaire.
  const sizes = [...new Set(titles.map(({ size }) => round(size)))].sort((a, b) => b - a);
  while (sizes.length > LEVELS || (sizes.length && titles.length > Math.min(MOST_TITLES, pages.length * 4))) {
    const least = sizes.pop();
    titles = titles.filter(({ size }) => round(size) > least);
  }
  if (new Set(titles.map(({ page }) => page)).size < 2) return [];
  return nest(titles.map(({ title, page, size }) => ({ title, page, level: sizes.indexOf(round(size)), items: [] })));
}

function nest(titles) {
  const root = { level: -1, items: [] };
  const path = [root];
  titles.forEach(({ level, ...item }) => {
    while (path.at(-1).level >= level) path.pop();
    const node = { ...item, level };
    path.at(-1).items.push(node);
    path.push(node);
  });
  return root.items;
}
