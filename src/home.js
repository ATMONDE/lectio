// L'accueil : le spécimen manipulable, le document à reprendre, les autres
// documents, l'ouverture d'un PDF (bouton, glisser-déposer, « Ouvrir avec »).
import { openReview, countDue } from "./review.js";
import { dom } from "./dom.js";
import { toast } from "./toast.js";
import { state } from "./state.js";
import { listDocuments } from "./db.js";
import { escapeHtml, icon, prettyTitle } from "./utils.js";
import { hideFirstHint } from "./first-hint.js";
import { coverHtml, documentRow, progressLabel } from "./document-list.js";
import { animate, spring, stagger, rise, prefersReducedMotion } from "./fx.js";
// Dépendances circulaires volontaires (utilisées seulement dans des fonctions).
import { openFiles } from "./open-files.js";
import { openPdfFile, openDocumentFromLibrary } from "./pdf-viewer.js";
import { confirmAndDeleteDocument } from "./library-panel.js";

// ─── Bascule accueil ↔ lecteur ─────────────────────────────────────────

export function showHome() {
  document.body.dataset.view = "home";
  dom.viewer.hidden = true;
  dom.dock.hidden = true;
  dom.docHeading.hidden = true;
  dom.thumbnailRail.hidden = true;
  dom.home.hidden = false;
  dom.readProgressBar.style.transform = "scaleX(0)";
  dom.homeBtn.setAttribute("aria-label", "Lectio");
  document.title = "Lectio — lis dans leur langue, comprends dans la tienne";
  window.scrollTo({ top: 0, behavior: "auto" });
  hideFirstHint();
  renderDocuments();
  startSpecimenDemo();
}

export function showReader() {
  const wasHome = document.body.dataset.view !== "reader";
  document.body.dataset.view = "reader";
  dom.home.hidden = true;
  dom.viewer.hidden = false;
  dom.dock.hidden = false;
  dom.docHeading.hidden = false;
  dom.thumbnailRail.hidden = !state.showThumbnails;
  dom.homeBtn.setAttribute("aria-label", "Accueil");
  document.title = `${prettyTitle(state.currentDocMeta?.title)} — Lectio`;
  stopSpecimenDemo();
  if (wasHome) {
    animate(dom.dock, { opacity: [0, 1], y: [30, 0] }, { ...spring(380, 30), delay: 0.12 });
    animate(dom.docHeading, { opacity: [0, 1], x: [-10, 0] }, { duration: 0.35 });
  }
}

// ─── Ouvrir un PDF ─────────────────────────────────────────────────────

dom.homeOpenBtn.addEventListener("click", () => dom.fileInput.click());

// Document d'exemple fourni avec l'application : pour découvrir Lectio sans
// avoir de PDF sous la main — et pour savoir, en cas de souci, si c'est le
// document ou l'appareil qui pose problème.
document.getElementById("sample-btn").addEventListener("click", async () => {
  try {
    const response = await fetch("./samples/exemple-of-studies.pdf");
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const blob = await response.blob();
    openPdfFile(new File([blob], "Of Studies (exemple).pdf", { type: "application/pdf" }));
  } catch (err) {
    console.error("Exemple indisponible :", err);
    toast("L'exemple n'a pas pu être chargé. Vérifie ta connexion.", { isError: true });
  }
});

// Glisser-déposer n'importe où dans la fenêtre.
let dragDepth = 0;
const hasFiles = (event) => [...(event.dataTransfer?.types || [])].includes("Files");

window.addEventListener("dragenter", (event) => {
  if (!hasFiles(event)) return;
  event.preventDefault();
  dragDepth += 1;
  if (dom.dropOverlay.hidden) {
    dom.dropOverlay.hidden = false;
    animate(dom.dropOverlay, { opacity: [0, 1] }, { duration: 0.15 });
    animate(dom.dropOverlay.firstElementChild, { scale: [0.94, 1] }, spring(420, 26));
  }
});
window.addEventListener("dragover", (event) => {
  if (hasFiles(event)) event.preventDefault();
});
window.addEventListener("dragleave", (event) => {
  if (!hasFiles(event)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) dom.dropOverlay.hidden = true;
});
window.addEventListener("drop", (event) => {
  if (!hasFiles(event)) return;
  event.preventDefault();
  dragDepth = 0;
  dom.dropOverlay.hidden = true;
  openFiles(event.dataTransfer.files);
});
// Coller une capture d'écran ou un fichier copié.
document.addEventListener("paste", (event) => {
  const files = [...(event.clipboardData?.files || [])];
  if (!files.length || event.target.closest?.("input, textarea")) return;
  event.preventDefault();
  openFiles(files);
});

// « Partager → Lectio » (application installée, Android) : le service worker
// a mis les fichiers de côté, voir sw.js.
if (new URLSearchParams(location.search).has("partage")) {
  history.replaceState(null, "", location.pathname);
  (async () => {
    const box = await caches.open("lectio-partage");
    const files = [];
    for (const request of await box.keys()) {
      const response = await box.match(request);
      const name = decodeURIComponent(response.headers.get("X-Nom") || "document");
      files.push(new File([await response.blob()], name, { type: response.headers.get("Content-Type") || "" }));
    }
    await caches.delete("lectio-partage");
    await openFiles(files);
  })().catch((err) => {
    console.error("Fichier partagé non reçu :", err);
    toast("Le fichier partagé n'a pas pu être ouvert.", { isError: true });
  });
}

// Application installée : « Ouvrir avec Lectio » depuis l'explorateur de
// fichiers (file_handlers du manifeste — Chrome/Edge sur ordinateur).
if ("launchQueue" in window) {
  window.launchQueue.setConsumer(async (params) => {
    openFiles(await Promise.all([...(params.files || [])].map((handle) => handle.getFile())));
  });
}

// ─── Reprendre, et mes autres documents ────────────────────────────────

const resume = document.getElementById("resume");
const resumeCard = document.getElementById("resume-card");
const documentsSection = document.getElementById("documents-section");
const documentsList = document.getElementById("documents");

/** Retient s'il y a des documents : l'accueil se raccourcit (theme-boot.js). */
function rememberReturning(returning) {
  if (returning) document.documentElement.dataset.returning = "on";
  else delete document.documentElement.dataset.returning;
  try {
    if (returning) localStorage.setItem("lectio:has-docs", "1");
    else localStorage.removeItem("lectio:has-docs");
  } catch {
    // stockage indisponible : l'accueil de première visite s'affichera
  }
}

export async function renderDocuments() {
  let docs = [];
  try {
    docs = await listDocuments();
  } catch (err) {
    console.error("Lecture des documents impossible :", err);
  }
  rememberReturning(docs.length > 0);
  refreshReviewRow();

  const [last, ...others] = docs;
  resume.hidden = !last;
  if (last) renderResume(last);
  documentsSection.hidden = !others.length;
  documentsList.replaceChildren(
    ...others.map((doc) => documentRow(doc, { onOpen: () => openDocumentFromLibrary(doc.id), onDelete: () => confirmAndDeleteDocument(doc) }))
  );
}

function renderResume(doc) {
  const title = escapeHtml(prettyTitle(doc.title));
  resumeCard.innerHTML = `
    <button type="button" class="resume-open" aria-label="Continuer ${title}, ${escapeHtml(progressLabel(doc))}">
      <span class="resume-cover">${coverHtml(doc)}</span>
      <span class="resume-info">
        <span class="resume-title">${title}</span>
        <span class="resume-page">${escapeHtml(progressLabel(doc))}</span>
        <span class="resume-progress"><i></i></span>
      </span>
      <span class="resume-go btn btn-primary">Continuer</span>
    </button>
    <button type="button" class="mini-btn" data-action="delete" aria-label="Supprimer ${title}" title="Supprimer">${icon("trash")}</button>`;
  resumeCard.querySelector(".resume-progress i").style.width = `${Math.max(2, ((doc.lastPage || 1) / doc.numPages) * 100)}%`;
  resumeCard.querySelector(".resume-open").addEventListener("click", () => openDocumentFromLibrary(doc.id));
  resumeCard.querySelector('[data-action="delete"]').addEventListener("click", () => confirmAndDeleteDocument(doc));
}

// ─── Le spécimen ───────────────────────────────────────────────────────
// Tant que personne n'y touche, les gloses défilent toutes seules ; dès
// qu'on survole la feuille, c'est le curseur qui commande.

const specimenWords = [...dom.specimenText.querySelectorAll(".sw")];
let demoTimer = null;
let demoIndex = -1;
let demoPaused = false;

function clearSpecimen() {
  specimenWords.forEach((word) => word.classList.remove("is-lit"));
}

function startSpecimenDemo() {
  stopSpecimenDemo();
  if (prefersReducedMotion() || document.documentElement.dataset.returning) return;
  demoTimer = setInterval(() => {
    if (demoPaused || document.hidden) return;
    clearSpecimen();
    demoIndex = (demoIndex + 1) % (specimenWords.length + 2); // deux temps de pause en fin de phrase
    specimenWords[demoIndex]?.classList.add("is-lit");
  }, 1300);
}

function stopSpecimenDemo() {
  clearInterval(demoTimer);
  demoTimer = null;
  clearSpecimen();
}

const specimen = dom.specimenText.closest(".specimen");
specimen.addEventListener("pointerenter", () => {
  demoPaused = true;
  clearSpecimen();
});
specimen.addEventListener("pointerleave", () => {
  clearSpecimen();
  demoPaused = false;
});
dom.specimenText.addEventListener("pointerover", (event) => {
  const word = event.target.closest(".sw");
  clearSpecimen();
  word?.classList.add("is-lit");
});
dom.specimenText.addEventListener("focusin", () => {
  demoPaused = true;
  clearSpecimen();
});
dom.specimenText.addEventListener("focusout", () => {
  demoPaused = false;
});

// Entrée en scène de l'accueil (une seule fois, au chargement).
export function playHomeIntro() {
  rise(dom.home.querySelectorAll("[data-rise]"), { delay: stagger(0.08) });
}

// « Réviser » : visible dès qu'il y a des passages dans un carnet, avec le
// nombre de cartes à revoir aujourd'hui.
const reviewRow = document.getElementById("review-home-btn");
async function refreshReviewRow() {
  const { due, total } = await countDue();
  reviewRow.hidden = total === 0;
  document.getElementById("review-home-count").textContent = due ? `${due} aujourd'hui` : "";
}
reviewRow.addEventListener("click", () => openReview({ after: refreshReviewRow }));
