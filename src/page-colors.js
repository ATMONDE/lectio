// Ce que les pixels de la page disent d'un paragraphe : couleur du papier et de
// l'encre, régularité du fond, place libre autour.
import { state } from "./state.js";

// Hauteur de « papier vide » sous une ligne : distance (en pixels d'affichage)
// jusqu'à la première rangée presque entièrement occupée par autre chose —
// trait, cadre, image. Un jambage ne remplit qu'une petite part de la rangée
// et ne compte donc pas.
export function paperBelow(pState, [r, g, b], left, top, width, maxHeight) {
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
export function paperRight(pState, [r, g, b], left, top, height, maxWidth) {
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

// ─── Couleurs relevées sur la page ─────────────────────────────────────

const hex = (r, g, b) => `#${[r, g, b].map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;

// Couleur du papier à gauche de chaque ligne, régularité du fond, et
// couleur de l'encre du paragraphe. Calculé une fois par paragraphe et par
// rendu de page.
export function paragraphLook(pState, paragraph) {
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
      // Tout près quand le texte est petit : une case de schéma a peu de marge.
      const gap = Math.min(4, Math.max(1.2, line.height * 0.22));
      const x = Math.max(0, Math.min(canvas.width - 1, Math.round((line.left - gap) * k)));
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
