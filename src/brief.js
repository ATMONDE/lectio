// Textes courts, sans phrase pour les éclairer : mot seul, titre, case de tableau.
import { translateLongText } from "./translate.js";
import { paragraphRanges } from "./protect.js";
import { glossaryReady, glossaryMatches } from "./glossary.js";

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

export async function translateCell(paragraph, sourceLang, targetLang, options) {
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

export async function translateShort(source, sourceLang, targetLang, options) {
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
