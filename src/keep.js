// Ce qui ne se traduit pas : formules, code, adresses, références, chiffres.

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
export function proseOf(text, ranges) {
  let out = "";
  let cursor = 0;
  for (const [a, b] of ranges) {
    out += `${text.slice(cursor, a)} `;
    cursor = b;
  }
  return out + text.slice(cursor);
}

export function realWords(prose) {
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
