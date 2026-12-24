// Découpage d'un texte en phrases, selon sa langue.

const segmenters = new Map();
function getSegmenter(lang) {
  if (!("Segmenter" in Intl)) return null;
  if (!segmenters.has(lang)) {
    try {
      segmenters.set(lang, new Intl.Segmenter(lang || undefined, { granularity: "sentence" }));
    } catch {
      segmenters.set(lang, null);
    }
  }
  return segmenters.get(lang);
}

// Découpe un texte en phrases en conservant la position de début/fin de
// chacune dans le texte d'origine. Intl.Segmenter (règles Unicode, propres
// à chaque langue) gère bien mieux les abréviations et les décimales qu'une
// expression régulière ; celle-ci reste en repli pour les vieux navigateurs.
export function splitIntoSentencesWithOffsets(text, lang) {
  const sentences = [];
  const segmenter = getSegmenter(lang);

  if (segmenter) {
    for (const { segment, index } of segmenter.segment(text)) {
      if (segment.trim()) {
        const lead = segment.length - segment.trimStart().length;
        sentences.push({ text: segment.trim(), start: index, end: index + segment.length, textStart: index + lead });
      }
    }
  } else {
    const boundaryRegex = /[.!?…]+["'»”)\]]*(?=\s|$)/g;
    let start = 0;
    let match;
    while ((match = boundaryRegex.exec(text)) !== null) {
      const end = match.index + match[0].length;
      const piece = text.slice(start, end);
      sentences.push({ text: piece.trim(), start, end, textStart: start + piece.length - piece.trimStart().length });
      start = end;
    }
    if (start < text.length && text.slice(start).trim()) {
      const piece = text.slice(start);
      sentences.push({ text: piece.trim(), start, end: text.length, textStart: start + piece.length - piece.trimStart().length });
    }
  }
  // « …trois façons.¹ La majeure… » : l'appel de note tient à la phrase finie.
  sentences.forEach((sentence, i) => {
    const call = i && /^[¹²³⁰⁴-⁹]+\s+/u.exec(sentence.text)?.[0].length;
    if (!call) return;
    sentence.text = sentence.text.slice(call);
    sentence.textStart += call;
    sentence.start = sentence.textStart;
    sentences[i - 1].end = sentence.start;
  });
  return sentences.length
    ? sentences
    : [{ text: text.trim(), start: 0, end: text.length, textStart: text.length - text.trimStart().length }];
}

export function sentenceIndexAt(sentences, offset) {
  const index = sentences.findIndex((s) => offset >= s.start && offset < s.end);
  return index === -1 ? sentences.length - 1 : index;
}
