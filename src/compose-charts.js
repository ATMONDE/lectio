// Dessine un graphique (pptx-charts.js) : barres, courbes, nuage ou secteurs.
import { fontOf, widthOf } from "./typeset.js";

const INK = "0.25 0.27 0.32";
const GRID = "0.85 0.86 0.88";
const plain = fontOf({ sans: true });
const bold = fontOf({ sans: true, bold: true });
const measure = (font, text, size) => widthOf(font, text) * size;
const short = (value) => String(Number(value.toPrecision(6)));

export function drawChart(page, { x, y, w, h, chart }) {
  const size = Math.max(8, Math.min(16, h / 16));
  const write = (text, at, baseline, { align = "left", font = plain } = {}) => {
    const wide = measure(font, text, size);
    page.items.push({ type: "text", text, font, size, x: at - (align === "center" ? wide / 2 : align === "right" ? wide : 0), y: baseline, color: INK, widthOf: (char) => widthOf(font, char) });
  };
  const path = (ops, look) => page.items.push({ type: "path", ops, ...look });
  const rect = (rx, ry, rw, rh, fill) => path([["m", rx, ry], ["l", rx + rw, ry], ["l", rx + rw, ry + rh], ["l", rx, ry + rh], ["h"]], { fill });
  let top = y + size * 0.6;
  if (chart.title) {
    write(chart.title, x + w / 2, top + size, { align: "center", font: bold });
    top += size * 2;
  }
  // Légende en bas : secteurs, ou plusieurs séries.
  const legend = chart.slices ? chart.names.map((name, i) => [name, chart.slices[i]]) : chart.series.length > 1 ? chart.series.map((s) => [s.name, s.color]) : [];
  const bottom = y + h - size * (legend.length ? 2 : 0.4);
  if (legend.length) {
    const widths = legend.map(([name]) => measure(plain, name, size) + size * 2.2);
    let at = x + Math.max(0, (w - widths.reduce((a, b) => a + b, 0)) / 2);
    legend.forEach(([name, color], i) => {
      if (at + widths[i] > x + w + size) return;
      rect(at, y + h - size * 1.3, size * 0.8, size * 0.8, color);
      write(name, at + size * 1.15, y + h - size * 0.55);
      at += widths[i];
    });
  }
  const area = { x, y: top, w, h: bottom - top };
  if (area.h < size * 3) return;
  if (chart.kind === "pie") drawSlices(chart, area, path);
  else drawAxes(chart, area, { size, write, path, rect });
}

function drawSlices({ series: [{ values }], slices }, { x, y, w, h }, path) {
  const total = values.reduce((sum, v) => sum + Math.max(0, v || 0), 0);
  if (!total) return;
  const [cx, cy, r] = [x + w / 2, y + h / 2, Math.min(w, h) * 0.46];
  let angle = -Math.PI / 2;
  values.forEach((value, i) => {
    const sweep = (Math.max(0, value || 0) / total) * 2 * Math.PI;
    const steps = Math.max(1, Math.ceil(sweep / 0.1));
    const rim = Array.from({ length: steps + 1 }, (_, n) => angle + (sweep * n) / steps);
    path([["m", cx, cy], ...rim.map((a) => ["l", cx + r * Math.cos(a), cy + r * Math.sin(a)]), ["h"]], { fill: slices[i], stroke: "1 1 1", width: 1 });
    angle += sweep;
  });
}

// Graduations rondes : 1, 2, 5, 10… environ cinq intervalles.
export function scaleOf(low, high) {
  const raw = (high - low || 1) / 5;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].find((n) => n * power >= raw * 0.999) * power;
  const [min, max] = [Math.floor(low / step) * step, Math.ceil(high / step) * step];
  return { min, max: max > min ? max : min + step, step };
}

function drawAxes({ kind, series, names, stacked, sideways }, { x, y, w, h }, { size, write, path, rect }) {
  const bars = kind === "bar";
  const count = Math.max(names.length, ...series.map((s) => s.values.length));
  const flat = series.flatMap((s) => s.values.filter(Number.isFinite));
  // Barres empilées : l'échelle suit les sommes.
  const sums = stacked && bars ? Array.from({ length: count }, (_, i) => [1, -1].map((sign) => series.reduce((sum, s) => sum + (sign * (s.values[i] || 0) > 0 ? s.values[i] : 0), 0))).flat() : flat;
  const scale = scaleOf(Math.min(0, ...sums), Math.max(0, ...sums));
  const ticks = Array.from({ length: Math.round((scale.max - scale.min) / scale.step) + 1 }, (_, i) => scale.min + i * scale.step);
  const xs = kind === "scatter" ? series.flatMap((s) => s.x.filter(Number.isFinite)) : [];
  const across = xs.length ? scaleOf(Math.min(...xs), Math.max(...xs)) : null;

  const labels = sideways ? names : ticks.map(short);
  const left = x + Math.min(w * 0.4, Math.max(0, ...labels.map((label) => measure(plain, label, size)))) + size * 0.8;
  const [right, floor] = [x + w - size, y + h - size * 1.7];
  const along = sideways ? right - left : floor - y;
  const place = (value) => (sideways ? left + ((value - scale.min) / (scale.max - scale.min)) * along : floor - ((value - scale.min) / (scale.max - scale.min)) * along);
  ticks.forEach((tick) => {
    const at = place(tick);
    path(sideways ? [["m", at, y], ["l", at, floor]] : [["m", left, at], ["l", right, at]], { stroke: tick === 0 ? INK : GRID, width: 0.6 });
    if (sideways) write(short(tick), at, floor + size * 1.3, { align: "center" });
    else write(short(tick), left - size * 0.5, at + size * 0.35, { align: "right" });
  });
  const slot = (sideways ? floor - y : right - left) / count;
  const middle = (i) => (sideways ? floor - (i + 0.5) * slot : left + (i + 0.5) * slot);
  // Trop de noms pour la place : un sur deux, un sur trois…
  const widest = sideways ? size * 1.3 : Math.max(1, ...names.map((name) => measure(plain, name, size) + size * 0.6));
  const every = Math.max(1, Math.ceil(widest / slot));
  if (!across) names.forEach((name, i) => {
    if (i % every) return;
    if (sideways) write(name, left - size * 0.5, middle(i) + size * 0.35, { align: "right" });
    else write(name, middle(i), floor + size * 1.3, { align: "center" });
  });
  else for (let v = across.min; v <= across.max + across.step / 2; v += across.step) write(short(v), left + ((v - across.min) / (across.max - across.min)) * (right - left), floor + size * 1.3, { align: "center" });

  if (bars) {
    const thick = (slot * 0.7) / (stacked ? 1 : series.length);
    const piled = Array.from({ length: count }, () => [0, 0]);
    series.forEach((s, n) =>
      s.values.forEach((value, i) => {
        if (!Number.isFinite(value)) return;
        const pile = piled[i];
        const from = stacked ? pile[value < 0 ? 1 : 0] : 0;
        if (stacked) pile[value < 0 ? 1 : 0] += value;
        const [a, b] = [place(from), place(from + value)].sort((p, q) => p - q);
        const side = middle(i) - slot * 0.35 + (stacked ? 0 : (sideways ? series.length - 1 - n : n) * thick);
        if (sideways) rect(a, side, b - a, thick, s.color);
        else rect(side, a, thick, b - a, s.color);
      })
    );
    return;
  }
  series.forEach((s) => {
    const points = s.values.map((value, i) => (Number.isFinite(value) ? [across ? left + ((s.x[i] - across.min) / (across.max - across.min)) * (right - left) : middle(i), place(value)] : null)).filter((p) => p && p.every(Number.isFinite));
    if (!across && points.length > 1) path(points.map((p, i) => [i ? "l" : "m", ...p]), { stroke: s.color, width: 2 });
    if (points.length <= 60) points.forEach(([px, py]) => rect(px - 2, py - 2, 4, 4, s.color));
  });
}
