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

import { translateLongText } from "./translate.js";
import { glossaryMatches, glossaryReady } from "./glossary.js";
import { protectedRanges, realWords, proseOf, keepReason } from "./keep.js";
import { translateShort, translateCell } from "./brief.js";
import { alignTerms, fixElision } from "./terms.js";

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
