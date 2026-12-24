// Colonne de miniatures : toutes les pages du document, rendues à la
// demande (seulement quand elles approchent de la zone visible).
import { scrollMode } from "./fx.js";
import { freeCanvas } from "./device.js";
import { dom } from "./dom.js";
import { state } from "./state.js";
import { saveSetting, getSetting } from "./db.js";
// Dépendances circulaires volontaires (utilisées seulement dans des fonctions).
import { goToPage, releasePage } from "./pdf-viewer.js";
import { syncViewControlButtons } from "./view-controls.js";

getSetting("showThumbnails", state.showThumbnails).then((value) => {
  state.showThumbnails = value;
  dom.thumbnailRail.hidden = !value;
  syncViewControlButtons();
});

dom.thumbnailsToggleBtn.addEventListener("click", () => toggleThumbnailRail(!state.showThumbnails));

export function buildThumbnails() {
  const doc = state.pdfDoc;
  if (!doc) return;
  releaseThumbnails();
  dom.thumbnailRail.textContent = "";
  state.thumbObserver?.disconnect();

  state.thumbObserver = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        state.thumbObserver.unobserve(entry.target);
        renderThumbnail(doc, Number(entry.target.dataset.pageNum), entry.target.querySelector(".thumb-canvas"));
      });
    },
    { root: dom.thumbnailRail, rootMargin: "300px", threshold: 0.01 }
  );

  const fragment = document.createDocumentFragment();
  for (let num = 1; num <= doc.numPages; num += 1) {
    const item = document.createElement("button");
    item.type = "button";
    item.className = "thumb-item";
    item.dataset.pageNum = String(num);
    item.setAttribute("aria-label", `Aller à la page ${num}`);

    const canvasEl = document.createElement("canvas");
    canvasEl.className = "thumb-canvas";
    const label = document.createElement("span");
    label.textContent = String(num);
    label.setAttribute("aria-hidden", "true");

    item.append(canvasEl, label);
    fragment.appendChild(item);
    state.thumbObserver.observe(item);
  }
  dom.thumbnailRail.appendChild(fragment);
  highlightActiveThumbnail(state.currentPage);
}

dom.thumbnailRail.addEventListener("click", (event) => {
  const item = event.target.closest(".thumb-item");
  if (item) goToPage(Number(item.dataset.pageNum));
});

// Chaque miniature est dessinée sur un canvas, puis remplacée par une petite
// image JPEG : un canvas garde sa mémoire tant qu'il existe (environ 270 Ko
// chacun, soit 80 Mo pour 300 pages), une image compressée non.
const thumbUrls = new Set();

async function renderThumbnail(doc, num, canvasEl) {
  if (!canvasEl || doc !== state.pdfDoc) return;
  try {
    const page = await doc.getPage(num);
    const native = page.getViewport({ scale: 1 });
    // 2× la largeur affichée : net sur écran haute densité, coût négligeable.
    const viewport = page.getViewport({ scale: 220 / native.width });
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport }).promise;
    releasePage(page);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.8));
    freeCanvas(canvas);
    if (!blob || doc !== state.pdfDoc || !canvasEl.isConnected) return;

    const url = URL.createObjectURL(blob);
    thumbUrls.add(url);
    const img = document.createElement("img");
    img.className = "thumb-canvas";
    img.alt = "";
    img.decoding = "async";
    img.src = url;
    img.style.aspectRatio = `${viewport.width} / ${viewport.height}`;
    canvasEl.replaceWith(img);
  } catch (err) {
    if (doc === state.pdfDoc) console.error(`Miniature de la page ${num} impossible :`, err);
  }
}

/** Libère les images des miniatures du document précédent. */
export function releaseThumbnails() {
  thumbUrls.forEach((url) => URL.revokeObjectURL(url));
  thumbUrls.clear();
}

export function highlightActiveThumbnail(num) {
  if (dom.thumbnailRail.hidden) return;
  dom.thumbnailRail.querySelector(".thumb-active")?.classList.remove("thumb-active");
  const active = dom.thumbnailRail.querySelector(`.thumb-item[data-page-num="${num}"]`);
  if (!active) return;
  active.classList.add("thumb-active");
  // Garde la miniature courante visible dans la colonne, sans faire
  // défiler le document lui-même.
  const rail = dom.thumbnailRail;
  const vertical = rail.scrollHeight > rail.clientHeight;
  if (vertical) {
    const top = active.offsetTop - rail.offsetTop;
    if (top < rail.scrollTop || top + active.offsetHeight > rail.scrollTop + rail.clientHeight) {
      rail.scrollTo({ top: top - rail.clientHeight / 2 + active.offsetHeight / 2, behavior: scrollMode() });
    }
  } else {
    const left = active.offsetLeft - rail.offsetLeft;
    if (left < rail.scrollLeft || left + active.offsetWidth > rail.scrollLeft + rail.clientWidth) {
      rail.scrollTo({ left: left - rail.clientWidth / 2 + active.offsetWidth / 2, behavior: scrollMode() });
    }
  }
}

export function toggleThumbnailRail(show) {
  state.showThumbnails = show;
  saveSetting("showThumbnails", show).catch((err) =>
    console.error("Sauvegarde du réglage miniatures impossible :", err)
  );
  dom.thumbnailRail.hidden = !show;
  syncViewControlButtons();
  if (show && state.pdfDoc && dom.thumbnailRail.childElementCount === 0) buildThumbnails();
  else if (show) highlightActiveThumbnail(state.currentPage);
}
