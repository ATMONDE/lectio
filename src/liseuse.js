// La liseuse : le document recomposé en texte confortable. Une page A4 sur
// un téléphone est illisible sans zoomer ; ici, le texte prend la largeur de
// l'écran et la taille voulue — en traduction, en original, ou les deux.
//
// Rien n'est perdu de ce qui n'est pas du texte courant : formules en ligne
// (images exactes posées dans la phrase), formules isolées, code, figures et
// schémas sont découpés sur la page d'origine. Les tableaux et les
// diapositives, dont la disposition fait le sens, restent des images —
// traduites, elles aussi, par le même moteur que « Tout traduire ».
//
// Les pages se préparent une à une, en avance sur la lecture.
import { state } from "./state.js";
import { prettyTitle } from "./utils.js";
import { dom } from "./dom.js";
import { loadEngine, friendlyTranslationError } from "./translate.js";
import { translateParagraph, translateParagraphs, plainText } from "./protect.js";
import { drawPage, modelOfPage } from "./page-model.js";
import { findEmphasis, styledPart, styledTranslation, styleOf } from "./emphasis.js";
import { layoutOf, translateOnPage, cropBlob, markedOriginal, median } from "./layout.js";
import { onGlossaryChange } from "./glossary.js";
import { freeCanvas, constrained, trackStep } from "./device.js";
import { getSetting, saveSetting } from "./db.js";
import { goToPage, releasePage, updateMeta } from "./pdf-viewer.js";
import { hideBubble, triggerTranslation, KEPT_WORD } from "./hover-translate.js";
import { initSegmented } from "./segmented.js";
import { toast } from "./toast.js";
import { isProtectedWord } from "./keep.js";
import { splitIntoSentencesWithOffsets } from "./sentences.js";
import { formulaChips, splitMarked, chipOf } from "./formula-chips.js";
import { view, scroller, modeGroup, pageLabel, statusEl, openBtns } from "./liseuse-dom.js";
import { attachLinks, linkButtons } from "./liseuse-links.js";
import { loadOutline, toc, showToc, hitNav, clearFound } from "./liseuse-search.js";
import { stopListening } from "./liseuse-listen.js";

const SIZES = [15, 17, 19, 21, 24, 28];
const RENDER_WIDTH = constrained ? 1600 : 2000; // net même agrandi sur un écran dense
const AHEAD_PX = 1600; // pages préparées avant d'arriver à l'écran

export let mode = "translated"; // "translated" | "original" | "both"
let sizeIndex = 2;
export let session = null; // { doc, from, to, pages: Map(num → fiche), chain, observer }

getSetting("liseuse", null).then((saved) => {
  if (!saved) return;
  if (["translated", "original", "both"].includes(saved.mode)) mode = saved.mode;
  if (SIZES[saved.size]) sizeIndex = saved.size;
});
const remember = () => saveSetting("liseuse", { mode, size: sizeIndex }).catch(() => {});

// ─── Ouverture, fermeture ──────────────────────────────────────────────

export function openLiseuse() {
  const doc = state.pdfDoc;
  if (!doc || view.open) return;
  hideBubble();
  document.getElementById("toasts").textContent = ""; // messages de la page
  const from = dom.sourceLangSelect.value;
  const to = dom.targetLangSelect.value;
  session = { doc, from, to, pages: new Map(), chain: Promise.resolve(), observer: null, mark: null };
  // Même page qu'en fermant la liseuse : on reprend au passage exact.
  const mark = state.currentDocMeta?.reading;
  if (mark && mark.page === state.currentPage) session.mark = mark;
  document.getElementById("liseuse-title").textContent = prettyTitle(state.currentDocMeta?.title);
  applyMode();
  applySize();
  scroller.textContent = "";
  for (let num = 1; num <= doc.numPages; num += 1) {
    const section = document.createElement("section");
    section.className = "lis-page is-empty";
    section.dataset.page = String(num);
    section.setAttribute("aria-label", `Page ${num}`);
    scroller.appendChild(section);
    session.pages.set(num, { num, section, state: "empty", blocks: [], urls: [] });
  }
  // Une fenêtre modale est au-dessus de tout : la bulle et les messages y
  // sont accueillis le temps de la lecture.
  view.append(dom.bubble, toasts);
  view.showModal();
  loadOutline(session);
  scroller.focus({ preventScroll: true });
  const start = session.pages.get(state.currentPage)?.section;
  if (start) scroller.scrollTop = start.offsetTop;
  updatePosition();
  session.observer = new IntersectionObserver(
    (entries) => entries.forEach((entry) => entry.isIntersecting && prepare(Number(entry.target.dataset.page))),
    { root: scroller, rootMargin: `${AHEAD_PX}px 0px` }
  );
  // La page de départ d'abord ; les autres suivent dans l'ordre de lecture.
  prepare(state.currentPage);
  session.pages.forEach(({ section }) => session.observer.observe(section));
}

const toasts = document.getElementById("toasts");
// Échap ferme d'abord la bulle, la recherche, ses résultats, puis la liseuse.
function closeNearest() {
  if (!dom.bubble.hidden) hideBubble();
  else if (!toc.hidden) showToc(false);
  else return hitNav.close();
  return true;
}
view.addEventListener("cancel", (event) => {
  if (event.target === view && closeNearest()) event.preventDefault();
});
view.addEventListener("keydown", (event) => {
  if (hitNav.key(event)) return event.stopPropagation();
  if (event.key !== "Escape" || !closeNearest()) return;
  event.preventDefault();
  event.stopPropagation();
});
view.addEventListener("close", (closing) => {
  if (closing.target !== view) return;
  saveMark();
  hideBubble();
  document.body.append(dom.bubble, toasts);
  stopListening();
  const ended = session;
  session = null;
  if (!ended) return;
  const page = ended.page || state.currentPage;
  ended.observer?.disconnect();
  ended.pages.forEach(releaseUrls);
  scroller.textContent = "";
  if (ended.doc === state.pdfDoc && page !== state.currentPage) goToPage(page);
});

function releaseUrls(sheet) {
  sheet.urls.forEach((url) => URL.revokeObjectURL(url));
  sheet.urls = [];
}

// ─── Préparation d'une page ────────────────────────────────────────────

const wantsTranslation = () => mode !== "original" && session.from !== session.to;

export function prepare(num) {
  const own = session;
  const sheet = own?.pages.get(num);
  if (!sheet) return;
  const complete = sheet.state === "ready" && (!wantsTranslation() || sheet.translated);
  if (complete || sheet.queued) return;
  sheet.queued = true;
  own.chain = own.chain.then(async () => {
    sheet.queued = false;
    if (own !== session) return;
    try {
      if (sheet.state !== "ready" || (wantsTranslation() && !sheet.translated && sheet.blocks.some((b) => b.live))) {
        await trackStep(`liseuse, page ${num}`, buildPage(own, sheet));
      } else if (wantsTranslation() && !sheet.translated) {
        await translateBlocks(own, sheet);
      }
    } catch (err) {
      if (own !== session) return;
      console.error(`Liseuse, page ${num} :`, err);
      showStatus(friendlyTranslationError(err), true);
      if (sheet.state !== "ready") {
        place(() => {
          sheet.section.classList.remove("is-empty");
          sheet.section.innerHTML = '<p class="lis-note">Cette page n\'a pas pu être préparée. Elle reste lisible dans la vue normale.</p>';
        });
        sheet.state = "ready";
        sheet.translated = true;
      }
    }
  });
}

// Change le contenu sans faire sauter le texte sous les yeux : ce qui est en
// haut de l'écran y reste, quoi qui grandisse ou rétrécisse au-dessus.
function place(change) {
  const top = scroller.getBoundingClientRect().top;
  const pages = [...scroller.children];
  const page = pages.find((node) => node.getBoundingClientRect().bottom > top + 1);
  const block = page && [...page.children].find((node) => node.getBoundingClientRect().bottom > top + 1);
  const before = [block, page].map((node) => node?.getBoundingClientRect().top);
  change();
  const node = block?.isConnected ? block : page;
  if (node) scroller.scrollTop += node.getBoundingClientRect().top - before[node === block ? 0 : 1];
}

async function buildPage(own, sheet) {
  const { doc, from } = own;
  const page = await doc.getPage(sheet.num);
  const native = page.getViewport({ scale: 1 });
  const scale = RENDER_WIDTH / native.width;
  const { canvas, ctx, viewport } = await drawPage(page, scale);
  try {
    if (own !== session) return;
    const model = await modelOfPage({ doc, page, num: sheet.num, canvas, viewport, scale, lang: from, images: false });
    if (own !== session) return;
    const layout = await layoutOf({ page, model, canvas, ctx, scale });
    if (own !== session) return;
    const pseudo = { paragraphs: model, canvas, outputScale: 1, width: canvas.width, height: canvas.height };
    const urls = [];
    const keepUrl = async (box) => {
      const url = await cropUrl(canvas, box);
      if (url) urls.push(url);
      return url;
    };
    let blocks = [];
    for (const item of layout) {
      if (item.type === "text") {
        blocks.push({ type: "text", paragraph: item.paragraph, look: item.look, chips: formulaChips(pseudo, item.paragraph) });
      } else {
        blocks.push({ type: "figure", box: item.box, live: item.live, look: item.look, url: await keepUrl(item.box), em: item.box.width / item.body, words: wordsIn(model, item.box) });
      }
    }
    blocks = await attachLinks({ doc, page, viewport, blocks });
    if (own !== session) return urls.forEach((url) => URL.revokeObjectURL(url));
    releaseUrls(sheet);
    Object.assign(sheet, { blocks, urls, state: "ready", translated: false });
    place(() => renderSheet(own, sheet));
    resumeAt(own, sheet);

    // Tableaux et diapositives : traduits sur le dessin de la page, puis
    // découpés de nouveau.
    const live = blocks.filter((block) => block.live);
    if (wantsTranslation() && live.length) {
      const boxes = await translateOnPage({
        blocks: live,
        model,
        canvas,
        ctx,
        from: own.from,
        to: own.to,
        alive: () => own === session,
        onEngineNeeded: () => prepareEngine(own),
      });
      if (!boxes) return;
      for (const [i, block] of live.entries()) {
        block.translatedEm = boxes[i].width / (block.box.width / block.em);
        block.translatedUrl = await cropUrl(canvas, boxes[i]);
        if (block.translatedUrl) sheet.urls.push(block.translatedUrl);
        fillFigure(block);
      }
    }
  } finally {
    freeCanvas(canvas);
    releasePage(page);
  }
  if (own === session && wantsTranslation()) await translateBlocks(own, sheet);
}

// Mots écrits dans une découpe (tableau, figure), et leur place en fraction
// de l'image : la recherche peut les montrer du doigt.
function wordsIn(model, box) {
  return model.flatMap((paragraph) =>
    (paragraph.boxes || paragraph.places || [])
      .filter((word) => {
        const x = word.left + word.width / 2;
        const y = word.top + word.height / 2;
        return x > box.left && x < box.left + box.width && y > box.top && y < box.top + box.height;
      })
      .map((word) => ({
        text: paragraph.text.slice(Math.max(0, word.a), word.b),
        left: (word.left - box.left) / box.width,
        top: (word.top - box.top) / box.height,
        width: word.width / box.width,
        height: word.height / box.height,
      }))
  );
}

async function translateBlocks(own, sheet) {
  const todo = sheet.blocks.filter((block) => block.type === "text" && block.translation == null);
  const complete = await translateParagraphs(todo.map((block) => block.paragraph), own.from, own.to, {
    onEngineNeeded: () => prepareEngine(own),
    wanted: () => own === session && wantsTranslation(),
    onEach: (text, i) => showTranslation(own, sheet, todo[i], text),
  });
  if (!complete) return;
  sheet.translated = true;
  hideStatus();
  // Gras et italiques : retrouvés après coup, la lecture n'attend pas.
  const texts = todo.map((block) => block.translation);
  if (await findEmphasis(todo.map((block) => block.paragraph), texts, own.from, own.to, () => own === session)) {
    place(() => todo.forEach((block) => block.paragraph.styled?.styles.length && fillText(own, block)));
  }
}

async function translateBlock(own, block) {
  const text = await translateParagraph(block.paragraph, own.from, own.to, { onEngineNeeded: () => prepareEngine(own) });
  if (own !== session) return;
  showTranslation(own, own.pages.get(Number(block.el?.closest(".lis-page")?.dataset.page)), block, text);
}

function showTranslation(own, sheet, block, text) {
  block.translation = text ?? markedOriginal(block.paragraph);
  if (sheet) place(() => fillText(own, block));
}

async function prepareEngine(own) {
  await loadEngine(own.from, own.to, (p) => {
    if (own === session) showStatus(`Préparation du traducteur… ${Math.round(p)} %`);
  });
  if (own === session) hideStatus();
}

async function cropUrl(canvas, box) {
  const blob = await cropBlob(canvas, box);
  return blob ? URL.createObjectURL(blob) : null;
}

// ─── Affichage ─────────────────────────────────────────────────────────

// Texte et formules : chaque formule est l'image de l'original, à l'échelle
// du corps choisi (dimensions en `em`), posée sur la ligne de base.
function writeMarked(el, text, block) {
  el.textContent = "";
  const size = median(block.paragraph.lines.map((l) => l.height));
  const heading = block.look === "title" || block.look === "heading";
  splitMarked(text).forEach((part) => {
    const styled = styledPart(part);
    if (styled) {
      const { bold, italic } = styleOf(styled.marks, heading, block.paragraph.italic);
      // Mots voisins du même style : une seule balise.
      const gap = el.lastChild;
      const before = gap?.previousSibling;
      if (gap?.data === " " && before?.dataset?.marks === styled.marks) {
        gap.remove();
        before.textContent += ` ${styled.word}`;
        return;
      }
      const word = document.createElement(bold ? "b" : "i");
      word.dataset.marks = styled.marks;
      word.style.fontWeight = heading ? "inherit" : bold ? "700" : "400";
      word.style.fontStyle = italic ? "italic" : "normal";
      word.textContent = styled.word;
      el.append(word);
      return;
    }
    const chip = chipOf(part, block.chips);
    if (!chip) {
      el.append(plainText(part, block.paragraph));
      return;
    }
    chip.url ||= chip.canvas.toDataURL();
    const img = document.createElement("img");
    img.className = "lis-chip";
    img.src = chip.url;
    img.alt = plainText(part, block.paragraph);
    img.style.width = `${chip.w / size}em`;
    img.style.height = `${chip.h / size}em`;
    img.style.verticalAlign = `${-(chip.h - chip.above) / size}em`;
    el.append(img);
  });
}

function renderSheet(own, sheet) {
  const { section } = sheet;
  section.classList.remove("is-empty");
  section.textContent = "";
  const mark = document.createElement("p");
  mark.className = "lis-folio";
  mark.textContent = String(sheet.num);
  section.appendChild(mark);
  if (!sheet.blocks.length) {
    const note = document.createElement("p");
    note.className = "lis-note";
    note.textContent = "Page sans texte.";
    section.appendChild(note);
  }
  sheet.blocks.forEach((block) => {
    if (block.type === "figure") {
      const figure = document.createElement("figure");
      figure.className = `lis-figure is-${block.look}`;
      const img = document.createElement("img");
      img.decoding = "async";
      const cut = document.createElement("span");
      cut.className = "lis-cut";
      cut.appendChild(img);
      figure.appendChild(cut);
      figure._block = block;
      block.el = figure;
      fillFigure(block);
      section.appendChild(figure);
      return;
    }
    const tag = block.look === "title" ? "h2" : block.look === "heading" ? "h3" : "div";
    const el = document.createElement(tag);
    el.className = `lis-text is-${block.look}`;
    el.tabIndex = 0;
    const original = document.createElement("p");
    original.className = "lis-original";
    original.lang = own.from;
    writeMarked(original, markedOriginal(block.paragraph), block);
    const translated = document.createElement("p");
    translated.className = "lis-translated";
    translated.lang = own.to;
    if (block.paragraph.italic) el.classList.add("is-italic");
    if (block.look === "body" && block.paragraph.marker) {
      el.classList.add("is-item");
      // Retrait à la largeur de la puce ou du numéro, espace compris.
      const wide = [...block.paragraph.marker.text].reduce((sum, char) => sum + (/[\p{L}\p{N}]/u.test(char) ? 0.5 : /[.,)(\]]/u.test(char) ? 0.26 : 0.4), 0.25);
      el.style.setProperty("--hang", `${Math.min(3, wide).toFixed(2)}em`);
    }
    el.append(original, translated);
    const links = linkButtons(own, block);
    if (links) el.append(links);
    block.el = el;
    el._block = block;
    fillText(own, block);
    section.appendChild(el);
  });
}

function fillText(own, block) {
  const target = block.el?.querySelector(".lis-translated");
  if (!target) return;
  const pending = block.translation == null;
  block.el.classList.toggle("is-pending", pending && own.from !== own.to);
  if (own.from === own.to) block.el.classList.add("is-same");
  if (!pending) writeMarked(target, styledTranslation(block.translation, block.paragraph), block);
}

export function fillFigure(block) {
  const img = block.el?.querySelector("img");
  if (!img) return;
  const translated = (mode !== "original") !== Boolean(block.flipped) && block.translatedUrl;
  const url = translated || block.url;
  const em = translated ? block.translatedEm : block.em;
  if (url) img.src = url;
  img.alt = { table: "Tableau", slide: "Diapositive", code: "Code", formula: "Formule" }[block.look] || "Figure";
  // À l'échelle du texte : une formule a le corps de la phrase qui l'entoure.
  if (block.look !== "slide") img.parentElement.style.width = `${Math.round(em * (block.look === "code" ? 82 : 100)) / 100}em`;
}

// Toucher un mot de l'original le traduit dans sa phrase, comme sur la page.
// Toucher une traduction montre l'original juste dessous (puis ses mots).
scroller.addEventListener("click", async (event) => {
  const figure = event.target.closest(".lis-figure");
  if (figure?._block.translatedUrl) {
    // Un tableau touché montre son autre langue.
    figure._block.flipped = !figure._block.flipped;
    clearFound();
    place(() => fillFigure(figure._block));
  }
  const el = event.target.closest(".lis-text");
  if (el && session && event.target.closest(".lis-original") && window.getSelection()?.isCollapsed) {
    if (touchWord(el, event)) return;
  }
  hideBubble();
  if (!el || mode === "both" || !session || !window.getSelection()?.isCollapsed) return;
  revealOther(el);
});
scroller.addEventListener("keydown", (event) => {
  const el = event.target.closest?.(".lis-text");
  if (el && (event.key === "Enter" || event.key === " ")) {
    event.preventDefault();
    revealOther(el);
  }
});
// Texte d'une ligne d'un seul tenant, même quand le gras le coupe en balises.
export function textIn(el) {
  const nodes = [];
  let text = "";
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    nodes.push({ node: walker.currentNode, from: text.length });
    text += walker.currentNode.data;
  }
  const at = (index) => nodes.findLast(({ from }) => from <= index);
  return {
    text,
    range(start, end) {
      const range = document.createRange();
      const [first, last] = [at(start), at(end - 1)];
      range.setStart(first.node, start - first.from);
      range.setEnd(last.node, end - last.from);
      return range;
    },
  };
}

// Mot sous le doigt : { word, sentence, position } et son ancre, ou rien.
function touchWord(el, event) {
  const own = session;
  const spot = document.caretPositionFromPoint?.(event.clientX, event.clientY);
  const legacy = spot ? null : document.caretRangeFromPoint?.(event.clientX, event.clientY);
  const node = spot?.offsetNode || legacy?.startContainer;
  if (node?.nodeType !== 3 || own.from === own.to) return false;
  const text = node.data;
  const inWord = (char) => char !== undefined && /[\p{L}\p{N}'’-]/u.test(char);
  let start = spot ? spot.offset : legacy.startOffset;
  let end = start;
  while (start > 0 && inWord(text[start - 1])) start -= 1;
  while (end < text.length && inWord(text[end])) end += 1;
  while (start < end && /['’-]/u.test(text[start])) start += 1;
  while (end > start && /['’-]/u.test(text[end - 1])) end -= 1;
  const word = text.slice(start, end);
  if (!/[\p{L}\p{N}]/u.test(word)) return false;
  const range = document.createRange();
  range.setStart(node, start);
  range.setEnd(node, end);
  // Le doigt doit être vraiment sur le mot, pas dans la marge en bout de ligne.
  const near = [...range.getClientRects()].some(
    (r) => event.clientX > r.left - 10 && event.clientX < r.right + 10 && event.clientY > r.top - 8 && event.clientY < r.bottom + 8
  );
  if (!near) return false;

  // Sa place dans le paragraphe (une formule compte pour son texte d'origine).
  let offset = start;
  const line = node.parentElement.closest("p");
  for (let at = node; at !== line; at = at.parentNode) {
    for (let before = at.previousSibling; before; before = before.previousSibling) offset += (before.data ?? before.alt ?? before.textContent).length;
  }
  const { paragraph } = el._block;
  const sentence = splitIntoSentencesWithOffsets(paragraph.text, own.from).find((s) => offset < s.end) || { text: paragraph.text, textStart: 0 };
  const page = el.closest(".lis-page").dataset.page;
  const anchor = {
    get isConnected() {
      return node.isConnected;
    },
    getBoundingClientRect: () => range.getBoundingClientRect(),
    preferAbove: mode === "both" || el.classList.contains("shows-both"),
    closest: (selector) => (selector === ".page-wrapper" ? { dataset: { pageNum: page } } : node.parentElement.closest(selector)),
    focus: () => el.focus({ preventScroll: true }),
  };
  markWord(range);
  triggerTranslation(
    word,
    anchor,
    "word",
    { word, sentence: sentence.text, position: Math.max(0, offset - sentence.textStart), onResult: (result) => markAnswer(el, result) },
    isProtectedWord(word, sentence.text) ? KEPT_WORD : null
  );
  return true;
}

// Mot surligné sans toucher au texte (API CSS Highlight, là où elle existe).
// La traduction du mot s'allume en même temps que lui, quand les deux
// langues sont affichées.
function markAnswer(el, { range, sentenceTranslation }) {
  if (!range || !window.Highlight || !CSS.highlights) return;
  const line = textIn(el.querySelector(".lis-translated"));
  const at = line.text.indexOf(sentenceTranslation.trim());
  if (at === -1) return;
  const lead = sentenceTranslation.length - sentenceTranslation.trimStart().length;
  CSS.highlights.get("lis-word")?.add(line.range(at + range.start - lead, at + range.end - lead));
}

function markWord(range) {
  if (!window.Highlight || !CSS.highlights) return;
  CSS.highlights.set("lis-word", new Highlight(range));
}
new MutationObserver(() => dom.bubble.hidden && window.CSS?.highlights?.delete("lis-word")).observe(dom.bubble, { attributeFilter: ["hidden"] });

async function revealOther(el) {
  const own = session;
  const block = el._block;
  if (!own || !block || own.from === own.to) return;
  el.classList.toggle("shows-both");
  if (block.translation == null && el.classList.contains("shows-both")) {
    try {
      await translateBlock(own, block);
    } catch (err) {
      if (own === session) showStatus(friendlyTranslationError(err), true);
    }
  }
}

// ─── Réglages de lecture ───────────────────────────────────────────────

function applyMode() {
  view.dataset.mode = mode;
  const input = modeGroup.querySelector(`input[value="${mode}"]`);
  if (input) input.checked = true;
}
initSegmented(modeGroup, (value) => {
  if (value === mode) return;
  const anchor = anchorBlock();
  mode = value;
  remember();
  applyMode();
  stopListening();
  if (!session) return;
  clearFound();
  session.pages.forEach((sheet) =>
    sheet.blocks.forEach((block) => {
      if (block.type !== "figure") return;
      block.flipped = false;
      fillFigure(block);
    })
  );
  restore(anchor);
  const top = scroller.scrollTop;
  session.pages.forEach(({ num, section }) => {
    if (section.offsetTop < top + scroller.clientHeight + AHEAD_PX && section.offsetTop + section.offsetHeight > top - AHEAD_PX) prepare(num);
  });
});

function applySize() {
  view.style.setProperty("--lis-size", `${SIZES[sizeIndex]}px`);
  document.getElementById("liseuse-smaller").disabled = sizeIndex === 0;
  document.getElementById("liseuse-larger").disabled = sizeIndex === SIZES.length - 1;
}
function changeSize(step) {
  const anchor = anchorBlock();
  sizeIndex = Math.min(SIZES.length - 1, Math.max(0, sizeIndex + step));
  applySize();
  restore(anchor);
  remember();
}
document.getElementById("liseuse-smaller").addEventListener("click", () => changeSize(-1));
document.getElementById("liseuse-larger").addEventListener("click", () => changeSize(1));

// Le passage en haut de l'écran y reste quand la mise en page change.
export function anchorBlock() {
  const top = scroller.getBoundingClientRect().top;
  const el = [...scroller.querySelectorAll(".lis-text, .lis-figure")].find((node) => node.getBoundingClientRect().bottom > top + 8);
  return el ? { el, offset: el.getBoundingClientRect().top - top } : null;
}
function restore(anchor) {
  if (!anchor?.el.isConnected) return;
  scroller.scrollTop += anchor.el.getBoundingClientRect().top - scroller.getBoundingClientRect().top - anchor.offset;
}

// ─── Marque-page exact ─────────────────────────────────────────────────
// La place dans la liseuse : page, bloc, et hauteur dans ce bloc.
// Relevée quand le défilement se pose (fermée, la fenêtre n'a plus de
// dimensions) et enregistrée en sortant.
function readMark() {
  const anchor = session && anchorBlock();
  if (!anchor || session.mark) return;
  const section = anchor.el.closest(".lis-page");
  session.last = {
    page: Number(section.dataset.page),
    block: [...section.children].indexOf(anchor.el),
    ratio: Math.min(1, Math.max(-1, -anchor.offset / (anchor.el.offsetHeight || 1))),
  };
}
function saveMark() {
  if (session?.last && session.doc === state.pdfDoc) updateMeta({ reading: session.last });
}
document.addEventListener("visibilitychange", () => document.hidden && view.open && saveMark());
let markTimer = null;

function resumeAt(own, sheet) {
  const { mark } = own;
  if (!mark || mark.page !== sheet.num) return;
  own.mark = null;
  const el = sheet.section.children[mark.block];
  if (el) scroller.scrollTop += el.getBoundingClientRect().top - scroller.getBoundingClientRect().top + el.offsetHeight * mark.ratio;
}
// L'utilisateur a déjà bougé : on ne le ramène pas en arrière.
["wheel", "touchmove", "keydown"].forEach((type) =>
  scroller.addEventListener(type, () => session && (session.mark = null), { passive: true })
);

function updatePosition() {
  if (!session) return;
  const middle = scroller.scrollTop + scroller.clientHeight * 0.35;
  let current = 1;
  session.pages.forEach(({ num, section }) => {
    if (section.offsetTop <= middle) current = num;
  });
  session.page = current;
  pageLabel.textContent = `${current} / ${session.doc.numPages}`;
}
let ticking = false;
scroller.addEventListener(
  "scroll",
  () => {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(() => {
      ticking = false;
      updatePosition();
      clearTimeout(markTimer);
      markTimer = setTimeout(readMark, 200);
    });
  },
  { passive: true }
);

export function showStatus(message, isError = false) {
  statusEl.textContent = message;
  statusEl.classList.toggle("is-error", isError);
  statusEl.hidden = false;
}
function hideStatus() {
  if (!statusEl.classList.contains("is-error")) statusEl.hidden = true;
}
statusEl.addEventListener("click", () => {
  statusEl.hidden = true;
  statusEl.classList.remove("is-error");
});

// Terme du glossaire modifié : les traductions affichées sont refaites.
onGlossaryChange(() => {
  session?.pages.forEach((sheet) => {
    sheet.translated = false;
    sheet.blocks.forEach((block) => {
      block.translation = null;
      block.translatedUrl = null;
    });
    if (sheet.state === "ready") prepare(sheet.num);
  });
});

document.getElementById("liseuse-close").addEventListener("click", () => view.close());
openBtns.forEach((btn) =>
  btn.addEventListener("click", () => {
    if (!state.pdfDoc) return toast("Ouvre d'abord un document.");
    return openLiseuse();
  })
);
