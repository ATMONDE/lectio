// Graphique d'une présentation → { kind, stacked, title, names, series }.
import { attr, kid } from "./xml.js";
import { pdfColor } from "./pptx-colors.js";

const KINDS = { barChart: "bar", bar3DChart: "bar", lineChart: "line", line3DChart: "line", areaChart: "line", area3DChart: "line", scatterChart: "scatter", pieChart: "pie", pie3DChart: "pie", doughnutChart: "pie", ofPieChart: "pie" };
const all = (node, name) => (node ? [...node.getElementsByTagNameNS("*", name)] : []);
// Valeurs gardées par PowerPoint, à leur rang (une case vide n'est pas écrite).
function values(node) {
  const list = [];
  all(node, "pt").forEach((pt) => (list[Number(attr(pt, "idx"))] = kid(pt, "v")?.textContent ?? ""));
  return Array.from(list, (value) => value ?? "");
}
const numbers = (node) => values(node).map((value) => (value === "" ? null : Number(value)));

export function readChart(root, palette) {
  const area = kid(root, "chart", "plotArea");
  const plot = area && [...area.children].find((child) => KINDS[child.localName]);
  if (!plot) return null;
  const kind = KINDS[plot.localName];
  const accent = (i) => palette.named(`accent${(i % 6) + 1}`) || [0.31, 0.51, 0.74];
  const series = all(plot, "ser").map((node, i) => {
    const look = kid(node, "spPr");
    const own = (kind === "bar" ? null : palette.fillOf(kid(look, "ln"))) || palette.fillOf(look);
    return {
      name: values(kid(node, "tx"))[0] || "",
      x: kind === "scatter" ? numbers(kid(node, "xVal")) : null,
      values: numbers(kid(node, "val") || kid(node, "yVal")),
      color: pdfColor(own || accent(i)),
    };
  });
  if (!series.some((s) => s.values.some(Number.isFinite))) return null;
  const title = all(kid(root, "chart", "title"), "t").map((t) => t.textContent).join("");
  return {
    kind,
    sideways: attr(kid(plot, "barDir"), "val") === "bar",
    stacked: /tacked$/u.test(attr(kid(plot, "grouping"), "val") || ""),
    title: title || (series.length === 1 ? series[0].name : ""),
    names: values(kid(all(plot, "ser")[0], "cat")),
    series,
    slices: kind === "pie" ? Array.from({ length: series[0].values.length }, (_, i) => pdfColor(accent(i))) : null,
  };
}
