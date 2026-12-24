// Un terme du glossaire dans une phrase traduite : le retrouver, puis accorder
// l'article et l'élision.
import { glossaryMatches } from "./glossary.js";
import { mapWords, isSuperseded } from "./translate.js";

// Le moteur indique quels mots traduisent le terme (mapWords) : c'est ce
// passage qu'on remplace, même quand il diffère de la traduction habituelle
// du terme. Un seul terme mal situé (rien, ou des mots d'ailleurs au milieu)
// et on renonce : `null`.
const LEADING_WORDS = {
  fr: /^(?:(?:les?|la|une?|des|du|de la|de|à la|à|aux?|ces?|cette|cet)\s+|(?:de l|à l|l|d)['’]\s*)/iu,
  es: /^(?:el|la|los|las|una?|unos|unas|del|al|de)\s+/iu,
  it: /^(?:(?:il|lo|la|gli|le|i|una?|uno|del|dello|della|dei|delle|di)\s+|(?:l|un|dell|d)['’]\s*)/iu,
  de: /^(?:der|die|das|den|dem|des|eine?[mnrs]?)\s+/iu,
  nl: /^(?:de|het|een|van)\s+/iu,
  en: /^(?:the|an?|of)\s+/iu,
};
const wordCount = (part) => (part.match(/\p{L}{3,}/gu) || []).length;

/** Un vrai mot de la phrase que le moteur n'a relié à rien : prudence. */
export function hasOrphan(map, source, except = null) {
  return [...source.matchAll(/\p{L}{4,}/gu)].some(
    ({ index, 0: word }) => !(except && index < except.b && index + word.length > except.a) && !map.links.some((link) => link.a < index + word.length && link.b > index)
  );
}

/** Place, dans `map.target`, de la traduction de source[a, b[ (sans son article), ou null. */
export function termSpan(map, source, { a, b, passage }, sourceLang, targetLang) {
  const own = map.links.filter((link) => link.a < b && link.b > a);
  if (!own.length) return null;
  let start = Math.min(...own.map((link) => link.c));
  let end = Math.max(...own.map((link) => link.d));
  const isArticle = (link) => LEADING_WORDS[sourceLang]?.test(`${source.slice(link.a, link.b)} `);
  // Mot voisin relié à un simple article (« the » → « l'objet », puis
  // « test-object » → « d'essai ») : il fait partie du terme.
  for (const link of map.links) {
    if (!isArticle(link) || own.includes(link) || !/\p{L}{4,}/u.test(map.target.slice(link.c, link.d))) continue;
    if (link.d <= start && !map.target.slice(link.d, start).trim()) start = link.c;
    else if (link.c >= end && !map.target.slice(end, link.c).trim()) end = link.d;
  }
  // (Un simple « de » relié à un autre article ne compte pas.)
  const small = (link) => LEADING_WORDS[targetLang]?.exec(`${map.target.slice(link.c, link.d)} `)?.[0].length > link.d - link.c;
  if (map.links.some((link) => link.c < end && link.d > start && !own.includes(link) && !small(link) && !isArticle(link))) return null;
  const lead = LEADING_WORDS[targetLang]?.exec(map.target.slice(start, end));
  if (lead && start + lead[0].length < end) start += lead[0].length;
  // Un mot de la phrase sans traduction, et un passage plus long que le
  // terme : il contient sans doute ce mot (« brewer rotates »).
  if (wordCount(map.target.slice(start, end)) > wordCount(source.slice(a, b)) && hasOrphan(map, source, passage ? { a, b } : null)) return null;
  return { start, end };
}

export async function alignTerms(source, translated, count, sourceLang, targetLang, options) {
  const found = glossaryMatches(source, sourceLang, targetLang);
  if (!translated || found.length !== count) return null;
  let map;
  try {
    map = await mapWords(source, sourceLang, targetLang, options);
  } catch (err) {
    if (isSuperseded(err)) throw err;
    return null;
  }
  if (map.target.trim() !== translated.trim()) return null;
  const spots = [];
  for (const term of found) {
    const span = termSpan(map, source, term, sourceLang, targetLang);
    if (!span) return null;
    spots.push({ ...span, value: term.raw });
  }
  spots.sort((x, y) => y.start - x.start);
  if (spots.some((spot, i) => i && spot.end > spots[i - 1].start)) return null;
  let out = map.target;
  for (const { start, end, value } of spots) {
    const sentenceStart = !out.slice(0, start).trim() || /[.!?…]\s*$/u.test(out.slice(0, start));
    const word = sentenceStart ? value[0].toLocaleUpperCase() + value.slice(1) : value;
    out = out.slice(0, start) + word + out.slice(end);
  }
  return out;
}

// Genre indiqué dans le glossaire (« la chambre ») : les articles placés
// juste devant le terme sont accordés — « le chambre » → « la chambre »,
// « du chambre » → « de la chambre », « au » → « à la », « un » → « une »,
// « ce » → « cette », et inversement.
function fixGender(out, value, gender) {
  const v = value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/^./u, (ch) => `[${ch.toLocaleLowerCase()}${ch.toLocaleUpperCase()}]`);
  const vowel = /^[aeiouyhàâäéèêëîïôöûüœ]/iu.test(value);
  const cased = (model, text) => (/^\p{Lu}/u.test(model) ? text[0].toLocaleUpperCase() + text.slice(1) : text);
  const swap = (pattern, replacement) => {
    out = out.replace(new RegExp(`(?<![\\p{L}])(${pattern})\\s+(?=${v})`, "giu"), (m, word) => `${cased(word, replacement)} `);
  };
  if (gender === "f") {
    if (!vowel) {
      swap("le", "la");
      swap("du", "de la");
      swap("au", "à la");
    }
    swap("un", "une");
    swap("ce|cet", "cette");
    if (!vowel) ["m", "t", "s"].forEach((p) => swap(`${p}on`, `${p}a`));
  } else {
    if (!vowel) {
      // (« de la » et « à la » d'abord : sinon « à la » deviendrait « à le ».)
      swap("de la", "du");
      swap("à la", "au");
      swap("la", "le");
      swap("cette", "ce");
    } else swap("cette", "cet");
    swap("une", "un");
    ["m", "t", "s"].forEach((p) => swap(`${p}a`, `${p}on`));
  }
  return out;
}

// Genre probable d'un nom français d'après sa terminaison (premier mot du
// terme) — sert seulement à choisir « le » ou « la » quand il faut défaire
// une élision.
function feminineFr(value) {
  const word = value.trim().split(/[\s'’-]/u)[0].toLocaleLowerCase();
  if (/(age|isme|ème|ège|scope|phone|gramme|mètre|ôme|aire|oire)$/u.test(word)) return false;
  return /(tion|sion|xion|té|ure|ance|ence|ette|esse|ie|ée|ude|ade|aison|euse|ice|ille|elle|enne|ise|ine|ique|e)$/u.test(word);
}

// Élision française autour d'un terme du glossaire qui commence par une
// voyelle : « le épaisseur » → « l'épaisseur », « du objet » → « de l'objet ».
export function fixElision(out, items, targetLang) {
  if (targetLang !== "fr") return out;
  for (const { value, gender } of items) {
    if (gender) out = fixGender(out, value, gender);
    if (!/^[aeiouyhàâäéèêëîïôöûüœ]/iu.test(value)) {
      // Cas inverse : le mot du moteur commençait par une voyelle
      // (« l'ornement »), celui du glossaire par une consonne (« parure ») :
      // « l'parure » → « la parure ». Le genre est déduit de la terminaison.
      const c = value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/^./u, (ch) => `[${ch.toLocaleLowerCase()}${ch.toLocaleUpperCase()}]`);
      const article = (gender ? gender === "f" : feminineFr(value)) ? "a" : "e";
      out = out
        .replace(new RegExp(`(?<![\\p{L}])([Ll])['’](?=${c})`, "gu"), `$1${article} `)
        .replace(new RegExp(`(?<![\\p{L}])([DdJjMmNnSsTt])['’](?=${c})`, "gu"), "$1e ")
        .replace(new RegExp(`(?<![\\p{L}])([Qq])u['’](?=${c})`, "gu"), "$1ue ")
        // « de l'agitateur » → « de le brasseur » → « du brasseur ».
        .replace(new RegExp(`(?<![\\p{L}])([Dd])e\\s+le\\s+(?=${c})`, "gu"), "$1u ")
        .replace(new RegExp(`(?<![\\p{L}])([Àà])\\s+le\\s+(?=${c})`, "gu"), (_, a) => (a === "À" ? "Au " : "au "));
      continue;
    }
    const v = value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/^./u, (c) => `[${c.toLocaleLowerCase()}${c.toLocaleUpperCase()}]`);
    out = out
      .replace(new RegExp(`(?<![\\p{L}])([Ll])[ea]\\s+(?=${v})`, "gu"), "$1'")
      .replace(new RegExp(`(?<![\\p{L}])([Dd])u\\s+(?=${v})`, "gu"), "$1e l'")
      .replace(new RegExp(`(?<![\\p{L}])([Aa])u\\s+(?=${v})`, "gu"), (_, a) => (a === "A" ? "À l'" : "à l'"))
      .replace(new RegExp(`(?<![\\p{L}])([DdJjMmNnSsTt])e\\s+(?=${v})`, "gu"), "$1'")
      .replace(new RegExp(`(?<![\\p{L}])([Qq])ue\\s+(?=${v})`, "gu"), "$1u'")
      .replace(new RegExp(`(?<![\\p{L}])([MmTtSs])a\\s+(?=${v})`, "gu"), "$1on "); // « sa aptitude » → « son aptitude »
  }
  return out;
}
