// Couche de texte transparente, positionnée par-dessus le rendu de chaque
// page : texte natif du PDF, ou résultat de l'OCR pour une page scannée.
// Elle porte le survol, le tap, le clavier et la sélection libre.
//
// Chaque page produit un « modèle » : la liste de ses paragraphes, avec
// leur texte, leurs phrases et la géométrie de leurs lignes. Les mots
// (<span>) ne stockent que deux indices (paragraphe, phrase) — le texte
// d'une phrase n'est plus recopié sur chacun de ses mots — et le même
// modèle sert à la traduction du document entier (full-doc-overlay.js).
// Dépendance circulaire volontaire (utilisée seulement dans des fonctions).
import { freeCanvas } from "./device.js";
import { releasePage } from "./pdf-viewer.js";
import { dom } from "./dom.js";
import { state } from "./state.js";
import { recognizeCanvas, isSkipped } from "./ocr.js";
import { budget } from "./device.js";
import { showStatusBar, hideStatusBar } from "./status-bar.js";
// Dépendance circulaire volontaire et sans risque : utilisée seulement
// depuis des gestionnaires d'évènements, jamais au chargement du module.
import { BOLD, ITALIC } from "./emphasis.js";
import { onWordEnter, onWordLeave, onWordActivate } from "./hover-translate.js";

const measureCtx = document.createElement("canvas").getContext("2d");
// Rapport entre la hauteur de ligne mesurée par Tesseract (x_size) et le
// corps de police équivalent — étalonné sur des pages réelles.
const OCR_SIZE_TO_FONT = 1;

// ─── Texte natif ───────────────────────────────────────────────────────

/**
 * Analyse le texte d'une page : paragraphes, phrases, géométrie des lignes.
 * Ne touche pas au DOM — sert aussi à préparer la traduction des pages
 * suivantes avant même qu'elles soient affichées.
 */
export function buildPageModel(textContent, viewport, lang, page) {
  const fonts = new Map();
  const fontOf = (name) => {
    if (!fonts.has(name)) fonts.set(name, describeFont(page, name, textContent.styles?.[name]?.fontFamily));
    return fonts.get(name);
  };
  const runs = textContent.items
    .filter((item) => item.str && item.str.trim())
    .map((item) => {
      const transform = pdfjsLib.Util.transform(viewport.transform, item.transform);
      const height = Math.hypot(transform[2], transform[3]);
      // Texte tourné (mention verticale en marge, étiquette d'axe) : on ne
      // sait pas le recomposer — il reste tel quel.
      if (Math.abs(transform[1]) > Math.abs(transform[0]) * 0.3 || transform[0] <= 0) return null;
      const family = textContent.styles?.[item.fontName]?.fontFamily || "sans-serif";
      return {
        str: item.str,
        left: transform[4],
        top: transform[5] - height,
        width: item.width * viewport.scale,
        height,
        baseline: transform[5],
        family,
        font: fontOf(item.fontName),
      };
    })
    .filter((run) => run && run.height > 0.5 && run.width > 0);

  return linkTableRows(groupIntoParagraphs(splitLeaders(dedupe(runs))).map((lines) => buildParagraph(lines, lang)));
}

/**
 * Cases d'une même rangée de tableau (au moins trois textes courts à la même
 * hauteur) : chacune connaît ses voisines, qui lui donnent son sens à la
 * traduction — « Trial » à côté de « Mass » est un essai, pas un procès.
 */
function linkTableRows(model) {
  const rows = [];
  model.forEach((paragraph) => {
    const [line] = paragraph.lines;
    if (paragraph.lines.length !== 1 || !line || !paragraph.text || paragraph.text.length > 40) return;
    const bottom = line.top + line.height;
    const row = rows.find((r) => Math.abs(r.bottom - bottom) < Math.min(r.height, line.height) * 0.4);
    if (row) row.cells.push(paragraph);
    else rows.push({ bottom, height: line.height, cells: [paragraph] });
  });
  rows.forEach(({ cells }) => {
    if (cells.length < 3 || cells.length > 12) return;
    cells.sort((a, b) => a.lines[0].left - b.lines[0].left);
    const row = { texts: cells.map((cell) => cell.text), answers: new Map() };
    cells.forEach((cell, index) => {
      cell.row = row;
      cell.rowIndex = index;
    });
  });
  return model;
}

// Certains PDF écrivent un même texte deux fois au même endroit (faux gras,
// ombre, barre au-dessus d'une variable) : sans ce tri, « E » devient « EE ».
function dedupe(runs) {
  const kept = [];
  const samePlace = (a, b) =>
    Math.abs(a.left - b.left) < Math.max(0.8, b.height * 0.1) && Math.abs(a.baseline - b.baseline) < Math.max(0.8, b.height * 0.1);
  for (const run of runs) {
    const recent = kept.slice(-4);
    // Même texte au même endroit, ou début d'un fragment plus long déjà gardé.
    if (recent.some((other) => samePlace(other, run) && other.str.startsWith(run.str))) continue;
    // Le fragment gardé n'était que le début de celui-ci : il le remplace.
    const shorter = recent.find((other) => samePlace(other, run) && run.str.startsWith(other.str));
    if (shorter) kept.splice(kept.indexOf(shorter), 1);
    kept.push(run);
  }
  return kept;
}

// Points de conduite (« Introduction ........ 3 ») et lignes à remplir
// (« Nom : ________ ») : du dessin, pas du texte. Le titre et le numéro de
// page deviennent deux blocs ; les points restent ceux de la page.
const LEADER_RE = /(?:[.·•…_]\s?){5,}|…{2,}/u;
function splitLeaders(runs) {
  const dots = (run) => /^[.·…_\s]+$/u.test(run.str);
  const out = [];
  let leader = null; // { left, right, height, baseline, before }
  const wide = (l) => l.right - l.left > l.height * 2.5;
  const flush = () => {
    if (leader && !wide(leader)) out.push(...leader.runs);
    else if (leader?.before) leader.before.leaderRight = leader.right;
    leader = null;
  };
  const add = (run) => {
    const next = leader && Math.abs(run.baseline - leader.baseline) < run.height * 0.3 && run.left - leader.right < run.height * 1.2 && run.left >= leader.left;
    if (dots(run) && next) {
      leader.right = run.left + run.width;
      leader.runs.push(run);
      return;
    }
    const ended = leader && wide(leader) && Math.abs(run.baseline - leader.baseline) < run.height * 0.5 && run.left > leader.left;
    flush();
    if (dots(run)) {
      const last = out[out.length - 1];
      const before = last && Math.abs(last.baseline - run.baseline) < run.height * 0.5 && last.left < run.left ? last : null;
      leader = { left: run.left, right: run.left + run.width, height: run.height, baseline: run.baseline, before, runs: [run] };
      return;
    }
    if (ended) run.afterLeader = true;
    out.push(run);
  };
  runs.forEach((run) => {
    const found = LEADER_RE.exec(run.str);
    if (!found || dots(run)) return add(run);
    // Tout dans un seul fragment : coupé d'après la largeur des caractères.
    measureCtx.font = `${Math.max(1, run.height)}px ${run.family}`;
    const whole = measureCtx.measureText(run.str).width || 1;
    const at = (n) => (run.width * measureCtx.measureText(run.str.slice(0, n)).width) / whole;
    const end = found.index + found[0].length;
    if (at(end) - at(found.index) < run.height * 2.5) return add(run);
    [[0, found.index], [found.index, end], [end, run.str.length]].forEach(([a, b]) => {
      const raw = run.str.slice(a, b);
      if (!raw.trim()) return;
      const lead = raw.length - raw.trimStart().length;
      const str = raw.trim();
      add({ ...run, str, left: run.left + at(a + lead), width: at(a + lead + str.length) - at(a + lead) });
    });
  });
  flush();
  return out;
}

export function renderNativeTextLayer(textContent, viewport, textLayerEl, lang, page) {
  const model = buildPageModel(textContent, viewport, lang, page);

  model.forEach((paragraph, pIndex) => {
    paragraph.tokens.forEach((token) => {
      textLayerEl.appendChild(
        makeSpan({
          display: token.display,
          word: token.word,
          p: pIndex,
          s: sentenceIndexAt(paragraph.sentences, token.start),
          left: token.left,
          top: token.top,
          width: token.width,
          height: token.height,
          gap: token.gap,
          pos: token.pos,
        })
      );
    });
    delete paragraph.tokens; // seulement utile le temps de créer les <span>
  });

  finishLayer(textLayerEl, model);
  return model;
}

// Ce qu'on sait de la police d'un fragment : graisse, italique, grande
// famille. pdf.js ne l'expose qu'après le rendu de la page (commonObjs) ;
// à défaut, on se rabat sur le nom de la police et la famille générique.
function describeFont(page, fontName, genericFamily = "") {
  let name = "";
  let bold = false;
  let italic = false;
  try {
    if (page?.commonObjs?.has(fontName)) {
      const font = page.commonObjs.get(fontName);
      name = font?.name || "";
      bold = Boolean(font?.bold || font?.black);
      italic = Boolean(font?.italic);
    }
  } catch {
    // police pas encore résolue : le nom générique suffira
  }
  bold ||= /bold|black|heavy|semibold|demi/i.test(name);
  italic ||= /ital|oblique/i.test(name);
  // Police de formules (LaTeX : CMMI, CMSY, CMEX… ; Word : Cambria Math ;
  // Symbol, STIX…) : son texte est une formule, pas de la langue.
  const math = /CMMI|CMSY|CMEX|CMBSY|MSAM|MSBM|EUFM|EUSM|EUEX|RSFS|LMMath|Math|Symbol|STIX|esint|wasy|MnSymbol|txsy|pxsy|txex|pxex|rtxmi|ntxmi|zplm/i.test(name);
  let kind = "sans";
  if (/mono|courier|consol|menlo/i.test(`${name} ${genericFamily}`)) kind = "mono";
  else if (/sans|arial|helvet|calibri|verdana|roboto|lato|inter|segoe|tahoma/i.test(name)) kind = "sans";
  else if (/times|georgia|garamond|cambria|roman|minion|palatino|book|serif|cmr|charter|caslon/i.test(name)) kind = "serif";
  else if (/sans/.test(genericFamily)) kind = "sans";
  else if (/serif/.test(genericFamily)) kind = "serif";
  return { bold, italic, kind, math };
}

// Interligne le plus fréquent de la page (en multiples de la hauteur de
// police) : sert d'étalon pour reconnaître un saut de paragraphe, que le
// document soit en interligne simple ou double.
function typicalLineGap(runs) {
  const counts = new Map();
  // Seuls les fragments larges comptent (vraies lignes de texte courant) :
  // sur une diapositive, l'écart entre des étiquettes empilées n'est pas un
  // interligne, et il ferait prendre une liste pour un seul paragraphe.
  const widest = Math.max(0, ...runs.map((run) => run.width));
  for (let i = 1; i < runs.length; i += 1) {
    if (runs[i].width < widest * 0.5 || runs[i - 1].width < widest * 0.5) continue;
    const dy = (runs[i].baseline - runs[i - 1].baseline) / runs[i].height;
    if (dy < 0.6 || dy > 3) continue;
    const bucket = Math.round(dy * 20) / 20;
    counts.set(bucket, (counts.get(bucket) || 0) + 1);
  }
  let best = 1.2;
  let bestCount = 0;
  counts.forEach((count, bucket) => {
    if (count > bestCount) {
      best = bucket;
      bestCount = count;
    }
  });
  return bestCount >= 3 ? best : 1.2;
}

const SUPERSCRIPTS = { 0: "⁰", 1: "¹", 2: "²", 3: "³", 4: "⁴", 5: "⁵", 6: "⁶", 7: "⁷", 8: "⁸", 9: "⁹", "+": "⁺", "-": "⁻", "−": "⁻", "=": "⁼", "(": "⁽", ")": "⁾", n: "ⁿ" };
const SUBSCRIPTS = { 0: "₀", 1: "₁", 2: "₂", 3: "₃", 4: "₄", 5: "₅", 6: "₆", 7: "₇", 8: "₈", 9: "₉", "+": "₊", "-": "₋", "−": "₋", "=": "₌", "(": "₍", ")": "₎", n: "ₙ" };
function toScript(text, table) {
  return [...text].map((c) => table[c] || c).join("");
}

// Tableau serré : une rangée dont les cases se touchent presque (souvent
// l'en-tête : « Essai  Masse (kg)  Vitesse (m/s) ») a été lue comme une seule
// phrase. Si une rangée voisine a bien une case sous chacun de ses morceaux,
// on la sépare aussi — chaque titre de colonne se traduit alors à sa place.
function splitTableRows(paragraphs) {
  const extent = (runs) => [Math.min(...runs.map((r) => r.left)), Math.max(...runs.map((r) => r.left + r.width))];
  const lineOf = (paragraph) => (paragraph.length === 1 ? paragraph[0] : null);
  // Deux passages : une rangée séparée aide à séparer sa voisine.
  for (let pass = 0; pass < 2; pass += 1) {
    for (let p = paragraphs.length - 1; p >= 0; p -= 1) {
      const line = lineOf(paragraphs[p]);
      if (!line || line.runs.length < 2) continue;
      const pieces = [[line.runs[0]]];
      line.runs.slice(1).forEach((run, i) => {
        const before = line.runs[i];
        if (run.left - (before.left + before.width) > line.height * 0.7) pieces.push([run]);
        else pieces[pieces.length - 1].push(run);
      });
      if (pieces.length < 2) continue;
      const base = line.runs[0].baseline;
      const rows = new Map();
      paragraphs.forEach((other, q) => {
        const cell = q === p ? null : lineOf(other);
        const dy = cell ? Math.abs(cell.runs[0].baseline - base) / line.height : 0;
        if (dy < 0.8 || dy > 2.8) return;
        const key = Math.round(cell.runs[0].baseline / 2);
        rows.set(key, [...(rows.get(key) || []), extent(cell.runs)]);
      });
      const matches = [...rows.values()].some((cells) => {
        if (cells.length !== pieces.length) return false;
        const sorted = cells.sort((a, b) => a[0] - b[0]);
        return pieces.every((runs, i) => {
          const [left, right] = extent(runs);
          return sorted[i][0] < right && sorted[i][1] > left;
        });
      });
      if (matches) paragraphs.splice(p, 1, ...pieces.map((runs) => [{ runs, height: Math.max(...runs.map((r) => r.height)) }]));
    }
  }
}

// Début d'un élément de liste : puce, tiret, « 1. », « a) », « [12] ».
function listKind(str) {
  const text = str.trim();
  if (/^[•▪‣◦●■➢➣►](?:\s|$)/u.test(text)) return "bullet";
  if (/^[–—-](?:\s|$)/u.test(text)) return "dash";
  if (/^\[\d{1,3}\]/u.test(text)) return "reference";
  if (/^\(?\d{1,2}[.)](?:\s|$)/u.test(text)) return "number";
  if (/^\(?[a-z][.)](?:\s|$)/u.test(text)) return "letter";
  return null;
}

// Puce ou numéro détaché du texte : il reste celui de la page, et la
// traduction s'aligne sur le texte. (Aussi : l'appel d'une note de bas de page.)
const MARKER_RE = /^(?:[•▪‣◦●○■□➢➣►▶★–—\uE002-\uF8FF-]|\(?(?:\d{1,3}|[a-z]|[ivx]{1,4})[.)])$/u;
function markerOf(tokens, lines) {
  const [first, second] = tokens;
  if (!second || second.top > lines[0].top + lines[0].height * 0.5) return null;
  const gap = second.left - (first.left + first.width);
  const note = /^\d{1,3}$/u.test(first.display) && first.height < second.height * 0.85 && first.top + first.height < second.top + second.height * 0.85;
  if (!note && !(MARKER_RE.test(first.display) && gap > second.height * 0.4)) return null;
  return { text: first.display, left: second.left };
}

// Passages en gras ou en italique dans un paragraphe qui ne l'est pas (ou
// l'inverse), chacun avec sa phrase : voir emphasis.js.
function emphasisOf(styled, text, sentences, lead, votes) {
  const bold = votes.bold > votes.prose / 2;
  const italic = votes.italic > votes.prose / 2;
  const list = [];
  styled.forEach(([a, b, isBold, isItalic]) => {
    const marks = (isBold !== bold ? BOLD : "") + (isItalic !== italic ? ITALIC : "");
    const last = list[list.length - 1];
    if (last?.marks === marks && !text.slice(last.b, a).trim()) last.b = b;
    else list.push({ a, b, marks });
  });
  return list
    .filter(({ marks }) => marks)
    .map(({ a, b, marks }) => {
      while (a < b && /[^\p{L}\p{N}]/u.test(text[a])) a += 1;
      while (b > a && /[^\p{L}\p{N}]/u.test(text[b - 1])) b -= 1;
      const sentence = sentences.find((s) => a >= s.textStart && b <= s.textStart + s.text.length);
      return { a: a - lead, b: b - lead, marks, sentence: sentence?.text, at: a - (sentence?.textStart || 0) };
    })
    .filter(({ a, b, sentence }) => sentence && b - a <= 80 && b - a < sentence.length * 0.7 && /\p{L}{2,}/u.test(text.slice(a + lead, b + lead)))
    .slice(0, 8);
}

// Début en gras d'un paragraphe ordinaire (« Attention. », « Figure 2. ») :
// le nombre de « . » et « : » qu'il contient, pour le retrouver traduit.
function boldLeadOf(runs) {
  let lead = "";
  let i = 0;
  while (i < runs.length && runs[i].font?.bold) lead += runs[i++].str;
  if (!i || i === runs.length || lead.length > 60 || !/[.:]\s*$/u.test(lead)) return 0;
  return (lead.match(/[.:](?=\s|$)/gu) || []).length;
}

// Regroupe les fragments de pdf.js en lignes visuelles puis en paragraphes.
// Retourne un tableau de paragraphes, chacun étant un tableau de lignes
// ({ runs, height }).
function groupIntoParagraphs(runs) {
  const paragraphBreak = Math.max(1.35, typicalLineGap(runs) * 1.35);
  const paragraphs = [];
  let line = null;
  let prev = null;

  runs.forEach((run) => {
    const dy = prev ? run.baseline - prev.baseline : 0;
    // Exposant ou indice (« mc² », « x₁ ») : plus petit, décalé en hauteur,
    // mais collé au fragment précédent et dans la hauteur de la ligne — il
    // en fait partie (sans quoi la formule serait coupée en deux paragraphes).
    const small = prev && Math.min(run.height, prev.height) < Math.max(run.height, prev.height) * 0.85;
    const touching = prev && run.left - (prev.left + prev.width) < Math.max(run.height, prev.height) * 0.6 && run.left > prev.left;
    const overlaps =
      prev && Math.min(run.baseline, prev.baseline) - Math.max(run.top, prev.top) > Math.min(run.height, prev.height) * 0.3;
    const sameLine = prev && (Math.abs(dy) < Math.min(run.height, prev.height) * 0.5 || (small && touching && overlaps));

    if (sameLine && small && touching && /^[0-9+\-−=()n]{1,4}$/u.test(run.str.trim())) {
      // Chiffres en exposant / indice : écrits comme tels (« mc² », « x₁ »),
      // pour que la formule reste juste partout, traduction comprise.
      const raised = run.baseline < prev.baseline - Math.min(run.height, prev.height) * 0.2;
      const lowered = run.baseline > prev.baseline + Math.min(run.height, prev.height) * 0.15;
      if (raised && run.height < prev.height) run.str = toScript(run.str.trim(), SUPERSCRIPTS);
      else if (lowered && run.height < prev.height) run.str = toScript(run.str.trim(), SUBSCRIPTS);
    }

    if (sameLine) {
      const gap = run.left - (prev.left + prev.width);
      // Grand vide sur une même ligne (colonnes, cellules de tableau) ou
      // retour en arrière : c'est un autre bloc de texte.
      if (run.afterLeader || gap > run.height * 2.4 || gap < -run.height * 2) {
        line = { runs: [run], height: run.height };
        paragraphs.push([line]);
      } else {
        line.runs.push(run);
        line.height = Math.max(line.height, run.height);
      }
    } else {
      const ratio = line ? run.height / line.height : 1;
      // La ligne suivante d'un paragraphe est sous la précédente : un texte
      // qui commence à droite de sa fin (ou à gauche de son début) est un
      // autre bloc — légende, étiquette, colonne d'une diapositive.
      const lineLeft = line ? Math.min(...line.runs.map((r) => r.left)) : 0;
      const lineRight = line ? Math.max(...line.runs.map((r) => r.left + r.width)) : 0;
      const besides = line && (run.left > lineRight + run.height * 0.5 || run.left + run.width < lineLeft - run.height * 0.5);
      // Liste de définitions (« lᵢ niveau de champ », « μ valeur moyenne ») :
      // chaque ligne qui commence par une variable est un bloc à part.
      const definition = line && run.font?.math && line.runs[0].font?.math;
      // Intertitre en gras suivi du texte courant, dans un corps presque égal :
      // sans cela, le titre était traduit avec la première phrase. (Une
      // simple ligne grasse qui continue en maigre reste un seul paragraphe.)
      const headed =
        line &&
        line.runs.every((r) => r.font?.bold) &&
        !run.font?.bold &&
        (ratio < 0.95 || lineRight - lineLeft < run.width * 0.75);
      // Liste aux lignes serrées, bibliographie : chaque puce, chaque numéro
      // ouvre un bloc.
      const kind = line && listKind(run.str);
      const current = paragraphs[paragraphs.length - 1];
      const item = kind && (kind === "bullet" || listKind(current[0].runs[0].str) === kind);
      const isNewParagraph =
        !prev || item || dy < 0 || besides || definition || headed || dy > Math.max(run.height, line.height) * paragraphBreak || ratio > 1.25 || ratio < 0.8;
      line = { runs: [run], height: run.height };
      if (isNewParagraph) paragraphs.push([line]);
      else paragraphs[paragraphs.length - 1].push(line);
    }
    prev = run;
  });

  splitTableRows(paragraphs);
  // Signe isolé (« ) », « , ») écrit à part mais collé à la fin d'une ligne :
  // il la rejoint, sinon il resterait seul sur la page une fois la ligne
  // traduite (« Einc(Ω » … « ) »).
  for (let p = paragraphs.length - 1; p >= 0; p -= 1) {
    const lines = paragraphs[p];
    if (lines.length !== 1 || lines[0].runs.length !== 1) continue;
    const lone = lines[0].runs[0];
    if (lone.str.trim().length > 2 || /[\p{L}\p{N}]/u.test(lone.str)) continue;
    let host = null;
    paragraphs.forEach((other, q) => {
      if (q === p || host) return;
      other.forEach((line) => {
        const last = line.runs[line.runs.length - 1];
        const right = Math.max(...line.runs.map((r) => r.left + r.width));
        const sameBand = Math.abs(last.baseline - lone.baseline) < line.height * 0.6;
        if (sameBand && lone.left > right - line.height * 0.4 && lone.left < right + line.height * 0.9) host = line;
      });
    });
    if (host) {
      host.runs.push(lone);
      paragraphs.splice(p, 1);
    }
  }
  return paragraphs;
}

function buildParagraph(lines, lang) {
  let text = "";
  const tokens = [];
  const lineBoxes = [];
  const votes = { bold: 0, italic: 0, serif: 0, sans: 0, mono: 0, math: 0, prose: 0, total: 0 };
  const styled = []; // [début, fin, gras, italique] de chaque fragment de texte
  // Passages en police de formules ou de code : gardés tels quels à la traduction.
  const special = [];

  lines.forEach((line, lineIndex) => {
    let left = Infinity;
    let top = Infinity;
    let right = -Infinity;

    line.runs.forEach((run, runIndex) => {
      // Espace entre deux fragments d'une même ligne : seulement s'il y a
      // un vrai vide entre eux (pdf.js coupe parfois au milieu d'un mot).
      if (runIndex > 0) {
        const previous = line.runs[runIndex - 1];
        const gap = run.left - (previous.left + previous.width);
        if (gap > run.height * 0.12 && !/\s$/.test(text) && !/^\s/.test(run.str)) text += " ";
      }
      const runStart = text.length;
      text += run.str;
      const weight = run.str.length;
      votes.total += weight;
      // L'apparence du paragraphe se décide sur son texte, pas sur ses
      // formules (police mathématique, souvent à empattements et italique).
      if (!run.font?.math) {
        styled.push([runStart, text.length, Boolean(run.font?.bold), Boolean(run.font?.italic)]);
        votes.prose += weight;
        if (run.font?.bold) votes.bold += weight;
        if (run.font?.italic) votes.italic += weight;
        votes[run.font?.kind || "sans"] += weight;
      }
      if (run.font?.math) votes.math += weight;
      if (run.font?.math || run.font?.kind === "mono") special.push([runStart, runStart + run.str.length, run.font.math ? "math" : "mono"]);

      // Largeur de chaque mot : mesurée avec une police de même famille puis
      // ramenée à la largeur réelle du fragment (plus fidèle qu'un partage
      // au nombre de caractères, faux dès que la police est proportionnelle).
      measureCtx.font = `${Math.max(1, run.height)}px ${run.family}`;
      const parts = run.str.split(/(\s+)/);
      const widths = parts.map((part) => measureCtx.measureText(part).width);
      const measured = widths.reduce((sum, w) => sum + w, 0) || 1;
      const k = run.width / measured;

      let x = run.left;
      let offset = 0;
      parts.forEach((part, i) => {
        const width = widths[i] * k;
        if (part.trim()) {
          tokens.push({
            display: part,
            start: runStart + offset,
            left: x,
            top: run.top,
            width,
            height: run.height,
            gap: i + 1 < parts.length ? widths[i + 1] * k : 0,
          });
        }
        x += width;
        offset += part.length;
      });

      left = Math.min(left, run.left);
      // Le haut de la ligne suit son texte courant, pas un exposant qui
      // dépasse (sinon la ligne de base calculée remonte d'autant).
      if (run.height >= line.height * 0.85) top = Math.min(top, run.top);
      right = Math.max(right, run.left + run.width);
    });

    lineBoxes.push({ left, top, width: right - left, height: line.height });

    if (lineIndex < lines.length - 1) {
      const nextStart = lines[lineIndex + 1].runs[0].str.trimStart();
      // Césure en fin de ligne (« trans- » / « lation ») : on recolle le
      // mot, sans quoi ni le mot ni la phrase ne se traduisent correctement.
      if (/\p{L}-$/u.test(text) && /^\p{Ll}/u.test(nextStart)) text = text.slice(0, -1);
      else if (!/\s$/.test(text)) text += " ";
    }
  });

  const sentences = splitIntoSentencesWithOffsets(text, lang);
  tokens.forEach((token) => {
    token.word = wordAt(text, token.start) || token.display;
    // Position du mot dans sa phrase : sert à le traduire dans son contexte
    // (et à viser la bonne occurrence s'il y apparaît plusieurs fois).
    let wordStart = token.start;
    while (wordStart > 0 && !/\s/.test(text[wordStart - 1])) wordStart -= 1;
    const sentence = sentences[sentenceIndexAt(sentences, token.start)];
    token.pos = Math.max(0, wordStart - sentence.textStart);
  });

  // Les passages spéciaux sont repérés dans le texte débarrassé de ses blancs de tête.
  const lead = text.length - text.trimStart().length;
  return {
    text: text.trim(),
    sentences,
    lines: lineBoxes,
    // Apparence dominante du paragraphe, pour que sa traduction lui ressemble.
    kind: votes.mono > votes.serif && votes.mono > votes.sans ? "mono" : votes.serif >= votes.sans ? "serif" : "sans",
    bold: votes.bold > votes.prose / 2,
    italic: votes.italic > votes.prose / 2,
    justified: isJustified(lineBoxes),
    marker: markerOf(tokens, lineBoxes),
    boldLead: boldLeadOf(lines[0].runs),
    emphasis: emphasisOf(styled, text, sentences, lead, votes),
    leaderRight: lines.length === 1 ? lines[0].runs[lines[0].runs.length - 1].leaderRight : undefined,
    folio: Boolean(lines[0].runs[0].afterLeader) && /^[\divxlc]+$/iu.test(text.trim()),
    // Boîte de chaque mot (repère du texte ci-dessus) : sert à recopier une
    // formule telle quelle, en image, dans la ligne traduite.
    boxes: tokens.map((t) => ({ a: t.start - lead, b: t.start - lead + t.display.length, left: t.left, top: t.top, width: t.width, height: t.height })),
    mathShare: votes.math / (votes.total || 1),
    monoShare: votes.mono / (votes.total || 1),
    // Code en ligne dans un paragraphe ordinaire ; un paragraphe tout en
    // chasse fixe est jugé dans son ensemble (code, ou simple police machine).
    special: special
      .filter(([, , type]) => type === "math" || votes.mono < votes.total / 2)
      .map(([a, b]) => [a - lead, b - lead])
      .filter(([a, b]) => a >= 0 && b > a),
    tokens,
  };
}

// Paragraphe justifié : toutes ses lignes (sauf la dernière) finissent au
// même endroit.
function isJustified(lines) {
  if (lines.length < 3) return false;
  const body = lines.slice(0, -1);
  const right = Math.max(...body.map((l) => l.left + l.width));
  return body.every((l) => right - (l.left + l.width) < Math.max(2, l.height * 0.35));
}

// Mot complet autour d'une position du texte du paragraphe, sans la
// ponctuation qui l'entoure (« digested. » → « digested »).
function wordAt(text, offset) {
  let start = offset;
  let end = offset;
  while (start > 0 && !/\s/.test(text[start - 1])) start -= 1;
  while (end < text.length && !/\s/.test(text[end])) end += 1;
  return text.slice(start, end).replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
}

// ─── OCR ───────────────────────────────────────────────────────────────

// La reconnaissance se fait sur un rendu dédié, plus fin que l'affichage :
// sur un écran d'ordinateur, une page affichée fait ~900 px de large, trop
// peu pour lire un petit corps de texte de façon fiable.
const OCR_TARGET_WIDTH = budget.ocrWidth; // voir device.js
const OCR_MAX_PIXELS = budget.ocrPixels;

async function renderPageForOcr(page) {
  const native = page.getViewport({ scale: 1 });
  let scale = OCR_TARGET_WIDTH / native.width;
  scale = Math.min(scale, 4, Math.sqrt(OCR_MAX_PIXELS / (native.width * native.height)));
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement("canvas");
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport }).promise;
  releasePage(page);
  return canvas;
}

/**
 * Reconnaît le texte d'une page scannée (sans barre d'état : utilisé aussi
 * par l'export PDF). Mesures en fractions de la largeur de la page.
 */
export function recognizePage(page, lang, onProgress, options) {
  return recognizeCanvas(() => renderPageForOcr(page), lang, onProgress, options);
}

/**
 * Reconnaît le texte contenu dans des zones d'image d'une page (figures,
 * captures d'écran, encadrés scannés). `regions` : boîtes en fractions de la
 * largeur de la page. Retourne des paragraphes dans le repère de la page.
 */
export async function recognizeRegions(page, regions, lang, { isWanted } = {}) {
  if (!regions.length) return [];
  if (isWanted && !isWanted()) throw Object.assign(new Error("Reconnaissance abandonnée"), { skipped: true });
  const canvas = await renderPageForOcr(page);
  const paragraphs = [];
  try {
    for (const region of regions) {
      const crop = document.createElement("canvas");
      crop.width = Math.max(1, Math.round(region.width * canvas.width));
      crop.height = Math.max(1, Math.round(region.height * canvas.width));
      crop
        .getContext("2d")
        .drawImage(canvas, Math.round(region.left * canvas.width), Math.round(region.top * canvas.width), crop.width, crop.height, 0, 0, crop.width, crop.height);
      const found = await recognizeCanvas(crop, lang, null, { isWanted });
      // Du repère de la zone (fractions de SA largeur) vers celui de la page.
      const k = region.width;
      found.forEach((paragraph) => {
        paragraph.lines.forEach((line) => {
          if (line.size) {
            line.size *= k;
            line.baseline = line.baseline * k + region.top;
          }
          line.words.forEach((word) => {
            word.left = word.left * k + region.left;
            word.top = word.top * k + region.top;
            word.width *= k;
            word.height *= k;
          });
        });
        paragraphs.push(paragraph);
      });
      freeCanvas(crop);
    }
  } finally {
    freeCanvas(canvas);
  }
  return paragraphs;
}

/**
 * Reconnaissance d'une page scannée affichée, avec suivi dans la barre
 * d'état. Retourne `null` en cas d'échec ou d'abandon (on réessaiera au
 * prochain affichage de la page).
 */
export async function runOcr(page, pageNum, lang, isWanted) {
  const label = `Lecture de la page ${pageNum} (reconnaissance du texte)…`;
  let token = null;
  let paragraphs = [];
  try {
    paragraphs = await recognizePage(
      page,
      lang,
      (progress) => {
        token = showStatusBar(`${label} ${Math.round(progress)} %`, progress);
      },
      {
        isWanted: () => {
          const wanted = !isWanted || isWanted();
          if (wanted) token = showStatusBar(label, 0);
          return wanted;
        },
      }
    );
  } catch (err) {
    if (isSkipped(err)) return null;
    console.error("Échec de l'OCR :", err);
    showStatusBar(`La page ${pageNum} n'a pas pu être lue (reconnaissance du texte indisponible).`, null, true);
    return null;
  }

  if (!paragraphs.length) {
    const shown = showStatusBar(`Aucun texte trouvé sur la page ${pageNum} — c'est peut-être une image.`, 100);
    setTimeout(() => hideStatusBar(shown), 3500);
    return [];
  }
  hideStatusBar(token);
  return paragraphs;
}

// ─── Images contenant du texte, dans une page qui a aussi du texte natif ──

/**
 * Repère les images de la page (figures, captures, encadrés scannés) qui ne
 * sont pas déjà couvertes par du texte natif. Retourne leurs boîtes en
 * fractions de la largeur de la page.
 */
export async function findImageRegions(page, model, scale = 1) {
  const OPS = pdfjsLib.OPS;
  const viewport = page.getViewport({ scale: 1 });
  const { fnArray, argsArray } = await page.getOperatorList();
  const multiply = (m, n) => pdfjsLib.Util.transform(m, n);
  const stack = [];
  let ctm = [1, 0, 0, 1, 0, 0];
  const boxes = [];

  for (let i = 0; i < fnArray.length; i += 1) {
    const fn = fnArray[i];
    if (fn === OPS.save) stack.push(ctm);
    else if (fn === OPS.restore) ctm = stack.pop() || ctm;
    else if (fn === OPS.transform) ctm = multiply(ctm, argsArray[i]);
    else if (fn === OPS.paintFormXObjectBegin) {
      stack.push(ctm);
      if (Array.isArray(argsArray[i]?.[0])) ctm = multiply(ctm, argsArray[i][0]);
    } else if (fn === OPS.paintFormXObjectEnd) ctm = stack.pop() || ctm;
    else if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject || fn === OPS.paintJpegXObject) {
      // Une image occupe le carré unité de son repère.
      const m = multiply(viewport.transform, ctm);
      const xs = [m[4], m[4] + m[0], m[4] + m[2], m[4] + m[0] + m[2]];
      const ys = [m[5], m[5] + m[1], m[5] + m[3], m[5] + m[1] + m[3]];
      const left = Math.max(0, Math.min(...xs));
      const top = Math.max(0, Math.min(...ys));
      const right = Math.min(viewport.width, Math.max(...xs));
      const bottom = Math.min(viewport.height, Math.max(...ys));
      if (right - left > 90 && bottom - top > 40) boxes.push({ left, top, right, bottom });
    }
  }

  // `model` est exprimé à l'échelle d'affichage : on le ramène à l'échelle 1.
  const nativeLines = model.flatMap((paragraph) => paragraph.lines).map((line) => ({
    x: (line.left + line.width / 2) / scale,
    y: (line.top + line.height / 2) / scale,
  }));

  return boxes
    .filter((box) => {
      // Au moins ~3 % de la page : en dessous, c'est une puce ou un logo.
      if ((box.right - box.left) * (box.bottom - box.top) < viewport.width * viewport.height * 0.03) return false;
      // Du texte natif déjà posé dessus (PDF scanné « cherchable ») : rien à faire.
      const covered = nativeLines.filter((p) => p.x > box.left && p.x < box.right && p.y > box.top && p.y < box.bottom).length;
      return covered < 2;
    })
    .slice(0, 6)
    .map((box) => ({
      left: box.left / viewport.width,
      top: box.top / viewport.width,
      width: (box.right - box.left) / viewport.width,
      height: (box.bottom - box.top) / viewport.width,
    }));
}

// ─── Couche de mots issue de l'OCR ─────────────────────────────────────

/**
 * Ajoute à la couche les mots reconnus par OCR. Sur une page scannée, ils
 * constituent toute la couche ; sur une page mixte, ils s'ajoutent après le
 * texte natif (`keep` = nombre de paragraphes natifs à conserver).
 */
export function renderOcrTextLayer(ocrParagraphs, pageWidth, textLayerEl, lang, model = [], keep = 0) {
  model.length = keep;
  if (keep > 0) {
    // Un encadré dessiné en image peut porter du texte natif par-dessus : ce
    // texte lu une seconde fois serait traduit deux fois, l'un sur l'autre.
    const native = model.flatMap((paragraph) => paragraph.lines);
    const inside = (x, y) => native.some((line) => x >= line.left - 2 && x <= line.left + line.width + 2 && y >= line.top - line.height * 0.4 && y <= line.top + line.height * 1.4);
    ocrParagraphs = ocrParagraphs.filter((paragraph) => {
      const words = paragraph.lines.flatMap((line) => line.words);
      const doubled = words.filter((w) => inside((w.left + w.width / 2) * pageWidth, (w.top + w.height / 2) * pageWidth)).length;
      return doubled < words.length * 0.5;
    });
  }
  textLayerEl.querySelectorAll('.text-block[data-source="ocr"]').forEach((span) => span.remove());

  // Corps « courant » de la page : les lignes dont le corps en est proche y
  // sont ramenées, pour que la traduction n'ait pas une taille différente à
  // chaque ligne.
  const sizes = ocrParagraphs.flatMap((p) => p.lines.map((line) => line.size).filter(Boolean)).sort((a, b) => a - b);
  const bodySize = sizes[Math.floor(sizes.length / 2)] || 0;

  ocrParagraphs.forEach((paragraph, index) => {
    const pIndex = keep + index;
    const text = paragraph.lines.map((line) => line.words.map((w) => w.text).join(" ")).join(" ");
    const sentences = splitIntoSentencesWithOffsets(text, lang);
    const lineBoxes = [];
    let exact = true;
    let cursor = 0;
    const places = []; // place de chaque mot (repère du texte)

    paragraph.lines.forEach((line) => {
      let left = Infinity;
      let top = Infinity;
      let right = -Infinity;
      let bottom = -Infinity;

      line.words.forEach((word, i) => {
        const box = {
          left: word.left * pageWidth,
          top: word.top * pageWidth,
          width: word.width * pageWidth,
          height: word.height * pageWidth,
        };
        const next = line.words[i + 1];
        const span = makeSpan({
          display: word.text,
          word: word.text.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "") || word.text,
          p: pIndex,
          s: sentenceIndexAt(sentences, cursor),
          pos: Math.max(0, cursor - sentences[sentenceIndexAt(sentences, cursor)].textStart),
          ...box,
          gap: next ? Math.max(0, (next.left - word.left - word.width) * pageWidth) : 0,
        });
        span.dataset.source = "ocr";
        span._ocrWord = word;
        if (word.confidence < state.ocrConfidenceThreshold) {
          span.classList.add("text-block-uncertain");
          span.title = "Mot incertain — double-clique pour le corriger";
        }
        textLayerEl.appendChild(span);

        left = Math.min(left, box.left);
        top = Math.min(top, box.top);
        right = Math.max(right, box.left + box.width);
        bottom = Math.max(bottom, box.top + box.height);
        places.push({ a: cursor, b: cursor + word.text.length, ...box });
        cursor += word.text.length + 1;
      });

      if (line.size && line.baseline) {
        // Même convention que le texte natif : la boîte va du haut du corps
        // à la ligne de base.
        let size = line.size;
        if (bodySize && Math.abs(size - bodySize) / bodySize < 0.2) size = bodySize;
        const fontSize = size * OCR_SIZE_TO_FONT * pageWidth;
        lineBoxes.push({ left, top: line.baseline * pageWidth - fontSize, width: right - left, height: fontSize });
      } else {
        exact = false;
        lineBoxes.push({ left, top, width: right - left, height: bottom - top });
      }
    });

    const words = paragraph.lines.flatMap((line) => line.words);
    model.push({
      text,
      sentences,
      lines: lineBoxes,
      // Texte lu dans une image d'une page qui a aussi du texte (figure,
      // capture) : traduit seulement si ce sont de vraies phrases bien lues.
      fromImage: keep > 0,
      confidence: words.reduce((sum, w) => sum + (w.confidence ?? 100), 0) / (words.length || 1),
      kind: "serif",
      bold: false,
      italic: false,
      justified: isJustified(lineBoxes),
      scanned: true,
      places,
      // `exact` : corps et ligne de base connus (sinon, simple boîte des mots).
      exact,
    });
  });

  // Après correction d'un mot, on reconstruit : le texte des phrases et
  // paragraphes doit refléter la correction.
  textLayerEl._rebuild = () => renderOcrTextLayer(ocrParagraphs, pageWidth, textLayerEl, lang, model, keep);
  finishLayer(textLayerEl, model);
  return model;
}

function startWordCorrection(span) {
  const layer = span.closest(".text-layer");
  const input = document.createElement("input");
  input.type = "text";
  input.className = "word-correction-input";
  input.value = span._ocrWord.text;
  input.setAttribute("aria-label", "Corriger le mot reconnu");
  input.style.left = span.style.left;
  input.style.top = span.style.top;
  input.style.width = `${Math.max(parseFloat(span.style.width) || 0, 56)}px`;
  input.style.height = span.style.height;
  input.style.fontSize = `${Math.max(12, parseFloat(span.style.height) * 0.8)}px`;

  let finished = false;
  const finish = (save) => {
    if (finished) return;
    finished = true;
    const corrected = input.value.trim();
    const changed = save && corrected && corrected !== span._ocrWord.text;
    if (save && corrected) {
      span._ocrWord.text = corrected;
      span._ocrWord.confidence = 100;
    }
    input.remove();
    layer._rebuild?.();
    if (changed) layer.dispatchEvent(new CustomEvent("lectio:ocr-corrected", { bubbles: true }));
  };

  input.addEventListener("keydown", (event) => {
    event.stopPropagation();
    if (event.key === "Enter") finish(true);
    else if (event.key === "Escape") finish(false);
  });
  input.addEventListener("blur", () => finish(true));
  input.addEventListener("click", (event) => event.stopPropagation());

  layer.appendChild(input);
  input.focus();
  input.select();
}

// ─── Commun ────────────────────────────────────────────────────────────

function makeSpan({ display, word, p, s, left, top, width, height, gap, pos }) {
  const span = document.createElement("span");
  span.className = "text-block";
  span.textContent = display;
  span.tabIndex = -1;
  span.dataset.word = word;
  span.dataset.p = String(p);
  span.dataset.s = String(s);
  span.dataset.o = String(pos ?? 0);
  span.style.left = `${left}px`;
  span.style.top = `${top}px`;
  span.style.width = `${width}px`;
  span.style.height = `${height}px`;
  span.style.fontSize = `${height}px`;
  if (gap > 0.5) span.style.setProperty("--gap", `${gap}px`);
  return span;
}

function finishLayer(textLayerEl, model) {
  textLayerEl._model = model;
  // Un seul arrêt de tabulation par page (puis ← → entre les mots) : avec
  // un arrêt par mot, il fallait des centaines de Tab pour traverser une page.
  const first = textLayerEl.querySelector(".text-block");
  if (first) {
    first.tabIndex = 0;
    first.setAttribute("role", "button");
  }
  bindTextLayer(textLayerEl);
  // Prévient les modules qui décorent la page (passages gardés du carnet).
  textLayerEl.dispatchEvent(new CustomEvent("lectio:textlayer", { bubbles: true }));
}

// Un seul jeu d'écouteurs par page (délégation) plutôt que quatre par mot.
function bindTextLayer(textLayerEl) {
  if (textLayerEl._bound) return;
  textLayerEl._bound = true;
  const wordOf = (event) => (event.target.classList?.contains("text-block") ? event.target : null);

  textLayerEl.addEventListener("mouseover", (event) => {
    const span = wordOf(event);
    if (span) onWordEnter(span);
  });
  textLayerEl.addEventListener("mouseout", (event) => {
    if (wordOf(event)) onWordLeave();
  });
  textLayerEl.addEventListener("click", (event) => {
    if (state.currentMode === "selection") return;
    // Au doigt, on tombe souvent entre deux mots ou juste à côté : on prend
    // alors le mot le plus proche, s'il est vraiment tout près.
    const span = wordOf(event) || nearestWord(textLayerEl, event.clientX, event.clientY);
    if (!span) return;
    event.stopPropagation(); // ne pas déclencher le clic global qui ferme la glose
    onWordActivate(span);
  });
  textLayerEl.addEventListener("dblclick", (event) => {
    const span = wordOf(event);
    if (span?._ocrWord) {
      event.stopPropagation();
      startWordCorrection(span);
    }
  });
  textLayerEl.addEventListener("keydown", (event) => {
    const span = wordOf(event);
    if (!span) return;
    if (event.key === "F2" && span._ocrWord) {
      event.preventDefault();
      startWordCorrection(span);
    } else if (event.key === "Enter" || event.key === " ") {
      if (state.currentMode === "selection") return;
      event.preventDefault();
      onWordActivate(span);
    } else if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      let target = span;
      do {
        target = event.key === "ArrowRight" ? target.nextElementSibling : target.previousElementSibling;
      } while (target && !target.classList.contains("text-block"));
      if (!target) return;
      event.preventDefault();
      event.stopPropagation(); // ← → ne doivent pas aussi tourner la page
      span.tabIndex = -1;
      span.removeAttribute("role");
      target.tabIndex = 0;
      target.setAttribute("role", "button"); // « Entrée » traduit le mot
      target.focus();
    }
  });
}

function nearestWord(textLayerEl, x, y) {
  const reach = window.matchMedia("(pointer: coarse)").matches ? 22 : 10;
  let best = null;
  let bestDistance = reach;
  textLayerEl.querySelectorAll(".text-block").forEach((span) => {
    const rect = span.getBoundingClientRect();
    const dx = Math.max(rect.left - x, 0, x - rect.right);
    const dy = Math.max(rect.top - y, 0, y - rect.bottom);
    const distance = Math.hypot(dx, dy);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = span;
    }
  });
  return best;
}

/** Texte à traduire pour un mot donné, selon le mode courant. */
export function getTextForMode(span, mode = state.currentMode) {
  const paragraph = span.closest(".text-layer")?._model?.[Number(span.dataset.p)];
  if (mode === "paragraph" && paragraph) return paragraph.text;
  if (mode === "sentence" && paragraph) {
    return paragraph.sentences[Number(span.dataset.s)]?.text || paragraph.text;
  }
  return span.dataset.word;
}

/** Le mot, sa phrase et sa position dans celle-ci (traduction en contexte). */
export function getWordContext(span) {
  const paragraph = span.closest(".text-layer")?._model?.[Number(span.dataset.p)];
  const sentence = paragraph?.sentences[Number(span.dataset.s)]?.text || "";
  return { word: span.dataset.word, sentence, position: Number(span.dataset.o) || 0 };
}

/** Tous les mots du passage visé (pour le surligner d'un bloc). */
export function getSpansForMode(span, mode = state.currentMode) {
  const layer = span.closest(".text-layer");
  if (!layer || mode === "word" || mode === "selection") return [span];
  const selector =
    mode === "paragraph"
      ? `.text-block[data-p="${span.dataset.p}"]`
      : `.text-block[data-p="${span.dataset.p}"][data-s="${span.dataset.s}"]`;
  return [...layer.querySelectorAll(selector)];
}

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

function sentenceIndexAt(sentences, offset) {
  const index = sentences.findIndex((s) => offset >= s.start && offset < s.end);
  return index === -1 ? sentences.length - 1 : index;
}
