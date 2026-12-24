// Passages gardés (formules, code, adresses) dans une ligne traduite.
import { paragraphRanges } from "./protect.js";
import { measureCtx, FONT_STACKS, styledFonts } from "./overlay-compose.js";
import { styledPart, BOLD, ITALIC } from "./emphasis.js";

// ─── Formules recopiées de l'original ──────────────────────────────────
// Une formule, un bout de code, une adresse ne sont pas retapés dans la
// police de la traduction (symboles perdus, exposants aplatis) : leur image
// exacte est découpée sur la page d'origine et posée dans la ligne traduite,
// sur la même ligne de base, à l'échelle du texte. Les passages coupés sur
// deux lignes, trop larges, ou sans position connue (scans) restent en texte.

// Colonne la moins encrée autour de `x` (à `reach` près) ; à égalité, la plus proche.
function nearestGap(canvas, k, x, top, height, reach) {
  try {
    const sx = Math.max(0, Math.round((x - reach) * k));
    const sy = Math.max(0, Math.round(top * k));
    const w = Math.min(canvas.width - sx, Math.max(3, Math.round(reach * 2 * k)));
    const h = Math.min(canvas.height - sy, Math.max(1, Math.round(height * k)));
    const { data } = canvas.getContext("2d", { willReadFrequently: true }).getImageData(sx, sy, w, h);
    const paper = [data[0], data[1], data[2]];
    let best = null;
    for (let col = 0; col < w; col += 1) {
      let ink = 0;
      for (let row = 0; row < h; row += 1) {
        const i = (row * w + col) * 4;
        if (Math.abs(data[i] - paper[0]) + Math.abs(data[i + 1] - paper[1]) + Math.abs(data[i + 2] - paper[2]) > 90) ink += 1;
      }
      const far = Math.abs(col - w / 2);
      if (!best || ink < best.ink || (ink === best.ink && far < best.far)) best = { ink, far, col };
    }
    return best ? (sx + best.col + 0.5) / k : x;
  } catch {
    return x;
  }
}

export function formulaChips(pState, paragraph) {
  const canvas = pState.canvas;
  if (!canvas || !paragraph.boxes?.length) return [];
  if (paragraph._chips?.canvas === canvas && paragraph._chips.text === paragraph.text) return paragraph._chips.list;
  const ranges = paragraphRanges(paragraph);
  const maxWidth = Math.max(...paragraph.lines.map((line) => line.width));
  const k = pState.outputScale || 1;
  const list = ranges.map(([a, b]) => {
    const boxes = paragraph.boxes.filter((box) => box.b > a && box.a < b);
    if (!boxes.length) return null;
    const tallest = Math.max(...boxes.map((box) => box.height));
    const tops = boxes.map((box) => box.top);
    if (Math.max(...tops) - Math.min(...tops) > tallest * 0.75) return null; // sur deux lignes
    let x0 = Infinity;
    let x1 = -Infinity;
    // Début et fin exacts dans un mot coupé (« [12, » … « 14], ») : mesurés
    // sur les caractères, pas au prorata de leur nombre.
    boxes.forEach((box) => {
      const word = paragraph.text.slice(box.a, box.b);
      const at = (n) => {
        if (n <= 0) return 0;
        if (n >= word.length) return box.width;
        measureCtx.font = `${box.height}px ${FONT_STACKS[paragraph.kind] || FONT_STACKS.sans}`;
        const whole = measureCtx.measureText(word).width || 1;
        return (box.width * measureCtx.measureText(word.slice(0, n)).width) / whole;
      };
      x0 = Math.min(x0, box.left + at(a - box.a));
      x1 = Math.max(x1, box.left + at(b - box.a));
    });
    // Coupe au milieu d'un mot (« 14] » suivi d'une virgule) : ajustée au
    // blanc le plus proche, la police mesurée n'étant pas celle du PDF.
    const firstBox = boxes.find((box) => box.a < a && box.b > a);
    const lastBox = boxes.find((box) => box.a < b && box.b > b);
    const bandTop = Math.min(...tops);
    if (firstBox) x0 = nearestGap(canvas, k, x0, bandTop, tallest * 1.3, tallest * 0.22);
    if (lastBox) x1 = nearestGap(canvas, k, x1, bandTop, tallest * 1.3, tallest * 0.22);
    if (!(x1 > x0) || x1 - x0 > maxWidth * 0.6) return null;
    const main = boxes.filter((box) => box.height >= tallest * 0.85);
    const baseline = Math.max(...main.map((box) => box.top + box.height));
    const top = Math.min(...tops) - tallest * 0.14;
    const bottom = Math.max(baseline + tallest * 0.3, ...boxes.map((box) => box.top + box.height + tallest * 0.08));
    const sx = Math.max(0, Math.floor((x0 - 0.5) * k));
    const sy = Math.max(0, Math.floor(top * k));
    const sw = Math.min(canvas.width - sx, Math.ceil((x1 - x0 + 1) * k));
    const sh = Math.min(canvas.height - sy, Math.ceil((bottom - top) * k));
    if (sw < 1 || sh < 1) return null;
    try {
      const crop = document.createElement("canvas");
      crop.width = sw;
      crop.height = sh;
      crop.getContext("2d").drawImage(canvas, sx, sy, sw, sh, 0, 0, sw, sh);
      // `pad` : un peu d'air de chaque côté, comme une espace fine.
      return { canvas: crop, w: sw / k, h: sh / k, above: baseline - sy / k, pad: tallest * 0.08, url: null };
    } catch {
      return null;
    }
  });
  paragraph._chips = { canvas, text: paragraph.text, list };
  return list;
}

export function splitMarked(text) {
  return text.split(/(\uE000\d+\uE001|[\u2063\u2064]+[^\s\uE000\u2063\u2064]+)/u).filter(Boolean);
}

export function chipOf(part, chips) {
  const m = /^\uE000(\d+)\uE001$/u.exec(part);
  return m ? chips[Number(m[1])] : null;
}

export function measureMarked(word, chips, scale, unit) {
  if (!/[\uE000\u2063\u2064]/u.test(word)) return measureCtx.measureText(word).width * unit;
  return splitMarked(word).reduce((sum, part) => {
    const chip = chipOf(part, chips);
    const styled = styledPart(part);
    if (styled) {
      const font = measureCtx.font;
      measureCtx.font = styledFonts[styled.marks] || font;
      const width = measureCtx.measureText(styled.word).width * unit;
      measureCtx.font = font;
      return sum + width;
    }
    return sum + (chip ? (chip.w + 2 * chip.pad) * scale : measureCtx.measureText(part).width * unit);
  }, 0);
}

// À l'écran : texte et images de formules, alignés sur la ligne de base.
export function appendMarked(inner, op) {
  splitMarked(op.text).forEach((part) => {
    const chip = chipOf(part, op.chips);
    const styled = styledPart(part);
    if (styled) {
      const strong = document.createElement(styled.marks.includes(BOLD) ? "b" : "i");
      strong.style.fontWeight = op.bold !== styled.marks.includes(BOLD) ? "700" : "400";
      strong.style.fontStyle = op.italic !== styled.marks.includes(ITALIC) ? "italic" : "normal";
      strong.textContent = styled.word;
      inner.append(strong);
      return;
    }
    if (!chip) {
      inner.append(part);
      return;
    }
    chip.url ||= chip.canvas.toDataURL();
    const holder = document.createElement("span");
    holder.className = "overlay-chip";
    holder.style.width = `${chip.w * op.chipScale}px`;
    holder.style.margin = `0 ${chip.pad * op.chipScale}px`;
    const img = document.createElement("img");
    img.src = chip.url;
    img.alt = "";
    img.style.width = `${chip.w * op.chipScale}px`;
    img.style.height = `${chip.h * op.chipScale}px`;
    img.style.bottom = `${-(chip.h - chip.above) * op.chipScale}px`;
    holder.appendChild(img);
    inner.appendChild(holder);
  });
}

// Export PDF : même chose sur le canvas de la page.
function paintMarked(ctx, op) {
  const scale = op.chipScale / op.unit;
  let x = 0;
  splitMarked(op.text).forEach((part) => {
    const chip = chipOf(part, op.chips);
    const styled = styledPart(part);
    if (styled) {
      ctx.font = op.styledFonts[styled.marks] || op.drawnFont;
      ctx.fillText(styled.word, x, 0);
      x += ctx.measureText(styled.word).width;
      ctx.font = op.drawnFont;
      return;
    }
    if (!chip) {
      ctx.fillText(part, x, 0);
      x += ctx.measureText(part).width;
      return;
    }
    const w = chip.w * scale;
    const pad = chip.pad * scale;
    ctx.drawImage(chip.canvas, x + pad, -chip.above * scale, w, chip.h * scale);
    x += w + 2 * pad;
  });
}

/** Dessine les mêmes lignes sur un canvas (export PDF). */
export function paintParagraph(ctx, ops) {
  ops.forEach((op) => {
    ctx.save();
    ctx.fillStyle = op.background;
    if (op.blur) {
      ctx.shadowColor = op.background;
      ctx.shadowBlur = op.blur * 1.5;
    }
    ctx.fillRect(op.left, op.top, op.width, op.height);
    if (op.blur) ctx.fillRect(op.left, op.top, op.width, op.height); // seconde passe : cache bien opaque au centre
    ctx.restore();
  });
  ops.forEach((op) => {
    if (!op.text) return;
    ctx.save();
    ctx.font = op.drawnFont;
    ctx.fillStyle = op.color;
    ctx.textBaseline = "alphabetic";
    if (op.wordSpacing && "wordSpacing" in ctx) ctx.wordSpacing = `${op.wordSpacing / op.unit}px`;
    ctx.translate(op.textLeft, op.baseline);
    ctx.scale(op.unit * op.scaleX, op.unit);
    if (op.chips) paintMarked(ctx, op);
    else ctx.fillText(op.text, 0, 0);
    ctx.restore();
  });
}
