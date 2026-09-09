// Étape 1 de la roadmap (docs/handoff-technique.md) :
// lecteur PDF de base avec pdf.js — import + affichage, SANS traduction.
// La traduction au survol arrive à l'étape 2.

pdfjsLib.GlobalWorkerOptions.workerSrc =
  "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";

const fileInput = document.getElementById("file-input");
const canvas = document.getElementById("pdf-canvas");
const ctx = canvas.getContext("2d");
const prevBtn = document.getElementById("prev");
const nextBtn = document.getElementById("next");
const pageInfo = document.getElementById("page-info");
const emptyState = document.getElementById("empty-state");

let pdfDoc = null;
let currentPage = 1;

fileInput.addEventListener("change", async (event) => {
  const file = event.target.files[0];
  if (!file) return;

  try {
    const arrayBuffer = await file.arrayBuffer();
    pdfDoc = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
    currentPage = 1;

    emptyState.hidden = true;
    canvas.hidden = false;
    prevBtn.disabled = false;
    nextBtn.disabled = false;

    await renderPage(currentPage);
  } catch (err) {
    console.error(err);
    pageInfo.textContent = "Erreur de lecture du PDF";
  }
});

prevBtn.addEventListener("click", () => {
  if (pdfDoc && currentPage > 1) {
    currentPage -= 1;
    renderPage(currentPage);
  }
});

nextBtn.addEventListener("click", () => {
  if (pdfDoc && currentPage < pdfDoc.numPages) {
    currentPage += 1;
    renderPage(currentPage);
  }
});

async function renderPage(num) {
  const page = await pdfDoc.getPage(num);
  const scale = 1.5;
  const viewport = page.getViewport({ scale });

  canvas.width = viewport.width;
  canvas.height = viewport.height;

  await page.render({ canvasContext: ctx, viewport }).promise;
  pageInfo.textContent = `Page ${num} / ${pdfDoc.numPages}`;
}
