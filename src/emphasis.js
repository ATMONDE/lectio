// Mots en gras ou en italique au milieu d'un paragraphe : la traduction les
// retrouve. Le moteur dit quels mots traduisent le passage (mapWords, sur sa
// seule phrase), et on cherche ces mots dans la traduction affichée. Un doute :
// le passage reste dans le style du paragraphe.
import { isEngineReady, mapWords } from "./translate.js";
import { recallTranslation, rememberTranslation } from "./memory.js";
import { termSpan } from "./protect.js";

// Marques invisibles devant un mot dont le style s'écarte de celui du
// paragraphe (posées au moment de composer la page, jamais dans la traduction).
export const BOLD = "\u2063";
export const ITALIC = "\u2064";
export const STYLE_MARKS = /[\u2063\u2064]/gu;
const NOTHING = "\u2063"; // en mémoire : « déjà cherché, introuvable »

const SMALL_END = /\s+(?:d[eui]|des|d['’]|l[ae]s?|l['’]|del|della|of|the|von|der|die|das|van|do|da)$/iu;

/** Traduction du passage [a, b[ de la phrase, telle que le moteur l'a écrite. */
async function phraseOf(sentence, a, b, from, to) {
  const key = `\u2063${a}-${b}\u2063${sentence}`;
  const known = await recallTranslation(from, to, key);
  if (known !== undefined) return known === NOTHING ? "" : known;
  // Page déjà traduite lors d'une autre visite : on ne réveille pas le moteur
  // (ni un téléchargement) pour un simple style.
  if (!isEngineReady(from, to)) return "";
  const map = await mapWords(sentence, from, to);
  const span = termSpan(map, sentence, { a, b, passage: true }, from, to);
  let phrase = span ? map.target.slice(span.start, span.end).trim() : "";
  // « facteur qualité de » : le petit mot final n'appartient pas au passage.
  if (!SMALL_END.test(sentence.slice(a, b))) phrase = phrase.replace(SMALL_END, "");
  rememberTranslation(from, to, key, phrase || NOTHING);
  return phrase;
}

function occurrences(text, phrase) {
  const re = new RegExp(`(?<![\\p{L}\\p{N}])${phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/gu, "\\s+")}(?![\\p{L}\\p{N}])`, "giu");
  return [...text.matchAll(re)].map((m) => [m.index, m.index + m[0].length]);
}

async function stylesOf(paragraph, text, from, to) {
  const styles = [];
  for (const { a, b, marks, sentence, at: start } of paragraph.emphasis) {
    const phrase = await phraseOf(sentence, start, start + b - a, from, to);
    // Une phrase bien plus longue que l'original : mauvais alignement.
    if (!/\p{L}{2,}/u.test(phrase) || phrase.length > (b - a) * 2.5 + 8) continue;
    const spots = occurrences(text, phrase).filter(([c, d]) => !styles.some((s) => s.c < d && s.d > c));
    // Plusieurs fois le même mot : celui qui est à la même hauteur du texte.
    const at = (a / paragraph.text.length) * text.length;
    const [spot] = spots.sort((x, y) => Math.abs(x[0] - at) - Math.abs(y[0] - at));
    if (spot) styles.push({ c: spot[0], d: spot[1], marks });
  }
  return styles.sort((x, y) => y.c - x.c);
}

/** Cherche les styles d'une page traduite ; vrai si un paragraphe a changé. */
export async function findEmphasis(paragraphs, texts, from, to, wanted = () => true) {
  let changed = false;
  for (const [i, paragraph] of paragraphs.entries()) {
    const text = texts[i];
    if (!text || !paragraph.emphasis?.length || paragraph.styled?.text === text) continue;
    if (!wanted()) return false;
    try {
      const styles = await stylesOf(paragraph, text, from, to);
      paragraph.styled = { text, styles };
      changed ||= styles.length > 0;
    } catch (err) {
      console.warn("Style d'un passage non repris :", err);
      return changed;
    }
  }
  return changed;
}

/** Pose les marques dans la traduction qui va être composée. */
export function markStyles(text, paragraph) {
  if (!text || paragraph.styled?.text !== text) return text;
  let out = text;
  for (const { c, d, marks } of paragraph.styled.styles) {
    out = out.slice(0, c) + out.slice(c, d).replace(/(^|\s)(?=\S)/gu, `$1${marks}`) + out.slice(d);
  }
  return out;
}
