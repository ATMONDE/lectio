// Trace du carnet dans la page : les passages gardés sont soulignés là où
// ils se trouvent, pour les retrouver d'un coup d'œil en revenant sur une
// page. On les repère par leur texte (suite de mots), ce qui marche aussi
// après un zoom, un rechargement ou une nouvelle lecture d'une page scannée.
import { state } from "./state.js";
import { listHighlights } from "./db.js";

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
      spans.forEach((span) => {
        if (word && core(span.textContent) === word) span.classList.add("is-kept", "is-kept-end");
      });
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
  }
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
