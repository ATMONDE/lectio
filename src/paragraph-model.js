// Du texte brut d'un PDF aux paragraphes : lignes, colonnes, tableaux, listes,
// titres, indices et exposants, mots en gras ou en italique.
import { BOLD, ITALIC } from "./emphasis.js";
import { splitIntoSentencesWithOffsets, sentenceIndexAt } from "./sentences.js";

const measureCtx = document.createElement("canvas").getContext("2d");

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
  if (/^[•▪‣◦●○■□➢➣➤►▶✓✔\uE002-\uF8FF](?:\s|$)/u.test(text)) return "bullet";
  if (/^[–—-](?:\s|$)/u.test(text)) return "dash";
  if (/^\[\d{1,3}\]/u.test(text)) return "reference";
  if (/^\(?\d{1,2}[.)](?:\s|$)/u.test(text)) return "number";
  if (/^\(?[a-z][.)](?:\s|$)/u.test(text)) return "letter";
  return null;
}

// Autre sorte de liste, décalée par rapport à l'élément en cours : sous-puce
// (« – » sous « • », « a) » sous « 1. ») ou retour au niveau d'au-dessus.
function changesLevel(run, paragraph) {
  const { runs } = paragraph[0];
  if (!listKind(runs[0].str)) return false;
  const text = runs.slice(1).find((r) => r.str.trim());
  const alone = text && runs[0].str.trim().length <= 3;
  const inner = alone ? text.left : runs[0].left + run.height;
  return run.left > inner + run.height * 0.25 || run.left < runs[0].left - run.height * 0.5;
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
      const item = kind && (kind === "bullet" || listKind(current[0].runs[0].str) === kind || changesLevel(run, current));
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
export function isJustified(lines) {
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
