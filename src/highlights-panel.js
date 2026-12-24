// Carnet : les passages gardés depuis la glose (texte d'origine +
// traduction), avec une note personnelle et un export pour réviser.
import { dom } from "./dom.js";
import { state } from "./state.js";
import { listHighlights, deleteHighlight, addHighlight } from "./db.js";
import { escapeHtml, icon, downloadTextFile, csvCell } from "./utils.js";
import { toast } from "./toast.js";
import { openReview, countDue } from "./review.js";
// Dépendances circulaires volontaires (utilisées seulement dans des fonctions).
import { goToPage } from "./pdf-viewer.js";
import { closeSidePanel } from "./side-panel.js";

export async function renderHighlightsPanel() {
  dom.sidePanelBody.textContent = "";

  if (!state.currentDocumentId) {
    dom.sidePanelBody.innerHTML = '<p class="panel-empty">Aucun document ouvert</p>';
    return;
  }

  const highlights = await listHighlights(state.currentDocumentId);
  if (!highlights.length) {
    dom.sidePanelBody.innerHTML =
      '<p class="panel-empty">Carnet vide</p>';
    return;
  }

  const toolbar = document.createElement("div");
  toolbar.className = "panel-toolbar";
  toolbar.innerHTML = `
    <span class="section-count">${highlights.length}</span>
    <span class="panel-toolbar-actions">
      <button type="button" class="btn btn-primary btn-small" data-action="review" title="Réviser">
        ${icon("cards")}<span class="visually-hidden">Réviser</span><b></b>
      </button>
      <button type="button" class="btn btn-icon" data-action="export" aria-label="Exporter (Anki, tableur)" title="Exporter (Anki, tableur)">
        ${icon("download")}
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
    if (due) reviewBtn.querySelector("b").textContent = String(due);
  });
  dom.sidePanelBody.appendChild(toolbar);

  highlights.forEach((highlight) => {
    const item = document.createElement("article");
    item.className = "highlight-item";
    item.innerHTML = `
      <p class="highlight-source" lang="${escapeHtml(highlight.sourceLang)}">${escapeHtml(highlight.sourceText)}</p>
      <p class="highlight-translated" lang="${escapeHtml(highlight.targetLang)}">${escapeHtml(highlight.translatedText)}</p>
      <textarea class="highlight-note" rows="1" ${highlight.note ? "" : "hidden"} placeholder="Note" aria-label="Note personnelle">${escapeHtml(highlight.note || "")}</textarea>
      <div class="highlight-meta">
        <button type="button" class="highlight-page" data-action="goto" aria-label="Aller à la page ${highlight.page}" title="Aller à la page">p. ${highlight.page} ${icon("arrow")}</button>
        <button type="button" class="mini-btn is-plain" data-action="share" aria-label="Partager en image" title="Partager en image">${icon("share")}</button>
        <button type="button" class="mini-btn is-plain" data-action="note" aria-label="Note" title="Note">${icon("pencil")}</button>
        <button type="button" class="mini-btn" data-action="delete" aria-label="Retirer ce passage du carnet">${icon("trash")}</button>
      </div>
    `;
    item.querySelector('[data-action="share"]').addEventListener("click", async () => {
      const { shareCard } = await import("./share-card.js");
      await shareCard({ source: highlight.sourceText, translation: highlight.translatedText, title: state.currentDocMeta?.title, page: highlight.page });
    });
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
    item.querySelector('[data-action="note"]').addEventListener("click", () => {
      note.hidden = false;
      note.focus();
    });
    note.addEventListener("blur", () => {
      note.hidden = !note.value.trim();
    });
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
  const rows = [["Original", "Traduction", "Note", "Page"].map(csvCell).join(",")];
  [...highlights].reverse().forEach((h) => {
    rows.push([h.sourceText, h.translatedText, h.note, h.page].map(csvCell).join(","));
  });
  const name = (state.currentDocMeta?.title || "lectio").replace(/[^\p{L}\p{N}\-_ ]+/gu, "").trim() || "lectio";
  downloadTextFile(`${name} - carnet.csv`, `﻿${rows.join("\r\n")}`, "text/csv");
  toast("Carnet exporté");
}
