// Mise en forme d'un paragraphe traduit : où il s'écrit, dans quelle police et à
// quelle taille. Rend des lignes à dessiner, que l'écran (full-doc-overlay.js)
// et l'export (export-pdf.js) posent de la même façon.
import { BOLD, ITALIC, markStyles, embolden, STYLE_MARKS } from "./emphasis.js";
import { state } from "./state.js";
import { paragraphLook, paperRight, paperBelow } from "./page-colors.js";
import { measureMarked, formulaChips } from "./formula-chips.js";
import { plainText, MARK_RE } from "./protect.js";

export const measureCtx = document.createElement("canvas").getContext("2d");
export const FONT_STACKS = {
  serif: '"Newsreader", Georgia, "Times New Roman", serif',
  sans: '"Karla", system-ui, "Helvetica Neue", Arial, sans-serif',
  mono: '"DM Mono", ui-monospace, Menlo, monospace',
};

export function pageGeometry(pState) {
  let right = 0;
  let left = Infinity;
  pState.paragraphs.forEach((paragraph) =>
    paragraph.lines.forEach((line) => {
      right = Math.max(right, line.left + line.width);
      left = Math.min(left, line.left);
    })
  );
  if (!Number.isFinite(left)) left = 0;
  const width = pState.wrapper?.clientWidth || pState.width || right;
  const height = pState.wrapper?.clientHeight || pState.height || 0;
  return { paragraphs: pState.paragraphs, left, right, width, height, pState };
}

function fontSpec(paragraph, size, bold = paragraph.bold) {
  return `${paragraph.italic ? "italic " : ""}${bold ? 700 : 400} ${size}px ${FONT_STACKS[paragraph.kind] || FONT_STACKS.sans}`;
}

// Newsreader change de dessin avec la taille : sous 16 px, Chrome (Android,
// ordinateur) l'élargit jusqu'à 26 %, et la traduction devait rétrécir pour
// tenir. Les pages gardent donc le dessin d'un corps de texte (24), quel que
// soit le zoom. Un canvas ne sait pas le choisir : on y mesure et on y peint
// en 24 px, ramené à la bonne taille. Safari n'a pas ce comportement.
const OPTICAL_SIZE = 24;
let optical = null;
function detectOptical() {
  if (optical !== null || !document.fonts.check(`16px "Newsreader"`)) return;
  const perEm = (size) => {
    measureCtx.font = `${size}px "Newsreader"`;
    return measureCtx.measureText("Lire lentement, une page après l'autre").width / size;
  };
  optical = perEm(8) > perEm(OPTICAL_SIZE) * 1.03;
}
const drawnSize = (size) => (optical ? Math.max(OPTICAL_SIZE, size) : size);

// Prépare la mesure ; ce que mesure le canvas est à multiplier par le retour.
// Même police, avec le gras ou l'italique inversé : pour les mots marqués.
export let styledFonts = {};
function measureAs(paragraph, size, bold) {
  const drawn = drawnSize(size);
  if (paragraph.boldLead || paragraph.styled) {
    const slanted = { ...paragraph, italic: !paragraph.italic };
    styledFonts = { [BOLD]: fontSpec(paragraph, drawn, !bold), [ITALIC]: fontSpec(slanted, drawn, bold), [BOLD + ITALIC]: fontSpec(slanted, drawn, !bold) };
  }
  measureCtx.font = fontSpec(paragraph, drawn, bold);
  return size / drawn;
}

// Paragraphe centré (titre, légende, citation) : ses lignes partagent le
// même axe au lieu du même bord gauche.
function isCentered(paragraph, page) {
  const lines = paragraph.lines;
  const centers = lines.map((l) => l.left + l.width / 2);
  const tolerance = Math.max(3, lines[0].height * 0.6);
  if (lines.length > 1) {
    const lefts = lines.map((l) => l.left);
    const sameAxis = Math.max(...centers) - Math.min(...centers) < tolerance;
    return sameAxis && Math.max(...lefts) - Math.min(...lefts) > lines[0].height * 0.8;
  }
  const textWidth = page.right - page.left;
  if (textWidth <= 0) return false;
  const line = lines[0];
  // Titre centré sur la page (diapositive), même si le texte de la page
  // n'occupe pas toute la largeur.
  // (Réservé aux gros corps : une étiquette ordinaire posée par hasard au
  // milieu de la page reste alignée à gauche, sinon elle déborderait à gauche
  // sur le cadre qui l'entoure.)
  if (page.bodyHeight === undefined) {
    page.bodyHeight = median(page.paragraphs.flatMap((p) => p.lines.map((l) => l.height)));
  }
  const big = line.height > page.bodyHeight * 1.25;
  if (big && page.width && Math.abs(centers[0] - page.width / 2) < Math.max(tolerance, page.width * 0.01) && line.left > page.width * 0.08) return true;
  const margin = textWidth * 0.06;
  return (
    Math.abs(centers[0] - (page.left + page.right) / 2) < Math.max(tolerance, textWidth * 0.012) &&
    line.left - page.left > margin &&
    page.right - (line.left + line.width) > margin
  );
}

// Sur une page scannée, on ne connaît pas la police : un paragraphe dont
// l'encre est nettement plus dense que le reste de la page est en gras.
function looksBold(paragraph, page) {
  if (!paragraph.scanned || !state.overlayAutoColor) return false;
  const pState = page.pState;
  if (page.bodyDensity === undefined) {
    const densities = page.paragraphs
      .filter((p) => p.scanned)
      .map((p) => paragraphLook(pState, p).density)
      .filter((d) => d > 0)
      .sort((a, b) => a - b);
    page.bodyDensity = densities.length >= 3 ? densities[Math.floor(densities.length / 2)] : 0;
  }
  const density = paragraphLook(pState, paragraph).density;
  return page.bodyDensity > 0 && density > page.bodyDensity * 1.4;
}

// Les polices web doivent être chargées AVANT de mesurer le texte, sinon
// les lignes seraient calculées avec une police de remplacement.
const fontLoads = new Map();
export function ensureFonts(paragraphs) {
  const specs = new Set(paragraphs.map((paragraph) => fontSpec(paragraph, 16)));
  // Une page scannée peut révéler du gras après analyse de l'encre.
  paragraphs.filter((p) => p.scanned || p.boldLead).forEach((p) => specs.add(fontSpec(p, 16, true)));
  paragraphs.flatMap((p) => (p.emphasis || []).map((e) => [p, e.marks])).forEach(([p, marks]) =>
    specs.add(fontSpec(marks.includes(ITALIC) ? { ...p, italic: !p.italic } : p, 16, marks.includes(BOLD) ? !p.bold : p.bold))
  );
  return Promise.all(
    [...specs].map((spec) => {
      if (!fontLoads.has(spec)) fontLoads.set(spec, document.fonts.load(spec).catch(() => {}));
      return fontLoads.get(spec);
    })
  ).then(detectOptical);
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] || 10;
}

const paperOf = (page, paragraph) => {
  const rgb = page.pState && state.overlayAutoColor && paragraphLook(page.pState, paragraph).rgb?.[0];
  return rgb ? rgb.map((c) => Math.round(c / 12)).join() : "";
};

// Bord droit de la colonne : le plus loin où finissent les paragraphes de même
// corps qui commencent au même endroit. Un texte non justifié s'arrête
// souvent avant, faute d'un mot assez court pour finir la ligne.
function columnEdge(paragraph, page) {
  const { left, height } = paragraph.lines[0];
  let edge = 0;
  page.paragraphs.forEach((other) => {
    const [first] = other.lines;
    if (other.lines.length < 2 || Math.abs(first.height - height) > height * 0.15 || Math.abs(first.left - left) > height * 3) return;
    // En retrait : même colonne seulement si le fond est le même (encadré).
    if (Math.abs(first.left - left) > height * 0.6 && paperOf(page, other) !== paperOf(page, paragraph)) return;
    other.lines.forEach((line) => {
      edge = Math.max(edge, line.left + line.width);
    });
  });
  return edge;
}

// Emplacements où la traduction peut s'écrire : les lignes d'origine, la
// fin de la dernière ligne, puis l'espace libre sous le paragraphe.
function buildSlots(paragraph, page) {
  const lines = paragraph.lines;
  const self = paragraph.self || paragraph;
  const colLeft = Math.min(...lines.map((l) => l.left));
  const ownRight = Math.max(...lines.map((l) => l.left + l.width));
  const single = lines.length === 1;
  const colRight = single ? ownRight : Math.max(ownRight, columnEdge(paragraph, page));
  const last = lines[lines.length - 1];
  const pitch = single
    ? last.height * 1.3
    : median(lines.slice(1).map((line, i) => line.top - lines[i].top).filter((d) => d > 0)) || last.height * 1.3;

  const centered = isCentered(paragraph, page);
  const slots = lines.map((line) => ({ ...line, maxWidth: line.width }));
  if (centered) {
    // Chaque ligne garde son axe et peut s'étendre de part et d'autre,
    // jusqu'aux marges du texte.
    slots.forEach((slot) => {
      slot.center = slot.left + slot.width / 2;
      const pageRoom = page.width ? 2 * Math.min(slot.center - page.left, page.width - page.left - slot.center) : 0;
      const room = Math.max(2 * Math.min(slot.center - page.left, page.right - slot.center), pageRoom);
      slot.maxWidth = Math.max(slot.width, single ? room : Math.min(room, (colRight - colLeft) * 1.15));
      if (page.width) slot.maxWidth = Math.max(slot.width, Math.min(slot.maxWidth, 2 * Math.min(slot.center, page.width - slot.center) - slot.height));
    });
  } else {
    // Un titre d'une ligne peut s'allonger jusqu'à la marge du texte ; la
    // dernière ligne d'un paragraphe, jusqu'au bord de sa colonne.
    // (Ligne seule : jusqu'à la marge droite de la page, symétrique de la
    // gauche — les obstacles sont écartés juste après.)
    const pageEdge = page.width ? page.width - page.left : page.right;
    let edge = single ? Math.max(colRight, page.right, pageEdge) : colRight;
    // Jamais au-delà du bord de la page.
    if (page.width) edge = Math.min(edge, Math.max(colRight, page.width - Math.min(page.left, last.height)));
    slots.forEach((slot, i) => {
      slot.maxWidth = Math.max(slot.width, (i === slots.length - 1 ? edge : colRight) - slot.left);
    });
  }
  // …sans jamais déborder sur ce qui suit à droite : autre bloc de texte
  // (colonne, étiquette) ou dessin (formule en image, schéma, cadre).
  slots.forEach((slot) => {
    const end = slot.left + slot.width;
    if (slot.maxWidth <= slot.width + 1) return;
    let limit = slot.left + slot.maxWidth;
    // Titre d'un sommaire : il peut avancer sur ses points de conduite.
    if (paragraph.leaderRight) {
      slot.maxWidth = Math.max(slot.width, paragraph.leaderRight - slot.left - slot.height);
      return;
    }
    page.paragraphs.forEach((other) => {
      if (other === self) return;
      other.lines.forEach((line) => {
        const sameBand = line.top < slot.top + slot.height * 1.2 && line.top + line.height > slot.top - slot.height * 0.2;
        if (sameBand && line.left >= end - 1) limit = Math.min(limit, line.left - slot.height * 0.4);
      });
    });
    const lookRight = page.pState && state.overlayAutoColor ? paragraphLook(page.pState, paragraph) : null;
    if (lookRight?.rgb && limit > end) {
      // (À mi-hauteur : les jambages de la ligne du dessus ne sont pas des obstacles.)
      limit = end + paperRight(page.pState, lookRight.rgb[0], end + 1, slot.top + slot.height * 0.22, slot.height * 0.9, limit - end - 1);
    }
    if (slot.center == null) slot.maxWidth = Math.max(slot.width, limit - slot.left);
  });

  // Place libre sous le paragraphe, avant le bloc de texte suivant.
  const lastBottom = last.top + last.height;
  let nextTop = page.height ? page.height - last.height * 2 : lastBottom;
  page.paragraphs.forEach((other) => {
    if (other === self) return;
    other.lines.forEach((line) => {
      const overlaps = line.left < colRight && line.left + line.width > colLeft;
      if (overlaps && line.top > last.top + last.height * 0.5) nextTop = Math.min(nextTop, line.top);
    });
  });
  // … et avant toute image, cadre ou trait (que seule la page elle-même révèle).
  const look = page.pState && !paragraph.scanned && state.overlayAutoColor ? paragraphLook(page.pState, paragraph) : null;
  if (look?.rgb && nextTop > lastBottom) {
    nextTop = lastBottom + paperBelow(page.pState, look.rgb[look.rgb.length - 1], colLeft, lastBottom, colRight - colLeft, nextTop - lastBottom);
  }
  const extraCount = Math.max(0, Math.min(3, Math.floor((nextTop - lastBottom - last.height * 0.3) / pitch)));
  const extraLeft = single ? last.left : colLeft;
  const extras = [];
  for (let k = 1; k <= extraCount; k += 1) {
    const width = (single ? Math.max(colRight, page.right) : colRight) - extraLeft;
    const extra = { left: extraLeft, top: last.top + pitch * k, width, maxWidth: width, height: last.height, extra: true };
    if (centered) {
      const ref = slots[slots.length - 1];
      extra.center = ref.center;
      extra.maxWidth = ref.maxWidth;
    }
    extras.push(extra);
  }
  return { slots, extras, centered };
}

function fillSlots(words, slots, measure) {
  const space = measure(" ");
  const out = slots.map(() => ({ text: "", width: 0 }));
  let index = 0;

  for (const word of words) {
    const width = measure(word);
    const current = out[index];
    if (current.width > 0 && current.width + space + width > slots[index].maxWidth && index < slots.length - 1) {
      index += 1;
    }
    const target = out[index];
    target.text += (target.width > 0 ? " " : "") + word;
    target.width += (target.width > 0 ? space : 0) + width;
  }
  const last = slots.length - 1;
  return { lines: out, used: index + 1, overflow: out[last].width > slots[last].maxWidth * 1.01 };
}

// Cherche la composition la plus fidèle : corps d'origine si possible, puis
// léger resserrement, puis lignes supplémentaires, puis réduction du corps.
function compose(paragraph, page, text, baseSize, bold, chips = []) {
  const words = text.split(/\s+/).filter(Boolean);
  const { slots, extras, centered } = buildSlots(paragraph, page);
  const attempt = (size, extraCount) => {
    const used = slots.concat(extras.slice(0, extraCount));
    const scale = size / baseSize;
    const unit = measureAs(paragraph, size, bold);
    const measure = (word) => measureMarked(word, chips, scale, unit);
    return { size, centered, slots: used, ...fillSlots(words, used, measure) };
  };

  // Interligne un peu resserré : une à trois lignes de plus dans la même
  // hauteur, plutôt qu'un corps bien plus petit. Les lignes d'origine ne
  // servent alors plus que de cache.
  const { lines } = paragraph;
  const roomy = lines.length >= 4 && !centered && !(paragraph.scanned && !paragraph.exact);
  const squeeze = (size, more) => {
    const count = lines.length + extras.length + more;
    const top = lines[0].top;
    const bottom = (extras[extras.length - 1] || lines[lines.length - 1]).top;
    const pitch = (bottom - top) / (count - 1);
    if (pitch < size * 1.18) return null;
    const left = median(lines.slice(1).map((line) => line.left));
    const right = Math.max(...slots.map((slot) => slot.left + slot.maxWidth));
    const fresh = Array.from({ length: count }, (_, i) => {
      const from = i ? left : lines[0].left;
      return { left: from, top: top + pitch * i, width: 0, height: lines[0].height, maxWidth: right - from, extra: true, bare: true };
    });
    const unit = measureAs(paragraph, size, bold);
    const filled = fillSlots(words, fresh, (word) => measureMarked(word, chips, size / baseSize, unit));
    return { size, centered, slots: [...slots, ...fresh], ...filled, lines: [...slots.map(() => ({ text: "", width: 0 })), ...filled.lines] };
  };

  const candidates = [[1, 0], [0.95, 0]];
  // Titre ou étiquette d'une ligne : un corps un peu plus petit vaut mieux
  // qu'une seconde ligne qui irait se poser sur le texte voisin.
  // (Une vraie phrase, elle, passe à la ligne quand la place est libre.)
  if (paragraph.lines.length === 1 && paragraph.text.length <= 60) candidates.push([0.9, 0], [0.85, 0]);
  for (let k = 1; k <= extras.length; k += 1) candidates.push([1, k], [0.95, k]);
  for (let ratio = 0.92; ratio >= 0.68; ratio -= 0.04) {
    candidates.push([ratio, extras.length]);
    if (roomy) for (let more = 1; more <= 3; more += 1) candidates.push([ratio, extras.length, more]);
  }

  // Taille commune aux paragraphes de même corps (voir evenSizes).
  const cap = paragraph.maxRatio || 1;
  let result = null;
  for (const [ratio, extraCount, more] of cap < 1 ? [[cap, 0], ...candidates.map(([r, ...rest]) => [Math.min(r, cap), ...rest])] : candidates) {
    const next = more ? squeeze(baseSize * ratio, more) : attempt(baseSize * ratio, extraCount);
    if (!next) continue;
    result = next;
    if (!result.overflow) break;
  }
  return result;
}

export function coverBox(line, loose) {
  // La boîte d'une ligne va de la hauteur de police à la ligne de base : on
  // déborde au-dessus (accents) et surtout en dessous (jambages de g, p, y…).
  // Pour une ligne reconnue par OCR, la boîte englobe déjà les jambages.
  const padTop = Math.max(1, line.height * (loose ? 0.1 : 0.14));
  const padBottom = Math.max(1, line.height * (loose ? 0.12 : 0.3));
  return { padTop, height: line.height + padTop + padBottom };
}

// Élément de liste : la puce (ou le numéro) d'origine reste en place, seul le
// texte qui la suit est recouvert et recomposé.
export function hung(paragraph) {
  if (!paragraph.marker) return paragraph;
  paragraph._hung ||= {
    ...paragraph,
    self: paragraph,
    lines: paragraph.lines.map((line, i) => (i ? line : { ...line, left: paragraph.marker.left, width: line.left + line.width - paragraph.marker.left })),
  };
  return paragraph._hung;
}
function withoutMarker(text, paragraph) {
  const { marker } = paragraph;
  if (!marker) return null;
  const start = text.trimStart();
  if (start.startsWith(marker.text)) return start.slice(marker.text.length).trimStart();
  const mark = /^\uE000\d+\uE001\s*/u.exec(start);
  return mark && plainText(mark[0], paragraph).trim() === marker.text ? start.slice(mark[0].length) : null;
}

/**
 * Compose la traduction d'un paragraphe : la liste des lignes à dessiner
 * (cache + texte), en coordonnées de la page. Sert à l'affichage (éléments
 * HTML) comme à l'export PDF (dessin sur un canvas) — même rendu partout.
 */
export function composeParagraph(pState, page, index, text) {
  let paragraph = pState.paragraphs[index];
  if (!paragraph?.lines.length) return [];
  text = markStyles(text, paragraph);
  const body = withoutMarker(text || "", paragraph);
  const bullet = body ? `${paragraph.marker.text} ` : ""; // pour le texte de l'export PDF
  if (body) {
    paragraph = hung(paragraph);
    text = body;
  }
  // Formules, code… : recopiés en image depuis la page quand c'est possible,
  // sinon remis en texte.
  const chips = formulaChips(pState, paragraph);
  text = (text || "").replace(MARK_RE, (mark, i) => (chips[Number(i)] ? mark : plainText(mark, paragraph)));

  // `loose` : ligne reconnue par OCR dont on n'a que la boîte des mots (pas
  // de corps ni de ligne de base fiables) — elle englobe hampes et jambages.
  const loose = Boolean(paragraph.scanned && !paragraph.exact);
  const look = paragraphLook(pState, paragraph);
  const bold = paragraph.bold || looksBold(paragraph, page);
  const baseSize = median(paragraph.lines.map((line) => line.height)) * (loose ? 0.84 : 0.97);
  if (!bold) text = embolden(text, paragraph.boldLead);
  const layout = compose(paragraph, page, text, baseSize, bold, chips);
  const chipScale = layout.size / baseSize;
  const font = fontSpec(paragraph, layout.size, bold);

  const unit = measureAs(paragraph, layout.size, bold);
  const drawnFont = measureCtx.font;
  const fonts = styledFonts;
  const metrics = measureCtx.measureText("Hg");
  const ascent = metrics.fontBoundingBoxAscent * unit || layout.size * 0.8;
  const descent = metrics.fontBoundingBoxDescent * unit || layout.size * 0.2;
  const lastWithText = layout.lines.reduce((acc, line, i) => (line.text ? i : acc), 0);
  const ops = [];

  layout.slots.forEach((slot, i) => {
    const content = layout.lines[i];
    if (slot.extra && !content.text) return; // ligne supplémentaire inutilisée : rien à masquer

    let { padTop, height } = coverBox(slot, loose);
    // Un trait, un cadre ou une image passe juste sous la ligne : le cache
    // s'arrête avant, pour ne pas l'entamer.
    const limit = slot.extra ? null : look.tightBelow?.[i];
    if (limit != null) height = slot.height + padTop + Math.max(0, limit - 0.5);
    const background = slot.bare ? "transparent" : look.backgrounds[Math.min(i, look.backgrounds.length - 1)];
    // Le cache couvre toujours toute la ligne d'origine, et s'élargit si la
    // traduction va plus loin.
    const textWidth = Math.min(content.width, slot.maxWidth);
    const textLeft = layout.centered ? slot.center - textWidth / 2 : slot.left;
    const coverLeft = slot.extra ? textLeft : Math.min(slot.left, textLeft);
    const coverRight = Math.max(slot.extra ? textLeft : slot.left + slot.width, textLeft + textWidth);
    const op = {
      left: coverLeft - 2,
      top: slot.top - padTop,
      width: coverRight - coverLeft + 4,
      height,
      background,
      // Fond non uni (scan, photo) : bords estompés, pas de rectangle net.
      blur: look.uneven && !slot.bare ? Math.max(2, slot.height * 0.3) : 0,
      color: look.color,
      font,
      styledFonts: fonts,
      bold: Boolean(bold),
      italic: Boolean(paragraph.italic),
      drawnFont, // pour un canvas : à peindre à l'échelle `unit`
      unit,
      optical: optical ? drawnSize(layout.size) : 0,
      ascent,
      descent,
      text: content.text,
      textWidth,
      textLeft,
      // Même ligne de base que le texte d'origine.
      baseline: slot.top + slot.height * (loose ? 0.78 : 1),
      scaleX: 1,
      wordSpacing: 0,
      // Formules recopiées de l'original, à l'échelle du texte traduit.
      chips: content.text && /[\uE000\u2063\u2064]/u.test(content.text) ? chips : null,
      chipScale,
      plain: (i === 0 && content.text ? bullet : "") + (plainText(content.text, paragraph)?.replace(STYLE_MARKS, "") ?? ""),
    };
    if (content.text) {
      if (content.width > slot.maxWidth) {
        // Dernier recours : resserrer plutôt que déborder sur la page.
        op.scaleX = slot.maxWidth / content.width;
      } else if (!op.chips && paragraph.justified && !layout.centered && i < lastWithText && content.width > slot.maxWidth * 0.78) {
        // Paragraphe justifié à l'origine : la traduction l'est aussi.
        const gaps = content.text.split(" ").length - 1;
        if (gaps > 0) {
          op.wordSpacing = (slot.maxWidth - content.width) / gaps;
          op.textWidth = slot.maxWidth;
          op.width = Math.max(op.width, op.textLeft + op.textWidth - op.left + 2);
        }
      }
    }
    ops.push(op);
  });
  return ops;
}

/**
 * Une page, un corps : sans cela, un paragraphe dont la traduction s'allonge
 * était écrit en petit à côté d'un autre resté en grand. Les paragraphes de
 * même corps d'origine s'accordent sur une taille proche des plus petits,
 * sans jamais descendre pour cela sous 86 %. Retourne vrai si une taille change.
 */
export function evenSizes(pState, page, texts) {
  const groups = [];
  texts.forEach((text, i) => {
    const paragraph = pState.paragraphs[i];
    if (!text || !paragraph?.lines.length || paragraph.scanned) return;
    const own = hung(paragraph);
    paragraph.maxRatio = own.maxRatio = 1;
    const height = median(paragraph.lines.map((line) => line.height));
    const [op] = composeParagraph(pState, page, i, text).filter((o) => o.text);
    if (!op) return;
    const group = groups.find((g) => Math.abs(g.height - height) < g.height * 0.04 && g.kind === paragraph.kind && g.bold === paragraph.bold);
    const member = { paragraph, own, ratio: op.chipScale, weight: paragraph.text.length };
    if (group) group.members.push(member);
    else groups.push({ height, kind: paragraph.kind, bold: paragraph.bold, members: [member] });
  });
  let changed = false;
  groups.forEach(({ members }) => {
    // Seuls les vrais paragraphes décident ; un mot isolé, trop serré dans sa
    // case, ne rapetisse pas toute la page.
    const ratios = members.filter((m) => m.weight > 60).map((m) => m.ratio).sort((a, b) => a - b);
    if (ratios.length < 2) return;
    const common = Math.max(0.86, ratios[Math.floor(ratios.length / 4)]);
    if (common > 0.985) return;
    members.forEach((m) => {
      if (m.ratio <= common + 0.005) return;
      m.paragraph.maxRatio = m.own.maxRatio = common;
      changed = true;
    });
  });
  return changed;
}
