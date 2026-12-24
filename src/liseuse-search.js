// Sommaire et recherche dans la liseuse.
import { scroller, view } from "./liseuse-dom.js";
import { locate, findInDocument, fold, matchesIn, hitButton, MAX_RESULTS } from "./search-panel.js";
import { mode, fillFigure, session, prepare, textIn } from "./liseuse.js";
import { destinationPage } from "./links.js";
import { plainText } from "./protect.js";
import { searchByMeaning } from "./cross-search.js";
import { createHitNav } from "./hit-nav.js";

// ─── Chercher et sommaire ──────────────────────────────────────────────
const tocBtn = document.getElementById("liseuse-toc");
export const toc = document.getElementById("liseuse-outline");
const tocList = document.getElementById("liseuse-toc-list");
const searchInput = document.getElementById("liseuse-search");
const searchStatus = document.getElementById("liseuse-search-status");
const hitList = document.getElementById("liseuse-hits");
let searchRun = 0;
let searchTimer = null;

export function showToc(open, { focus = true } = {}) {
  if (toc.hidden === !open) return;
  toc.hidden = !open;
  tocBtn.setAttribute("aria-expanded", String(open));
  // Au doigt, le clavier ne s'ouvre pas tout seul par-dessus le sommaire.
  if (open && (!tocList.childElementCount || window.matchMedia("(pointer: fine)").matches)) {
    searchInput.focus({ preventScroll: true });
    searchInput.select();
  } else if (!open && focus && toc.contains(document.activeElement)) scroller.focus({ preventScroll: true });
}

export function clearFound() {
  hitRun += 1;
  CSS.highlights?.delete("lis-found");
  scroller.querySelectorAll(".lis-spot").forEach((spot) => spot.remove());
}

function inFigures(sheet, hit) {
  let best = null;
  for (const block of sheet.blocks) {
    if (block.type !== "figure" || !block.words.length) continue;
    let text = "";
    const words = block.words.map((word) => {
      const start = text.length;
      text += `${word.text} `;
      return { ...word, start, end: text.length - 1 };
    });
    const found = locate(text, hit);
    if (found && (!best || found.score > best.score)) {
      best = { score: found.score, figure: block, words: words.filter((word) => word.start < found.end && word.end > found.start) };
    }
  }
  return best;
}

// Dans un tableau ou une figure : le mot est marqué sur l'image d'origine.
async function showSpot(own, run, { figure: block, words }) {
  if (mode !== "original" && !block.flipped) {
    block.flipped = true; // même si sa traduction arrive ensuite
    refold = () => {
      block.flipped = false;
      fillFigure(block);
    };
  }
  fillFigure(block);
  const cut = block.el.querySelector(".lis-cut");
  // Les mots voisins d'une même ligne ne font qu'une marque.
  const marks = [];
  words.forEach((word) => {
    const last = marks.at(-1);
    const gap = last ? word.left - last.left - last.width : 1;
    if (last && Math.abs(word.top - last.top) < last.height / 2 && gap >= 0 && gap * block.box.width < last.height * block.box.height) {
      last.width = word.left + word.width - last.left;
    } else marks.push({ ...word });
  });
  marks.forEach((word) => {
    const spot = document.createElement("span");
    spot.className = "lis-spot";
    for (const side of ["left", "top", "width", "height"]) spot.style[side] = `${word[side] * 100}%`;
    cut.appendChild(spot);
  });
  await cut.querySelector("img").decode().catch(() => {}); // sa hauteur doit être connue
  const spot = cut.querySelector(".lis-spot");
  if (own !== session || run !== hitRun || !spot) return;
  const seen = spot.getBoundingClientRect();
  scroller.scrollTop += seen.top - scroller.getBoundingClientRect().top - scroller.clientHeight * 0.3;
  // Tableau plus large que l'écran : il défile jusqu'au mot.
  block.el.scrollLeft += seen.left + seen.width / 2 - (block.el.getBoundingClientRect().left + block.el.clientWidth / 2);
}

function resetSearch() {
  searchRun += 1;
  clearTimeout(searchTimer);
  searchInput.value = "";
  searchStatus.textContent = "";
  hitList.textContent = "";
  tocList.hidden = false;
  hitNav.close();
  clearFound();
}

/** Amène la liseuse au début d'une page. */
export function showPage(own, num) {
  const sheet = own === session && own.pages.get(num);
  if (!sheet) return;
  own.mark = null;
  prepare(num);
  scroller.scrollTop = sheet.section.offsetTop;
}

export async function loadOutline(own) {
  resetSearch();
  showToc(false, { focus: false });
  tocList.textContent = "";
  const outline = (await own.doc.getOutline().catch(() => null)) || [];
  if (own !== session || !outline.length) return;
  const add = (items, depth) =>
    items.forEach((item) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "outline-item";
      button.style.setProperty("--depth", String(depth));
      button.textContent = item.title || "—";
      button.addEventListener("click", async () => {
        const num = await destinationPage(own.doc, item.dest);
        showToc(false);
        showPage(own, num);
      });
      tocList.appendChild(button);
      if (item.items?.length && depth < 3) add(item.items, depth + 1);
    });
  add(outline, 0);
}

// Cherche dans l'original de tout le document, et dans la traduction des
// pages déjà préparées : on cherche dans la langue qu'on est en train de lire.
async function search() {
  const own = session;
  const query = searchInput.value.trim();
  const run = (searchRun += 1);
  hitList.textContent = "";
  searchStatus.textContent = "";
  tocList.hidden = query.length >= 2;
  hitNav.close();
  clearFound();
  if (!own || query.length < 2) return;
  const alive = () => own === session && run === searchRun;
  const hits = [];
  const { count, complete } = await findInDocument(own.doc, query, {
    alive,
    extra: (num, needle) =>
      (own.pages.get(num)?.blocks || []).flatMap((block) => {
        if (block.type !== "text" || block.translation == null || own.from === own.to) return [];
        if (fold(block.paragraph.text).folded.includes(needle)) return []; // déjà trouvé dans l'original
        const text = plainText(block.translation, block.paragraph);
        return matchesIn(fold(text), needle).map(([start, end]) => ({ num, text, start, end, block }));
      }),
    onHit: (hit) => {
      const at = hits.push(hit) - 1;
      hitList.appendChild(hitButton(hit.num, hit.text, hit.start, hit.end, () => hitNav.start(hits, at)));
      hitNav.grow(hits);
    },
  });
  if (!complete) return;
  if (count) searchStatus.textContent = `${count}${count >= MAX_RESULTS ? "+" : ""} résultat${count > 1 ? "s" : ""}`;
  else searchByMeaning(own.doc, query, { alive, status: searchStatus, results: hitList, open: (list, at) => hitNav.start(list, at) });
}

export const hitNav = createHitNav(view, { show: (hit) => showHit(session, hit), onClose: clearFound });
let hitRun = 0; // seul le dernier résultat demandé s'affiche
let refold = null; // referme ce que le résultat précédent avait déplié

// Va au passage trouvé et surligne le mot. La page peut ne pas être prête :
// on y va tout de suite, le mot se place dès qu'elle l'est.
async function showHit(own, hit) {
  showToc(false);
  const sheet = own?.pages.get(hit.num);
  if (!sheet) return;
  clearFound();
  refold?.();
  refold = null;
  const run = hitRun;
  own.mark = null;
  scroller.scrollTop = sheet.section.offsetTop;
  prepare(hit.num);
  for (let i = 0; i < 200 && sheet.state !== "ready"; i += 1) await new Promise((resolve) => setTimeout(resolve, 100));
  if (own !== session || run !== hitRun || sheet.state !== "ready") return;

  const texts = sheet.blocks.filter((block) => block.type === "text");
  // Le passage dont les mots autour ressemblent le plus au résultat touché.
  let block = hit.block && texts.includes(hit.block) ? hit.block : null;
  let start = hit.start;
  if (!block) {
    let best = inFigures(sheet, hit);
    texts.forEach((candidate) => {
      const found = locate(candidate.paragraph.text, hit);
      if (found && (!best || found.score >= best.score)) best = { ...found, text: candidate };
    });
    if (!best) return;
    block = best.text;
    start = best.start;
    if (!block) return showSpot(own, run, best);
  }
  const side = hit.block ? ".lis-translated" : ".lis-original";
  const hiddenSide = hit.block ? mode === "original" : mode === "translated" && own.from !== own.to;
  if (hiddenSide && !block.el.classList.contains("shows-both")) {
    block.el.classList.add("shows-both");
    refold = () => block.el.classList.remove("shows-both");
  }

  // Le mot, à sa place : le n-ième du paragraphe.
  const whole = hit.block ? plainText(block.translation, block.paragraph) : block.paragraph.text;
  const needle = fold(hit.text.slice(hit.start, hit.end)).folded;
  const rank = matchesIn(fold(whole.slice(0, start)), needle).length;
  let range = null;
  const line = textIn(block.el.querySelector(side));
  const found = matchesIn(fold(line.text), needle);
  if (found.length) range = line.range(...found[Math.min(rank, found.length - 1)]);
  if (range && window.Highlight && CSS.highlights) CSS.highlights.set("lis-found", new Highlight(range));
  const box = (range || block.el).getBoundingClientRect();
  scroller.scrollTop += box.top - scroller.getBoundingClientRect().top - scroller.clientHeight * 0.3;
}

searchInput.form.addEventListener("submit", (event) => event.preventDefault());
searchInput.addEventListener("input", () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    searchTimer = null;
    search();
  }, 180);
});
searchInput.addEventListener("keydown", async (event) => {
  if (event.key !== "Enter") return;
  // Entrée tapée avant la fin de l'attente : on cherche d'abord ce mot-ci.
  if (searchTimer) {
    clearTimeout(searchTimer);
    searchTimer = null;
    await search();
  }
  hitList.querySelector("button")?.click();
});
tocBtn.addEventListener("click", () => showToc(toc.hidden));
scroller.addEventListener("pointerdown", () => showToc(false));
view.addEventListener("keydown", (event) => {
  const find = (event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "f";
  if (!find && (event.key !== "/" || event.target.closest("input[type=search], textarea"))) return;
  event.preventDefault();
  event.stopPropagation();
  showToc(true);
  searchInput.focus({ preventScroll: true });
});
