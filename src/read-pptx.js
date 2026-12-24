// Présentation PowerPoint (.pptx) → diapositives à dessiner (compose-slides.js).
//
// Une diapositive : { width, height, paper, title, shapes }, où chaque forme
// porte sa place (en points) et, selon le cas, un tracé, une image, un texte
// ou un tableau. Ce qui n'est pas écrit dans la diapositive vient de sa mise
// en page, puis du modèle, puis du thème.
import { readZip } from "./zip.js";
import { attr, friendly, kid, kids, xmlRoot } from "./xml.js";
import { paletteOf, pdfColor } from "./pptx-colors.js";
import { readChart } from "./pptx-charts.js";
import { outlineShape, textMargin } from "./pptx-shapes.js";

const EMU = 12_700; // unités PowerPoint par point
const UNREADABLE = "Cette présentation n'a pas pu être lue. Si elle a un mot de passe, retire-le d'abord.";
const IMAGE_TYPES = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", bmp: "image/bmp", webp: "image/webp", svg: "image/svg+xml" };
const share = (value, fallback = 0) => (value == null ? fallback : Number(value) / 100_000);
const letter = (n) => String.fromCharCode(97 + ((n - 1) % 26));

// « ../media/image1.png » vu depuis ppt/slides/ → ppt/media/image1.png
function resolve(from, target) {
  if (target.startsWith("/")) return target.slice(1);
  const path = from.split("/").slice(0, -1);
  target.split("/").forEach((part) => (part === ".." ? path.pop() : part !== "." && path.push(part)));
  return path.join("/");
}

export async function readPptx(file) {
  const files = await readZip(file, { wanted: (name) => /^ppt\/(?:presentation\.xml|_rels\/|slides\/|slideLayouts\/|slideMasters\/|theme\/|media\/|diagrams\/drawing|charts\/chart)/u.test(name) }).catch((err) => {
    throw friendly(UNREADABLE, err);
  });
  const parts = new Map();
  const part = (name) => {
    if (!parts.has(name)) parts.set(name, loadPart(files, name));
    return parts.get(name);
  };
  const deck = await part("ppt/presentation.xml");
  if (!deck.root) throw friendly(UNREADABLE);
  const size = kid(deck.root, "sldSz");
  const [width, height] = ["cx", "cy"].map((side) => Number(attr(size, side)) / EMU || 540);
  const names = kids(kid(deck.root, "sldIdLst"), "sldId").map((id) => deck.rel(relId(id))?.path);
  const slides = [];
  for (const name of names) {
    const slide = name && (await part(name));
    if (slide?.root && attr(slide.root, "show") !== "0") slides.push({ name, slide });
  }
  const pages = new Map(slides.map(({ name }, i) => [name, i + 1]));
  const read = [];
  for (const { slide } of slides) read.push(await new SlideReader({ files, part, deck, slide, pages, width, height }).read());
  if (!read.length) throw friendly("Cette présentation est vide.");
  return read;
}

// L'attribut r:id, à ne pas confondre avec l'attribut id.
const relId = (node) => [...(node?.attributes || [])].find((a) => /^(?:id|embed|link)$/u.test(a.localName) && a.namespaceURI?.includes("relationships"))?.value;

async function loadPart(files, name) {
  const root = await xmlRoot(files, name);
  const relRoot = await xmlRoot(files, name.replace(/([^/]+)$/u, "_rels/$1.rels"));
  const rels = new Map(
    kids(relRoot, "Relationship").map((rel) => {
      const target = rel.getAttribute("Target") || "";
      const outside = rel.getAttribute("TargetMode") === "External";
      return [rel.getAttribute("Id"), { url: outside ? target : null, path: outside ? null : resolve(name, target), type: rel.getAttribute("Type") || "" }];
    })
  );
  return { name, root, rel: (id) => rels.get(id), relOf: (type) => [...rels.values()].find((rel) => rel.type.endsWith(`/${type}`))?.path, relsOf: (type) => [...rels.values()].filter((rel) => rel.type.endsWith(`/${type}`)) };
}

class SlideReader {
  shapes = [];
  title = "";
  drawings = 0; // schémas SmartArt déjà placés

  constructor(context) {
    Object.assign(this, context);
  }

  async read() {
    const { slide, part } = this;
    this.layout = await part(slide.relOf("slideLayout") || "");
    this.master = await part(this.layout.relOf("slideMaster") || "");
    const theme = await part(this.master.relOf("theme") || "");
    this.palette = paletteOf(theme.root, this.master.root);
    const paper = await this.readBackground();
    this.paper = paper || [1, 1, 1];
    // Le décor d'abord : modèle, mise en page, puis la diapositive elle-même.
    const seen = (at) => attr(at.root, "showMasterSp") !== "0";
    if (seen(slide) && seen(this.layout)) await this.readTree(this.master, true);
    if (seen(slide)) await this.readTree(this.layout, true);
    await this.readTree(slide, false);
    return { width: this.width, height: this.height, paper: pdfColor(this.paper), title: this.title, shapes: this.shapes };
  }

  async readBackground() {
    for (const at of [this.slide, this.layout, this.master]) {
      const back = kid(at.root, "cSld", "bg");
      if (!back) continue;
      const own = kid(back, "bgPr");
      const image = this.imageOf(kid(own, "blipFill"), at);
      if (image) this.shapes.push({ x: 0, y: 0, w: this.width, h: this.height, image });
      return own ? this.palette.fillOf(own) : this.palette.colorOf(kid(back, "bgRef"));
    }
    return null;
  }

  readTree(at, decor) {
    return this.readGroup(kid(at.root, "cSld", "spTree"), at, decor, (box) => box);
  }

  async readGroup(group, at, decor, place) {
    for (const node of group?.children || []) {
      const tag = node.localName;
      if (tag === "grpSp") await this.readGroup(node, at, decor, this.groupPlace(node, place));
      else if (tag === "AlternateContent") {
        // Une formule a une image de secours, fidèle : on la préfère.
        const fallback = kid(node, "Fallback");
        const pictured = fallback?.getElementsByTagNameNS("*", "blip").length;
        await this.readGroup(pictured ? fallback : kid(node, "Choice") || fallback, at, decor, place);
      } else if (tag === "sp" || tag === "cxnSp") this.readShape(node, at, decor, place);
      else if (tag === "pic") this.readPicture(node, at, place);
      else if (tag === "graphicFrame") await this.readFrame(node, at, place);
    }
  }

  // Un groupe a ses propres coordonnées, ramenées dans celles de son cadre.
  groupPlace(node, place) {
    const xfrm = kid(node, "grpSpPr", "xfrm");
    const frame = readXfrm(xfrm);
    const inner = kid(xfrm, "chOff") && { x: Number(attr(kid(xfrm, "chOff"), "x")) / EMU, y: Number(attr(kid(xfrm, "chOff"), "y")) / EMU, w: Number(attr(kid(xfrm, "chExt"), "cx")) / EMU, h: Number(attr(kid(xfrm, "chExt"), "cy")) / EMU };
    if (!frame || !inner) return place;
    const [sx, sy] = [inner.w ? frame.w / inner.w : 1, inner.h ? frame.h / inner.h : 1];
    return (box) => place({ ...box, x: frame.x + (box.x - inner.x) * sx, y: frame.y + (box.y - inner.y) * sy, w: box.w * sx, h: box.h * sy });
  }

  // La même zone (titre, contenu…) dans la mise en page et dans le modèle.
  inheritedShapes(holder) {
    if (!holder) return [];
    const [type, idx] = [attr(holder, "type") || "body", attr(holder, "idx")];
    const same = { ctrTitle: "title", subTitle: "body", obj: "body" };
    const find = (at, match) =>
      kids(kid(at.root, "cSld", "spTree"), "sp").find((sp) => {
        const other = kid(sp, "nvSpPr", "nvPr", "ph");
        return other && match(other);
      });
    const typeOf = (other) => attr(other, "type") || "body";
    return [
      (idx && find(this.layout, (other) => attr(other, "idx") === idx)) || find(this.layout, (other) => typeOf(other) === type) || find(this.layout, (other) => (same[typeOf(other)] || typeOf(other)) === (same[type] || type) && type !== "body"),
      find(this.master, (other) => typeOf(other) === (same[type] || type)),
    ].filter(Boolean);
  }

  readShape(node, at, decor, place) {
    const holder = kid(node, "nvSpPr", "nvPr", "ph");
    if (decor && holder) return; // zone à remplir du modèle, pas un décor
    const inherited = this.inheritedShapes(holder);
    const properties = kid(node, "spPr");
    const xfrm = [node, ...inherited].map((sp) => kid(sp, "spPr", "xfrm")).find(Boolean);
    const frame = readXfrm(xfrm);
    if (!frame) return;
    const box = place(frame);
    const style = kid(node, "style");
    const image = this.imageOf(kid(properties, "blipFill"), at);
    if (image) this.shapes.push({ ...box, image });
    const base = (name) => (Number(attr(kid(style, name), "idx")) ? this.palette.colorOf(kid(style, name)) : null);
    const shown = [properties, ...inherited.map((sp) => kid(sp, "spPr"))];
    const fill = image ? null : shown.map((p) => this.palette.fillOf(p, null, this.paper)).find((f) => f !== undefined) ?? (shown.some((p) => kid(p, "noFill")) ? null : base("fillRef"));
    const line = shown.map((p) => kid(p, "ln")).find(Boolean);
    const lineColor = this.palette.fillOf(line, null, this.paper);
    const stroke = lineColor === undefined ? base("lnRef") : lineColor;
    if (fill || stroke) {
      const traced = outlineShape(properties, box, node.localName === "cxnSp" ? "line" : "rect");
      if (traced && (stroke || !traced.open)) this.shapes.push({ ...box, ops: traced.ops, fill: fill && !traced.open ? pdfColor(fill) : null, stroke: stroke ? pdfColor(stroke) : null, line: Number(attr(line, "w")) / EMU || 0.75 });
    }
    const body = kid(node, "txBody");
    if (!body) return;
    const text = this.readText(body, { at, inherited, holder, color: this.palette.colorOf(kid(style, "fontRef")) });
    if (!text) return;
    if (/^(?:title|ctrTitle)$/u.test(attr(holder, "type") || "")) this.title ||= text.paragraphs.map((p) => p.runs.map((r) => r.text).join("")).join(" ").replace(/\s+/gu, " ").trim();
    const margin = textMargin(properties);
    this.shapes.push({ turn: box.turn, x: box.x + box.w * margin, y: box.y + box.h * margin, w: box.w * (1 - 2 * margin), h: box.h * (1 - 2 * margin), text });
  }

  readPicture(node, at, place) {
    const frame = readXfrm(kid(node, "spPr", "xfrm") || this.inheritedShapes(kid(node, "nvPicPr", "nvPr", "ph")).map((sp) => kid(sp, "spPr", "xfrm")).find(Boolean));
    const image = this.imageOf(kid(node, "blipFill"), at);
    if (frame && image) this.shapes.push({ ...place(frame), image });
  }

  imageOf(fill, at) {
    const path = at.rel(relId(kid(fill, "blip")))?.path;
    const type = IMAGE_TYPES[/\.(\w+)$/u.exec(path || "")?.[1].toLowerCase()];
    const blob = type && this.files.get(path);
    if (!blob) return null; // dessin Windows (EMF, WMF) : illisible ici
    const cut = kid(fill, "srcRect");
    return { key: path, blob: new Blob([blob], { type }), crop: ["l", "t", "r", "b"].map((side) => Math.max(0, share(attr(cut, side)))) };
  }

  async readFrame(node, at, place) {
    const frame = readXfrm(kid(node, "xfrm"));
    const data = kid(node, "graphic", "graphicData");
    if (!frame || !data) return;
    const box = place(frame);
    const table = kid(data, "tbl");
    if (table) this.shapes.push({ ...box, table: this.readTable(table, at) });
    else if (/diagram/u.test(attr(data, "uri") || "")) {
      // SmartArt : PowerPoint garde le dessin tout fait à côté.
      const drawing = at.relsOf("diagramDrawing")[this.drawings++];
      const art = drawing && (await this.part(drawing.path));
      if (art?.root) await this.readGroup(kid(art.root, "spTree"), art, false, (inner) => place({ ...inner, x: inner.x + frame.x, y: inner.y + frame.y }));
    } else if (/chart/u.test(attr(data, "uri") || "")) await this.readChart(at.rel(relId(kid(data, "chart")))?.path, box);
  }

  async readChart(path, box) {
    const chart = path && readChart((await this.part(path)).root, this.palette);
    if (chart) this.shapes.push({ ...box, chart });
  }

  readTable(table, at) {
    const columns = kids(kid(table, "tblGrid"), "gridCol").map((col) => Number(attr(col, "w")) || 1);
    const styled = attr(kid(table, "tblPr"), "firstRow") === "1" && kid(table, "tblPr", "tableStyleId");
    const accent = styled ? this.palette.named("accent1") : null;
    const rows = kids(table, "tr").map((row, r) => ({
      height: Number(attr(row, "h")) || 1,
      cells: kids(row, "tc").map((cell) => {
        const own = this.palette.fillOf(kid(cell, "tcPr"), null, this.paper);
        const head = !r && accent && own === undefined;
        const hidden = attr(cell, "hMerge") === "1" || attr(cell, "vMerge") === "1";
        return {
          hidden,
          span: Number(attr(cell, "gridSpan")) || 1,
          fill: own ? pdfColor(own) : head ? pdfColor(accent) : null,
          text: hidden ? null : this.readText(kid(cell, "txBody"), { at, inherited: [], holder: null, color: head ? [1, 1, 1] : null, bold: Boolean(head), anchor: attr(kid(cell, "tcPr"), "anchor") }),
        };
      }),
    }));
    return { columns, rows };
  }

  readText(body, { at, inherited, holder, color, bold = false, anchor }) {
    const type = attr(holder, "type") || (holder ? "body" : "other");
    const bodies = [body, ...inherited.map((sp) => kid(sp, "txBody"))];
    const master = kid(this.master.root, "txStyles", /itle$/u.test(type) && type !== "subTitle" ? "titleStyle" : holder && !/^(?:dt|ftr|sldNum)$/u.test(type) ? "bodyStyle" : "otherStyle");
    const lists = [...bodies.map((b) => kid(b, "lstStyle")), master, kid(this.deck.root, "defaultTextStyle")];
    const frames = bodies.map((b) => kid(b, "bodyPr"));
    const option = (name) => frames.map((f) => attr(f, name)).find((v) => v != null);
    const fit = kid(frames[0], "normAutofit");
    const zoom = share(attr(fit, "fontScale"), 1);
    const tighter = share(attr(fit, "lnSpcReduction"));
    const counts = [];

    const paragraphs = kids(body, "p").map((p) => {
      const own = kid(p, "pPr");
      const level = Number(attr(own, "lvl")) || 0;
      const levels = [own, ...lists.map((list) => kid(list, `lvl${level + 1}pPr`) || kid(list, "defPPr"))].filter(Boolean);
      const first = (read) => {
        for (const at of levels) {
          const value = read(at);
          if (value != null) return value;
        }
        return null;
      };
      const lookOf = (props) => {
        const look = (read) => (props && read(props)) ?? first((node) => (kid(node, "defRPr") ? read(kid(node, "defRPr")) : null));
        const link = kid(props, "hlinkClick");
        const target = link && at.rel(relId(link));
        const ownColor = props && this.palette.fillOf(props);
        const tone = link ? null : ownColor || color || look((node) => this.palette.fillOf(node) || null);
        return {
          size: (Number(look((node) => attr(node, "sz"))) || 1800) / 100,
          bold: look((node) => attr(node, "b")) === "1" || bold,
          italic: look((node) => attr(node, "i")) === "1",
          caps: look((node) => attr(node, "cap")) === "all",
          raised: Number(attr(props, "baseline")) || 0,
          color: tone ? pdfColor(tone) : undefined,
          url: target?.url && /^(?:https?:|mailto:)/iu.test(target.url) ? target.url : undefined,
          page: target?.path ? this.pages.get(target.path) : undefined,
        };
      };
      const runs = [];
      [...p.children].forEach((child) => {
        if (/^(?:r|fld)$/u.test(child.localName)) {
          const { caps, raised, ...look } = lookOf(kid(child, "rPr"));
          const text = (kid(child, "t")?.textContent || "").replace(/[\v\t]/gu, "  ");
          runs.push({ ...look, text: raise(caps ? text.toLocaleUpperCase() : text, raised) });
        } else if (child.localName === "br") runs.push({ ...lookOf(kid(child, "rPr")), text: "\n" });
        else if (child.localName === "m") runs.push({ ...lookOf(null), italic: true, text: [...child.getElementsByTagNameNS("*", "t")].map((t) => t.textContent).join("") });
      });
      const written = runs.some((run) => run.text.trim());
      const end = lookOf(kid(p, "endParaRPr"));
      const size = Math.max(...(written ? runs.filter((run) => run.text.trim()).map((run) => run.size) : [end.size])) * zoom;
      const spacing = (name) => first((node) => kid(node, name));
      const gap = (node) => (kid(node, "spcPts") ? Number(attr(kid(node, "spcPts"), "val")) / 100 : share(attr(kid(node, "spcPct"), "val")) * size * 1.2);
      const lead = spacing("lnSpc");
      const [left, first_] = [Number(first((node) => attr(node, "marL"))) / EMU || 0, Number(first((node) => attr(node, "indent"))) / EMU || 0];
      return {
        runs,
        size,
        lead: kid(lead, "spcPts") ? Number(attr(kid(lead, "spcPts"), "val")) / 100 / size : 1.2 * Math.max(0.7, share(attr(kid(lead, "spcPct"), "val"), 1) - tighter),
        before: gap(spacing("spcBef")) * (zoom < 1 ? zoom : 1),
        after: gap(spacing("spcAft")),
        align: { ctr: "center", r: "right" }[first((node) => attr(node, "algn"))],
        left,
        first: left + first_,
        marker: written ? markerOf(first, level, counts) : null,
        tone: runs.find((run) => run.text.trim())?.color,
      };
    });
    if (!paragraphs.some((p) => p.runs.some((run) => run.text.trim()))) return null;
    const inset = [["lIns", 91_440], ["tIns", 45_720], ["rIns", 91_440], ["bIns", 45_720]].map(([name, usual]) => Number(option(name) ?? usual) / EMU);
    return { paragraphs, inset, anchor: anchor || option("anchor") || "t", wrap: option("wrap") !== "none", lean: { vert: 90, eaVert: 90, vert270: -90 }[option("vert")] || 0 };
  }
}

function markerOf(first, level, counts) {
  const node = first((at) => kid(at, "buNone") || kid(at, "buChar") || kid(at, "buAutoNum") || kid(at, "buBlip"));
  counts.length = Math.min(counts.length, level + 1);
  if (node?.localName !== "buAutoNum") counts[level] = undefined;
  if (!node || node.localName === "buNone") return null;
  if (node.localName !== "buAutoNum") return /^[-–—»>*]$/u.test(attr(node, "char") || "") ? attr(node, "char") : "•";
  counts[level] = (counts[level] ?? Number(attr(node, "startAt") || 1) - 1) + 1;
  const type = attr(node, "type") || "";
  const sign = /^alpha/u.test(type) ? letter(counts[level]) : String(counts[level]);
  return `${/ParenBoth$/u.test(type) ? "(" : ""}${/^alphaUc/u.test(type) ? sign.toUpperCase() : sign}${/Paren/u.test(type) ? ")" : "."}`;
}

const HIGH = "⁰¹²³⁴⁵⁶⁷⁸⁹";
const LOW = "₀₁₂₃₄₅₆₇₈₉";
const raise = (text, by) => (by && /^[\d\s]+$/u.test(text) ? text.replace(/\d/gu, (d) => (by > 0 ? HIGH : LOW)[d]) : text);

function readXfrm(node) {
  const [off, ext] = [kid(node, "off"), kid(node, "ext")];
  if (!off || !ext) return null;
  return { x: Number(attr(off, "x")) / EMU, y: Number(attr(off, "y")) / EMU, w: Number(attr(ext, "cx")) / EMU, h: Number(attr(ext, "cy")) / EMU, turn: Number(attr(node, "rot")) / 60_000 || 0, flipH: attr(node, "flipH") === "1", flipV: attr(node, "flipV") === "1" };
}
