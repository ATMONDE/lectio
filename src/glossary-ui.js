// Glossaire : fenêtre « Fixer une traduction » et section des réglages.
import { dom } from "./dom.js";
import { state } from "./state.js";
import { LANGUAGES } from "./translate.js";
import { escapeHtml, icon } from "./utils.js";
import { toast } from "./toast.js";
import { glossaryFor, allGlossary, setTerm, removeTerm, glossaryCsv, importGlossaryCsv } from "./glossary.js";

const dialog = document.getElementById("glossary-dialog");
const form = document.getElementById("glossary-form");
const srcInput = document.getElementById("glossary-src");
const tgtInput = document.getElementById("glossary-tgt");
let pair = null;
let afterSave = null;

function currentPair() {
  return { from: dom.sourceLangSelect.value, to: dom.targetLangSelect.value };
}

/** Ouvre la fenêtre, éventuellement pré-remplie (depuis la bulle). */
export function openGlossaryDialog({ src = "", tgt = "", onSave = null } = {}) {
  pair = currentPair();
  if (pair.from === pair.to) {
    toast("Choisis deux langues différentes pour fixer une traduction.", { isError: true });
    return;
  }
  afterSave = onSave;
  document.getElementById("glossary-pair").textContent = `${LANGUAGES[pair.from].label} → ${LANGUAGES[pair.to].label}`;
  document.getElementById("glossary-src-label").textContent = `Terme en ${LANGUAGES[pair.from].label.toLowerCase()}`;
  document.getElementById("glossary-tgt-label").textContent = `Toujours traduire par (${LANGUAGES[pair.to].label.toLowerCase()})`;
  srcInput.value = src.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N})]+$/gu, "");
  tgtInput.value = tgt.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N})]+$/gu, "");
  dialog.returnValue = "";
  dialog.showModal();
  (srcInput.value ? tgtInput : srcInput).focus();
  if (srcInput.value) tgtInput.select();
}

dialog.addEventListener("close", () => {
  if (dialog.returnValue !== "save" || !pair) return;
  const entry = setTerm(pair.from, pair.to, srcInput.value, tgtInput.value);
  if (!entry) return;
  toast(`« ${entry.src} » sera toujours traduit par « ${entry.tgt} ».`, { duration: 4500 });
  afterSave?.();
});
form.addEventListener("submit", (event) => {
  if (event.submitter?.value === "save" && (!srcInput.value.trim() || !tgtInput.value.trim())) {
    event.preventDefault();
    (srcInput.value.trim() ? tgtInput : srcInput).focus();
  }
});

// ─── Section des réglages ──────────────────────────────────────────────

export function glossarySectionHtml() {
  const { from, to } = currentPair();
  const list = from === to ? [] : glossaryFor(from, to).sort((a, b) => a.src.localeCompare(b.src));
  const total = allGlossary().length;
  const items = list
    .map(
      (e) => `<li class="glossary-item">
        <button type="button" class="glossary-edit" data-id="${e.id}" title="Modifier">
          <span class="glossary-src">${escapeHtml(e.src)}</span>
          <span class="glossary-arrow" aria-hidden="true">→</span>
          <span class="glossary-tgt">${escapeHtml(e.tgt)}</span>
        </button>
        <button type="button" class="btn btn-icon glossary-del" data-id="${e.id}" aria-label="Retirer « ${escapeHtml(e.src)} »">${icon("trash")}</button>
      </li>`
    )
    .join("");
  const pairLabel = from === to ? "" : `${LANGUAGES[from].label} → ${LANGUAGES[to].label}`;
  const tool = (id, name, label, disabled) =>
    `<button type="button" id="${id}" class="btn btn-icon" aria-label="${label}" title="${label}" ${disabled ? "disabled" : ""}>${icon(name)}</button>`;
  return `
    <section class="settings-section" id="glossary-section">
      <div class="settings-row">
        ${icon("lexicon")}
        <h3 class="settings-label">Glossaire <small>${pairLabel ? `${from.toUpperCase()} → ${to.toUpperCase()} · ${list.length}` : ""}</small></h3>
        <span class="glossary-actions">
          ${tool("glossary-terms-btn", "search", "Termes clés du document", !(state.pdfDoc && from !== to))}
          ${tool("glossary-import-btn", "upload", "Importer (CSV)")}
          ${tool("glossary-export-btn", "download", "Exporter (CSV)", !total)}
          ${tool("glossary-add-btn", "plus", "Ajouter un terme")}
        </span>
        <input type="file" id="glossary-file" accept=".csv,text/csv,text/plain" hidden />
      </div>
      ${items ? `<ul class="glossary-list">${items}</ul>` : ""}
    </section>`;
}

export function bindGlossarySection(root, rerender) {
  const $ = (sel) => root.querySelector(sel);
  $("#glossary-add-btn").addEventListener("click", () => openGlossaryDialog({ onSave: rerender }));
  // Chargé à la demande : évite une dépendance circulaire entre les deux modules.
  $("#glossary-terms-btn").addEventListener("click", async () => {
    const [{ openKeyTerms }, { closeSidePanel }] = await Promise.all([import("./key-terms.js"), import("./side-panel.js")]);
    closeSidePanel();
    openKeyTerms();
  });
  root.querySelectorAll(".glossary-edit").forEach((btn) =>
    btn.addEventListener("click", () => {
      const entry = allGlossary().find((e) => e.id === btn.dataset.id);
      if (entry) openGlossaryDialog({ src: entry.src, tgt: entry.tgt, onSave: rerender });
    })
  );
  root.querySelectorAll(".glossary-del").forEach((btn) =>
    btn.addEventListener("click", () => {
      const entry = allGlossary().find((e) => e.id === btn.dataset.id);
      removeTerm(btn.dataset.id);
      rerender();
      if (entry) {
        toast(`« ${entry.src} » retiré du glossaire`, {
          action: "Annuler",
          onAction: () => {
            setTerm(entry.from, entry.to, entry.src, entry.tgt);
            rerender();
          },
        });
      }
    })
  );
  $("#glossary-export-btn").addEventListener("click", () => {
    const blob = new Blob(["﻿" + glossaryCsv()], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "glossaire-lectio.csv";
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  });
  const file = $("#glossary-file");
  $("#glossary-import-btn").addEventListener("click", () => file.click());
  file.addEventListener("change", async () => {
    const chosen = file.files?.[0];
    if (!chosen) return;
    const count = importGlossaryCsv(await chosen.text(), Object.keys(LANGUAGES));
    toast(count ? `${count} terme${count > 1 ? "s" : ""} importé${count > 1 ? "s" : ""}` : "Aucun terme reconnu dans ce fichier (colonnes : source, cible, terme, traduction).", {
      isError: !count,
    });
    rerender();
  });
}
