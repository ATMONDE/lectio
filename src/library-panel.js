// Panneau "Bibliothèque" (étape 4) — extrait de main.js le 10/09/2026
// (voir "Modularisation" dans docs/handoff-technique.md).

import { dom } from "./dom.js";
import { state } from "./state.js";
import { listDocuments, deleteDocument } from "./db.js";
import { escapeHtml } from "./utils.js";
import { openDocumentFromLibrary } from "./pdf-viewer.js";
import { closeSidePanel } from "./side-panel.js";

export async function renderLibraryPanel() {
  dom.sidePanelBody.innerHTML = "";
  const docs = await listDocuments();

  if (!docs.length) {
    dom.sidePanelBody.innerHTML =
      '<p class="panel-empty">Aucun document pour l\'instant. Importe un PDF pour qu\'il apparaisse ici.</p>';
    return;
  }

  docs.forEach((doc) => {
    const item = document.createElement("div");
    item.className = "library-item";
    item.innerHTML = `
      <div class="library-item-info">
        <p class="library-item-title">${escapeHtml(doc.title)}</p>
        <p class="library-item-meta">Page ${doc.lastPage || 1} / ${doc.numPages}</p>
      </div>
      <div class="library-item-actions">
        <button type="button" class="panel-btn" data-action="open">Ouvrir</button>
        <button type="button" class="panel-btn panel-btn-danger" data-action="delete">Supprimer</button>
      </div>
    `;
    item.querySelector('[data-action="open"]').addEventListener("click", async () => {
      closeSidePanel();
      await openDocumentFromLibrary(doc.id);
    });
    item.querySelector('[data-action="delete"]').addEventListener("click", async () => {
      await deleteDocument(doc.id);
      if (state.currentDocumentId === doc.id) {
        state.currentDocumentId = null;
        state.currentDocMeta = null;
      }
      await renderLibraryPanel();
    });
    dom.sidePanelBody.appendChild(item);
  });
}
