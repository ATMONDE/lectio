// Ce qui ne doit PAS être traduit.
//
// Un traducteur automatique abîme tout ce qui n'est pas de la langue :
// « E = mc² » devient « E x mc2 », « strict=True » devient « strict - Vraie »,
// « p < 0.05 » devient « p x 0,05 », une référence « [12, 14] » perd son
// crochet (mesuré avec le moteur de Lectio). Ce module :
//
// 1. repère, dans un paragraphe, les passages à garder tels quels
//    (formules, code, adresses web, courriels, DOI, références, noms de
//    fichiers, identifiants, lettres grecques…), d'après le texte et d'après
//    les polices du PDF (polices mathématiques, police à chasse fixe) ;
// 2. les remplace avant traduction par des nombres
//    (six chiffres ; le moteur recopie les nombres sans y toucher, à la bonne place dans la
//    phrase traduite — mesuré), puis les remet à l'identique après ;
// 3. décide si un paragraphe entier doit rester dans sa langue : formule
//    isolée, bloc de code, tableau de chiffres, simple numéro, texte d'une
//    figure mal lu…
//
// Si un repère se perd en route (rare), on retombe sur la traduction
// ordinaire du passage plutôt que de risquer un texte faux.

import { translateLongText, mapWords, isSuperseded } from "./translate.js";
import { glossaryMatches, glossaryReady } from "./glossary.js";

// Opérateurs « forts » : leur présence signe une formule.
const STRONG_OPS = "=<>≤≥≠≈≡≅≃∝∼±∓×÷∈∉∋⊂⊃⊆⊇∪∩∀∃→←↔⇒⇐⇔↦∧∨¬⊥∥";
const WEAK_OPS = "+−*/·^_";
const MATH_SYMBOLS = /[∑∏∫∮√∞∂∇∆∀∃∅ℝℕℤℚℂ]/u;
const SUPER_SUB = /[²³¹⁰-₟]/u;
const GREEK = /[Α-Ωα-ωϑϕϵ]/u;
const STRONG_RE = new RegExp(`[${escapeClass(STRONG_OPS)}]`, "u");
const ANY_OP_RE = new RegExp(`[${escapeClass(STRONG_OPS + WEAK_OPS)}]`, "u");
const FUNCTIONS = new Set(["sin", "cos", "tan", "cot", "log", "ln", "exp", "lim", "max", "min", "sup", "inf", "det", "mod", "arg", "dim", "ker", "deg", "gcd", "Pr", "var", "cov", "argmax", "argmin", "sinh", "cosh", "tanh", "arcsin", "arccos", "arctan"]);

function escapeClass(chars) {
  return chars.replace(/[\\\]^\-]/g, "\\$&");
}

// Passages reconnaissables à leur forme, quelle que soit la langue.
const PATTERNS = [
  /\b(?:https?:\/\/|www\.)[^\s<>"]*[^\s<>".,;:!?)\]'»]/giu, // adresse web
  /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/gu, // courriel
  /\b10\.\d{4,9}\/\S*[^\s.,;)\]]/gu, // DOI
  /\barXiv:\s?\d{4}\.\d{4,5}(?:v\d+)?/giu,
  /\[\s*\d+(?:\s*[a-z])?(?:\s*[,;–—-]\s*\d+(?:\s*[a-z])?)*\s*\]/giu, // référence [12], [3–5], [1, 4]
  /(?<![\p{L}\p{N}_$])[A-Za-z_$][\w$]*_[\w$]+(?![\p{L}\p{N}])/gu, // identifiant_avec_soulignés
  /(?<![\p{L}\p{N}])[a-z]{2,}(?:[A-Z][a-z0-9]+)+(?![\p{L}\p{N}])/gu, // identifiantEnCamelCase
  /\b[\w-]+\.(?:js|mjs|cjs|ts|tsx|jsx|py|ipynb|java|kt|c|cc|cpp|h|hpp|cs|rb|go|rs|php|swift|html?|css|scss|json|xml|ya?ml|toml|ini|sh|bat|ps1|sql|md|tex|bib|txt|csv|tsv|log|pdf|docx?|xlsx?|pptx?|png|jpe?g|gif|svg|webp|zip|tar|gz|exe|dll|so)\b/giu, // nom de fichier
  /(?:^|(?<=\s))(?:~|\.{1,2})?\/(?:[\w.-]+\/)*[\w.-]+/gu, // chemin /usr/bin/env, ./src/app
  /[+−-]?\d+(?:[.,]\d+)?\s?°(?:\s?[CFK](?!\p{L}))?/gu, // température, angle (« 300 °C » donnait « 300 oC »)
  /(?<=\p{L}{3}[.,;:!?)"”»]?)[¹²³⁰⁴-⁹]+(?![\p{L}\p{N}⁺⁻])/gu, // appel de note
  /`[^`\n]{1,80}`/gu, // `code`
  /[★☆✦✧✪✓✔✗✘➢➣➤►▶▸▹◆◇◈■□▪▫●○◦‣⁃\uE002-\uF8FF]+/gu, // symboles et puces dessinées (polices de symboles)
  /(?<![\p{L}\p{N}_$])(?:[A-Za-z_$][\w$]*\.)+[A-Za-z_$][\w$]*\s?\([^()\n]{0,60}\)/gu, // objet.methode(…)
];

// Mots coupés de parenthèses qui ne sont PAS des fonctions : « mot(s) », « élève(s) ».
const PLURAL_MARK = /^(?:s|es|e|x|nes?|les?|ies)$/iu;

function isNumber(token) {
  return /^[+−-]?\p{N}+(?:[.,]\p{N}+)*%?$/u.test(token);
}

// Un « morceau » de formule : variable d'une lettre, nombre, symbole, lettre
// grecque, exposant/indice, fonction usuelle, f(x)…
function isOperand(token) {
  const core = token.replace(/^[([{|‖]+|[)\]}|‖,;:.]+$/gu, "");
  if (!core) return /^[()[\]{}|‖]+$/u.test(token);
  if (isNumber(core)) return true;
  if (FUNCTIONS.has(core)) return true;
  if (GREEK.test(core) || SUPER_SUB.test(core) || MATH_SYMBOLS.test(core) || ANY_OP_RE.test(core)) {
    // …sauf un vrai mot qui contiendrait un trait d'union (« bien-être »).
    return !/^\p{L}{3,}-\p{L}{3,}$/u.test(core);
  }
  if (/^\p{L}$/u.test(core)) return true; // x, y, n
  if (/^\p{L}{1,3}\(.{1,12}\)$/u.test(core)) return true; // f(x), P(A|B)
  if (/^\p{L}{1,3}[\p{N}\u00B2\u00B3\u00B9\u2070-\u209F]+$/u.test(core) || /^\p{N}+\p{L}$/u.test(core)) return true; // x1, mc², 2x
  return false;
}

// Repère les formules en ligne : autour de chaque opérateur fort, on étend
// vers la gauche et la droite sur les morceaux de formule voisins.
function mathRanges(text) {
  const tokens = [];
  const re = /\S+/gu;
  let m;
  while ((m = re.exec(text))) tokens.push({ text: m[0], start: m.index, end: m.index + m[0].length });

  const ranges = [];
  tokens.forEach((token, i) => {
    if (!STRONG_RE.test(token.text) && !MATH_SYMBOLS.test(token.text)) return;
    // Ponctuation française « : » « ; » « ! » « ? » : pas des opérateurs.
    let from = i;
    let to = i;
    const strongAlone = /^[^\p{L}\p{N}]+$/u.test(token.text);
    // Gauche puis droite : alternance morceau / opérateur. Après un
    // opérateur seul (« = »), il faut un morceau ; après un morceau, un
    // opérateur, sinon la formule s'arrête (« donnée par E = mc² où… »).
    const isOp = (t) => /^[^\p{L}\p{N}()[\]]+$/u.test(t) && ANY_OP_RE.test(t);
    let need = strongAlone ? "operand" : "op";
    for (let j = i - 1; j >= 0; j -= 1) {
      const t = tokens[j].text;
      if (need === "operand" ? isOperand(t) && !isOp(t) : isOp(t)) {
        from = j;
        need = need === "operand" ? "op" : "operand";
      } else break;
    }
    if (need === "operand" && from < i) from += 1; // opérateur pendant à gauche
    need = strongAlone ? "operand" : "op";
    for (let j = i + 1; j < tokens.length; j += 1) {
      const t = tokens[j].text;
      if (need === "operand" ? isOperand(t) && !isOp(t) : isOp(t)) {
        to = j;
        need = need === "operand" ? "op" : "operand";
      } else break;
    }
    if (need === "operand" && to > i) to -= 1;
    // Un opérateur seul, sans rien autour (« – » de dialogue, « > » de
    // citation) n'est pas une formule.
    if (from === to && strongAlone) return;
    let start = tokens[from].start;
    let end = tokens[to].end;
    // Ponctuation de la phrase collée à la fin : elle reste au texte.
    while (end > start && /[.,;:!?)]/u.test(text[end - 1]) && !/\(/u.test(text.slice(start, end - 1))) end -= 1;
    ranges.push([start, end]);
  });
  return ranges;
}

function patternRanges(text) {
  const ranges = [];
  for (const pattern of PATTERNS) {
    pattern.lastIndex = 0;
    let m;
    while ((m = pattern.exec(text))) {
      if (!m[0]) {
        pattern.lastIndex += 1;
        continue;
      }
      ranges.push([m.index, m.index + m[0].length]);
    }
  }
  // Appels de fonction : nom(…) collé, avec des arguments d'allure technique.
  const call = /(?<![\p{L}\p{N}_$])([A-Za-z_$][\w$]*)\(([^()\n]{0,60})\)/gu;
  let m;
  while ((m = call.exec(text))) {
    const [, name, args] = m;
    if (PLURAL_MARK.test(args.trim()) && name.length > 2) continue; // mot(s)
    const technical =
      name.length <= 3 || /[_$]/.test(name) || /[=,'"]/.test(args) || args.trim() === "" || isOperand(args.trim());
    if (technical) ranges.push([m.index, m.index + m[0].length]);
  }
  // Lettres grecques isolées (α, β₂…).
  const greek = /(?<![\p{L}])[Α-Ωα-ωϑϕϵ][\p{N}₀-₟'′]*(?![\p{L}])/gu;
  while ((m = greek.exec(text))) ranges.push([m.index, m.index + m[0].length]);
  return ranges;
}

// Fusionne les passages qui se chevauchent ou ne sont séparés que par un
// espace ou un opérateur (une formule coupée en plusieurs polices).
function merge(text, ranges) {
  const sorted = ranges
    .map(([a, b]) => {
      while (a < b && /\s/u.test(text[a])) a += 1;
      while (b > a && /\s/u.test(text[b - 1])) b -= 1;
      return [a, b];
    })
    .filter(([a, b]) => b > a)
    .sort((x, y) => x[0] - y[0] || y[1] - x[1]);
  const out = [];
  for (const range of sorted) {
    const last = out[out.length - 1];
    if (last && range[0] <= last[1] + 3 && /^[\s=+\-−×·*/^_()[\],]*$/u.test(text.slice(last[1], range[0]))) {
      last[1] = Math.max(last[1], range[1]);
    } else out.push([...range]);
  }
  // Parenthèses et crochets équilibrés : « Einc(Ω » + « ) » écrit dans une
  // autre police forment un seul passage, sinon la « ) » s'égare dans la
  // phrase traduite.
  const count = (str, ch) => str.split(ch).length - 1;
  out.forEach((range) => {
    for (const [open, close] of [["(", ")"], ["[", "]"], ["{", "}"]]) {
      let slice = text.slice(range[0], range[1]);
      while (count(slice, open) > count(slice, close) && /^\s?[)\]}]/u.test(text.slice(range[1]))) {
        range[1] = text.indexOf(close, range[1]) + 1;
        if (range[1] <= 0) break;
        slice = text.slice(range[0], range[1]);
      }
      while (count(slice, close) > count(slice, open) && range[0] > 0 && /[([{]\s?$/u.test(text.slice(0, range[0]))) {
        range[0] = text.lastIndexOf(open, range[0] - 1);
        if (range[0] < 0) {
          range[0] = 0;
          break;
        }
        slice = text.slice(range[0], range[1]);
      }
    }
  });
  return out;
}

/**
 * Passages à garder tels quels dans `text`, triés et fusionnés.
 * `extra` : passages connus d'après les polices du PDF.
 */
export function protectedRanges(text, extra = []) {
  if (!text) return [];
  return merge(text, [...patternRanges(text), ...mathRanges(text), ...extra]);
}

/** Le texte sans ses passages protégés : ce qui relève vraiment de la langue. */
function proseOf(text, ranges) {
  let out = "";
  let cursor = 0;
  for (const [a, b] of ranges) {
    out += `${text.slice(cursor, a)} `;
    cursor = b;
  }
  return out + text.slice(cursor);
}

function realWords(prose) {
  return (prose.match(/\p{L}{2,}/gu) || []).filter((w) => !FUNCTIONS.has(w));
}

// Bloc de code : accolades, points-virgules en fin de ligne, mots-clés…
function looksLikeCode(text, mono) {
  const signals = [
    /[{}]/u,
    /;\s*$|;\s+\S/u,
    /\b(?:function|return|const|let|var|def|class|import|from|public|private|static|void|int|float|double|bool|true|false|null|None|True|False|elif|endif|printf|println|console\.log|lambda|async|await|struct|#include|#define)\b/u,
    /(?:==|!=|=>|->|::|\+\+|&&|\|\||<\/?\w+[^>]*>)/u,
    /\w+\([^)]*\)\s*[;{:]/u,
    /^\s*(?:\/\/|#|--|\/\*)/u,
  ].filter((re) => re.test(text)).length;
  const symbols = (text.match(/[{}()[\];=<>|&]/gu) || []).length;
  const letters = (text.match(/\p{L}/gu) || []).length || 1;
  if (mono) return signals >= 1 || symbols / letters > 0.06;
  return signals >= 3 || (signals >= 2 && symbols / letters > 0.12);
}

// Mois des langues de Lectio : « 12 May 1980 » se traduit.
const MONTHS = new Set(
  ["en", "fr", "es", "de", "it", "nl", "ru"].flatMap((lang) => {
    const name = new Intl.DateTimeFormat(lang, { day: "numeric", month: "long", timeZone: "UTC" });
    return Array.from({ length: 12 }, (_, m) => name.formatToParts(new Date(Date.UTC(2024, m, 5))).find((part) => part.type === "month")?.value.toLocaleLowerCase());
  })
);

// Entrée de bibliographie : auteurs, titre et revue restent dans leur langue,
// comme dans un article traduit (le moteur mélangeait « [1] J. Smith »).
function isReference(text) {
  if (text.length > 600 || !/(?<!\d)(?:1[89]|20)\d{2}(?!\d)/u.test(text)) return false;
  const numbered = /^\[\d{1,3}\]\s*\S/u.test(text);
  const authors = /^(?:\[\d{1,3}\]\s*|\d{1,3}\.\s+)?(?:\p{Lu}\.[\s-]?){1,3}\p{Lu}[\p{L}'’-]+(?:,|\s+(?:and|et|und|y|e|en|&)\s)|^(?:\[\d{1,3}\]\s*|\d{1,3}\.\s+)?\p{Lu}[\p{L}'’-]+,?\s(?:\p{Lu}\.[\s-]?){1,3}/u.test(text);
  const source = /\b(?:vol|pp|no|eds?|doi|proc|trans)\b\.?|arXiv|Press|Journal|Proceedings|Conference|Springer|Elsevier|Wiley|IEEE|University|[“"«]|\(\d{4}[a-z]?\)/iu.test(text);
  return (numbered || authors) && source;
}

/**
 * Faut-il traduire ce paragraphe ? Retourne `null` (oui) ou la raison de le
 * laisser tel quel : "formule", "code", "chiffres", "symboles", "image",
 * "référence".
 * Résultat mémorisé sur le paragraphe.
 */
export function keepReason(paragraph) {
  if (paragraph._keep !== undefined) return paragraph._keep;
  const text = paragraph.text || "";
  const ranges = protectedRanges(text, paragraph.special);
  const prose = proseOf(text, ranges);
  const words = realWords(prose);
  const longWords = words.filter((w) => w.length >= 3);
  const letters = (text.match(/\p{L}/gu) || []).length;
  const digits = (text.match(/\p{N}/gu) || []).length;
  const mathMarks = (text.match(new RegExp(`[${escapeClass(STRONG_OPS)}∑∏∫∮√∞∂∇]|${GREEK.source}|${SUPER_SUB.source}`, "gu")) || []).length;

  let reason = null;
  if (!words.length) reason = /\p{L}/u.test(text) && mathMarks ? "formule" : "symboles";
  // Surtout des polices de formules, et au plus un vrai mot hors formules.
  else if ((paragraph.mathShare || 0) > 0.5 && longWords.length <= 1) reason = "formule";
  else if (mathMarks >= 1 && longWords.length <= 1 && !/[.!?…]$/u.test(text.trim())) reason = "formule";
  else if (looksLikeCode(text, paragraph.kind === "mono" || (paragraph.monoShare || 0) > 0.6)) reason = "code";
  else if (isReference(text)) reason = "référence";
  else if (digits > letters && longWords.length <= 3 && !longWords.some((w) => MONTHS.has(w.toLocaleLowerCase()))) reason = "chiffres";
  else if (paragraph.fromImage) {
    // Texte lu dans une figure : on ne le remplace que s'il s'agit de vraies
    // phrases bien lues — pas des étiquettes d'axe ou des lettres éparses.
    // Une formule mise en image (fraction « énergie stockée / puissance
    // dissipée », variables isolées) reste une image.
    const confident = (paragraph.confidence ?? 100) >= 70;
    const letters1 = (text.match(/(?<![\p{L}])\p{L}(?![\p{L}])/gu) || []).length;
    // De vraies phrases : au moins cinq mots, presque rien d'autre que des mots.
    const tokens = text.split(/\s+/u).filter(Boolean);
    const wordy = tokens.filter((t) => /^[\p{L}'’-]{2,}[.,;:!?]?$/u.test(t)).length / (tokens.length || 1);
    if (!confident || longWords.length < 5 || wordy < 0.85 || mathMarks > 0 || letters1 >= 1) reason = "image";
  }
  paragraph._keep = reason;
  return reason;
}

// Repère de remplacement : un nombre de six chiffres absent du texte (avec
// quatre chiffres, « in 7338 » passait pour une année et le moteur inventait
// un mot autour — mesuré).
// `ranges` : passages protégés (gardés à l'identique, numérotés dans
// l'ordre) et termes du glossaire ({ a, b, value } : remplacés par leur
// traduction fixée).
// Référence qui tient lieu de nom dans la phrase (« As shown in [12] ») :
// devant un simple nombre, le moteur invente un article (« Comme le montre
// la [12] »). Devant un nom d'auteur, la phrase est juste : on lui en prête
// un, retiré ensuite. Mesuré : bon vers fr, de, en ; en espagnol, il ajoute
// le « a » des personnes (« Vea a [9] ») — le nombre seul y reste meilleur.
const NAME = "Martin";
const NAMED_TARGETS = new Set(["fr", "de", "en", "it", "nl"]);
const CITED_AFTER = {
  en: "in|by|from|of|with|to|see|following|unlike|than|via|against|cf\\.",
  fr: "dans|par|de|selon|voir|avec|suivant|montre|montrent|à|cf\\.",
  de: "in|von|siehe|nach|mit|aus|laut|vgl\\.",
  es: "en|por|de|según|véase|ver|con|cf\\.",
  it: "in|da|di|secondo|vedi|con|cfr\\.",
  nl: "in|van|door|zie|volgens|met|cf\\.",
};
const citedAfter = Object.fromEntries(Object.entries(CITED_AFTER).map(([lang, words]) => [lang, new RegExp(`(?<!\\p{L})(?:${words})\\s+$`, "iu")]));
const isCitation = (original) => /^\[\s*\d[^\]]*\]$/u.test(original);

function makeSlots(text, ranges, terms = [], sourceLang = "", targetLang = "") {
  const items = [
    ...ranges.map(([a, b, number], index) => ({ a, b, index: number ?? index })),
    ...terms.filter((t) => ranges.every(([a, b]) => t.b <= a || t.a >= b)),
  ].sort((x, y) => x.a - y.a);
  const slots = [];
  let n = 190273; // le nombre le plus neutre des neuf essayés (« 730117 » attirait un article)
  let masked = "";
  let cursor = 0;
  for (const { a, b, index, value } of items) {
    while (text.includes(String(n)) || masked.includes(String(n))) n += 3137;
    const original = text.slice(a, b);
    const before = text.slice(cursor, a);
    const previous = slots[slots.length - 1];
    const citation = value === undefined && isCitation(original);
    const object =
      citation &&
      (citedAfter[sourceLang]?.test(text.slice(0, a)) || Boolean(previous?.named && /^(?:,|,?\s+(?:and|et|und|y|e|en))\s+$/u.test(before)));
    const named = object && NAMED_TARGETS.has(targetLang);
    // Ailleurs (« Several authors [4–7] have… »), une simple parenthèse.
    const aside = citation && !object && /(?:^|[^([])\s*$/u.test(before) && /\S/u.test(before);
    // Appel de note : une parenthèse avant la ponctuation (« ways (n). Most »),
    // pour que la phrase finisse au bon endroit ; l'exposant est remis ensuite.
    const note = value === undefined && /^[¹²³⁰⁴-⁹]+$/u.test(original) && /\p{L}{3}[.,;:!?)"”»]?$/u.test(text.slice(0, a));
    // Écrits dans la police de la traduction plutôt que recopiés en image.
    const typed = note || /^[+−-]?[\d.,]+\s?°(?:\s?[CFK])?$/u.test(original);
    slots.push({ mark: String(n), original, index, value, named, aside, note, typed });
    if (note) {
      const stop = /[.,;:!?]$/u.exec(before)?.[0] || "";
      masked += `${before.slice(0, before.length - stop.length)} (${n})${stop}`;
    } else masked += before + (named ? `${NAME} ${n}` : aside ? `(${n})` : n);
    cursor = b;
    n += 3137;
  }
  return { masked: masked + text.slice(cursor), slots };
}

// Marque d'un passage protégé dans une traduction destinée à la page :
// « \uE000 numéro \uE001 » (caractères à usage privé, jamais dans un texte).
// La page y recopie la formule d'origine en image, au pixel près ;
// `plainText` les remplace par le texte d'origine.
export const MARK_RE = /\uE000(\d+)\uE001/gu;

/** Passages protégés d'un paragraphe (mémorisés). */
export function paragraphRanges(paragraph) {
  if (paragraph._ranges?.text !== paragraph.text) {
    paragraph._ranges = { text: paragraph.text, list: protectedRanges(paragraph.text || "", paragraph.special) };
  }
  return paragraph._ranges.list;
}

export function plainText(text, paragraph) {
  if (!text || !text.includes("\uE000")) return text;
  const ranges = paragraphRanges(paragraph);
  return text.replace(MARK_RE, (_, i) => {
    const range = ranges[Number(i)];
    return range ? paragraph.text.slice(range[0], range[1]) : "";
  });
}

function restore(translated, slots, markers = false) {
  let out = translated;
  const names = (text) => text.split(NAME).length - 1;
  const expected = names(translated) - slots.filter((slot) => slot.named).length;
  for (const slot of slots) {
    const { mark, original } = slot;
    // Le moteur peut écrire « 7 301 » ou « 7.301 » : on tolère un séparateur.
    const re = new RegExp(`${slot.note ? "\\s*\\(?" : slot.aside ? "\\(?" : ""}(?<!\\p{N})${slot.named ? `(?:${NAME}\\s+)?` : ""}${mark.split("").join("[\\s\\u00A0\\u202F.,]?")}(?!\\p{N})${slot.aside || slot.note ? "\\)?" : ""}`, "u");
    const found = re.exec(out);
    if (!found) return null;
    const value = slot.value ?? (markers && !slot.typed ? `\uE000${slot.index}\uE001` : original);
    out = out.slice(0, found.index) + value + out.slice(found.index + found[0].length);
  }
  // Un nom prêté s'est détaché de son nombre : traduction refusée.
  if (names(out) > Math.max(0, expected)) return null;
  return out;
}

/**
 * Traduit `text` en gardant à l'identique formules, code, adresses… Les
 * passages protégés viennent du texte lui-même et de `ranges` (polices).
 */
// Puces et symboles de tête (★, •, ➢, –…) : le moteur les remplace par
// « - » ; on les met de côté et on les remet tels quels.
// (\uE002-\uF8FF : caractères « privés » des polices de symboles — l'étoile
// de Wingdings est \uF0AB, que le moteur transformait en « « ».)
const LEAD_RE = /^[\s★☆✦✧✪✓✔✗✘➢➣➤►▶▸▹◆◇◈■□▪▫●○◦•‣⁃∙·\-–—*>\uE002-\uF8FF]+(?=\p{L}|\p{N})/u;
// Apostrophe typographique : « let’s define » donnait « Détermyons ».
const CURLY_RE = /[’ʼ]/gu;

export async function translateProtected(text, sourceLang, targetLang, options = {}) {
  let lead = (LEAD_RE.exec(text) || [""])[0];
  // Passages protégés connus (page) : chacun garde son numéro d'origine.
  const numbered = options.known?.map(([a, b], index) => [a, b, index]);
  let prefix = lead;
  if (numbered && lead) {
    // Un symbole de la puce est lui-même un passage protégé (étoile d'une
    // police de symboles) : il est rendu par sa marque — la page y recopie
    // le dessin d'origine. À cheval sur la puce et le texte : on ne touche à rien.
    const inside = numbered.filter(([a]) => a < lead.length);
    if (inside.some(([, b]) => b > lead.length)) {
      lead = "";
      prefix = "";
    } else if (inside.length && options.markers) {
      prefix = "";
      let cursor = 0;
      inside.forEach(([a, b, index]) => {
        prefix += `${lead.slice(cursor, a)}\uE000${index}\uE001`;
        cursor = b;
      });
      prefix += lead.slice(cursor);
      if (!/\s$/u.test(prefix)) prefix += " ";
    }
  }
  if (!lead && !CURLY_RE.test(text)) return translateCore(text, sourceLang, targetLang, { ...options, known: numbered });
  CURLY_RE.lastIndex = 0;
  const shift = lead.length;
  const body = text.slice(shift).replace(CURLY_RE, "'");
  const known = numbered?.filter(([a]) => a >= shift).map(([a, b, index]) => [a - shift, b - shift, index]);
  const out = await translateCore(body, sourceLang, targetLang, { ...options, known: numbered ? known : null });
  return prefix + out;
}

// Fragment court en minuscule (« remember », « consider », étiquette de
// diapositive) : traduit avec une majuscule — sans phrase autour, le moteur
// coupait le mot (« Rappelez- ») ou ajoutait « d' » — puis la casse est
// rendue à l'identique.
// Mot isolé (case de tableau, étiquette) : sans phrase, le moteur invente
// parfois (« Trial » → « Décès », « Enclosure » → « Pièce jointe »). On le
// lui présente aussi en minuscules, avec un point, avec un article : si sa
// première réponse n'est confirmée par aucune autre, on prend celle qui
// revient. (Mesuré sur 25 mots courants : les bonnes réponses restent.)
const TARGET_ARTICLE = {
  fr: /^(?:l['’]|(?:le|la|les|un|une|des)\s+)/iu,
  es: /^(?:el|la|los|las|un|una)\s+/iu,
  it: /^(?:l['’]|(?:il|lo|la|i|gli|le|un|uno|una)\s+)/iu,
  de: /^(?:der|die|das|ein|eine)\s+/iu,
  nl: /^(?:de|het|een)\s+/iu,
  en: /^(?:the|an?)\s+/iu,
};
async function translateLoneWord(word, sourceLang, targetLang, options) {
  const lower = word.toLocaleLowerCase();
  // La forme avec majuscule d'abord : la plus sûre (« Remember » → « Rappelez-
  // vous », quand « remember » donnait « Rappelez- »).
  const capital = word[0].toLocaleUpperCase() + word.slice(1);
  const cased = (text) => (/^\p{Lu}/u.test(word) ? text[0].toLocaleUpperCase() : text[0].toLocaleLowerCase()) + text.slice(1);
  const forms = [capital, `${capital}.`];
  if (sourceLang !== "de") forms.push(lower); // les noms allemands ont une majuscule
  if (sourceLang === "en") forms.push(`The ${lower}`);
  const bare = (text) => (text || "").trim().replace(/[.:!?…\s]+$/u, "").replace(TARGET_ARTICLE[targetLang] || /^$/u, "");
  const answers = [];
  for (const form of forms) answers.push(await translateLongText(form, sourceLang, targetLang, options));
  const keys = answers.map((answer) => bare(answer).toLocaleLowerCase());
  const votes = (key) => keys.filter((k) => k === key).length;
  if (!keys[0]) return answers[0];
  if (votes(keys[0]) > 1) return cased(answers[0]);
  const winner = keys.findIndex((key) => key && votes(key) > 1);
  return cased(winner === -1 ? answers[0] : bare(answers[winner]));
}

// Abréviations devant un numéro, écrites en entier : « Fig. 2 » donnait
// « la figure. 2 », « Sec. 4 » « le Sc. 4 ».
const ABBREVIATIONS = { eq: "equation", eqs: "equations", fig: "figure", figs: "figures", sec: "section", secs: "sections", tab: "table", ref: "reference", refs: "references", chap: "chapter" };
function spellOut(text, lang) {
  if (lang !== "en") return text;
  return text.replace(/(^|[.!?]\s+)?\b(Eqs?|Figs?|Secs?|Tab|Refs?|Chap)\.\s*(?=[([]?\d)/giu, (_, start, word) => {
    const full = ABBREVIATIONS[word.toLowerCase()];
    return `${start ?? ""}${start === undefined ? full : full[0].toUpperCase() + full.slice(1)} `;
  });
}

// Rangée de tableau : ses cases sont traduites ensemble, comme une liste
// (« Table: Trial, mass, speed. »). Mesuré sur 18 rangées d'en-têtes : toutes
// bien découpées, et les mots ambigus prennent leur sens.
const TABLE_WORD = { en: "Table:", fr: "Tableau :", es: "Tabla:", de: "Tabelle:", it: "Tabella:", nl: "Tabel:", ru: "Таблица:" };
const UNIT_RE = /\s*[([][^()[\]]{1,12}[)\]]$/u;
const cellCore = (text) => text.trim().replace(UNIT_RE, "");
const isPlainCell = (core) => /^\p{L}[\p{L}'’ -]+$/u.test(core) && core.split(/\s+/u).length <= 4;

async function translateCell(paragraph, sourceLang, targetLang, options) {
  const { row, rowIndex, text } = paragraph;
  const core = cellCore(text);
  if (!row || !TABLE_WORD[sourceLang] || !isPlainCell(core)) return null;
  // Unité ou symbole gardé après le mot : « Mass (kg) ».
  const start = text.indexOf(core);
  const end = start + core.length;
  const ranges = paragraphRanges(paragraph);
  if (start < 0 || ranges.some(([a]) => a < end)) return null;
  await glossaryReady;
  if (glossaryMatches(core, sourceLang, targetLang).length) return null;

  const key = `${sourceLang}:${targetLang}`;
  if (!row.answers.has(key)) {
    const cells = row.texts.map((t, index) => ({ core: cellCore(t), index })).filter((cell) => isPlainCell(cell.core));
    const job = (async () => {
      if (cells.length < 3) return new Map();
      const list = cells.map(({ core: word }, i) =>
        i && sourceLang !== "de" && /^\p{Lu}\p{Ll}/u.test(word) ? word[0].toLocaleLowerCase() + word.slice(1) : word
      );
      const out = (await translateLongText(`${TABLE_WORD[sourceLang]} ${list.join(", ")}.`, sourceLang, targetLang, options)) || "";
      const parts = out.slice(out.indexOf(":") + 1).trim().replace(/\.$/u, "").split(/\s*,\s*/u);
      const sound = out.includes(":") && parts.length === cells.length && parts.every((part) => part && part.length <= 60);
      return new Map(sound ? cells.map(({ index }, i) => [index, parts[i]]) : []);
    })();
    row.answers.set(key, job);
    job.catch(() => row.answers.delete(key)); // moteur indisponible : on réessaiera
  }
  const word = (await row.answers.get(key)).get(rowIndex);
  if (!word) return null;
  const cased = (/^\p{Lu}/u.test(core) ? word[0].toLocaleUpperCase() : word[0].toLocaleLowerCase()) + word.slice(1);
  let tail = "";
  let cursor = end;
  ranges.forEach(([a, b], index) => {
    tail += `${text.slice(cursor, a)}\uE000${index}\uE001`;
    cursor = b;
  });
  return cased + tail + text.slice(cursor);
}

async function translateShort(source, sourceLang, targetLang, options) {
  const out = await translateBrief(spellOut(source, sourceLang), sourceLang, targetLang, options);
  // Seul, un nom propre faisait inventer une suite (« John Baker » → « John
  // Baker (États-cue ») : pas de parenthèse que l'original n'a pas.
  return out && source.length < 60 && !/[([]/u.test(source) ? out.replace(/(?<=\S)\s*[([].*$/su, "") : out;
}

async function translateBrief(text, sourceLang, targetLang, options) {
  // (Sigles exclus : « EUT » n'est pas un mot de la langue.)
  if (/^\p{L}[\p{Ll}'’-]{2,}$/u.test(text.trim())) return translateLoneWord(text.trim(), sourceLang, targetLang, options);
  const short = /^\p{Ll}/u.test(text) && text.length <= 40 && text.trim().split(/\s+/u).length <= 5;
  if (!short) return translateLongText(text, sourceLang, targetLang, options);
  const out = await translateLongText(text[0].toUpperCase() + text.slice(1), sourceLang, targetLang, options);
  return out && /^\p{Lu}\p{Ll}/u.test(out) ? out[0].toLowerCase() + out.slice(1) : out;
}

// Glossaire, première méthode (la plus naturelle) : la phrase est traduite
// normalement, puis le mot choisi par le moteur pour le terme est remplacé
// par celui du glossaire — les articles et accords de la phrase restent
// ceux d'une vraie phrase. Si le mot du moteur est introuvable (ou ambigu),
// on passe à la seconde méthode : le terme mis de côté comme une formule.
async function withGlossaryWords(text, ranges, terms, sourceLang, targetLang, markers, options) {
  const { masked, slots } = makeSlots(text, ranges, [], sourceLang, targetLang);
  const translated = await translateShort(masked, sourceLang, targetLang, options);
  const aligned = await alignTerms(masked, translated, terms.length, sourceLang, targetLang, options);
  if (aligned) {
    const whole = ranges.length ? restore(aligned, slots, markers) : aligned;
    if (whole) return fixElision(whole, terms.map((t) => ({ ...t, value: t.raw })), targetLang);
  }
  let out = ranges.length ? restore(translated || "", slots, markers) : translated;
  if (!out) return null;
  const seen = new Map();
  terms.forEach((t) => {
    const key = text.slice(t.a, t.b).toLocaleLowerCase();
    seen.set(key, { value: t.value.replace(/^\p{Lu}/u, (c) => c.toLocaleLowerCase()), gender: t.gender, count: (seen.get(key)?.count || 0) + 1 });
  });
  for (const [source, { value, count }] of seen) {
    const engine = (await translateLongText(source, sourceLang, targetLang, options))?.trim().replace(/[.!?]+$/u, "");
    if (!engine) return null;
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${engine.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/gu, "\\s+")}(?![\\p{L}\\p{N}])`, "giu");
    const found = out.match(re) || [];
    if (!found.length || found.length > count) return null;
    out = out.replace(re, (m) => (/^\p{Lu}/u.test(m) ? value[0].toLocaleUpperCase() + value.slice(1) : value));
  }
  return fixElision(out, [...seen.values()], targetLang);
}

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

async function alignTerms(source, translated, count, sourceLang, targetLang, options) {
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
function fixElision(out, items, targetLang) {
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

async function translateCore(text, sourceLang, targetLang, { ranges: extra = [], known = null, markers = false, ...options } = {}) {
  const ranges = known || protectedRanges(text, extra);
  await glossaryReady;
  // Glossaire personnel : un terme seul se traduit directement ; dans une
  // phrase, il est mis de côté puis remplacé par sa traduction fixée.
  const terms = glossaryMatches(text, sourceLang, targetLang);
  if (terms.length === 1 && !ranges.length && terms[0].a === 0 && terms[0].b === text.trim().length) return terms[0].value;
  if (terms.length) {
    const natural = await withGlossaryWords(text, ranges, terms, sourceLang, targetLang, markers, options);
    if (natural != null) return natural;
  }
  if (!ranges.length && !terms.length) return translateShort(text, sourceLang, targetLang, options);
  if (!realWords(proseOf(text, ranges)).length) return text; // rien de traduisible
  const { masked, slots } = makeSlots(text, ranges, terms, sourceLang, targetLang);
  const translated = await translateShort(masked, sourceLang, targetLang, options);
  const restored = restore(translated || "", slots, markers);
  if (restored == null) return translateShort(text, sourceLang, targetLang, options);
  return terms.length ? fixElision(restored, terms, targetLang) : restored;
}

/**
 * Traduction d'un paragraphe de page : `null` quand il doit rester tel quel
 * (l'original reste alors visible, sans cache par-dessus).
 */
export async function translateParagraph(paragraph, sourceLang, targetLang, options = {}) {
  if (keepReason(paragraph)) return null;
  // Marques « \uE000n\uE001 » à la place des passages protégés : la page y
  // recopie l'original (voir full-doc-overlay.js) ; plainText() pour le texte.
  const cell = paragraph.row && (await translateCell(paragraph, sourceLang, targetLang, options));
  if (cell) return cell;
  return frenchSpaces(await translateProtected(paragraph.text, sourceLang, targetLang, { ...options, known: paragraphRanges(paragraph), markers: true }), targetLang);
}

// Typographie française : espace insécable avant « : ; ! ? » (« Rappelez-vous: »).
function frenchSpaces(text, targetLang) {
  return targetLang === "fr" && text ? text.replace(/(?<=[\p{L}»)])[ \u00A0]?([:;!?])(?=\s|$)/gu, "\u00A0$1") : text;
}

/**
 * Traduit une suite de paragraphes en gardant un peu d'avance, pour que le
 * moteur groupe les phrases ; `onEach(texte, i)` est appelé dans l'ordre.
 * S'arrête (et retourne false) dès que `wanted()` devient faux.
 */
export async function translateParagraphs(paragraphs, sourceLang, targetLang, { ahead = 2, wanted = () => true, onEach, ...options }) {
  const started = [];
  // Le traducteur n'a pas pu se charger : les paragraphes déjà lancés ne
  // recommencent pas le chargement chacun à leur tour.
  const load = options.onEngineNeeded;
  let failure = null;
  if (load) {
    options.onEngineNeeded = async () => {
      if (failure) throw failure;
      try {
        await load();
      } catch (err) {
        failure = err;
        throw err;
      }
    };
  }
  for (let i = 0; i < paragraphs.length; i += 1) {
    for (let k = started.length; k <= Math.min(paragraphs.length - 1, i + ahead); k += 1) {
      const job = translateParagraph(paragraphs[k], sourceLang, targetLang, options);
      job.catch(() => {}); // l'erreur est relancée quand son tour arrive
      started.push(job);
    }
    const text = await started[i];
    if (!wanted()) return false;
    onEach?.(text, i);
  }
  return true;
}

/** Un mot touché qui est en fait une formule, du code, une adresse… */
export function isProtectedWord(word, sentence = "") {
  const w = (word || "").trim();
  if (!w) return false;
  if (!/\p{L}{2,}/u.test(w) && !/^\p{L}$/u.test(w)) return true;
  if (GREEK.test(w) || SUPER_SUB.test(w) || MATH_SYMBOLS.test(w) || STRONG_RE.test(w)) return true;
  const covered = protectedRanges(w).reduce((sum, [x, y]) => sum + y - x, 0);
  if (covered >= w.length * 0.6) return true;
  if (sentence && /^\p{L}$/u.test(w)) {
    // Lettre seule au milieu d'une formule de la phrase (« où m est la masse » : non).
    return protectedRanges(sentence).some(([a, b]) => sentence.slice(a, b).split(/\s+/u).includes(w));
  }
  return false;
}
