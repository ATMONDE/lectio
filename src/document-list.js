// Une ligne de la liste « Mes documents » : la même à l'accueil et dans le
// tiroir.
import { escapeHtml, icon, prettyTitle, timeAgo } from "./utils.js";

const hasCover = (doc) => typeof doc.cover === "string" && doc.cover.startsWith("data:image/");

/** Première page du document, ou son initiale. */
export function coverHtml(doc) {
  // Seule une image produite par l'app (data:image) peut servir de couverture.
  if (hasCover(doc)) return `<img src="${escapeHtml(doc.cover)}" alt="" loading="lazy" />`;
  return escapeHtml(prettyTitle(doc.title).charAt(0).toUpperCase());
}

export function progressLabel(doc) {
  const page = Math.min(doc.lastPage || 1, doc.numPages);
  if (doc.numPages > 1 && page >= doc.numPages) return `Terminé, ${doc.numPages} pages`;
  return doc.numPages > 1 ? `Page ${page} sur ${doc.numPages}` : "1 page";
}

export function documentRow(doc, { current = false, onOpen, onDelete }) {
  const title = escapeHtml(prettyTitle(doc.title));
  const row = document.createElement("div");
  row.className = "library-item";
  row.classList.toggle("is-current", current);
  row.innerHTML = `
    <button type="button" class="library-item-open" data-action="open" aria-label="Ouvrir ${title}, ${escapeHtml(progressLabel(doc))}">
      <span class="library-thumb">${coverHtml(doc)}</span>
      <span class="library-item-info">
        <span class="library-item-title">${title}</span>
        <span class="library-item-meta">${escapeHtml(progressLabel(doc))} · ${escapeHtml(timeAgo(doc.lastOpenedAt))}</span>
      </span>
    </button>
    <button type="button" class="mini-btn" data-action="delete" aria-label="Supprimer ${title}" title="Supprimer">${icon("trash")}</button>`;
  row.querySelector('[data-action="open"]').addEventListener("click", onOpen);
  row.querySelector('[data-action="delete"]').addEventListener("click", onDelete);
  return row;
}
