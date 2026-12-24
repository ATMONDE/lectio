// Document Word (.docx) → blocs à composer (voir convert.js).
import { readZip } from "./zip.js";

const friendly = (message, cause) => Object.assign(new Error(message, { cause }), { friendly: true });
const kids = (node, name) => (node ? [...node.children].filter((child) => child.localName === name) : []);
const kid = (node, ...path) => path.reduce((at, name) => kids(at, name)[0], node);
const attr = (node, name) => {
  if (!node) return null;
  return [...node.attributes].find((a) => a.localName === name)?.value ?? null;
};
const isOn = (node) => Boolean(node) && !/^(?:0|false|off|none)$/u.test(attr(node, "val") || "");
const EMU = 12_700; // unités Word par point
const SUPER = "⁰¹²³⁴⁵⁶⁷⁸⁹";

export async function readDocx(file) {
  const files = await readZip(file, { wanted: (name) => /^word\/(?:(?:document|styles|numbering|footnotes)\.xml$|_rels\/document\.xml\.rels$|media\/)|^docProps\/core\.xml$/u.test(name) }).catch((err) => {
    throw friendly("Ce document Word n'a pas pu être lu. S'il a un mot de passe, retire-le d'abord.", err);
  });
  const xml = async (name) => {
    const blob = files.get(name);
    const doc = blob && new DOMParser().parseFromString(await blob.text(), "application/xml");
    return doc && !doc.querySelector("parsererror") ? doc.documentElement : null;
  };
  const [root, styleRoot, numberRoot, noteRoot, relRoot] = await Promise.all(["word/document.xml", "word/styles.xml", "word/numbering.xml", "word/footnotes.xml", "word/_rels/document.xml.rels"].map(xml));
  const body = kid(root, "body");
  if (!body) throw friendly("Ce fichier n'est pas un document Word lisible.");

  const rels = new Map(kids(relRoot, "Relationship").map((rel) => [rel.getAttribute("Id"), rel.getAttribute("Target") || ""]));
  const styles = new Map(kids(styleRoot, "style").map((style) => [attr(style, "styleId"), style]));
  // Une propriété se cherche dans le style, puis dans ceux dont il hérite.
  const inherited = (id, read) => {
    for (let n = 0, style = styles.get(id); style && n < 12; n += 1, style = styles.get(attr(kid(style, "basedOn"), "val"))) {
      const value = read(style);
      if (value != null) return value;
    }
    return null;
  };
  const kindOf = (id, props) => {
    const own = attr(kid(props, "outlineLvl"), "val");
    const level = own ?? inherited(id, (style) => attr(kid(style, "pPr", "outlineLvl"), "val"));
    const name = inherited(id, (style) => attr(kid(style, "name"), "val")?.toLowerCase() || null) || "";
    if (name === "title") return "title";
    if (level != null && Number(level) < 9) return `h${Math.min(3, Number(level) + 1)}`;
    const named = /^heading (\d)/u.exec(name);
    if (named) return `h${Math.min(3, Number(named[1]))}`;
    if (/quote/u.test(name)) return "quote";
    return /caption|footnote/u.test(name) ? "note" : "body";
  };

  // Listes : forme du numéro par liste et par niveau, et compteurs.
  const abstract = new Map(kids(numberRoot, "abstractNum").map((n) => [attr(n, "abstractNumId"), n]));
  const lists = new Map(kids(numberRoot, "num").map((n) => [attr(n, "numId"), abstract.get(attr(kid(n, "abstractNumId"), "val"))]));
  const counters = new Map();
  const roman = (n) => [[10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"]].reduce((out, [value, sign]) => {
    while (n >= value) {
      out += sign;
      n -= value;
    }
    return out;
  }, "");
  const write = (n, format) => {
    if (/letter/iu.test(format)) return format.startsWith("upper") ? String.fromCharCode(64 + ((n - 1) % 26) + 1) : String.fromCharCode(96 + ((n - 1) % 26) + 1);
    if (/roman/iu.test(format)) return format.startsWith("upper") ? roman(n).toUpperCase() : roman(n);
    return String(n);
  };
  const markerOf = (id, props) => {
    const own = kid(props, "numPr");
    const from = own || inherited(id, (style) => kid(style, "pPr", "numPr") || null);
    const numId = attr(kid(from, "numId"), "val");
    if (!numId || numId === "0" || !lists.get(numId)) return null;
    const level = Number(attr(kid(from, "ilvl"), "val") || 0);
    const shapes = kids(lists.get(numId), "lvl");
    const at = (n) => shapes.find((lvl) => Number(attr(lvl, "ilvl")) === n);
    const format = attr(kid(at(level), "numFmt"), "val") || "bullet";
    if (format === "bullet" || format === "none") return { marker: format === "none" ? null : "•", level };
    const counts = counters.get(numId) || [];
    counters.set(numId, counts);
    counts.length = Math.min(counts.length, level + 1);
    for (let n = 0; n <= level; n += 1) counts[n] ??= Number(attr(kid(at(n), "start"), "val") || 1) - (n === level ? 1 : 0);
    counts[level] += 1;
    const marker = (attr(kid(at(level), "lvlText"), "val") || `%${level + 1}.`).replace(/%(\d)/gu, (_, n) => write(counts[n - 1] || 1, attr(kid(at(n - 1), "numFmt"), "val") || "decimal"));
    return { marker, level };
  };

  const notes = [];
  const readRuns = (node, out, images, link) => {
    for (const child of node.children) {
      const tag = child.localName;
      if (tag === "r") {
        const props = kid(child, "rPr");
        if (isOn(kid(props, "vanish"))) continue;
        const styleId = attr(kid(props, "rStyle"), "val");
        const has = (name) => (kid(props, name) ? isOn(kid(props, name)) : Boolean(styleId && inherited(styleId, (style) => (kid(style, "rPr", name) ? isOn(kid(style, "rPr", name)) : null))));
        const look = { bold: has("b"), italic: has("i"), url: link };
        const raised = attr(kid(props, "vertAlign"), "val") === "superscript";
        readPieces(child, look, raised, out, images);
      } else if (tag === "hyperlink") {
        const url = rels.get(attr(child, "id")) || "";
        readRuns(child, out, images, /^(?:https?:|mailto:)/iu.test(url) ? url : undefined);
      } else if (tag === "oMath" || tag === "oMathPara") {
        const text = [...child.getElementsByTagNameNS("*", "t")].map((t) => t.textContent).join("");
        if (text) out.push({ text, italic: true });
      } else if (/^(?:ins|smartTag|sdt|sdtContent|fldSimple|moveTo|bdo|dir)$/u.test(tag)) readRuns(child, out, images, link);
      // (Texte supprimé ou déplacé en suivi des modifications : ignoré.)
    }
  };
  const readPieces = (run, look, raised, out, images) => {
    for (const piece of run.children) {
      const tag = piece.localName;
      if (tag === "t") {
        const text = piece.textContent;
        out.push({ ...look, text: raised && /^\d+$/u.test(text) ? text.replace(/\d/gu, (d) => SUPER[d]) : text });
      } else if (tag === "tab") out.push({ ...look, text: "   " });
      else if (tag === "noBreakHyphen") out.push({ ...look, text: "-" });
      else if (tag === "br" || tag === "cr") {
        if (attr(piece, "type") === "page") images.push({ type: "break" });
        else out.push({ ...look, text: "\n" });
      } else if (tag === "footnoteReference") {
        const note = kids(noteRoot, "footnote").find((n) => attr(n, "id") === attr(piece, "id"));
        if (!note) continue;
        const sign = String(notes.length + 1).replace(/\d/gu, (d) => SUPER[d]);
        const runs = [{ text: `${sign} ` }];
        notes.push({ type: "text", kind: "note", runs });
        kids(note, "p").forEach((p) => readRuns(p, runs, []));
        out.push({ text: sign });
      } else if (tag === "drawing" || tag === "pict" || tag === "AlternateContent" || tag === "object") {
        const place = tag === "AlternateContent" ? kid(piece, "Choice") || piece : piece;
        const blip = place.getElementsByTagNameNS("*", "blip")[0] || place.getElementsByTagNameNS("*", "imagedata")[0];
        const blob = blip && files.get(`word/${(rels.get(attr(blip, "embed") || attr(blip, "id")) || "").replace(/^\/?word\//u, "")}`);
        const extent = place.getElementsByTagNameNS("*", "extent")[0];
        if (blob) images.push({ type: "image", blob, width: Number(attr(extent, "cx")) / EMU || undefined });
        // Zone de texte : son contenu suit le paragraphe.
        const box = place.getElementsByTagNameNS("*", "txbxContent")[0];
        if (box) images.push(...readBlocks(box));
      }
    }
  };

  function readBlocks(parent) {
    const blocks = [];
    for (const node of parent.children) {
      if (node.localName === "sdt") blocks.push(...readBlocks(kid(node, "sdtContent") || node));
      else if (node.localName === "p") {
        const props = kid(node, "pPr");
        const styleId = attr(kid(props, "pStyle"), "val");
        const runs = [];
        const after = [];
        readRuns(node, runs, after);
        if (isOn(kid(props, "pageBreakBefore"))) blocks.push({ type: "break" });
        if (runs.some((run) => run.text.trim())) {
          const align = attr(kid(props, "jc"), "val") ?? inherited(styleId, (style) => attr(kid(style, "pPr", "jc"), "val"));
          const kind = kindOf(styleId, props);
          const list = markerOf(styleId, props);
          const heading = /^(?:title|h\d)$/u.test(kind);
          if (heading && list?.marker && list.marker !== "•") runs.unshift({ text: `${list.marker} ` });
          blocks.push({ type: "text", kind, runs, align: /^(?:center|right|end)$/u.test(align || "") ? (align === "end" ? "right" : align) : undefined, ...(heading ? {} : list) });
        }
        blocks.push(...after);
      } else if (node.localName === "tbl") {
        const rows = kids(node, "tr").map((tr) =>
          kids(tr, "tc").flatMap((cell) => {
            const inside = readBlocks(cell).flatMap((block, i) => [...(i ? [{ text: "\n" }] : []), ...(block.runs || block.rows?.flat(2) || [])]);
            const span = Math.min(12, Number(attr(kid(cell, "tcPr", "gridSpan"), "val")) || 1);
            return [inside, ...Array.from({ length: span - 1 }, () => [])];
          })
        );
        if (rows.length) blocks.push({ type: "table", rows });
      }
    }
    return blocks;
  }

  const blocks = readBlocks(body);
  if (notes.length) blocks.push({ type: "rule" }, ...notes);
  return { title: "", blocks };
}
