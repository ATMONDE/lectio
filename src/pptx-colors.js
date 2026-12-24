// Couleurs d'une présentation : thème, nuances et transparence → « r v b ».
import { attr, kid, kids } from "./xml.js";

const NAMED = { black: "000000", white: "FFFFFF", red: "FF0000", green: "008000", blue: "0000FF", yellow: "FFFF00", gray: "808080", orange: "FFA500" };
const channels = (hex) => [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);

// Les nuances se calculent sur la lumière, pas sur les valeurs écrites.
const toLight = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const fromLight = (v) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);

function toHsl([r, g, b]) {
  const [max, min] = [Math.max(r, g, b), Math.min(r, g, b)];
  const l = (max + min) / 2;
  const d = max - min;
  if (!d) return [0, 0, l];
  const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, d / (1 - Math.abs(2 * l - 1)), l];
}
function toRgb([h, s, l]) {
  const a = s * Math.min(l, 1 - l);
  return [0, 8, 4].map((n) => {
    const k = (n + h / 30) % 12;
    return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  });
}

/** Lit les couleurs d'une diapositive : son thème, et le nom que le modèle lui donne. */
export function paletteOf(theme, master) {
  const scheme = new Map([...(kid(theme, "themeElements", "clrScheme")?.children || [])].map((node) => [node.localName, node.firstElementChild]));
  const map = kid(master, "clrMap");

  /** Couleur d'un nœud qui en contient une : [r, v, b], ou null. */
  const colorOf = (holder, base = null, paper = [1, 1, 1]) => {
    const node = holder && [...holder.children].find((child) => /Clr$/u.test(child.localName));
    if (!node) return null;
    let rgb;
    if (node.localName === "srgbClr") rgb = channels(attr(node, "val") || "000000");
    else if (node.localName === "sysClr") rgb = channels(attr(node, "lastClr") || "000000");
    else if (node.localName === "prstClr") rgb = channels(NAMED[attr(node, "val")] || "808080");
    else if (node.localName === "schemeClr") {
      const name = attr(node, "val");
      if (name === "phClr") rgb = base;
      else {
        const found = scheme.get(attr(map, name) || name);
        rgb = found && channels(attr(found, "lastClr") || attr(found, "val") || "000000");
      }
    }
    if (!rgb) return null;
    const share = (name) => (kid(node, name) ? Number(attr(kid(node, name), "val")) / 100_000 : null);
    const [lumMod, lumOff, shade, tint, alpha] = ["lumMod", "lumOff", "shade", "tint", "alpha"].map(share);
    if (lumMod != null || lumOff != null) {
      const [h, s, l] = toHsl(rgb);
      rgb = toRgb([h, s, Math.max(0, Math.min(1, l * (lumMod ?? 1) + (lumOff ?? 0)))]);
    }
    if (shade != null) rgb = rgb.map((v) => fromLight(toLight(v) * shade));
    if (tint != null) rgb = rgb.map((v) => fromLight(1 - (1 - toLight(v)) * tint));
    if (alpha != null) rgb = rgb.map((v, i) => v * alpha + paper[i] * (1 - alpha));
    return rgb;
  };

  /** Remplissage d'une forme : couleur, null (aucun) ou undefined (non précisé). */
  const fillOf = (node, base, paper) => {
    if (!node) return undefined;
    if (kid(node, "noFill")) return null;
    if (kid(node, "solidFill")) return colorOf(kid(node, "solidFill"), base, paper);
    const gradient = kid(node, "gradFill", "gsLst");
    if (gradient) {
      // Un dégradé devient sa couleur moyenne.
      const stops = kids(gradient, "gs").map((stop) => colorOf(stop, base, paper)).filter(Boolean);
      return stops.length ? [0, 1, 2].map((i) => stops.reduce((sum, stop) => sum + stop[i], 0) / stops.length) : null;
    }
    if (kid(node, "pattFill")) return colorOf(kid(node, "pattFill", "bgClr"), base, paper);
    return undefined;
  };
  /** Couleur du thème par son nom (accent1…). */
  const named = (name) => {
    const found = scheme.get(name);
    return found ? channels(attr(found, "lastClr") || attr(found, "val") || "000000") : null;
  };
  return { colorOf, fillOf, named };
}

export const pdfColor = (rgb) => rgb.map((v) => Number(Math.max(0, Math.min(1, v)).toFixed(3))).join(" ");
