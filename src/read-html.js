// Pages HTML et livres EPUB → blocs à composer (voir convert.js).
import { readZip } from "./zip.js";
import { textOf } from "./read-text.js";

const SKIP = new Set(["script", "style", "noscript", "template", "head", "nav", "svg", "math", "iframe", "object", "form", "button", "select", "audio", "video"]);
const BLOCK = new Set(["p", "div", "section", "article", "main", "header", "footer", "aside", "figure", "figcaption", "blockquote", "pre", "li", "ul", "ol", "dl", "dt", "dd", "table", "hr", "h1", "h2", "h3", "h4", "h5", "h6", "address", "body"]);
const SUPER = "⁰¹²³⁴⁵⁶⁷⁸⁹";
const superscript = (text) => (/^\s*\[?\d{1,3}\]?\s*$/u.test(text) ? text.replace(/\D/gu, "").replace(/\d/gu, (d) => SUPER[d]) : text);

/** `imageOf(src)` : Blob de l'image, ou null. */
async function blocksOf(root, imageOf) {
  const blocks = [];
  let runs = [];
  const flush = (shape) => {
    const clean = [];
    runs.forEach((run) => {
      let { text } = run;
      if (shape.kind !== "code") {
        text = text.replace(/[^\S\n\u00a0]+/gu, " ");
        if (!clean.length || /\s$/u.test(clean.at(-1).text)) text = text.replace(/^ +/u, "");
      }
      if (text) clean.push({ ...run, text });
    });
    runs = [];
    if (clean.some((run) => run.text.trim())) blocks.push({ type: "text", kind: "body", ...shape, runs: clean });
  };
  const walk = async (node, style, shape) => {
    for (const child of node.childNodes) {
      if (child.nodeType === 3 || child.nodeType === 4) {
        const text = shape.kind === "code" ? child.data : child.data.replace(/\s+/gu, (space) => (space.includes("\u00a0") ? "\u00a0" : " "));
        if (text) runs.push({ ...style, text: style.sup ? superscript(text) : text });
        continue;
      }
      if (child.nodeType !== 1) continue;
      const tag = child.localName;
      if (SKIP.has(tag) || child.hasAttribute("hidden")) {
        // Une image SVG de couverture ne contient souvent qu'une vraie image.
        const inner = tag === "svg" && child.querySelector("image");
        const blob = inner && (await imageOf(inner.getAttribute("href") || inner.getAttribute("xlink:href") || ""));
        if (blob) blocks.push({ type: "image", blob });
        continue;
      }
      if (tag === "br") {
        runs.push({ text: "\n" });
        continue;
      }
      if (tag === "img") {
        const blob = await imageOf(child.getAttribute("src") || "");
        if (blob) {
          flush(shape);
          blocks.push({ type: "image", blob, width: Number(child.getAttribute("width")) * 0.75 || undefined });
        }
        continue;
      }
      if (!BLOCK.has(tag)) {
        const next = { ...style };
        if (tag === "b" || tag === "strong") next.bold = true;
        if (tag === "i" || tag === "em" || tag === "cite" || tag === "dfn" || tag === "var") next.italic = true;
        if (tag === "code" || tag === "kbd" || tag === "samp") next.code = true;
        if (tag === "sup") next.sup = true;
        const css = child.getAttribute("style") || "";
        if (/font-weight:\s*(?:bold|[6-9]00)/iu.test(css)) next.bold = true;
        if (/font-style:\s*italic/iu.test(css)) next.italic = true;
        if (tag === "a" && /^(?:https?:|mailto:)/iu.test(child.getAttribute("href") || "")) next.url = child.getAttribute("href");
        await walk(child, next, shape);
        continue;
      }
      flush(shape);
      shape = shape.marker ? { ...shape, marker: undefined } : shape; // la puce ne sert qu'une fois
      if (tag === "hr") blocks.push({ type: "rule" });
      else if (tag === "table") {
        const rows = [];
        for (const tr of child.querySelectorAll("tr")) {
          if (tr.closest("table") !== child) continue;
          const row = [];
          for (const cell of tr.children) {
            const part = await blocksOf(cell, async () => null);
            const head = cell.localName === "th";
            row.push(part.flatMap((block, i) => [...(i ? [{ text: "\n" }] : []), ...(block.runs || [])]).map((run) => ({ ...run, bold: run.bold || head })));
            for (let extra = Math.min(12, Number(cell.getAttribute("colspan")) || 1); extra > 1; extra -= 1) row.push([]);
          }
          if (row.some((cell) => cell.length)) rows.push(row);
        }
        if (rows.length && Math.max(...rows.map((row) => row.length)) > 1) blocks.push({ type: "table", rows });
        else rows.forEach((row) => row.forEach((cell) => cell.length && blocks.push({ type: "text", kind: "body", runs: cell })));
      } else {
        const align = /text-align:\s*(center|right)/iu.exec(child.getAttribute("style") || "")?.[1] || (/center/iu.test(child.getAttribute("align") || "") ? "center" : shape.align);
        let next = { ...shape, align };
        if (/^h\d$/u.test(tag)) next = { ...next, kind: `h${Math.min(3, Number(tag[1]))}`, level: 0 };
        else if (tag === "blockquote") next.kind = "quote";
        else if (tag === "pre") next.kind = "code";
        else if (tag === "figcaption") next = { ...next, kind: "note", align: "center" };
        else if (tag === "ul" || tag === "ol") next = { ...next, list: tag, count: (Number(child.getAttribute("start")) || 1) - 1, level: shape.list ? (shape.level || 0) + 1 : 0 };
        else if (tag === "li" && shape.list) {
          shape.count += 1;
          next = { ...next, marker: shape.list === "ol" ? `${shape.count}.` : "•" };
        }
        await walk(child, style, next);
        flush(next);
      }
    }
  };
  const shape = { kind: "body" };
  await walk(root, {}, shape);
  flush(shape);
  // Blocs : seulement ce que la composition connaît.
  return blocks.map(({ list, count, ...block }) => block);
}

const dataImage = async (src) => {
  const [, type, data] = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/=\s]+)$/u.exec(src) || [];
  return data ? new Blob([Uint8Array.from(atob(data.replace(/\s/gu, "")), (c) => c.charCodeAt(0))], { type }) : null;
};

export async function readHtml(file) {
  // Document inerte : ni script exécuté, ni image demandée au réseau.
  const doc = new DOMParser().parseFromString(await textOf(file), "text/html");
  return { title: doc.title, blocks: await blocksOf(doc.querySelector("article, main") || doc.body, dataImage) };
}

export async function readEpub(file) {
  const unreadable = (message) => Object.assign(new Error(message), { friendly: true });
  const files = await readZip(file, { wanted: (name) => /\.(?:xml|opf|xhtml|html?|jpe?g|png|gif|webp)$/iu.test(name) }).catch((err) => {
    throw Object.assign(unreadable("Ce livre n'a pas pu être lu. Il est peut-être endommagé."), { cause: err });
  });
  const xml = async (name) => {
    const blob = files.get(name);
    return blob ? new DOMParser().parseFromString(await blob.text(), "application/xml") : null;
  };
  const tags = (doc, name) => [...(doc?.getElementsByTagNameNS("*", name) || [])];
  const lock = await xml("META-INF/encryption.xml");
  if (tags(lock, "CipherReference").some((ref) => /\.x?html?$/iu.test(ref.getAttribute("URI") || ""))) {
    throw unreadable("Ce livre est protégé (DRM) : seule l'application de la librairie peut l'ouvrir.");
  }
  const opfPath = tags(await xml("META-INF/container.xml"), "rootfile")[0]?.getAttribute("full-path");
  const opf = opfPath && (await xml(opfPath));
  if (!opf) throw unreadable("Ce livre n'a pas pu être lu. Il est peut-être endommagé.");
  const resolve = (from, href) => decodeURIComponent(new URL(href.split("#")[0], `http://x/${from.split("/").map(encodeURIComponent).join("/")}`).pathname.slice(1));
  const items = new Map(tags(opf, "item").map((item) => [item.getAttribute("id"), item]));
  const blocks = [];
  for (const ref of tags(opf, "itemref")) {
    const item = items.get(ref.getAttribute("idref"));
    if (!item || /\bnav\b/u.test(item.getAttribute("properties") || "")) continue;
    const path = resolve(opfPath, item.getAttribute("href") || "");
    const source = files.get(path);
    if (!source) continue;
    const text = await source.text();
    let doc = new DOMParser().parseFromString(text, "application/xhtml+xml");
    if (doc.querySelector("parsererror")) doc = new DOMParser().parseFromString(text, "text/html");
    const body = doc.querySelector("body");
    if (!body) continue;
    const part = await blocksOf(body, async (src) => {
      if (src.startsWith("data:")) return dataImage(src);
      try {
        return files.get(resolve(path, src)) || null;
      } catch {
        return null;
      }
    });
    if (part.length) blocks.push(...(blocks.length ? [{ type: "break" }] : []), ...part);
  }
  return { title: tags(opf, "title")[0]?.textContent || "", blocks };
}
