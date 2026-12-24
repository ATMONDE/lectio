// Un passage du carnet en image à partager : la traduction, l'original, et
// d'où il vient. Dessinée sur l'appareil, aux couleurs de la marque.
import { deliver, safeFileName } from "./deliver.js";

const SIZE = 1080;
const SIDE = 96;
const SERIF = '"Newsreader", Georgia, serif';
const SANS = '"Karla", system-ui, sans-serif';

const token = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

function wrap(ctx, text, width) {
  const lines = [""];
  text.split(/\s+/u).forEach((word) => {
    const longer = lines.at(-1) ? `${lines.at(-1)} ${word}` : word;
    if (ctx.measureText(longer).width <= width || !lines.at(-1)) lines[lines.length - 1] = longer;
    else lines.push(word);
  });
  return lines;
}

// Le plus grand corps qui tient dans la hauteur donnée ; sinon, coupé par « … ».
function fit(ctx, text, { style, sizes, height, lead }) {
  for (const size of sizes) {
    ctx.font = `${style} ${size}px ${SERIF}`;
    const lines = wrap(ctx, text, SIZE - 2 * SIDE);
    const room = Math.floor(height / (size * lead));
    if (lines.length <= room && lines.every((line) => ctx.measureText(line).width <= SIZE - 2 * SIDE)) return { lines, size, font: ctx.font, pitch: size * lead };
    if (size === sizes.at(-1)) {
      const kept = lines.slice(0, room);
      if (lines.length > room) kept[room - 1] = `${kept[room - 1].replace(/[\s,;:.]*\S*$/u, "")}…`;
      return { lines: kept, size, font: ctx.font, pitch: size * lead };
    }
  }
  return null;
}

// Le symbole d'Atmonde, repris de la signature de l'accueil (version nuit).
async function brandSymbol() {
  const svg = document.querySelector(".signature-symbol").cloneNode(true);
  svg.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  svg.setAttribute("width", "198");
  svg.setAttribute("height", "170");
  svg.querySelector(".atmonde-m").setAttribute("stroke", token("--onde"));
  svg.querySelector(".atmonde-a").setAttribute("stroke", token("--blanc"));
  const img = new Image();
  img.src = `data:image/svg+xml,${encodeURIComponent(svg.outerHTML)}`;
  await img.decode();
  return img;
}

/** Dessine la carte ; rend un canvas. */
export async function drawCard({ source, translation, title, page }) {
  await Promise.all([`500 60px ${SERIF}`, `italic 400 34px ${SERIF}`, `600 26px ${SANS}`].map((font) => document.fonts.load(font, `${source}${translation}`))).catch(() => {});
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = SIZE;
  const ctx = canvas.getContext("2d");
  const [night, wave, white] = ["--nuit", "--onde", "--blanc"].map(token);
  ctx.fillStyle = night;
  ctx.fillRect(0, 0, SIZE, SIZE);
  ctx.textBaseline = "alphabetic";

  const main = fit(ctx, translation, { style: "500", sizes: [104, 88, 74, 62, 54, 46, 40, 35], height: 520, lead: 1.22 });
  const small = fit(ctx, source, { style: "italic 400", sizes: [40, 34, 30], height: 190, lead: 1.34 });
  const total = main.lines.length * main.pitch + 58 + small.lines.length * small.pitch;
  let y = Math.max(SIDE, (SIZE - 150 - total) / 2 + 10);
  const write = ({ lines, font, size, pitch }, color, alpha) => {
    ctx.font = font;
    ctx.fillStyle = color;
    ctx.globalAlpha = alpha;
    lines.forEach((line) => {
      ctx.fillText(line, SIDE, y + size * 0.86);
      y += pitch;
    });
    ctx.globalAlpha = 1;
  };
  write(main, white, 1);
  y += 26;
  ctx.fillStyle = wave;
  ctx.fillRect(SIDE, y, 72, 6);
  y += 32;
  write(small, white, 0.72);

  const base = SIZE - 78;
  ctx.font = `600 26px ${SANS}`;
  const mark = await brandSymbol();
  const word = document.querySelector(".signature-word");
  const [wx, wy, ww, wh] = word.getAttribute("viewBox").split(/\s+/u).map(Number);
  const wordWidth = 150;
  const k = wordWidth / ww;
  let right = SIZE - SIDE - wordWidth;
  ctx.save();
  ctx.translate(right - wx * k, base - (wy + wh) * k);
  ctx.scale(k, k);
  ctx.fillStyle = white;
  ctx.fill(new Path2D(word.querySelector("path").getAttribute("d")));
  ctx.restore();
  right -= 60;
  ctx.drawImage(mark, right, base - 28, 46, 39.5);
  ctx.fillStyle = white;
  ctx.globalAlpha = 0.7;
  ctx.textAlign = "right";
  ctx.fillText("by", right - 14, base);
  const byWidth = ctx.measureText("by").width;
  ctx.globalAlpha = 1;
  ctx.fillText("Lectio", right - 14 - byWidth - 10, base);
  const start = right - 14 - byWidth - 10 - ctx.measureText("Lectio").width;
  ctx.textAlign = "left";
  ctx.globalAlpha = 0.72;
  const suffix = page ? ` · p. ${page}` : "";
  let name = title || "";
  const room = start - SIDE - 40;
  while (name && ctx.measureText(name + suffix).width > room) name = `${name.replace(/…$/u, "").slice(0, -1).trimEnd()}…`;
  ctx.fillText(name + suffix, SIDE, base);
  ctx.globalAlpha = 1;
  return canvas;
}

export async function shareCard(passage) {
  const canvas = await drawCard(passage);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
  const words = passage.translation.split(/\s+/u).slice(0, 5).join(" ");
  deliver(blob, `${safeFileName(words).slice(0, 50)}.png`, "image", { type: "image/png", title: "Ton image est prête" });
}
