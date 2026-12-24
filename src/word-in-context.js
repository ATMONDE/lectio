// Traduction d'un mot DANS LE SENS DE SA PHRASE.
//
// Traduit seul, un mot perd son contexte : « bank » devient « banque » même
// au bord d'une rivière, « book » devient « livre » dans « book a table ».
// Le modèle, lui, choisit le bon sens quand il traduit la phrase entière.
// On procède donc ainsi :
//   1. traduire la phrase complète (mise en mémoire : les autres mots de la
//      même phrase n'auront plus à l'attendre) ;
//   2. retrouver, dans cette traduction, le ou les mots qui correspondent au
//      mot visé, d'après l'alignement du moteur (mapWords) : une carte de
//      toute la phrase, qui sert aussi aux mots touchés ensuite ;
//   3. si le moteur n'a pas relié ce mot, on le cherche par sa traduction
//      habituelle, puis en retraduisant la phrase avec un repère (« XXXX »)
//      à sa place : ce qui occupe la place du repère est sa traduction ;
//   4. si le repérage échoue (mot outil sans équivalent, phrase trop
//      remaniée), on donne le sens le plus courant du mot, en le disant.
// Méthode mesurée sur le vrai modèle — voir docs/handoff-technique.md.
import { translateText, mapWords, isSuperseded } from "./translate.js";
import { translateProtected } from "./protect.js";
import { hasOrphan } from "./terms.js";
import { glossaryRevision } from "./glossary.js";

const MARKER = "XXXX";

// Petits mots (articles, prépositions…) retirés des bords du passage repéré :
// « à la banque » → « banque », « pound of » → « pound ».
const STOPWORDS = {
  fr: "le la les l' un une des du de d' au aux à en et ou que qu' se s' ne n' y par pour avec sur dans",
  en: "the a an one to of in on at and or that is are for with by from as",
  es: "el la los las un una unos unas de del al a en y o que se por para con",
  de: "der die das den dem des ein eine einen einem einer zu zur zum im am ins vom beim und oder dass mit von für",
  it: "il lo la i gli le l' un uno una un' di del della dei degli delle a al alla ai in nel nella e o che si per con su da",
  nl: "de het een van in op aan te en of dat met voor door bij uit naar om",
  ru: "и в во на с со к по о об от до из за для не что как а но или же ли бы",
};
export const stopSets = Object.fromEntries(Object.entries(STOPWORDS).map(([lang, list]) => [lang, new Set(list.split(" "))]));

// Découpe en mots, en gardant la position de chacun dans le texte.
// L'apostrophe clôt un mot (« l'art » → « l' » + « art »).
function tokenize(text) {
  const tokens = [];
  for (const match of text.matchAll(/[\p{L}\p{N}]+(?:[-–][\p{L}\p{N}]+)*['’]?/gu)) {
    tokens.push({
      key: match[0].toLowerCase().replace("’", "'"),
      start: match.index,
      end: match.index + match[0].length,
    });
  }
  return tokens;
}

// Plus longue sous-suite commune de deux listes de mots → pour chaque mot,
// l'indice de son correspondant dans l'autre liste (ou -1).
function align(a, b) {
  const n = a.length;
  const m = b.length;
  const table = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      table[i][j] = a[i].key === b[j].key ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  const matchA = new Array(n).fill(-1);
  const matchB = new Array(m).fill(-1);
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i].key === b[j].key) {
      matchA[i] = j;
      matchB[j] = i;
      i += 1;
      j += 1;
    } else if (table[i + 1][j] >= table[i][j + 1]) i += 1;
    else j += 1;
  }
  return { matchA, matchB };
}

// Passages de la traduction complète absents de la traduction « à repère »,
// chacun situé par le nombre de mots communs qui le précèdent.
function unmatchedRuns(tokens, matches) {
  const runs = [];
  let common = 0;
  let current = null;
  tokens.forEach((token, index) => {
    if (matches[index] === -1) {
      if (!current) {
        current = { from: index, to: index, anchor: common };
        runs.push(current);
      }
      current.to = index;
    } else {
      current = null;
      common += 1;
    }
  });
  return runs;
}

function locate(full, marked, targetLang) {
  const a = tokenize(full);
  const b = tokenize(marked);
  if (!a.length || !b.length) return null;
  const { matchA, matchB } = align(a, b);
  const runs = unmatchedRuns(a, matchA);
  if (!runs.length) return null;

  const markerIndex = b.findIndex((token) => token.key === MARKER.toLowerCase());
  let run = null;
  if (markerIndex !== -1) {
    // Place du repère = nombre de mots communs avant lui.
    const anchor = matchB.slice(0, markerIndex).filter((index) => index !== -1).length;
    run = runs.reduce((best, r) => (Math.abs(r.anchor - anchor) < Math.abs(best.anchor - anchor) ? r : best));
    if (Math.abs(run.anchor - anchor) > 2) return null;
  } else if (runs.length === 1) {
    // Le modèle a remplacé le repère par un autre mot : une seule différence
    // entre les deux traductions, c'est donc elle.
    [run] = runs;
  } else {
    return null;
  }

  let { from, to } = run;
  const stops = stopSets[targetLang] || new Set();
  while (from < to && stops.has(a[from].key)) from += 1;
  while (to > from && stops.has(a[to].key)) to -= 1;
  // Un passage trop long n'est plus « la traduction du mot ».
  if (to - from + 1 > 4 || to - from + 1 > Math.max(1, a.length * 0.6)) return null;
  return { start: a[from].start, end: a[to].end };
}

// La traduction seule du mot, retrouvée dans la phrase traduite : même mot
// ou même racine (« étude » / « études », « ornement » / « ornements »).
// Plusieurs occurrences : celle dont la place dans la phrase correspond le
// mieux à celle du mot d'origine.
function findDirect(full, alone, relativePosition, targetLang) {
  const stops = stopSets[targetLang] || new Set();
  const content = tokenize(alone || "").filter((t) => !stops.has(t.key) && t.key.length >= 3);
  if (!content.length || content.length > 2) return null;
  const key = content.reduce((a, b) => (b.key.length > a.key.length ? b : a)).key;
  const tokens = tokenize(full);
  const sameRoot = (k) => {
    if (k === key) return true;
    const shortest = Math.min(k.length, key.length);
    if (shortest < 5) return false;
    let common = 0;
    while (common < shortest && k[common] === key[common]) common += 1;
    return common >= Math.max(4, Math.ceil(shortest * 0.75));
  };
  const hits = tokens.filter((t) => sameRoot(t.key));
  if (!hits.length) return null;
  const best = hits.reduce((a, b) =>
    Math.abs(b.start / full.length - relativePosition) < Math.abs(a.start / full.length - relativePosition) ? b : a
  );
  return { start: best.start, end: best.end };
}

// Le mot d'après la carte de la phrase. Si la phrase affichée diffère de
// celle de la carte (formule protégée, terme du glossaire), les mots trouvés
// y sont cherchés tels quels, au plus près de leur place.
function fromMap(map, source, index, word, full, targetLang) {
  const { target, links } = map;
  const stops = stopSets[targetLang] || new Set();
  const end = index + word.length;
  const tokens = links
    .filter((link) => link.a < end && link.b > index)
    .flatMap((link) => tokenize(target.slice(link.c, link.d)).map((t) => ({ key: t.key, start: t.start + link.c, end: t.end + link.c })))
    .sort((x, y) => x.start - y.start);
  while (tokens.length > 1 && stops.has(tokens[0].key)) tokens.shift();
  while (tokens.length > 1 && stops.has(tokens[tokens.length - 1].key)) tokens.pop();
  if (!tokens.length || (tokens.length === 1 && stops.has(tokens[0].key))) return null;
  const range = { start: tokens[0].start, end: tokens[tokens.length - 1].end };
  // Morceaux éloignés l'un de l'autre, ou passage trop long : pas fiable.
  if (tokenize(target.slice(range.start, range.end)).length > 4) return null;
  // Un mot voisin n'est relié à rien : il est sans doute dans ce passage
  // (« brasseur » → « brewer rotates »).
  if (tokens.length > 1 && hasOrphan(map, source)) return null;
  if (target === full) return range;

  const found = target.slice(range.start, range.end);
  const place = range.start / Math.max(1, target.length);
  const spots = tokenize(full)
    .map((t) => t.start)
    .filter((start) => full.startsWith(found, start) && !/[\p{L}\p{N}]/u.test(full[start + found.length] || ""));
  if (!spots.length) return null;
  const start = spots.reduce((x, y) => (Math.abs(y / full.length - place) < Math.abs(x / full.length - place) ? y : x));
  return { start, end: start + found.length };
}

const cache = new Map();

/**
 * @param {(sentenceTranslation: string) => void} [options.onSentence] appelé dès
 *   que la phrase est traduite, avant que le mot soit repéré.
 * @returns {Promise<{ translation: string, sentenceTranslation: string|null,
 *   range: {start:number,end:number}|null, inContext: boolean }>}
 *   `range` situe la traduction du mot dans la phrase traduite.
 */
export async function translateWordInContext({ word, sentence, position, sourceLang, targetLang, channel, order, onSentence, onEngineNeeded }) {
  const options = { channel, order, onEngineNeeded };
  const sentenceText = (sentence || "").trim();
  const at = sentenceText.indexOf(word, Math.max(0, position ?? 0));
  const index = at !== -1 ? at : sentenceText.indexOf(word);

  // Pas de phrase autour (titre d'un seul mot, mot introuvable) : rien à
  // exploiter, on traduit le mot seul.
  if (index === -1 || tokenize(sentenceText).length < 2) {
    return { translation: await translateText(word, sourceLang, targetLang, options), sentenceTranslation: null, range: null, inContext: false };
  }

  const key = `${glossaryRevision()}:${sourceLang}:${targetLang}:${index}:${word}:${sentenceText}`;
  if (cache.has(key)) {
    onSentence?.(cache.get(key).sentenceTranslation);
    return cache.get(key);
  }

  // Formules et termes du glossaire respectés, comme dans la page traduite.
  const sentenceTranslation = await translateProtected(sentenceText, sourceLang, targetLang, options);
  onSentence?.(sentenceTranslation);

  // Un mot outil (« of », « de »…) n'a pas d'équivalent stable dans la
  // phrase traduite : on donne son sens propre, à côté de la phrase.
  const isFunctionWord = stopSets[sourceLang]?.has(word.toLowerCase());
  let range = null;
  let alone = null;
  let map = null;
  if (!isFunctionWord) {
    map = await mapWords(sentenceText, sourceLang, targetLang, options).catch((err) => {
      if (isSuperseded(err)) throw err; // un autre mot a été touché entre-temps
      return null;
    });
    if (map) range = fromMap(map, sentenceText, index, word, sentenceTranslation, targetLang);
  }
  if (!isFunctionWord && !range) {
    // Sinon : la traduction habituelle du mot figure-t-elle
    // dans la phrase traduite (« ornament » → « ornement ») ? Si oui, c'est
    // elle. Sinon (« bank » → « banque » absent d'une phrase sur la rivière),
    // le sens est différent dans ce contexte : on le cherche par repère.
    alone = await translateText(word, sourceLang, targetLang, options);
    range = findDirect(sentenceTranslation, alone, index / Math.max(1, sentenceText.length), targetLang);
  }
  if (!isFunctionWord && !range) {
    const before = sentenceText.slice(0, index);
    const after = sentenceText.slice(index + word.length);
    range = locate(sentenceTranslation, await translateText(before + MARKER + after, sourceLang, targetLang, options), targetLang);
    if (!range) {
      // Seconde chance : la phrase sans le mot. S'il ne manque qu'un seul
      // passage par rapport à la traduction complète, c'est lui.
      const without = (before + after).replace(/\s+/g, " ").trim();
      range = locate(sentenceTranslation, await translateText(without, sourceLang, targetLang, options), targetLang);
    }
  }

  // Passage qui prend toute la traduction d'autres mots de la phrase : ce
  // n'est pas celle de celui-ci (« know » → « quoi dire »). Une partie
  // seulement, c'est permis : « Old Letters » peut être relié en bloc.
  if (range && map?.target === sentenceTranslation) {
    const others = map.links.filter((link) => link.c < range.end && link.d > range.start);
    const own = others.some((link) => link.a < index + word.length && link.b > index);
    if (!own && others.length && others.every((link) => link.c >= range.start && link.d <= range.end)) range = null;
  }

  let result;
  if (range) {
    result = {
      translation: sentenceTranslation.slice(range.start, range.end),
      sentenceTranslation,
      range,
      inContext: true,
    };
  } else {
    result = {
      translation: alone ?? (await translateText(word, sourceLang, targetLang, options)),
      sentenceTranslation,
      range: null,
      inContext: false,
    };
  }
  if (cache.size > 2000) cache.delete(cache.keys().next().value);
  cache.set(key, result);
  return result;
}
