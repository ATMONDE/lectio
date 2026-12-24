// Chercher dans sa langue : « cuivre » trouve « copper » dans un document
// anglais. Le vocabulaire du document est traduit mot à mot sur l'appareil
// (gardé en mémoire : instantané la fois suivante), puis on cherche dans la
// page les mots dont la traduction est celle qu'on a tapée. Rien de plus à
// télécharger que le traducteur habituel.
import { dom } from "./dom.js";
import { LANGUAGES, loadEngine, isEngineReady, engineSize, translateText, friendlyTranslationError } from "./translate.js";
import { isPairKnown, rememberPair } from "./lang.js";
import { allGlossary, glossaryReady } from "./glossary.js";
import { stopSets } from "./word-in-context.js";
import { icon } from "./utils.js";
import { fold, pageText, matchesIn, hitButton, MAX_RESULTS } from "./search-panel.js";

const MAX_WORDS = 4000; // les plus fréquents
const CHUNK = 48;
const NEAR = 60; // « facteur de qualité » : ses mots à moins de 60 lettres
const ARTICLE = { en: "the", fr: "le", es: "el", de: "der", it: "il", nl: "de" };
const vocabularies = new WeakMap(); // pdfDoc -> Map(langue -> mots par fréquence)

const wordsOf = (text) => text.match(/\p{L}+(?:['’-]\p{L}+)*/gu) || [];
const plain = (text) => fold(text).folded;

// Même mot à l'accord près (« cuivre » / « cuivres », « paroi » / « parois »).
function sameWord(a, b) {
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (short.length < 4 || long.length - short.length > (short.length < 7 ? 1 : 2)) return false;
  let common = 0;
  while (common < short.length && short[common] === long[common]) common += 1;
  return common >= short.length - (short.length < 7 ? 0 : 1);
}

/** Mots pleins de la requête, sans accent ni majuscule. */
function queryWords(query, lang) {
  const stops = stopSets[lang] || new Set();
  return [
    ...new Set(
      wordsOf(query.toLocaleLowerCase())
        .map((word) => word.replace(/^(?:[ldjmnstc]|qu)['’]/u, ""))
        .filter((word) => word.length >= 3 && !stops.has(word))
        .map(plain)
    ),
  ];
}

async function vocabulary(doc, lang, alive) {
  if (!vocabularies.has(doc)) vocabularies.set(doc, new Map());
  const known = vocabularies.get(doc);
  if (known.has(lang)) return known.get(lang);
  const counts = new Map();
  const stops = stopSets[lang] || new Set();
  let empty = false;
  for (let num = 1; num <= doc.numPages; num += 1) {
    const { text } = await pageText(doc, num);
    if (!alive()) return [];
    if (!text) empty = true;
    for (const raw of wordsOf(text)) {
      const word = raw.toLocaleLowerCase();
      if (word.length >= 3 && !stops.has(word)) counts.set(word, (counts.get(word) || 0) + 1);
    }
  }
  const words = [...counts].sort((x, y) => y[1] - x[1]).slice(0, MAX_WORDS).map(([word]) => word);
  // Page scannée pas encore lue : le vocabulaire sera refait.
  if (!empty) known.set(lang, words);
  return words;
}

/** Passages d'une page où tous les mots cherchés sont proches : [début, fin]. */
function passages(text, sources) {
  const found = [];
  for (const match of text.matchAll(/\p{L}+(?:['’-]\p{L}+)*/gu)) {
    const word = match[0].toLocaleLowerCase();
    const which = sources.flatMap((set, i) => (set.has(word) ? [i] : []));
    if (which.length) found.push({ which, start: match.index, end: match.index + match[0].length });
  }
  if (sources.length === 1) return found.map(({ start, end }) => [start, end]);
  const spans = [];
  let from = 0;
  for (let last = 0; last < found.length; last += 1) {
    while (found[last].end - found[from].start > NEAR) from += 1;
    // Le plus court passage finissant ici et contenant tous les mots.
    let first = last;
    const missing = new Set(sources.keys());
    for (; first >= from; first -= 1) {
      found[first].which.forEach((i) => missing.delete(i));
      if (!missing.size) break;
    }
    if (missing.size) continue;
    spans.push([found[first].start, found[last].end]);
    from = last + 1;
  }
  return spans;
}

// Résultats dans tout le document : { hits, words }.
async function collect(doc, sources, phrases, alive) {
  const hits = [];
  const words = new Set();
  for (let num = 1; num <= doc.numPages && hits.length < MAX_RESULTS; num += 1) {
    const page = await pageText(doc, num);
    const { text } = page;
    if (!alive()) return { hits: [], words: [] };
    const spans = phrases.flatMap((phrase) => matchesIn(page, phrase));
    for (const span of passages(text, sources)) if (!spans.some(([a, b]) => span[0] < b && span[1] > a)) spans.push(span);
    spans.sort((x, y) => x[0] - y[0]);
    for (const [start, end] of spans) {
      if (hits.length >= MAX_RESULTS) break;
      hits.push({ num, text, start, end });
      words.add(text.slice(start, end).toLocaleLowerCase());
    }
  }
  return { hits, words: [...words] };
}

/**
 * Dans l'autre sens : la requête est traduite vers la langue du document
 * (« enceinte » → « enclosure », que le traducteur rend, lui, par
 * « enclos »). Avec un article, un mot ambigu est lu comme un nom.
 */
async function findByQuery(doc, query, { alive, onProgress, onResults }) {
  const from = dom.sourceLangSelect.value;
  const to = dom.targetLangSelect.value;
  const vocabularyWords = (await vocabulary(doc, from, alive)).map((word) => [word, plain(word)]);
  if (!alive()) return;
  await loadEngine(to, from, (p) => alive() && onProgress?.(p));
  rememberPair(to, from);
  const translate = (text) => translateText(text, to, from);
  const inDocument = (targets) => new Set(vocabularyWords.filter(([, word]) => targets.some((target) => sameWord(target, word))).map(([word]) => word));
  const attempt = async (sources) => {
    if (!alive() || !sources.length || sources.some((set) => !set.size)) return false;
    const { hits, words } = await collect(doc, sources, [], alive);
    if (hits.length) onResults(hits, words);
    return hits.length > 0;
  };
  // Le groupe entier d'abord (« brasseur de modes » → « mode stirrer »).
  if (await attempt(queryWords(await translate(query), from).map((word) => inDocument([word])))) return;
  const stops = stopSets[to] || new Set();
  const words = wordsOf(query.toLocaleLowerCase())
    .map((word) => word.replace(/^(?:[ldjmnstc]|qu)['’]/u, ""))
    .filter((word) => word.length >= 3 && !stops.has(word));
  const sources = await Promise.all(
    words.map(async (word) => {
      const readings = await Promise.all([translate(word), ARTICLE[to] ? translate(`${ARTICLE[to]} ${word}`) : ""]);
      return inDocument(readings.flatMap((reading) => queryWords(reading, from)));
    })
  );
  await attempt(sources);
}

/**
 * Cherche `query` (dans la langue de lecture) à travers les traductions.
 * `onResults(hits, words)` est appelé dès les premiers mots trouvés, puis de
 * nouveau si la liste s'allonge.
 */
async function findByMeaning(doc, query, { alive, onProgress, onResults }) {
  const from = dom.sourceLangSelect.value;
  const to = dom.targetLangSelect.value;
  const wanted = queryWords(query, to);
  const sources = wanted.map(() => new Set());
  const size = () => sources.reduce((sum, set) => sum + set.size, phrases.length);
  const phrases = [];
  let shown = 0;

  const show = async () => {
    if (size() === shown || (!phrases.length && sources.some((set) => !set.size))) return;
    shown = size();
    const { hits, words } = await collect(doc, sources, phrases, alive);
    if (hits.length) onResults(hits, words);
  };
  const learn = (source, translated) => {
    const targets = wordsOf(translated.toLocaleLowerCase()).map((word) => plain(word.replace(/^(?:[ldjmnstc]|qu)['’]/u, "")));
    wanted.forEach((word, i) => {
      if (targets.some((target) => sameWord(word, target))) wordsOf(source.toLocaleLowerCase()).forEach((w) => sources[i].add(w));
    });
  };

  const words = await vocabulary(doc, from, alive);
  if (!alive() || !words.length) return;
  await glossaryReady;
  for (const entry of allGlossary().filter((e) => e.from === from && e.to === to)) {
    if (wordsOf(entry.src).length < 2) learn(entry.src, entry.tgt);
    // Terme de plusieurs mots : cherché d'un bloc.
    else if (wanted.every((word) => queryWords(entry.tgt, to).some((target) => sameWord(word, target)))) phrases.push(plain(entry.src));
  }
  await show();

  const onEngineNeeded = () => loadEngine(from, to, (p) => alive() && onProgress?.(p));
  for (let i = 0; i < words.length; i += CHUNK) {
    const chunk = words.slice(i, i + CHUNK);
    const translated = await Promise.all(chunk.map((word) => translateText(word, from, to, { onEngineNeeded })));
    if (!alive()) return;
    chunk.forEach((word, k) => learn(word, translated[k] || ""));
    onProgress?.((100 * (i + chunk.length)) / words.length);
    await show();
    if (!alive()) return;
  }
}

/**
 * Rien trouvé tel quel : on cherche par le sens. `open(hits, at)` ouvre un
 * résultat. Le traducteur n'est jamais téléchargé sans un geste : un bouton
 * le propose.
 */
export async function searchByMeaning(doc, query, { alive, status, results, open }) {
  const from = dom.sourceLangSelect.value;
  const to = dom.targetLangSelect.value;
  const nothing = `Aucun résultat pour « ${query} »`;
  status.textContent = nothing;
  if (from === to || !queryWords(query, to).length) return;

  let found = false;
  const attempt = async (find) => {
    status.textContent = `${query} → …`;
    try {
      await find(doc, query, {
        alive,
        onProgress: (p) => !found && (status.textContent = `${query} → … ${Math.round(p)} %`),
        onResults: (hits, words) => {
          found = true;
          results.textContent = "";
          hits.forEach((hit, at) => results.appendChild(hitButton(hit.num, hit.text, hit.start, hit.end, () => open(hits, at))));
          const list = words.slice(0, 3).join(", ") + (words.length > 3 ? "…" : "");
          status.textContent = `${query} → ${list} · ${hits.length}${hits.length >= MAX_RESULTS ? "+" : ""} résultat${hits.length > 1 ? "s" : ""}`;
        },
      });
      if (alive() && !found) status.textContent = nothing;
      return alive() && !found;
    } catch (err) {
      console.error("Recherche par le sens impossible :", err);
      if (alive() && !found) status.textContent = friendlyTranslationError(err);
      return false;
    }
  };
  const offer = (label, action) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "btn btn-outline search-meaning";
    button.innerHTML = `${icon("gloss")}<span>${label}</span>`;
    button.addEventListener("click", () => {
      button.remove();
      action();
    });
    results.replaceChildren(button);
  };
  const onDevice = (a, b) => isEngineReady(a, b) || isPairKnown(a, b);
  const start = async () => {
    if (!(await attempt(findByMeaning))) return;
    if (onDevice(to, from)) {
      await attempt(findByQuery);
      return;
    }
    // Les synonymes demandent le traducteur de l'autre sens.
    const size = Math.round((await engineSize(to, from)) / 1e6);
    if (alive()) offer(`Chercher les synonymes${size ? ` · ${size} Mo` : ""}`, () => attempt(findByQuery));
  };
  if (onDevice(from, to)) return start();
  offer(`Chercher en ${LANGUAGES[to].label.toLowerCase()}`, start);
}
