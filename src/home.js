// Le pupitre (écran d'accueil) : le spécimen manipulable, l'étagère des
// documents, l'ouverture d'un PDF (bouton, glisser-déposer, « Ouvrir avec »).
import { openReview, countDue } from "./review.js";
import { dom } from "./dom.js";
import { toast } from "./toast.js";
import { state } from "./state.js";
import { listDocuments, listAllHighlights } from "./db.js";
import { escapeHtml, icon, timeAgo } from "./utils.js";
import { animate, spring, stagger, rise, prefersReducedMotion } from "./fx.js";
// Dépendances circulaires volontaires (utilisées seulement dans des fonctions).
import { openFiles } from "./open-files.js";
import { openPdfFile, openDocumentFromLibrary } from "./pdf-viewer.js";
import { coverHtml, progressLabel, confirmAndDeleteDocument } from "./library-panel.js";

// ─── Bascule pupitre ↔ lecteur ─────────────────────────────────────────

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
  renderShelf();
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
  dom.homeBtn.setAttribute("aria-label", "Fermer le document et revenir au pupitre");
  document.title = `${state.currentDocMeta?.title || "Document"} — Lectio`;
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
dom.openBtn.addEventListener("click", () => dom.fileInput.click());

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

// ─── L'étagère ─────────────────────────────────────────────────────────

let shelfSignature = "";

export async function renderShelf() {
  let docs = [];
  try {
    docs = await listDocuments();
  } catch (err) {
    console.error("Lecture de la bibliothèque impossible :", err);
  }

  dom.shelfSection.hidden = docs.length === 0;
  dom.shelfCount.textContent = docs.length ? String(docs.length) : "";
  if (docs.length) document.documentElement.dataset.returning = "on";
  else delete document.documentElement.dataset.returning;
  try {
    if (docs.length) localStorage.setItem("lectio:has-docs", "1");
    else localStorage.removeItem("lectio:has-docs");
  } catch {
    // stockage indisponible : l'accueil de première visite s'affichera
  }
  refreshReviewChip();
  renderDesk(docs[0]);

  // Ne reconstruit (et ne ré-anime) l'étagère que si elle a changé.
  const signature = docs.map((d) => `${d.id}:${d.lastPage}:${d.cover ? 1 : 0}`).join("|");
  if (signature === shelfSignature) return;
  shelfSignature = signature;

  dom.shelf.textContent = "";
  const add = document.createElement("li");
  add.className = "book book-add";
  add.innerHTML = `<button type="button" class="book-open" aria-label="Ouvrir un document ou des photos"><span class="book-cover">${icon("plus")}</span></button>`;
  add.firstElementChild.addEventListener("click", () => dom.fileInput.click());
  if (docs.length) dom.shelf.appendChild(add);
  docs.forEach((doc) => {
    const progress = doc.numPages > 1 ? ((doc.lastPage || 1) - 1) / (doc.numPages - 1) : 0;
    const item = document.createElement("li");
    item.className = "book";
    item.innerHTML = `
      <button type="button" class="book-open" aria-label="Reprendre ${escapeHtml(doc.title)}, ${escapeHtml(progressLabel(doc))}">
        <span class="book-cover">
          ${
            typeof doc.cover === "string" && doc.cover.startsWith("data:image/")
              ? coverHtml(doc)
              : `<span class="book-cover-type"><b>${coverHtml(doc)}</b><span>${escapeHtml(doc.title)}</span></span>`
          }
          <span class="book-ribbon"></span>
        </span>
        <span class="book-title">${escapeHtml(doc.title)}</span>
        <span class="book-meta">${escapeHtml(progressLabel(doc))}<span class="book-when"> · ${escapeHtml(timeAgo(doc.lastOpenedAt))}</span></span>
      </button>
      <button type="button" class="btn btn-icon book-delete" aria-label="Retirer ${escapeHtml(doc.title)} de la bibliothèque">
        ${icon("trash")}
      </button>
    `;
    item.querySelector(".book-ribbon").style.setProperty("--progress", progress.toFixed(3));
    item.querySelector(".book-open").addEventListener("click", () => openDocumentFromLibrary(doc.id));
    item.querySelector(".book-delete").addEventListener("click", () => confirmAndDeleteDocument(doc));
    dom.shelf.appendChild(item);
  });

  if (!dom.home.hidden && docs.length) {
    animate(dom.shelf.children, { opacity: [0, 1], y: [18, 0] }, { duration: 0.45, delay: stagger(0.05) });
  }
}

// ─── Le bureau ─────────────────────────────────────────────────────────
// Le dernier document, ouvert comme un livre : sa couverture d'un côté, où
// l'on en est de l'autre. À côté, un mot du carnet à retourner.
const desk = document.getElementById("desk");

async function renderDesk(doc) {
  desk.hidden = !doc;
  if (!doc) return;
  const page = doc.lastPage || 1;
  const cover = typeof doc.cover === "string" && doc.cover.startsWith("data:image/");
  desk.innerHTML = `
    <button type="button" class="desk-book" aria-label="Reprendre ${escapeHtml(doc.title)}, page ${page} sur ${doc.numPages}">
      <span class="desk-left">${cover ? coverHtml(doc) : `<b>${coverHtml(doc)}</b>`}</span>
      <span class="desk-right">
        <span class="desk-title">${escapeHtml(doc.title)}</span>
        <span class="desk-progress"><i></i></span>
        <span class="desk-page">${page}<small> / ${doc.numPages}</small></span>
        <span class="desk-go">${icon("arrow")}</span>
      </span>
    </button>`;
  desk.querySelector(".desk-progress i").style.width = `${Math.max(2, (page / doc.numPages) * 100)}%`;
  desk.querySelector(".desk-book").addEventListener("click", () => openDocumentFromLibrary(doc.id));

  const words = (await listAllHighlights().catch(() => [])).filter((h) => h.sourceText.length < 60);
  if (!words.length || !desk.firstElementChild) return;
  const word = words[Math.floor(Math.random() * words.length)];
  desk.querySelector(".desk-card")?.remove();
  const card = document.createElement("button");
  card.type = "button";
  card.className = "desk-card";
  card.setAttribute("aria-label", `Mot du carnet : ${word.sourceText}. Retourner la carte`);
  card.innerHTML = `<span class="desk-card-in"><span class="desk-face">${escapeHtml(word.sourceText)}${icon("cards")}</span><span class="desk-face is-back">${escapeHtml(word.translatedText)}</span></span>`;
  card.addEventListener("click", () => {
    const flipped = card.classList.toggle("is-flipped");
    card.setAttribute("aria-label", flipped ? word.translatedText : word.sourceText);
  });
  desk.appendChild(card);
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
  animate(dom.home.querySelectorAll(".principle"), { opacity: [0, 1], y: [14, 0] }, { duration: 0.5, delay: stagger(0.08, { startDelay: 0.45 }) });
}

// Bouton « Réviser » de l'accueil : visible dès qu'il y a des passages dans
// un carnet, avec le nombre de cartes à revoir aujourd'hui.
const reviewHomeBtn = document.getElementById("review-home-btn");
async function refreshReviewChip() {
  const { due, total } = await countDue();
  reviewHomeBtn.hidden = total === 0;
  reviewHomeBtn.title = "Réviser";
  reviewHomeBtn.setAttribute("aria-label", due ? `Réviser, ${due} carte${due > 1 ? "s" : ""}` : "Réviser");
  document.getElementById("review-home-label").textContent = due ? String(due) : "";
  reviewHomeBtn.classList.toggle("btn-primary", due > 0);
  reviewHomeBtn.classList.toggle("btn-outline", due === 0);
}
reviewHomeBtn.addEventListener("click", () => openReview({ after: refreshReviewChip }));
