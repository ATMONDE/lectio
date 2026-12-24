// Bibliothèque, version liste (dans le tiroir). La version « étagère » de
// l'accueil est dans home.js ; les deux partagent deleteDocumentWithUndo().
import { dom } from "./dom.js";
import { state } from "./state.js";
import { listDocuments, deleteDocument } from "./db.js";
import { forgetDocument } from "./memory.js";
import { escapeHtml, icon, timeAgo, confirmDialog } from "./utils.js";
import { toast } from "./toast.js";
// Dépendances circulaires volontaires (utilisées seulement dans des fonctions).
import { openDocumentFromLibrary, closeDocument } from "./pdf-viewer.js";
import { closeSidePanel } from "./side-panel.js";
import { renderShelf } from "./home.js";

export function coverHtml(doc) {
  // Seule une image produite par l'app (data:image) peut servir de couverture.
  if (typeof doc.cover === "string" && doc.cover.startsWith("data:image/")) return `<img src="${escapeHtml(doc.cover)}" alt="" loading="lazy" />`;
  return escapeHtml((doc.title || "?").trim().charAt(0).toUpperCase());
}

export function progressLabel(doc) {
  const page = Math.min(doc.lastPage || 1, doc.numPages);
  if (doc.numPages > 1 && page >= doc.numPages) return `terminé · ${doc.numPages} p.`;
  return `p. ${page} / ${doc.numPages}`;
}

/** Supprime un document (après confirmation) et rafraîchit ce qui l'affiche. */
export async function confirmAndDeleteDocument(doc) {
  const confirmed = await confirmDialog({
    title: "Retirer ce document ?",
    text: `« ${doc.title} » et les passages de son carnet seront supprimés de cet appareil. Le fichier d'origine sur ton ordinateur n'est pas touché.`,
    okLabel: "Retirer",
  });
  if (!confirmed) return false;

  await deleteDocument(doc.id);
  if (state.currentDocumentId === doc.id) await closeDocument();
  forgetDocument(doc.id); // ses traductions et son texte reconnu aussi
  toast("Document retiré de la bibliothèque");
  renderShelf();
  return true;
}

export async function renderLibraryPanel() {
  const docs = await listDocuments();
  dom.sidePanelBody.textContent = "";

  if (!docs.length) {
    dom.sidePanelBody.innerHTML =
      '<p class="panel-empty">Ton étagère est vide. Chaque PDF que tu ouvres vient s\'y ranger tout seul, avec ta page en cours.</p>';
    return;
  }

  docs.forEach((doc) => {
    const item = document.createElement("div");
    item.className = "library-item";
    item.classList.toggle("is-current", doc.id === state.currentDocumentId);
    item.innerHTML = `
      <button type="button" class="library-item-open" data-action="open" aria-label="Ouvrir ${escapeHtml(doc.title)}">
        <span class="library-thumb">${coverHtml(doc)}</span>
        <span class="library-item-info">
          <span class="library-item-title">${escapeHtml(doc.title)}</span>
          <span class="library-item-meta">${escapeHtml(progressLabel(doc))} · ${escapeHtml(timeAgo(doc.lastOpenedAt))}</span>
        </span>
      </button>
      <button type="button" class="mini-btn" data-action="delete" aria-label="Retirer ${escapeHtml(doc.title)} de la bibliothèque">
        ${icon("trash")}
      </button>
    `;
    item.querySelector('[data-action="open"]').addEventListener("click", async () => {
      closeSidePanel();
      if (doc.id !== state.currentDocumentId) await openDocumentFromLibrary(doc.id);
    });
    item.querySelector('[data-action="delete"]').addEventListener("click", async () => {
      if (await confirmAndDeleteDocument(doc)) renderLibraryPanel();
    });
    dom.sidePanelBody.appendChild(item);
  });
}
