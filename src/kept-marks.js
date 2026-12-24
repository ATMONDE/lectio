// Trace du carnet dans la page : les passages gardés sont soulignés là où
// ils se trouvent, pour les retrouver d'un coup d'œil en revenant sur une
// page. On les repère par leur texte (suite de mots), ce qui marche aussi
// après un zoom, un rechargement ou une nouvelle lecture d'une page scannée.
import { state } from "./state.js";
import { listHighlights } from "./db.js";
import { scrollMode } from "./fx.js";

const words = (text) => (text || "").split(/\s+/u).filter(Boolean);
let cache = { documentId: null, list: [] };

async function highlightsOfDocument() {
  if (!state.currentDocumentId) return [];
  if (cache.documentId !== state.currentDocumentId) {
    cache = { documentId: state.currentDocumentId, list: await listHighlights(state.currentDocumentId).catch(() => []) };
  }
  return cache.list;
}

function markLayer(layer, highlights) {
  layer.querySelectorAll(".text-block.is-kept").forEach((span) => span.classList.remove("is-kept", "is-kept-end"));
  const notes = [];
  layer.parentElement?.querySelector(".margin-notes")?.remove();
  const pageNum = Number(layer.closest(".page-wrapper")?.dataset.pageNum);
  const wanted = highlights.filter((h) => !h.page || h.page === pageNum);
  if (!wanted.length) return;
  const spans = [...layer.querySelectorAll(".text-block")];
  // Texte de la page « à plat » (sans espaces ni traits d'union : une césure
  // en fin de ligne ne doit pas empêcher de retrouver le passage), avec la
  // position de chaque mot dedans.
  const flat = (text) => text.replace(/[\s\u00AD-]+/gu, "");
  const starts = [];
  let joined = "";
  spans.forEach((span) => {
    starts.push(joined.length);
    joined += flat(span.textContent);
  });
  const core = (text) => text.trim().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
  for (const highlight of wanted) {
    const target = words(highlight.sourceText);
    if (!target.length) continue;
    if (target.length === 1) {
      // Un mot gardé : souligné partout où il apparaît sur la page.
      const word = core(target[0]);
      let first = null;
      spans.forEach((span) => {
        if (!word || core(span.textContent) !== word) return;
        span.classList.add("is-kept", "is-kept-end");
        first ||= span;
      });
      if (first) notes.push({ span: first, highlight });
      continue;
    }
    const needle = flat(highlight.sourceText);
    const at = needle ? joined.indexOf(needle) : -1;
    if (at === -1) continue;
    let last = null;
    spans.forEach((span, i) => {
      const from = starts[i];
      const to = i + 1 < spans.length ? starts[i + 1] : joined.length;
      if (to > at && from < at + needle.length && to > from) {
        span.classList.add("is-kept");
        last = span;
      }
    });
    last?.classList.add("is-kept-end");
    if (last) notes.push({ span: spans.find((span, i) => (starts[i + 1] ?? joined.length) > at), highlight });
  }
  writeMargin(layer, notes);
}

// ─── La marge vivante ──────────────────────────────────────────────────
// Sur un écran large, la traduction des passages gardés s'écrit dans la
// marge de la page, à leur hauteur — comme les gloses d'un livre annoté.
// (Affichée ou non par la feuille de style, selon la place.)
function writeMargin(layer, notes) {
  if (!notes.length) return;
  const margin = document.createElement("div");
  margin.className = "margin-notes";
  let free = 0;
  notes
    .map(({ span, highlight }) => ({ span, highlight, top: span.offsetTop, left: span.offsetLeft }))
    .sort((a, b) => (Math.abs(a.top - b.top) > 4 ? a.top - b.top : a.left - b.left)) // ordre de lecture
    .forEach(({ span, highlight, top }) => {
      const note = document.createElement("button");
      note.type = "button";
      note.className = "margin-note";
      note.lang = highlight.targetLang || "";
      note.textContent = highlight.translatedText;
      note.setAttribute("aria-label", `${highlight.sourceText} : ${highlight.translatedText}`);
      free = Math.max(free, top - 3);
      note.style.top = `${free}px`;
      free += 14 + 20 * Math.min(3, Math.ceil(highlight.translatedText.length / 24));
      const light = (on) => span.classList.toggle("is-lit", on);
      note.addEventListener("pointerenter", () => light(true));
      note.addEventListener("pointerleave", () => light(false));
      note.addEventListener("focus", () => light(true));
      note.addEventListener("blur", () => light(false));
      note.addEventListener("click", (event) => {
        event.stopPropagation();
        span.scrollIntoView({ block: "center", behavior: scrollMode() });
      });
      margin.appendChild(note);
    });
  layer.after(margin);
}

async function markAll() {
  const highlights = await highlightsOfDocument();
  document.querySelectorAll(".text-layer").forEach((layer) => markLayer(layer, highlights));
}

// Une page vient d'être (re)dessinée.
document.addEventListener("lectio:textlayer", async (event) => {
  markLayer(event.target, await highlightsOfDocument());
});
// Le carnet a changé (passage gardé, retiré, restauré).
document.addEventListener("lectio:highlights-changed", () => {
  cache.documentId = null;
  markAll();
});
