// Rechercher dans le document, et parcourir son sommaire (la table des
// matières intégrée au PDF, quand il en a une).
import { scrollMode } from "./fx.js";
import { dom } from "./dom.js";
import { state } from "./state.js";
import { icon } from "./utils.js";
// Dépendances circulaires volontaires (utilisées seulement dans des fonctions).
import { goToPage } from "./pdf-viewer.js";
import { closeSidePanel } from "./side-panel.js";

const MAX_RESULTS = 300;
const CONTEXT_CHARS = 48;
const READ_AHEAD = 12; // pages lues en avance pendant une recherche
const pageTextCache = new WeakMap(); // pdfDoc -> Map(numéro de page -> texte)
let lastQuery = "";
let searchRun = 0;

// Comparaison insensible à la casse et aux accents (« ecole » trouve « École »).
// On garde la correspondance des positions pour pouvoir surligner le texte
// d'origine dans l'extrait affiché.
function fold(text) {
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
    timer = setTimeout(() => runSearch(input.value, status, results), 180);
  });
  input.addEventListener("keydown", (event) => {
    // Entrée : aller au premier résultat.
    if (event.key === "Enter") results.querySelector(".search-hit")?.click();
  });

  if (lastQuery.trim().length >= 2) runSearch(lastQuery, status, results);
  else renderOutline(results, status);
  requestAnimationFrame(() => {
    input.focus({ preventScroll: true });
    input.select();
  });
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
  const needle = fold(query).folded;
  results.textContent = "";
  status.textContent = "Recherche…";
  let count = 0;
  let pagesWithHits = 0;

  for (let num = 1; num <= doc.numPages; num += 1) {
    for (let next = num + 1; next <= Math.min(doc.numPages, num + READ_AHEAD); next += 1) pageText(doc, next);
    const { text, folded, map } = await pageText(doc, num);
    if (run !== searchRun || doc !== state.pdfDoc) return; // une autre recherche a pris la main
    let from = 0;
    let hitsOnPage = 0;
    let index;
    while ((index = folded.indexOf(needle, from)) !== -1 && count < MAX_RESULTS) {
      const start = map ? map[index] : index;
      const end = (map ? map[index + needle.length - 1] : index + needle.length - 1) + 1;
      results.appendChild(resultButton(num, text, start, end, query));
      count += 1;
      hitsOnPage += 1;
      from = index + needle.length;
    }
    if (hitsOnPage) pagesWithHits += 1;
    if (num % 20 === 0) {
      status.textContent = `Recherche… page ${num} sur ${doc.numPages}`;
      await new Promise((resolve) => setTimeout(resolve, 0)); // laisse l'interface respirer
    }
    if (count >= MAX_RESULTS) break;
  }

  if (!count) {
    status.textContent = `Aucun résultat pour « ${query} ».`;
    return;
  }
  const more = count >= MAX_RESULTS ? " (les premiers)" : "";
  status.textContent = `${count} résultat${count > 1 ? "s" : ""}${more} sur ${pagesWithHits} page${pagesWithHits > 1 ? "s" : ""}`;
}

function resultButton(num, text, start, end, query) {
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
  button.addEventListener("click", () => {
    closeSidePanel();
    revealOnPage(num, query);
  });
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
