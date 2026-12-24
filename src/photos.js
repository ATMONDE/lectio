// Photos d'une page de livre, d'une affiche, d'un polycopié : réunies en un
// PDF, sur l'appareil, que Lectio lit ensuite comme un document scanné.
import { PdfWriter } from "./pdf-writer.js";
import { budget, freeCanvas } from "./device.js";
import { straighten } from "./straighten.js";

export const isPhoto = (file) => /^image\/(?!svg)/u.test(file.type) || /\.(?:jpe?g|png|webp|heic|heif|avif)$/iu.test(file.name);
const PAGE_WIDTH_PT = 595; // largeur d'une page A4

export async function decode(file) {
  try {
    return await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    // Certains formats (HEIC sur iPhone) ne se lisent que par une balise.
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      return img;
    } finally {
      URL.revokeObjectURL(url);
    }
  }
}

// Une page photographiée n'est jamais éclairée également : ombre de la main,
// papier gris, pliure. On mesure la clarté du papier case par case et on la
// ramène au blanc. Une affiche ou un écran (peu de papier clair) reste tel quel.
function whitenPaper(ctx, width, height) {
  const cell = Math.max(16, Math.round(Math.max(width, height) / 48));
  const cols = Math.ceil(width / cell);
  const rows = Math.ceil(height / cell);
  const image = ctx.getImageData(0, 0, width, height);
  const { data } = image;
  let light = new Float32Array(cols * rows);
  let plain = 0;
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      const seen = [];
      let tint = 0;
      for (let y = row * cell; y < Math.min(height, (row + 1) * cell); y += 3) {
        for (let x = col * cell; x < Math.min(width, (col + 1) * cell); x += 3) {
          const i = (y * width + x) * 4;
          const [r, g, b] = [data[i], data[i + 1], data[i + 2]];
          seen.push(0.3 * r + 0.59 * g + 0.11 * b);
          tint += Math.max(r, g, b) - Math.min(r, g, b);
        }
      }
      seen.sort((a, b) => a - b);
      const paper = seen[Math.floor(seen.length * 0.85)] ?? 255;
      light[row * cols + col] = paper;
      if (paper > 95 && tint / seen.length < 55) plain += 1;
    }
  }
  if (plain < cols * rows * 0.8) return false;
  // Une case pleine d'encre (titre épais, dessin) suit ses voisines.
  for (let pass = 0; pass < 3; pass += 1) {
    light = light.map((value, at) => {
      const col = at % cols;
      const row = (at - col) / cols;
      let sum = 0;
      let count = 0;
      let top = 0;
      for (let r = Math.max(0, row - 1); r <= Math.min(rows - 1, row + 1); r += 1) {
        for (let c = Math.max(0, col - 1); c <= Math.min(cols - 1, col + 1); c += 1) {
          sum += light[r * cols + c];
          top = Math.max(top, light[r * cols + c]);
          count += 1;
        }
      }
      return pass ? sum / count : Math.max(value, top * 0.9);
    });
  }
  for (let y = 0; y < height; y += 1) {
    const fy = Math.min(rows - 1, Math.max(0, y / cell - 0.5));
    const r0 = Math.floor(fy);
    const r1 = Math.min(rows - 1, r0 + 1);
    for (let x = 0; x < width; x += 1) {
      const fx = Math.min(cols - 1, Math.max(0, x / cell - 0.5));
      const c0 = Math.floor(fx);
      const c1 = Math.min(cols - 1, c0 + 1);
      const top = light[r0 * cols + c0] * (c1 - fx || 1) + light[r0 * cols + c1] * (c1 > c0 ? fx - c0 : 0);
      const low = light[r1 * cols + c0] * (c1 - fx || 1) + light[r1 * cols + c1] * (c1 > c0 ? fx - c0 : 0);
      const paper = r1 > r0 ? top * (r1 - fy) + low * (fy - r0) : top;
      const gain = Math.min(2.4, 248 / paper);
      const i = (y * width + x) * 4;
      data[i] *= gain; // (tableau à valeurs bornées : pas de débordement)
      data[i + 1] *= gain;
      data[i + 2] *= gain;
    }
  }
  ctx.putImageData(image, 0, 0);
  return true;
}

// « IMG_2041.jpg » ne dit rien : la date est plus parlante.
function titleOf(files) {
  const name = files[0].name.replace(/\.\w+$/u, "").trim();
  if (/\p{L}{3}/u.test(name.replace(/^(?:img|image|photo|dsc|pxl|screenshot|capture|whatsapp|signal|picture|scan)[\s_-]*/iu, ""))) return name;
  const day = new Date(files[0].lastModified || Date.now()).toLocaleDateString("fr-FR", { day: "numeric", month: "long" });
  return `Photo${files.length > 1 ? "s" : ""} du ${day}`;
}

/** Une page par photo ; `onStep(i, total)` suit l'avancement. */
export async function photosToPdf(files, onStep = () => {}) {
  const writer = new PdfWriter();
  const longest = budget.maxOutputScale > 2 ? 2600 : 2200;
  for (const [i, file] of files.entries()) {
    onStep(i, files.length);
    const source = await decode(file);
    const [w, h] = [source.naturalWidth || source.width, source.naturalHeight || source.height];
    const scale = Math.min(1, longest / Math.max(w, h));
    let canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    let ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.fillStyle = "#fff"; // image à fond transparent
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
    source.close?.();
    const flat = straighten(canvas);
    if (flat !== canvas) {
      freeCanvas(canvas);
      canvas = flat;
      ctx = flat.getContext("2d", { willReadFrequently: true });
    }
    whitenPaper(ctx, canvas.width, canvas.height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.86));
    writer.addPage({
      widthPt: PAGE_WIDTH_PT,
      heightPt: (PAGE_WIDTH_PT * canvas.height) / canvas.width,
      widthPx: canvas.width,
      heightPx: canvas.height,
      jpeg: new Uint8Array(await blob.arrayBuffer()),
      scale: canvas.width / PAGE_WIDTH_PT,
      textOps: [],
    });
    freeCanvas(canvas);
  }
  const title = titleOf(files);
  return new File([writer.finish(title)], `${title}.pdf`, { type: "application/pdf" });
}
