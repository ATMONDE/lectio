// Panneau "Surlignages" (étape 4) — extrait de main.js le 10/09/2026 (voir
// "Modularisation" dans docs/handoff-technique.md).

import { dom } from "./dom.js";
import { state } from "./state.js";
import { listHighlights, deleteHighlight } from "./db.js";
import { escapeHtml } from "./utils.js";
import { goToPage } from "./pdf-viewer.js";
import { closeSidePanel } from "./side-panel.js";

export async function renderHighlightsPanel() {
  dom.sidePanelBody.innerHTML = "";

  if (!state.currentDocumentId) {
    dom.sidePanelBody.innerHTML = '<p class="panel-empty">Ouvre un document pour voir ses surlignages.</p>';
    return;
  }

  const highlights = await listHighlights(state.currentDocumentId);
  if (!highlights.length) {
    dom.sidePanelBody.innerHTML =
      '<p class="panel-empty">Aucun surlignage pour l\'instant. Traduis un passage puis clique sur "☆ Surligner" dans la bulle.</p>';
    return;
  }

  highlights.forEach((highlight) => {
    const item = document.createElement("div");
    item.className = "highlight-item";
    item.innerHTML = `
      <p class="highlight-source">${escapeHtml(highlight.sourceText)}</p>
      <p class="highlight-translated">${escapeHtml(highlight.translatedText)}</p>
      <div class="highlight-meta">
        <span>Page ${highlight.page}</span>
        <div class="library-item-actions">
          <button type="button" class="panel-btn" data-action="goto">Aller à la page</button>
          <button type="button" class="panel-btn panel-btn-danger" data-action="delete">Supprimer</button>
        </div>
      </div>
    `;
    item.querySelector('[data-action="goto"]').addEventListener("click", async () => {
      closeSidePanel();
      await goToPage(highlight.page);
    });
    item.querySelector('[data-action="delete"]').addEventListener("click", async () => {
      await deleteHighlight(highlight.id);
      await renderHighlightsPanel();
    });
    dom.sidePanelBody.appendChild(item);
  });
}
