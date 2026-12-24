// Rechercher dans le document, et parcourir son sommaire (la table des
// matières intégrée au PDF, quand il en a une).
import { scrollMode } from "./fx.js";
import { dom } from "./dom.js";
import { state } from "./state.js";
import { icon } from "./utils.js";
// Dépendances circulaires volontaires (utilisées seulement dans des fonctions).
import { goToPage } from "./pdf-viewer.js";
import { closeSidePanel } from "./side-panel.js";

export const MAX_RESULTS = 300;
const CONTEXT_CHARS = 48;
const READ_AHEAD = 12; // pages lues en avance pendant une recherche
const pageTextCache = new WeakMap(); // pdfDoc -> Map(numéro de page -> texte)
let lastQuery = "";
let searchRun = 0;

// Comparaison insensible à la casse et aux accents (« ecole » trouve « École »).
// On garde la correspondance des positions pour pouvoir surligner le texte
// d'origine dans l'extrait affiché.
export function fold(text) {
  // Texte sans accent (l'essentiel d'un document anglais) : rien à décomposer,
  // les positions sont les mêmes.
  if (/^[\x00-\x7f]*$/.test(text)) return { folded: text.toLowerCase(), map: null };
  let folded = "";
  const map = [];
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) < 128) {
      folded += text[i].toLowerCase();
      map.push(i);
      continue;
    }
    const base = text[i].normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase();
    for (const char of base) {
      folded += char;
      map.push(i);
    }
  }
  return { folded, map };
}

// Texte d'une page, prêt à chercher : { text, folded, map }. La demande est
// gardée telle quelle (promesse), pour lire plusieurs pages en avance sans
// jamais lire la même deux fois.
const EMPTY = { text: "", folded: "", map: null };
function pageText(doc, num) {
  if (!pageTextCache.has(doc)) pageTextCache.set(doc, new Map());
  const cache = pageTextCache.get(doc);
  if (!cache.has(num)) cache.set(num, readPageText(doc, num, cache));
  return cache.get(num);
}

async function readPageText(doc, num, cache) {
  const live = state.pageState.get(num);
  let text = "";
  try {
    const content = await (await doc.getPage(num)).getTextContent();
    text = content.items.map((item) => item.str + (item.hasEOL ? " " : "")).join("");
  } catch {
    // page illisible : simplement ignorée
  }
  // Page scannée : on cherche dans le texte reconnu, s'il l'a déjà été.
  if (!text.trim() && live?.paragraphs?.length) text = live.paragraphs.map((p) => p.text).join(" ");
  text = text.replace(/\s+/g, " ");
  // Une page scannée pas encore lue n'est pas retenue comme vide : elle
  // sera cherchée de nouveau quand sa reconnaissance aura eu lieu.
  if (!text.trim()) {
    cache.delete(num);
    return EMPTY;
  }
  return { text, ...fold(text) };
}

export async function renderSearchPanel() {
  dom.sidePanelBody.textContent = "";
  if (!state.pdfDoc) {
    dom.sidePanelBody.innerHTML = '<p class="panel-empty">Ouvre un document pour y chercher un mot.</p>';
    return;
  }

  const form = document.createElement("form");
  form.className = "search-form";
  form.setAttribute("role", "search");
  form.innerHTML = `
    ${icon("search")}
    <input type="search" id="doc-search-input" placeholder="Chercher dans le document…" autocomplete="off"
      enterkeyhint="search" aria-label="Chercher dans le document" />
  `;
  const status = document.createElement("p");
  status.className = "search-status";
  status.setAttribute("role", "status");
  const results = document.createElement("div");
  results.className = "search-results";
  dom.sidePanelBody.append(form, status, results);

  const input = form.querySelector("input");
  input.value = lastQuery;
  form.addEventListener("submit", (event) => event.preventDefault());
  let timer = null;
  input.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      runSearch(input.value, status, results);
    }, 180);
  });
  input.addEventListener("keydown", async (event) => {
    if (event.key !== "Enter") return;
    // Entrée : aller au premier résultat (du mot tapé, même tout juste).
    if (timer) {
      clearTimeout(timer);
      timer = null;
      await runSearch(input.value, status, results);
    }
    results.querySelector(".search-hit")?.click();
  });

  if (lastQuery.trim().length >= 2) runSearch(lastQuery, status, results);
  else renderOutline(results, status);
  requestAnimationFrame(() => {
    input.focus({ preventScroll: true });
    input.select();
  });
}

/** Positions d'un mot dans un texte préparé par fold(). */
export function matchesIn({ folded, map }, needle, max = Infinity) {
  const found = [];
  let index = needle ? folded.indexOf(needle) : -1;
  while (index !== -1 && found.length < max) {
    const last = index + needle.length - 1;
    found.push([map ? map[index] : index, (map ? map[last] : last) + 1]);
    index = folded.indexOf(needle, last + 1);
  }
  return found;
}

/**
 * Cherche dans tout le document, page après page. `extra(num, needle)` peut
 * ajouter des résultats à une page (traductions affichées dans la liseuse).
 */
export async function findInDocument(doc, query, { alive, onHit, onProgress, extra }) {
  const needle = fold(query).folded;
  let count = 0;
  let pages = 0;
  for (let num = 1; num <= doc.numPages && count < MAX_RESULTS; num += 1) {
    for (let next = num + 1; next <= Math.min(doc.numPages, num + READ_AHEAD); next += 1) pageText(doc, next);
    const page = await pageText(doc, num);
    if (!alive()) return { count, pages, complete: false };
    const hits = matchesIn(page, needle).map(([start, end]) => ({ num, text: page.text, start, end }));
    hits.push(...(extra?.(num, needle) || []));
    const kept = hits.slice(0, MAX_RESULTS - count);
    kept.forEach(onHit);
    count += kept.length;
    if (kept.length) pages += 1;
    if (num % 20 === 0) {
      onProgress?.(num);
      await new Promise((resolve) => setTimeout(resolve, 0)); // laisse l'interface respirer
    }
  }
  return { count, pages, complete: alive() };
}

async function runSearch(rawQuery, status, results) {
  const run = (searchRun += 1);
  const query = rawQuery.trim();
  lastQuery = rawQuery;
  if (query.length < 2) {
    renderOutline(results, status);
    return;
  }

  const doc = state.pdfDoc;
  results.textContent = "";
  status.textContent = "Recherche…";
  const { count, pages, complete } = await findInDocument(doc, query, {
    alive: () => run === searchRun && doc === state.pdfDoc, // sinon, une autre recherche a pris la main
    onHit: ({ num, text, start, end }) =>
      results.appendChild(
        hitButton(num, text, start, end, () => {
          closeSidePanel();
          revealOnPage(num, query);
        })
      ),
    onProgress: (num) => (status.textContent = `Recherche… page ${num} sur ${doc.numPages}`),
  });
  if (!complete) return;

  if (!count) {
    status.textContent = `Aucun résultat pour « ${query} ».`;
    return;
  }
  const more = count >= MAX_RESULTS ? " (les premiers)" : "";
  status.textContent = `${count} résultat${count > 1 ? "s" : ""}${more} sur ${pages} page${pages > 1 ? "s" : ""}`;
}

export function hitButton(num, text, start, end, onClick) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "search-hit";
  const page = document.createElement("span");
  page.className = "search-hit-page";
  page.textContent = `p. ${num}`;
  const snippet = document.createElement("span");
  snippet.className = "search-hit-text";
  const before = text.slice(Math.max(0, start - CONTEXT_CHARS), start);
  const after = text.slice(end, end + CONTEXT_CHARS);
  const mark = document.createElement("mark");
  mark.textContent = text.slice(start, end);
  snippet.append(`${start > CONTEXT_CHARS ? "…" : ""}${before}`, mark, `${after}${end + CONTEXT_CHARS < text.length ? "…" : ""}`);
  button.append(page, snippet);
  button.addEventListener("click", onClick);
  return button;
}

// Va à la page et fait briller les mots trouvés, une fois la page affichée.
async function revealOnPage(num, query) {
  await goToPage(num);
  const tokens = fold(query).folded.split(/\s+/).filter(Boolean);
  const started = Date.now();
  const tryHighlight = () => {
    const layer = state.pageState.get(num)?.wrapper?.querySelector(".text-layer");
    const spans = layer
      ? [...layer.querySelectorAll(".text-block")].filter((span) => {
          const word = fold(span.textContent).folded;
          return tokens.some((token) => word.includes(token) || (token.length > 3 && token.includes(word) && word.length > 2));
        })
      : [];
    if (!spans.length) {
      if (Date.now() - started < 4000) setTimeout(tryHighlight, 150);
      return;
    }
    spans.forEach((span) => span.classList.add("is-found"));
    spans[0].scrollIntoView({ block: "center", behavior: scrollMode() });
    setTimeout(() => spans.forEach((span) => span.classList.remove("is-found")), 2600);
  };
  tryHighlight();
}

// ─── Sommaire ──────────────────────────────────────────────────────────

const outlineCache = new WeakMap();

async function renderOutline(results, status) {
  const doc = state.pdfDoc;
  results.textContent = "";
  status.textContent = "";
  let outline = outlineCache.get(doc);
  if (outline === undefined) {
    try {
      outline = (await doc.getOutline()) || [];
    } catch {
      outline = [];
    }
    outlineCache.set(doc, outline);
  }
  if (doc !== state.pdfDoc || lastQuery.trim().length >= 2) return;

  if (!outline.length) {
    status.textContent = "Tape au moins deux lettres. La recherche ignore les accents et les majuscules.";
    return;
  }
  const heading = document.createElement("h3");
  heading.className = "settings-heading";
  heading.textContent = "Sommaire";
  results.appendChild(heading);
  results.appendChild(outlineList(doc, outline, 0));
}

function outlineList(doc, items, depth) {
  const list = document.createElement("ul");
  list.className = "outline";
  items.forEach((item) => {
    const li = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "outline-item";
    button.style.setProperty("--depth", String(depth));
    button.textContent = item.title || "(sans titre)";
    button.addEventListener("click", async () => {
      const num = await destinationPage(doc, item.dest);
      if (!num) return;
      closeSidePanel();
      goToPage(num);
    });
    li.appendChild(button);
    if (item.items?.length && depth < 3) li.appendChild(outlineList(doc, item.items, depth + 1));
    list.appendChild(li);
  });
  return list;
}

export async function destinationPage(doc, dest) {
  try {
    const explicit = typeof dest === "string" ? await doc.getDestination(dest) : dest;
    if (!Array.isArray(explicit)) return null;
    const ref = explicit[0];
    if (typeof ref === "number") return ref + 1;
    return (await doc.getPageIndex(ref)) + 1;
  } catch {
    return null;
  }
}
