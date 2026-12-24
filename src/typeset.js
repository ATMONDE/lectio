// Mesurer et couper du texte, préparer des images : commun aux documents
// composés page à page (convert.js) et aux diapositives (compose-slides.js).
import { decode } from "./photos.js";
import { freeCanvas } from "./device.js";

const ctx = document.createElement("canvas").getContext("2d");
const widths = new Map();
const FAMILIES = { Courier: '"Courier New", Courier, monospace', Helvetica: "Helvetica, Arial, sans-serif", Times: '"Times New Roman", Times, serif' };

/** Largeur d'un texte dans une police du PDF, pour un corps de 1. */
export function widthOf(font, text) {
  const key = `${font}\n${text}`;
  if (widths.has(key)) return widths.get(key);
  const family = FAMILIES[/^[A-Z][a-z]+/u.exec(font)[0]];
  ctx.font = `${/Italic|Oblique/.test(font) ? "italic " : ""}${/Bold/.test(font) ? "700 " : ""}100px ${family}`;
  // Lettre à lettre : le PDF n'a pas les rapprochements (AV) du navigateur.
  const width = [...text].length > 1 ? [...text].reduce((sum, char) => sum + widthOf(font, char), 0) : ctx.measureText(text).width / 100;
  if (widths.size > 20_000) widths.clear();
  widths.set(key, width);
  return width;
}

/** Nom de la police du PDF pour un style. */
export const fontOf = ({ bold, italic, code, sans }) =>
  sans ? `Helvetica${bold || italic ? "-" : ""}${bold ? "Bold" : ""}${italic ? "Oblique" : ""}` : code ? `Courier${bold || italic ? "-" : ""}${bold ? "Bold" : ""}${italic ? "Oblique" : ""}` : `Times-${bold ? "Bold" : ""}${italic ? "Italic" : ""}${bold || italic ? "" : "Roman"}`;

/** Coupe des morceaux de texte en lignes de largeur donnée. */
export function breakLines(runs, look, width) {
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
    const font = fontOf({ bold: look.bold ? !run.plain : run.bold, italic: Boolean(look.italic) !== Boolean(run.italic), code: look.code || run.code, sans: look.sans });
    (run.text.match(/\n|[^\S\n\u00a0]+|[^\s\u00a0]+(?:\u00a0[^\s\u00a0]*)*|\u00a0+/gu) || []).forEach((text) => {
      if (text === "\n") {
        place();
        flush();
        return;
      }
      const space = !/[^\s]/u.test(text) && !text.includes("\u00a0");
      const shown = space ? (look.code ? text.replace(/\t/gu, "    ") : " ") : text;
      const part = { text: shown, font, url: run.url, page: run.page, color: run.color, width: widthOf(font, shown) * look.size };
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

// Transparence d'une image, comprimée comme le PDF l'attend ; null si opaque.
async function maskOf(paper, { width, height }) {
  const { data } = paper.getImageData(0, 0, width, height);
  const alpha = new Uint8Array(width * height);
  let clear = false;
  for (let i = 0; i < alpha.length; i += 1) {
    alpha[i] = data[i * 4 + 3];
    if (alpha[i] < 250) clear = true;
  }
  if (!clear) return null;
  return new Uint8Array(await new Response(new Blob([alpha]).stream().pipeThrough(new CompressionStream("deflate"))).arrayBuffer());
}

/** Image prête pour le PDF. `crop` : parts à couper [gauche, haut, droite, bas] ;
 *  `see` : garder la transparence au lieu d'un fond blanc. */
export async function jpegOf(blob, { crop = [0, 0, 0, 0], see = false } = {}) {
  const source = await decode(blob);
  const [fullW, fullH] = [source.naturalWidth || source.width, source.naturalHeight || source.height];
  const [w, h] = [fullW * Math.max(0.01, 1 - crop[0] - crop[2]), fullH * Math.max(0.01, 1 - crop[1] - crop[3])];
  const scale = Math.min(1, 1400 / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const paper = canvas.getContext("2d");
  paper.drawImage(source, fullW * crop[0], fullH * crop[1], w, h, 0, 0, canvas.width, canvas.height);
  const mask = see ? await maskOf(paper, canvas) : null;
  paper.globalCompositeOperation = "destination-over";
  paper.fillStyle = "#fff";
  paper.fillRect(0, 0, canvas.width, canvas.height);
  source.close?.();
  const out = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.88));
  const result = { jpeg: new Uint8Array(await out.arrayBuffer()), widthPx: canvas.width, heightPx: canvas.height, natural: w, mask };
  freeCanvas(canvas);
  return result;
}
