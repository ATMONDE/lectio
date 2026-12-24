// Export EPUB 3 : le document traduit pour une liseuse (Kobo, Kindle, Apple
// Livres…). Même analyse de page que la liseuse de Lectio : texte recomposé,
// formules, figures et tableaux en images. Écrit ici même, sans librairie.
import { LANGUAGES } from "./translate.js";
import { translateParagraphs, plainText } from "./protect.js";
import { drawPage, modelOfPage } from "./page-model.js";
import { layoutOf, translateOnPage, cropBlob, markedOriginal, median } from "./layout.js";
import { findEmphasis, styledPart, styledTranslation, styleOf } from "./emphasis.js";
import { formulaChips, splitMarked, chipOf } from "./full-doc-overlay.js";
import { releasePage } from "./pdf-viewer.js";
import { freeCanvas } from "./device.js";
import { writeZip } from "./zip.js";

const RENDER_WIDTH = 1500;
const MAX_BLOCKS = 60; // un chapitre trop long ralentit les vieilles liseuses

// XML : caractères spéciaux échappés, caractères de contrôle interdits retirés.
const xml = (text) =>
  String(text ?? "")
    .replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const STYLE = `body { line-height: 1.5; margin: 0 4%; }
h1 { font-size: 1.6em; line-height: 1.2; margin: 1.6em 0 0.8em; }
h2 { font-size: 1.2em; margin: 1.4em 0 0.5em; }
p { margin: 0 0 0.8em; }
p.small { font-size: 0.86em; }
p.item { margin-left: 1.4em; text-indent: -1.1em; }
p.o { color: #555; font-size: 0.9em; margin-bottom: 0.25em; }
h1.o, h2.o { color: #555; font-weight: normal; margin-bottom: 0.1em; }
h1.o + h1, h2.o + h2 { margin-top: 0; }
p.o + p { padding-left: 0.8em; border-left: 2px solid #3b5bff; }
em { font-style: italic; }
figure { margin: 1.2em 0; text-align: center; }
figure img { max-width: 100%; }
.cover { margin: 0; text-align: center; }
.cover img { max-width: 100%; max-height: 100%; }`;

const page = (title, lang, body) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${lang}" xml:lang="${lang}">
<head><title>${xml(title)}</title><link rel="stylesheet" type="text/css" href="style.css"/></head>
<body>${body}</body>
</html>`;

export class EpubWriter {
  constructor({ meta, from, to, bilingual }) {
    this.meta = meta || {};
    this.from = from;
    this.to = to;
    this.bilingual = bilingual;
    this.title = this.meta.title || "Document";
    this.images = []; // { name, blob }
    this.chapters = []; // { title, html, blocks }
    this.toc = []; // { title, file, id, level }
    this.pages = []; // { num, file }
    this.open = null; // paragraphe laissé ouvert en bas de page
  }

  chapter(title) {
    this.chapters.push({ title: title || this.title, html: "", blocks: 0 });
    return this.current;
  }

  get current() {
    return this.chapters[this.chapters.length - 1];
  }

  get file() {
    return `c${String(this.chapters.length).padStart(3, "0")}.xhtml`;
  }

  image(blob) {
    const name = `i${String(this.images.length + 1).padStart(4, "0")}.${blob.type === "image/jpeg" ? "jpg" : "png"}`;
    this.images.push({ name, blob });
    return name;
  }

  async inline(text, block) {
    const size = median(block.paragraph.lines.map((line) => line.height));
    let html = "";
    for (const part of splitMarked(text)) {
      const chip = chipOf(part, block.chips);
      const styled = styledPart(part);
      if (styled) {
        const { bold, italic } = styleOf(styled.marks, false, block.paragraph.italic);
        const own = `<span style="font-weight:${bold ? "bold" : "normal"};font-style:${italic ? "italic" : "normal"}">${xml(styled.word)}</span>`;
        html += block.look === "title" || block.look === "heading" ? xml(styled.word) : own;
        continue;
      }
      if (!chip) {
        html += xml(plainText(part, block.paragraph));
        continue;
      }
      chip.epub ||= this.image(await new Promise((resolve) => chip.canvas.toBlob(resolve, "image/png")));
      const em = (value) => `${(value / size).toFixed(3)}em`;
      html += `<img src="${chip.epub}" alt="${xml(plainText(part, block.paragraph))}" style="height:${em(chip.h)};width:${em(chip.w)};vertical-align:${em(chip.above - chip.h)}"/>`;
    }
    return html;
  }

  async addPage({ doc, num, onEngineNeeded, alive }) {
    const pdfPage = await doc.getPage(num);
    const scale = RENDER_WIDTH / pdfPage.getViewport({ scale: 1 }).width;
    const { canvas, ctx, viewport } = await drawPage(pdfPage, scale);
    try {
      const model = await modelOfPage({ doc, page: pdfPage, num, canvas, viewport, scale, lang: this.from, images: false });
      const pseudo = { paragraphs: model, canvas, outputScale: 1, width: canvas.width, height: canvas.height };
      const blocks = (await layoutOf({ page: pdfPage, model, canvas, ctx, scale })).map((item) =>
        item.type === "text" ? { ...item, chips: formulaChips(pseudo, item.paragraph) } : item
      );
      // Découpes d'origine d'abord : la traduction se peint ensuite dessus.
      const figures = blocks.filter((block) => block.type === "figure");
      for (const figure of figures) if (!figure.live || this.bilingual) figure.crop = await cropBlob(canvas, figure.box);
      const live = figures.filter((figure) => figure.live);
      if (live.length) {
        const boxes = await translateOnPage({ blocks: live, model, canvas, ctx, from: this.from, to: this.to, alive, onEngineNeeded });
        if (!boxes) return;
        for (const [i, figure] of live.entries()) figure.translated = await cropBlob(canvas, boxes[i]);
      }
      const texts = blocks.filter((block) => block.type === "text");
      const complete = await translateParagraphs(texts.map((block) => block.paragraph), this.from, this.to, {
        onEngineNeeded,
        wanted: alive,
        ahead: 5,
        onEach: (text, i) => {
          texts[i].translation = text ?? markedOriginal(texts[i].paragraph);
        },
      });
      if (!complete) return;
      await findEmphasis(texts.map((t) => t.paragraph), texts.map((t) => t.translation), this.from, this.to, alive);
      await this.write(num, blocks);
    } finally {
      freeCanvas(canvas);
      releasePage(pdfPage);
    }
  }

  async write(num, blocks) {
    let marker = `<span epub:type="pagebreak" role="doc-pagebreak" id="p${num}" aria-label="${num}"></span>`;
    const take = () => {
      const out = marker;
      if (marker) this.pages.push({ num, file: this.file });
      marker = "";
      return out;
    };
    // Une diapositive et son texte restent dans le même chapitre.
    const slide = blocks[0]?.look === "slide";
    const first = slide && blocks.find((block) => block.look === "title" || block.look === "heading");
    const slideTitle = first ? plainText(first.translation, first.paragraph) : "";
    for (const block of blocks) {
      const heading = block.look === "title" || block.look === "heading";
      const label = heading ? plainText(block.translation, block.paragraph) : "";
      const starts = slide ? block === blocks[0] : block.look === "title";
      if (!this.chapters.length || (starts && this.current.blocks > 0) || (this.current.blocks > MAX_BLOCKS && !this.open)) {
        this.close();
        this.chapter(slide ? slideTitle : label);
      }
      const { current } = this;
      current.blocks += 1;

      if (block.type === "figure") {
        this.close();
        for (const blob of [block.crop, block.translated].filter(Boolean)) {
          const kind = { table: "Tableau", slide: "Diapositive", code: "Code", formula: "Formule" }[block.look] || "Figure";
          const wide = block.look === "slide" ? "width:100%" : `width:${(block.box.width / block.body).toFixed(2)}em`;
          current.html += `<figure>${take()}<img src="${this.image(blob)}" alt="${kind}" style="${wide}"/></figure>\n`;
        }
        continue;
      }

      const translated = await this.inline(styledTranslation(block.translation, block.paragraph), block);
      if (heading) {
        this.close();
        const tag = block.look === "title" ? "h1" : "h2";
        const id = `t${this.toc.length + 1}`;
        this.toc.push({ title: label, file: this.file, id, level: tag === "h1" ? 1 : 2 });
        if (this.bilingual) current.html += `<${tag} class="o" lang="${this.from}">${await this.inline(markedOriginal(block.paragraph), block)}</${tag}>`;
        current.html += `<${tag} id="${id}">${take()}${translated}</${tag}>\n`;
        continue;
      }
      // Paragraphe coupé par un saut de page : la suite le rejoint.
      const continues = this.open && !this.bilingual && this.open !== num && /^\p{Ll}/u.test(plainText(block.translation, block.paragraph));
      if (continues) current.html += ` ${take()}${translated}`;
      else {
        this.close();
        if (this.bilingual) current.html += `<p class="o" lang="${this.from}">${await this.inline(markedOriginal(block.paragraph), block)}</p>`;
        const kind = block.look === "small" ? "small" : block.paragraph.marker ? "item" : "";
        current.html += `<p${kind && ` class="${kind}"`}>${take()}${block.paragraph.italic ? `<em>${translated}</em>` : translated}`;
      }
      this.open = null;
      const unfinished = block === blocks[blocks.length - 1] && !block.paragraph.italic && !/[.!?…:;»"”)]\s*$/u.test(block.paragraph.text);
      if (unfinished) this.open = num;
      else current.html += "</p>\n";
    }
  }

  close() {
    if (this.open) this.current.html += "</p>\n";
    this.open = null;
  }

  async finish() {
    if (!this.chapters.length) this.chapter();
    this.close();
    const lang = this.to;
    const files = this.chapters.map((chapter, i) => ({
      name: `c${String(i + 1).padStart(3, "0")}.xhtml`,
      text: page(chapter.title, lang, `\n${chapter.html}`),
    }));
    // Décodée à la main : la règle de sécurité du site interdit fetch("data:…").
    let cover = null;
    const [, type, data] = /^data:(image\/(?:png|jpeg));base64,(.+)$/s.exec(this.meta.cover || "") || [];
    if (data) cover = new Blob([Uint8Array.from(atob(data), (char) => char.charCodeAt(0))], { type });
    const coverName = cover && `cover.${cover.type === "image/png" ? "png" : "jpg"}`;
    const toc = this.toc.length ? this.toc : [{ title: this.title, file: files[0].name, id: "", level: 1 }];
    const href = (entry) => `${entry.file}${entry.id ? `#${entry.id}` : ""}`;
    const id = `urn:uuid:${/^[0-9a-f-]{36}$/i.test(this.meta.id || "") ? this.meta.id : crypto.randomUUID()}`;
    const title = `${this.title} (${this.bilingual ? "bilingue" : LANGUAGES[lang].label})`;

    const nav = page(
      title,
      lang,
      `<nav epub:type="toc" id="toc"><h1>Sommaire</h1><ol>${toc.map((e) => `<li><a href="${href(e)}">${xml(e.title)}</a></li>`).join("")}</ol></nav>
<nav epub:type="page-list" hidden=""><ol>${this.pages.map((p) => `<li><a href="${p.file}#p${p.num}">${p.num}</a></li>`).join("") || `<li><a href="${files[0].name}">1</a></li>`}</ol></nav>`
    );
    const ncx = `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head><meta name="dtb:uid" content="${id}"/></head>
<docTitle><text>${xml(title)}</text></docTitle><navMap>${toc
      .map((e, i) => `<navPoint id="n${i + 1}" playOrder="${i + 1}"><navLabel><text>${xml(e.title)}</text></navLabel><content src="${href(e)}"/></navPoint>`)
      .join("")}</navMap></ncx>`;
    const item = (itemId, name, type, props = "") => `<item id="${itemId}" href="${name}" media-type="${type}"${props}/>`;
    const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id" xml:lang="${lang}">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">${id}</dc:identifier><dc:title>${xml(title)}</dc:title><dc:language>${lang}</dc:language>
<meta property="dcterms:modified">${new Date().toISOString().slice(0, 19)}Z</meta>${cover ? '<meta name="cover" content="cover"/>' : ""}</metadata>
<manifest>${[
      item("nav", "nav.xhtml", "application/xhtml+xml", ' properties="nav"'),
      item("ncx", "toc.ncx", "application/x-dtbncx+xml"),
      item("css", "style.css", "text/css"),
      ...(cover ? [item("cover", coverName, cover.type, ' properties="cover-image"'), item("coverpage", "cover.xhtml", "application/xhtml+xml")] : []),
      ...files.map((f, i) => item(`c${i + 1}`, f.name, "application/xhtml+xml")),
      ...this.images.map((img, i) => item(`i${i + 1}`, img.name, img.blob.type)),
    ].join("\n")}</manifest>
<spine toc="ncx">${cover ? '<itemref idref="coverpage"/>' : ""}${files.map((_, i) => `<itemref idref="c${i + 1}"/>`).join("")}</spine>
</package>`;

    const asText = (name, text) => ({ name, blob: new Blob([text]) });
    return writeZip(
      [
        asText("mimetype", "application/epub+zip"), // premier, sans compression : exigé par le format
        asText(
          "META-INF/container.xml",
          '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'
        ),
        asText("OEBPS/content.opf", opf),
        asText("OEBPS/nav.xhtml", nav),
        asText("OEBPS/toc.ncx", ncx),
        asText("OEBPS/style.css", STYLE),
        ...(cover ? [{ name: `OEBPS/${coverName}`, blob: cover }, asText("OEBPS/cover.xhtml", page(title, lang, `<div class="cover"><img src="${coverName}" alt="Couverture"/></div>`))] : []),
        ...files.map((f) => asText(`OEBPS/${f.name}`, f.text)),
        ...this.images.map((img) => ({ name: `OEBPS/${img.name}`, blob: img.blob })),
      ],
      { type: "application/epub+zip" }
    );
  }
}
