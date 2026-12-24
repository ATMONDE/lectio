// Document LibreOffice (.odt) → blocs à composer (voir convert.js).
import { readZip } from "./zip.js";

const friendly = (message, cause) => Object.assign(new Error(message, { cause }), { friendly: true });
const UNREADABLE = "Ce document LibreOffice n'a pas pu être lu. S'il a un mot de passe, retire-le d'abord.";
const kids = (node, name) => (node ? [...node.children].filter((child) => child.localName === name) : []);
const kid = (node, ...path) => path.reduce((at, name) => kids(at, name)[0], node);
const attr = (node, name) => (node ? ([...node.attributes].find((a) => a.localName === name)?.value ?? null) : null);
const SUPER = "⁰¹²³⁴⁵⁶⁷⁸⁹";
const POINTS = { cm: 28.35, mm: 2.835, in: 72, pt: 1 };
const points = (length) => {
  const [, value, unit] = /^([\d.]+)(cm|mm|in|pt)$/u.exec(length || "") || [];
  return unit ? Number(value) * POINTS[unit] : undefined;
};
const letter = (n) => String.fromCharCode(97 + ((n - 1) % 26));

export async function readOdt(file) {
  const files = await readZip(file, { wanted: (name) => /^(?:content|styles)\.xml$|^Pictures\//u.test(name) }).catch((err) => {
    throw friendly(UNREADABLE, err);
  });
  const xml = async (name) => {
    const blob = files.get(name);
    const doc = blob && new DOMParser().parseFromString(await blob.text(), "application/xml");
    return doc && !doc.querySelector("parsererror") ? doc.documentElement : null;
  };
  const [root, common] = await Promise.all(["content.xml", "styles.xml"].map(xml));
  const body = kid(root, "body", "text");
  if (!body) throw friendly(UNREADABLE);

  const sheets = [kid(common, "styles"), kid(common, "automatic-styles"), kid(root, "automatic-styles")];
  const styles = new Map(sheets.flatMap((sheet) => kids(sheet, "style")).map((style) => [`${attr(style, "family")} ${attr(style, "name")}`, style]));
  const listStyles = new Map(sheets.flatMap((sheet) => kids(sheet, "list-style")).map((style) => [attr(style, "name"), style]));
  // Une propriété se cherche dans le style, puis dans ceux dont il hérite.
  const inherited = (family, name, read) => {
    for (let n = 0, style = styles.get(`${family} ${name}`); style && n < 12; n += 1, style = styles.get(`${family} ${attr(style, "parent-style-name")}`)) {
      const value = read(style);
      if (value != null) return value;
    }
    return null;
  };
  const lookOf = (family, name, base) => {
    const read = (property) => inherited(family, name, (style) => attr(kid(style, "text-properties"), property));
    const [weight, slope, place, display] = ["font-weight", "font-style", "text-position", "display"].map(read);
    return {
      ...base,
      ...(weight && { bold: weight === "bold" || Number(weight) >= 600 }),
      ...(slope && { italic: slope !== "normal" }),
      ...(place && { raised: /^(?:super|[1-9])/u.test(place) }),
      ...(display && { hidden: display === "none" }),
    };
  };
  const kindOf = (node, name) => {
    const names = [];
    inherited("paragraph", name, (style) => void names.push(attr(style, "name") || ""));
    if (names.includes("Title")) return "title";
    if (node.localName === "h") return `h${Math.min(3, Number(attr(node, "outline-level")) || 1)}`;
    if (names.some((n) => /^Quot/u.test(n))) return "quote";
    return names.some((n) => /^(?:Caption|Footnote)/u.test(n)) ? "note" : "body";
  };

  const notes = [];
  function readRuns(node, look, runs, after) {
    const put = (text) => text && !look.hidden && runs.push({ text: look.raised && /^\d+$/u.test(text) ? text.replace(/\d/gu, (d) => SUPER[d]) : text, bold: look.bold, italic: look.italic, url: look.url });
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        put(child.data.replace(/[\t\n\r ]+/gu, " "));
        continue;
      }
      const tag = child.localName;
      if (tag === "s") put(" ".repeat(Math.min(40, Number(attr(child, "c")) || 1)));
      else if (tag === "tab") put("   ");
      else if (tag === "line-break") put("\n");
      else if (tag === "a") {
        const url = attr(child, "href") || "";
        readRuns(child, { ...look, url: /^(?:https?:|mailto:)/iu.test(url) ? url : undefined }, runs, after);
      } else if (tag === "span") readRuns(child, lookOf("text", attr(child, "style-name"), look), runs, after);
      else if (tag === "note") {
        const sign = String(notes.length + 1).replace(/\d/gu, (d) => SUPER[d]);
        const inside = [{ text: `${sign} ` }];
        notes.push({ type: "text", kind: "note", runs: inside });
        kids(kid(child, "note-body"), "p").forEach((p) => readRuns(p, {}, inside, []));
        put(sign);
      } else if (tag === "frame") after.push(...readFrame(child));
      else if (child.nodeType === Node.ELEMENT_NODE && !/^(?:annotation|annotation-end|tracked-changes|bookmark.*|change.*)$/u.test(tag)) readRuns(child, look, runs, after);
    }
  }
  function readFrame(frame) {
    const box = kid(frame, "text-box");
    if (box) return readBlocks(box);
    const blob = kids(frame, "image").map((image) => files.get((attr(image, "href") || "").replace(/^\.\//u, ""))).find(Boolean);
    return blob ? [{ type: "image", blob, width: points(attr(frame, "width")) }] : [];
  }

  // Listes : la forme du numéro vient du style, à chaque niveau.
  function readList(list, level, inheritedStyle) {
    const styleName = attr(list, "style-name") || inheritedStyle;
    const shape = [...(listStyles.get(styleName)?.children || [])].find((child) => Number(attr(child, "level")) === level + 1);
    const format = shape?.localName === "list-level-style-number" ? attr(shape, "num-format") : null;
    let count = Number(attr(shape, "start-value")) || 1;
    return kids(list, "list-item").flatMap((item) => {
      count = Number(attr(item, "start-value")) || count;
      const number = /a/iu.test(format || "") ? letter(count) : String(count);
      const marker = format ? `${attr(shape, "num-prefix") || ""}${/A/u.test(format) ? number.toUpperCase() : number}${attr(shape, "num-suffix") ?? "."}` : "•";
      let first = true;
      return [...item.children].flatMap((child) => {
        if (child.localName === "list") return readList(child, level + 1, styleName);
        const blocks = readParagraph(child);
        blocks.filter((block) => block.type === "text").forEach((block) => {
          if (/^(?:title|h\d)$/u.test(block.kind)) return;
          block.level = level;
          block.marker = first ? marker : null;
          if (first) count += 1;
          first = false;
        });
        return blocks;
      });
    });
  }

  function readParagraph(node) {
    const name = attr(node, "style-name");
    const kind = kindOf(node, name);
    const runs = [];
    const after = [];
    // Le gras d'un titre vient déjà de sa mise en forme.
    readRuns(node, /^(?:title|h\d)$/u.test(kind) ? {} : lookOf("paragraph", name, {}), runs, after);
    const property = (key) => inherited("paragraph", name, (style) => attr(kid(style, "paragraph-properties"), key));
    const align = property("text-align");
    const blocks = property("break-before") === "page" ? [{ type: "break" }] : [];
    if (runs.some((run) => run.text.trim())) blocks.push({ type: "text", kind, runs, align: align === "center" ? "center" : /^(?:end|right)$/u.test(align || "") ? "right" : undefined });
    return [...blocks, ...after];
  }

  function readTable(table) {
    const rows = [...table.children].flatMap((node) => (node.localName === "table-row" ? [node] : /^table-(?:header-)?rows$/u.test(node.localName) ? kids(node, "table-row") : []));
    return rows.map((row) =>
      [...row.children].flatMap((cell) => {
        const runs = readBlocks(cell).flatMap((block, i) => [...(i ? [{ text: "\n" }] : []), ...(block.runs || block.rows?.flat(2) || [])]);
        const again = Math.min(12, Number(attr(cell, "number-columns-repeated")) || 1);
        return Array.from({ length: again }, () => runs);
      })
    );
  }

  function readBlocks(parent) {
    return [...parent.children].flatMap((node) => {
      const tag = node.localName;
      if (tag === "p" || tag === "h") return readParagraph(node);
      if (tag === "list") return readList(node, 0, null);
      if (tag === "table") return [{ type: "table", rows: readTable(node) }].filter(({ rows }) => rows.length);
      if (tag === "frame") return readFrame(node);
      if (tag === "table-of-content") return []; // Lectio refait le sommaire
      return /^(?:section|index-body|table-index|illustration-index|bibliography|alphabetical-index)$/u.test(tag) ? readBlocks(node) : [];
    });
  }

  const blocks = readBlocks(body);
  if (notes.length) blocks.push({ type: "rule" }, ...notes);
  return { title: "", blocks };
}
