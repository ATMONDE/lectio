// Teinte des pages pour les appareils modestes.
import { freeCanvas } from "./device.js";

// Teinte des pages (thèmes sépia et nuit) sur appareil modeste : appliquée
// une fois, directement sur les pixels de la page, au lieu d'un filtre CSS
// qui obligerait le navigateur à garder une seconde copie de chaque page.
export function tintCanvas(canvas) {
  const root = document.documentElement;
  if (root.dataset.lite !== "on" || root.dataset.tint !== "on") return;
  const theme = root.dataset.theme;
  if (theme !== "night" && theme !== "sepia") return;
  const ctx = canvas.getContext("2d");
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  if (theme === "night") nightTint(canvas, ctx);
  else {
    ctx.globalCompositeOperation = "multiply";
    ctx.fillStyle = "#f2e5c8";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  ctx.restore();
}

// Le même rendu que le filtre CSS « invert(0.88) hue-rotate(180deg) » :
// inverser, réduire (× 193/255), relever le noir (+ 31) — un gris clair reste
// ainsi plus clair que le papier. Puis chaque couleur reprend sa teinte
// d'origine. Par bandes, pour ne jamais garder une seconde page en mémoire.
function nightTint(canvas, ctx) {
  const { width } = canvas;
  const band = document.createElement("canvas");
  band.width = width;
  band.height = Math.min(256, canvas.height);
  const copy = band.getContext("2d");
  copy.globalCompositeOperation = "copy";
  for (let y = 0; y < canvas.height; y += band.height) {
    const height = Math.min(band.height, canvas.height - y);
    copy.drawImage(canvas, 0, y, width, height, 0, 0, width, height);
    for (const [operation, color] of [["difference", "#fff"], ["multiply", "#c1c1c1"], ["lighter", "#1f1f1f"]]) {
      ctx.globalCompositeOperation = operation;
      ctx.fillStyle = color;
      ctx.fillRect(0, y, width, height);
    }
    ctx.globalCompositeOperation = "color";
    ctx.drawImage(band, 0, 0, width, height, 0, y, width, height);
  }
  freeCanvas(band);
}
