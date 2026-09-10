// Colonne de miniatures (étape 6) — extrait de main.js le 10/09/2026 (voir
// "Modularisation" dans docs/handoff-technique.md). Toutes les pages du
// document apparaissent ici, y compris celles jamais visitées ("voir
// toutes les pages même si pas sélectionnées" — consigne du 10/09/2026) :
// chaque miniature se rend en différé, seulement quand elle approche de la
// colonne (même logique de rendu différé que le mode "défilement continu",
// à plus petite échelle). Voir "Colonne de miniatures" dans
// docs/handoff-technique.md.

import { dom } from "./dom.js";
import { state } from "./state.js";
import { saveSetting, getSetting } from "./db.js";
// Dépendance circulaire volontaire avec pdf-viewer.js (goToPage() y est
// défini, et pdf-viewer.js appelle buildThumbnails()/highlightActiveThumbnail()
// d'ici) — sans risque : aucune des deux fonctions n'est utilisée avant que
// tous les modules aient fini de se charger (uniquement dans des
// gestionnaires d'évènements), et les imports ES sont des liaisons vivantes
// résolues à l'appel, pas à l'import.
import { goToPage } from "./pdf-viewer.js";
import { syncViewControlButtons } from "./view-controls.js";

getSetting("showThumbnails", state.showThumbnails).then((value) => {
  state.showThumbnails = value;
  dom.thumbnailRail.hidden = !state.showThumbnails;
  syncViewControlButtons();
});

dom.thumbnailsToggleBtn.addEventListener("click", () => {
  toggleThumbnailRail(!state.showThumbnails);
});

export function buildThumbnails() {
  if (!state.pdfDoc) return;
  dom.thumbnailRail.innerHTML = "";
  state.thumbObserver?.disconnect();

  state.thumbObserver = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        const num = Number(entry.target.dataset.pageNum);
        state.thumbObserver.unobserve(entry.target);
        renderThumbnail(num, entry.target.querySelector(".thumb-canvas"));
      });
    },
    { root: dom.thumbnailRail, rootMargin: "200px 0px", threshold: 0.01 }
  );

  for (let num = 1; num <= state.pdfDoc.numPages; num += 1) {
    const item = document.createElement("button");
    item.type = "button";
    item.className = "thumb-item";
    item.dataset.pageNum = String(num);
    if (num === state.currentPage) item.classList.add("thumb-active");

    const canvasEl = document.createElement("canvas");
    canvasEl.className = "thumb-canvas";
    const label = document.createElement("span");
    label.textContent = String(num);

    item.append(canvasEl, label);
    item.addEventListener("click", () => goToPage(num));
    dom.thumbnailRail.appendChild(item);
    state.thumbObserver.observe(item);
  }
}

async function renderThumbnail(num, canvasEl) {
  if (!canvasEl || !state.pdfDoc) return;
  try {
    const page = await state.pdfDoc.getPage(num);
    const nativeViewport = page.getViewport({ scale: 1 });
    const scale = 100 / nativeViewport.width;
    const viewport = page.getViewport({ scale });

    canvasEl.width = viewport.width;
    canvasEl.height = viewport.height;
    await page.render({ canvasContext: canvasEl.getContext("2d"), viewport }).promise;
  } catch (err) {
    console.error(`Miniature de la page ${num} impossible :`, err);
  }
}

export function highlightActiveThumbnail(num) {
  dom.thumbnailRail.querySelectorAll(".thumb-item").forEach((item) => {
    item.classList.toggle("thumb-active", Number(item.dataset.pageNum) === num);
  });
}

// Réglage "Afficher la colonne de miniatures" (voir settings-panel.js et
// le bouton ▥ de la barre d'outils, voir view-controls.js).
export function toggleThumbnailRail(show) {
  state.showThumbnails = show;
  saveSetting("showThumbnails", state.showThumbnails).catch((err) =>
    console.error("Sauvegarde du réglage miniatures impossible :", err)
  );
  dom.thumbnailRail.hidden = !show;
  syncViewControlButtons();
  if (show && state.pdfDoc && dom.thumbnailRail.childElementCount === 0) {
    buildThumbnails();
  }
}
