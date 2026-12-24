// Contours des formes d'une présentation → tracés du PDF (m, l, c, h).
import { attr, kid, kids } from "./xml.js";

const ROUND = 0.5523; // courbe de Bézier la plus proche d'un quart de cercle

// Formes courantes, en fractions de leur cadre.
const POLYGONS = {
  triangle: [[0.5, 0], [1, 1], [0, 1]],
  rtTriangle: [[0, 0], [1, 1], [0, 1]],
  diamond: [[0.5, 0], [1, 0.5], [0.5, 1], [0, 0.5]],
  flowChartDecision: [[0.5, 0], [1, 0.5], [0.5, 1], [0, 0.5]],
  parallelogram: [[0.2, 0], [1, 0], [0.8, 1], [0, 1]],
  trapezoid: [[0.2, 0], [0.8, 0], [1, 1], [0, 1]],
  hexagon: [[0.2, 0], [0.8, 0], [1, 0.5], [0.8, 1], [0.2, 1], [0, 0.5]],
  chevron: [[0, 0], [0.7, 0], [1, 0.5], [0.7, 1], [0, 1], [0.3, 0.5]],
  homePlate: [[0, 0], [0.75, 0], [1, 0.5], [0.75, 1], [0, 1]],
  rightArrow: [[0, 0.25], [0.65, 0.25], [0.65, 0], [1, 0.5], [0.65, 1], [0.65, 0.75], [0, 0.75]],
  leftArrow: [[1, 0.25], [0.35, 0.25], [0.35, 0], [0, 0.5], [0.35, 1], [0.35, 0.75], [1, 0.75]],
  downArrow: [[0.25, 0], [0.75, 0], [0.75, 0.65], [1, 0.65], [0.5, 1], [0, 0.65], [0.25, 0.65]],
  upArrow: [[0.25, 1], [0.75, 1], [0.75, 0.35], [1, 0.35], [0.5, 0], [0, 0.35], [0.25, 0.35]],
  leftRightArrow: [[0, 0.5], [0.2, 0], [0.2, 0.25], [0.8, 0.25], [0.8, 0], [1, 0.5], [0.8, 1], [0.8, 0.75], [0.2, 0.75], [0.2, 1]],
};
// Traits seuls : jamais remplis d'un aplat (accolades, crochets, arcs).
const OPEN = /^(?:line|.*Connector\d?|(?:left|right)(?:Brace|Bracket)|brac(?:e|ket)Pair|arc)$/u;

const polygon = (points) => [...points.map((p, i) => [i ? "l" : "m", ...p]), ["h"]];
const ellipse = () => {
  const [a, b] = [0.5 - ROUND / 2, 0.5 + ROUND / 2];
  return [["m", 1, 0.5], ["c", 1, b, b, 1, 0.5, 1], ["c", a, 1, 0, b, 0, 0.5], ["c", 0, a, a, 0, 0.5, 0], ["c", b, 0, 1, a, 1, 0.5], ["h"]];
};

function presetOps(name, { w, h }) {
  if (/^(?:ellipse|flowChartConnector)$/u.test(name)) return ellipse();
  if (POLYGONS[name]) return polygon(POLYGONS[name]);
  if (/^(?:roundRect|flowChartAlternateProcess|flowChartTerminator)$/u.test(name)) {
    const r = Math.min(w, h) * (name === "flowChartTerminator" ? 0.5 : 0.12);
    const [x, y] = [r / (w || 1), r / (h || 1)];
    const [i, j] = [x * (1 - ROUND), y * (1 - ROUND)];
    return [["m", x, 0], ["l", 1 - x, 0], ["c", 1 - i, 0, 1, j, 1, y], ["l", 1, 1 - y], ["c", 1, 1 - j, 1 - i, 1, 1 - x, 1], ["l", x, 1], ["c", i, 1, 0, 1 - j, 0, 1 - y], ["l", 0, y], ["c", 0, j, i, 0, x, 0], ["h"]];
  }
  if (name === "leftBrace" || name === "leftBracket") return [["m", 1, 0], ["c", 0.5, 0, 0.5, 0, 0.5, 0.1], ["l", 0.5, 0.42], ["l", name === "leftBrace" ? 0 : 0.5, 0.5], ["l", 0.5, 0.58], ["l", 0.5, 0.9], ["c", 0.5, 1, 0.5, 1, 1, 1]];
  if (name === "rightBrace" || name === "rightBracket") return [["m", 0, 0], ["c", 0.5, 0, 0.5, 0, 0.5, 0.1], ["l", 0.5, 0.42], ["l", name === "rightBrace" ? 1 : 0.5, 0.5], ["l", 0.5, 0.58], ["l", 0.5, 0.9], ["c", 0.5, 1, 0.5, 1, 0, 1]];
  if (OPEN.test(name)) return [["m", 0, 0], ["l", 1, 1]];
  return polygon([[0, 0], [1, 0], [1, 1], [0, 1]]);
}

function customOps(geometry) {
  const points = (node, w, h) => kids(node, "pt").flatMap((pt) => [Number(attr(pt, "x")) / w, Number(attr(pt, "y")) / h]);
  const ops = kids(kid(geometry, "pathLst"), "path").flatMap((path) => {
    const [w, h] = [Number(attr(path, "w")) || 1, Number(attr(path, "h")) || 1];
    return [...path.children].flatMap((step) => {
      const at = points(step, w, h);
      if (step.localName === "moveTo") return [["m", ...at]];
      if (step.localName === "lnTo") return [["l", ...at]];
      if (step.localName === "cubicBezTo" && at.length === 6) return [["c", ...at]];
      if (step.localName === "quadBezTo" && at.length === 4) return [["l", at[2], at[3]]];
      return step.localName === "close" ? [["h"]] : [];
    });
  });
  // Coordonnées calculées par formule, ou tracé incomplet : on s'abstient.
  return ops[0]?.[0] === "m" && ops.every((op) => op.slice(1).every(Number.isFinite)) ? ops : null;
}

/** Marge où le texte d'une forme arrondie ou pointue n'entre pas (part du cadre). */
export function textMargin(properties) {
  const name = attr(kid(properties, "prstGeom"), "prst") || "";
  if (/^(?:ellipse|flowChartConnector)$/u.test(name)) return 0.146;
  return /^(?:diamond|flowChartDecision)$/u.test(name) ? 0.25 : 0;
}

/** Tracé d'une forme posée dans son cadre : { ops, open }, ou null. */
export function outlineShape(properties, frame, fallback = "rect") {
  const custom = kid(properties, "custGeom");
  const name = attr(kid(properties, "prstGeom"), "prst") || fallback;
  const ops = custom ? customOps(custom) : presetOps(name, frame);
  if (!ops) return null;
  const { x, y, w, h, turn = 0, flipH, flipV } = frame;
  const [cos, sin] = [Math.cos((turn * Math.PI) / 180), Math.sin((turn * Math.PI) / 180)];
  const place = (px, py) => {
    const [dx, dy] = [((flipH ? 1 - px : px) - 0.5) * w, ((flipV ? 1 - py : py) - 0.5) * h];
    return [x + w / 2 + dx * cos - dy * sin, y + h / 2 + dx * sin + dy * cos];
  };
  const placed = ops.map(([op, ...p]) => [op, ...Array.from({ length: p.length / 2 }, (_, i) => place(p[i * 2], p[i * 2 + 1])).flat()]);
  return { ops: placed, open: !placed.some(([op]) => op === "h") };
}
