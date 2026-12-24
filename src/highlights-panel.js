// Carnet : les passages gardés depuis la glose (texte d'origine +
// traduction), avec une note personnelle et un export pour réviser.
import { dom } from "./dom.js";
import { state } from "./state.js";
import { listHighlights, deleteHighlight, addHighlight } from "./db.js";
import { escapeHtml, icon, downloadTextFile } from "./utils.js";
import { toast } from "./toast.js";
import { openReview, countDue } from "./review.js";
// Dépendances circulaires volontaires (utilisées seulement dans des fonctions).
import { goToPage } from "./pdf-viewer.js";
import { closeSidePanel } from "./side-panel.js";

export async function renderHighlightsPanel() {
  dom.sidePanelBody.textContent = "";

  if (!state.currentDocumentId) {
    dom.sidePanelBody.innerHTML = '<p class="panel-empty">Ouvre un document pour retrouver son carnet.</p>';
    return;
  }

  const highlights = await listHighlights(state.currentDocumentId);
  if (!highlights.length) {
    dom.sidePanelBody.innerHTML =
      '<p class="panel-empty">Rien dans le carnet pour l\'instant. Traduis un passage, puis touche « Garder » : il viendra s\'inscrire ici, avec sa traduction.</p>';
    return;
  }

  const toolbar = document.createElement("div");
  toolbar.className = "panel-toolbar";
  toolbar.innerHTML = `
    <span>${highlights.length} passage${highlights.length > 1 ? "s" : ""} gardé${highlights.length > 1 ? "s" : ""}</span>
    <span class="panel-toolbar-actions">
      <button type="button" class="btn btn-primary btn-small" data-action="review" title="Revoir tes passages en cartes à retourner">
        ${icon("cards")} <span>Réviser</span>
      </button>
      <button type="button" class="btn btn-outline btn-small" data-action="export" title="Fichier CSV, importable dans Anki ou un tableur">
        ${icon("download")} Exporter
      </button>
    </span>
  `;
  toolbar.querySelector('[data-action="export"]').addEventListener("click", () => exportHighlights(highlights));
  const reviewBtn = toolbar.querySelector('[data-action="review"]');
  reviewBtn.addEventListener("click", () => {
    closeSidePanel();
    openReview();
  });
  countDue().then(({ due }) => {
    if (due) reviewBtn.querySelector("span").textContent = `Réviser (${due})`;
  });
  dom.sidePanelBody.appendChild(toolbar);

  highlights.forEach((highlight) => {
    const item = document.createElement("article");
    item.className = "highlight-item";
    item.innerHTML = `
      <p class="highlight-source" lang="${escapeHtml(highlight.sourceLang)}">${escapeHtml(highlight.sourceText)}</p>
      <p class="highlight-translated" lang="${escapeHtml(highlight.targetLang)}">${escapeHtml(highlight.translatedText)}</p>
      <textarea class="highlight-note" rows="1" placeholder="Ajouter une note…" aria-label="Note personnelle">${escapeHtml(highlight.note || "")}</textarea>
      <div class="highlight-meta">
        <button type="button" class="highlight-page" data-action="goto">p. ${highlight.page} — y retourner</button>
        <button type="button" class="mini-btn" data-action="delete" aria-label="Retirer ce passage du carnet">${icon("trash")}</button>
      </div>
    `;
    item.querySelector('[data-action="goto"]').addEventListener("click", async () => {
      closeSidePanel();
      await goToPage(highlight.page);
    });
    item.querySelector('[data-action="delete"]').addEventListener("click", async (event) => {
      const position = [...dom.sidePanelBody.querySelectorAll('[data-action="delete"]')].indexOf(event.currentTarget);
      await deleteHighlight(highlight.id);
      document.dispatchEvent(new CustomEvent("lectio:highlights-changed"));
      // Suppression réversible : pas de boîte de confirmation pour un geste aussi courant.
      toast("Passage retiré du carnet", {
        action: "Annuler",
        onAction: async () => {
          await addHighlight(highlight);
          document.dispatchEvent(new CustomEvent("lectio:highlights-changed"));
          if (!dom.sidePanel.hidden) renderHighlightsPanel();
        },
      });
      await renderHighlightsPanel();
      const left = dom.sidePanelBody.querySelectorAll('[data-action="delete"]');
      (left[Math.min(position, left.length - 1)] || dom.sidePanelClose).focus({ preventScroll: true });
    });
    const note = item.querySelector(".highlight-note");
    note.addEventListener("change", async () => {
      highlight.note = note.value.trim();
      try {
        await addHighlight(highlight); // "put" : remplace l'entrée existante
      } catch (err) {
        console.error("Note non enregistrée :", err);
        toast("La note n'a pas pu être enregistrée.", { isError: true });
      }
    });
    dom.sidePanelBody.appendChild(item);
  });
}

// CSV (séparateur virgule, guillemets doublés) : s'importe tel quel dans
// Anki (recto = original, verso = traduction) ou dans un tableur.
function exportHighlights(highlights) {
  const cell = (value) => `"${String(value ?? "").replace(/"/g, '""')}"`;
  const rows = [["Original", "Traduction", "Note", "Page"].map(cell).join(",")];
  [...highlights].reverse().forEach((h) => {
    rows.push([h.sourceText, h.translatedText, h.note, h.page].map(cell).join(","));
  });
  const name = (state.currentDocMeta?.title || "lectio").replace(/[^\p{L}\p{N}\-_ ]+/gu, "").trim() || "lectio";
  downloadTextFile(`${name} - carnet.csv`, `﻿${rows.join("\r\n")}`, "text/csv");
  toast("Carnet exporté");
}
