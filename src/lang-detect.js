// Détection de la langue d'un texte, sans modèle ni réseau : on compte les
// mots outils propres à chaque langue (articles, prépositions…), qui
// forment à eux seuls 30 à 50 % de n'importe quel texte courant. Fiable dès
// quelques lignes ; on ne conclut que si une langue domine nettement.
const MARKERS = {
  en: "the of and to in is that it for was on are with as be by this have from not but they which or",
  fr: "le la les de des du et est un une que qui dans pour pas sur au avec ce il elle sont par ne se plus",
  es: "el la los las de del y que en un una es por con para no se al lo como más su pero sus",
  de: "der die das und ist nicht den dem des ein eine zu mit sich auf für von im auch es sie wird",
  it: "il di che la le un una per non sono del della è con gli si nel alla anche come più dei",
  nl: "de het een en van is dat niet op te zijn voor met die er ook als maar om bij aan",
  ru: "и в не на что с по как это он она из но к у за так же от о для мы вы",
};
const sets = Object.fromEntries(Object.entries(MARKERS).map(([lang, words]) => [lang, new Set(words.split(" "))]));

/**
 * @returns {{ lang: string, confidence: number } | null} `null` si le texte
 *   est trop court ou si aucune langue ne se détache.
 */
export function detectLanguage(text) {
  const words = (text.toLowerCase().match(/[\p{L}']+/gu) || []).slice(0, 4000);
  if (words.length < 25) return null;

  const scores = Object.fromEntries(Object.keys(sets).map((lang) => [lang, 0]));
  let cyrillic = 0;
  for (const word of words) {
    if (/[а-яё]/.test(word)) cyrillic += 1;
    const bare = word.replace(/^[ldjmnstc]'/, "");
    for (const lang in sets) if (sets[lang].has(word) || sets[lang].has(bare)) scores[lang] += 1;
  }
  if (cyrillic > words.length * 0.5) return { lang: "ru", confidence: 1 };

  const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1]);
  const [[best, top], [, second]] = ranked;
  const share = top / words.length;
  // Une langue doit couvrir au moins 12 % des mots et devancer nettement la
  // suivante (le français et l'italien partagent « la », « le », « di »…).
  if (share < 0.12 || top < second * 1.6) return null;
  return { lang: best, confidence: Math.min(1, share * 3) };
}
