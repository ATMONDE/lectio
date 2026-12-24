// Photo d'une page prise de travers : on retrouve les quatre coins de la
// feuille et on la remet à plat, comme un scanner. Si la feuille remplit la
// photo, seule la pente des lignes est corrigée. Au moindre doute, la photo
// reste telle quelle.
import { freeCanvas } from "./device.js";

const LOOK = 400; // la recherche se fait sur une petite copie

function smallGrey(canvas, longest) {
  const scale = Math.min(1, longest / Math.max(canvas.width, canvas.height));
  const small = document.createElement("canvas");
  small.width = Math.max(1, Math.round(canvas.width * scale));
  small.height = Math.max(1, Math.round(canvas.height * scale));
  const ctx = small.getContext("2d", { willReadFrequently: true });
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(canvas, 0, 0, small.width, small.height);
  const { width, height } = small;
  const { data } = ctx.getImageData(0, 0, width, height);
  const grey = new Uint8Array(width * height);
  for (let i = 0; i < grey.length; i += 1) grey[i] = 0.3 * data[i * 4] + 0.59 * data[i * 4 + 1] + 0.11 * data[i * 4 + 2];
  freeCanvas(small);
  return { grey, width, height, scale };
}

// Seuil qui sépare le mieux le clair du foncé (méthode d'Otsu).
function threshold(grey) {
  const count = new Float64Array(256);
  grey.forEach((v) => (count[v] += 1));
  const sum = count.reduce((total, n, v) => total + n * v, 0);
  let [below, sumBelow, best, at] = [0, 0, 0, 128];
  for (let v = 0; v < 256; v += 1) {
    below += count[v];
    sumBelow += v * count[v];
    const above = grey.length - below;
    if (!below || !above) continue;
    const gap = sumBelow / below - (sum - sumBelow) / above;
    const spread = below * above * gap * gap;
    if (spread > best) [best, at] = [spread, v];
  }
  return { at, gap: Math.sqrt(best) / grey.length };
}

// La plus grande zone claire d'un seul tenant : la feuille.
function sheetMask({ grey, width, height }, limit) {
  const label = new Int32Array(grey.length);
  const queue = new Int32Array(grey.length);
  let [best, bestSize] = [0, 0];
  for (let start = 0, id = 0; start < grey.length; start += 1) {
    if (label[start] || grey[start] <= limit) continue;
    id += 1;
    let [head, tail] = [0, 1];
    queue[0] = start;
    label[start] = id;
    while (head < tail) {
      const p = queue[head++];
      const x = p % width;
      for (const q of [x ? p - 1 : -1, x < width - 1 ? p + 1 : -1, p - width, p + width]) {
        if (q < 0 || q >= grey.length || label[q] || grey[q] <= limit) continue;
        label[q] = id;
        queue[tail++] = q;
      }
    }
    if (tail > bestSize) [best, bestSize] = [id, tail];
  }
  return { inside: (x, y) => label[y * width + x] === best, size: bestSize };
}

// Droite passant au mieux par des points, sans les écarts (doigt, pli).
function fitLine(points) {
  let kept = points;
  let line = null;
  for (let round = 0; round < 4; round += 1) {
    const n = kept.length;
    if (n < 8) return null;
    const mt = kept.reduce((s, p) => s + p.t, 0) / n;
    const mv = kept.reduce((s, p) => s + p.v, 0) / n;
    const slope = kept.reduce((s, p) => s + (p.t - mt) * (p.v - mv), 0) / (kept.reduce((s, p) => s + (p.t - mt) ** 2, 0) || 1);
    line = { slope, start: mv - slope * mt };
    const far = kept.map((p) => Math.abs(p.v - line.start - slope * p.t)).sort((a, b) => a - b);
    const allowed = Math.max(1.5, far[Math.floor(n * 0.7)] * 1.5);
    kept = kept.filter((p) => Math.abs(p.v - line.start - slope * p.t) <= allowed);
  }
  return kept.length >= points.length * 0.55 ? line : null;
}

/** Les coins de la feuille [haut-gauche, haut-droit, bas-droit, bas-gauche], ou null. */
export function findSheet(canvas) {
  const look = smallGrey(canvas, LOOK);
  const { width, height, scale } = look;
  const { at, gap } = threshold(look.grey);
  if (gap < 22) return null; // pas de vrai contraste entre la feuille et le fond
  const { inside, size } = sheetMask(look, at);
  if (size < width * height * 0.2) return null;

  const rough = [Infinity, -Infinity, -Infinity, Infinity];
  const corners = Array(4);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    if (!inside(x, y)) continue;
    if (x + y < rough[0]) [rough[0], corners[0]] = [x + y, { x, y }];
    if (x - y > rough[1]) [rough[1], corners[1]] = [x - y, { x, y }];
    if (x + y > rough[2]) [rough[2], corners[2]] = [x + y, { x, y }];
    if (x - y < rough[3]) [rough[3], corners[3]] = [x - y, { x, y }];
  }
  // Un bord précis vaut mieux qu'un coin : on relève chaque côté.
  const edge = (from, to, along, step) => {
    const points = [];
    const jumps = [];
    const [t0, t1] = [Math.min(from[along], to[along]), Math.max(from[along], to[along])];
    const margin = (t1 - t0) * 0.08;
    const end = along === "y" ? width : height;
    for (let t = Math.ceil(t0 + margin); t <= t1 - margin; t += 1) {
      for (let k = 0; k < end; k += 1) {
        const v = step > 0 ? k : end - 1 - k;
        if (!(along === "y" ? inside(v, t) : inside(t, v))) continue;
        points.push({ t, v });
        const [out, within] = [v - 3 * step, v + 3 * step].map((p) => (p < 0 || p >= end ? null : look.grey[along === "y" ? t * width + p : p * width + t]));
        if (out !== null) jumps.push(within - out);
        break;
      }
    }
    // Un vrai bord est net ; une ombre s'étale. Côté hors cadre : rien à voir.
    jumps.sort((a, b) => a - b);
    const seen = jumps.length > points.length / 2;
    if (seen && jumps[jumps.length >> 1] < 35) return null;
    const line = fitLine(points);
    return line && { ...line, seen };
  };
  const [tl, tr, br, bl] = corners;
  const [left, right, top, bottom] = [edge(tl, bl, "y", 1), edge(tr, br, "y", -1), edge(tl, tr, "x", 1), edge(bl, br, "x", -1)];
  const sides = [left, right, top, bottom];
  if (!sides.every(Boolean) || !sides.some((side) => side.seen)) return null;
  const cross = (side, level) => {
    const x = (side.start + side.slope * level.start) / (1 - side.slope * level.slope);
    return { x: x / scale, y: (level.start + level.slope * x) / scale };
  };
  const quad = [cross(left, top), cross(right, top), cross(right, bottom), cross(left, bottom)];

  const area = Math.abs(quad.reduce((sum, p, i) => sum + p.x * quad[(i + 1) % 4].y - quad[(i + 1) % 4].x * p.y, 0)) / 2;
  const whole = canvas.width * canvas.height;
  if (area < whole * 0.25 || size / scale ** 2 < area * 0.6) return null; // la zone claire n'est pas une feuille
  if (quad.some((p) => p.x < -canvas.width * 0.06 || p.x > canvas.width * 1.06 || p.y < -canvas.height * 0.06 || p.y > canvas.height * 1.06)) return null;
  const straight = quad.every((p, i) => {
    const [a, b] = [quad[(i + 3) % 4], quad[(i + 1) % 4]];
    const cos = ((a.x - p.x) * (b.x - p.x) + (a.y - p.y) * (b.y - p.y)) / (Math.hypot(a.x - p.x, a.y - p.y) * Math.hypot(b.x - p.x, b.y - p.y));
    return Math.abs(cos) < 0.45; // des angles entre 63 et 117°
  });
  if (!straight) return null;
  // Un cheveu en dedans : pas de liseré du fond sur les bords.
  const middle = { x: quad.reduce((s, p) => s + p.x, 0) / 4, y: quad.reduce((s, p) => s + p.y, 0) / 4 };
  return quad.map((p) => ({ x: p.x + (middle.x - p.x) * 0.012, y: p.y + (middle.y - p.y) * 0.012 }));
}

// Transformation qui envoie le rectangle (0,0)-(w,h) sur les quatre coins.
function projection([a, b, c, d], w, h) {
  const [dx1, dx2, sx] = [b.x - c.x, d.x - c.x, a.x - b.x + c.x - d.x];
  const [dy1, dy2, sy] = [b.y - c.y, d.y - c.y, a.y - b.y + c.y - d.y];
  const det = dx1 * dy2 - dx2 * dy1;
  const g = (sx * dy2 - dx2 * sy) / det;
  const k = (dx1 * sy - sx * dy1) / det;
  return [(b.x - a.x + g * b.x) / w, (d.x - a.x + k * d.x) / h, a.x, (b.y - a.y + g * b.y) / w, (d.y - a.y + k * d.y) / h, a.y, g / w, k / h];
}

function flatten(canvas, quad) {
  const far = (p, q) => Math.hypot(p.x - q.x, p.y - q.y);
  const width = Math.round(Math.max(far(quad[0], quad[1]), far(quad[3], quad[2])));
  const height = Math.round(Math.max(far(quad[0], quad[3]), far(quad[1], quad[2])));
  const source = canvas.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, canvas.width, canvas.height);
  const out = document.createElement("canvas");
  out.width = width;
  out.height = height;
  const ctx = out.getContext("2d", { willReadFrequently: true });
  const image = ctx.createImageData(width, height);
  const [m0, m1, m2, m3, m4, m5, m6, m7] = projection(quad, width, height);
  const [from, to, stride] = [source.data, image.data, source.width * 4];
  const [maxX, maxY] = [source.width - 1.001, source.height - 1.001];
  for (let y = 0, o = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1, o += 4) {
      const w = m6 * x + m7 * y + 1;
      const sx = Math.min(maxX, Math.max(0, (m0 * x + m1 * y + m2) / w));
      const sy = Math.min(maxY, Math.max(0, (m3 * x + m4 * y + m5) / w));
      const [x0, y0] = [sx | 0, sy | 0];
      const [fx, fy] = [sx - x0, sy - y0];
      const i = y0 * stride + x0 * 4;
      for (let c = 0; c < 3; c += 1) {
        const top = from[i + c] * (1 - fx) + from[i + 4 + c] * fx;
        const low = from[i + stride + c] * (1 - fx) + from[i + stride + 4 + c] * fx;
        to[o + c] = top * (1 - fy) + low * fy;
      }
      to[o + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
  return out;
}

/** Pente des lignes de texte, en degrés (0 si elle n'est pas nette). */
export function textSlope(canvas) {
  const { grey, width, height } = smallGrey(canvas, 800);
  // L'encre : nettement plus foncée que le voisinage, sur la même rangée.
  const ink = [];
  for (let y = 1; y < height - 1; y += 1) for (let x = 6; x < width - 6; x += 1) {
    const i = y * width + x;
    if (grey[i] < Math.max(grey[i - 6], grey[i + 6]) - 40) ink.push(x - width / 2, y - height / 2);
  }
  if (ink.length < 800) return 0;
  const score = (degrees) => {
    const tan = Math.tan((degrees * Math.PI) / 180);
    const rows = new Float64Array(height * 2);
    for (let i = 0; i < ink.length; i += 2) rows[Math.round(ink[i + 1] - ink[i] * tan + height)] += 1;
    return rows.reduce((sum, n, y) => (y ? sum + (n - rows[y - 1]) ** 2 : 0), 0);
  };
  let best = { angle: 0, value: score(0) };
  const level = best.value;
  for (const step of [1, 0.2]) {
    const middle = best.angle;
    const reach = step === 1 ? 12 : 1;
    for (let angle = middle - reach; angle <= middle + reach + 1e-9; angle += step) {
      const value = score(angle);
      if (value > best.value) best = { angle, value };
    }
  }
  return Math.abs(best.angle) >= 0.4 && Math.abs(best.angle) < 12 && best.value > level * 1.25 ? best.angle : 0;
}

function turn(canvas, degrees) {
  const out = document.createElement("canvas");
  out.width = canvas.width;
  out.height = canvas.height;
  const ctx = out.getContext("2d", { willReadFrequently: true });
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.translate(out.width / 2, out.height / 2);
  ctx.rotate((-degrees * Math.PI) / 180);
  ctx.drawImage(canvas, -canvas.width / 2, -canvas.height / 2);
  return out;
}

/** Rend un canvas redressé, ou le même s'il n'y a rien à corriger. */
export function straighten(canvas) {
  const quad = findSheet(canvas);
  if (quad) return flatten(canvas, quad);
  const slope = textSlope(canvas);
  return slope ? turn(canvas, slope) : canvas;
}
