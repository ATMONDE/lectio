// Écrit un fichier PDF, octet par octet, sans bibliothèque.

// ─── Écriture du fichier PDF ───────────────────────────────────────────
// Format minimal et standard (PDF 1.4) : une image JPEG par page (filtre
// DCTDecode : le JPEG est inséré tel quel) + du texte invisible en
// Helvetica pour la recherche et le copier-coller.

const encoder = new TextEncoder();
const measureCtx = document.createElement("canvas").getContext("2d");

// Caractères hors Latin-1 présents dans l'encodage WinAnsi des PDF.
const WIN_ANSI = { "€": 0x80, "…": 0x85, "Œ": 0x8c, "‘": 0x91, "’": 0x92, "“": 0x93, "”": 0x94, "–": 0x96, "—": 0x97, "œ": 0x9c, "Ÿ": 0x9f };

const WIN_ANSI_CHARS = new Map(Object.entries(WIN_ANSI).map(([char, code]) => [code, char]));

const inWinAnsi = (char) => {
  const code = char.codePointAt(0);
  return code < 0x80 || (code >= 0xa0 && code <= 0xff) || char in WIN_ANSI;
};
const isWinAnsi = (text) => [...text].every(inWinAnsi);
const utf16Hex = (text) => Array.from({ length: text.length }, (_, i) => text.charCodeAt(i).toString(16).padStart(4, "0")).join("");

// Titre du document : en Unicode dès qu'une lettre sort de l'encodage simple.
function pdfTitle(text) {
  return isWinAnsi(text) ? pdfHexString(text) : `<feff${utf16Hex(text)}>`;
}

// Correspondance caractère → Unicode de la police F2, où le code d'un
// caractère EST son numéro Unicode (russe, grec… : cherchable et copiable).
function unicodeMap() {
  const rows = Array.from({ length: 256 }, (_, i) => {
    const high = i.toString(16).padStart(2, "0");
    return `<${high}00> <${high}ff> <${high}00>`;
  });
  let ranges = "";
  for (let i = 0; i < rows.length; i += 100) {
    const part = rows.slice(i, i + 100);
    ranges += `${part.length} beginbfrange\n${part.join("\n")}\nendbfrange\n`;
  }
  return `/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /Lectio-Unicode def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <ffff>\nendcodespacerange\n${ranges}endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend`;
}

// Adresse déjà encodée ou non : jamais encodée deux fois.
function decodeSafe(url) {
  try {
    return decodeURI(url);
  } catch {
    return url;
  }
}

function pdfHexString(text) {
  let hex = "";
  for (const char of text) {
    const code = char.codePointAt(0);
    const byte = code < 0x80 || (code >= 0xa0 && code <= 0xff) ? code : WIN_ANSI[char] ?? 0x3f;
    hex += byte.toString(16).padStart(2, "0");
  }
  return `<${hex}>`;
}

const num = (value) => Number(value.toFixed(2));

// Un élément tourné (`turn` : degrés, centre, retournement) reçoit son repère.
function turned(content, { angle, x, y, flipH, flipV }, heightPt) {
  const [cos, sin] = [Math.cos((angle * Math.PI) / 180), Math.sin((angle * Math.PI) / 180)];
  const [h, v] = [flipH ? -1 : 1, flipV ? -1 : 1];
  const [a, b, c, d] = [cos * h, -sin * h, sin * v, cos * v];
  const up = heightPt - y;
  return `q ${[a, b, c, d].map((n) => Number(n.toFixed(5))).join(" ")} ${num(x - a * x - c * up)} ${num(up - b * x - d * up)} cm\n${content}Q\n`;
}

export class PdfWriter {
  constructor() {
    this.chunks = [];
    this.length = 0;
    this.offsets = []; // offsets[n] = position de l'objet n
    this.pageRefs = [];
    this.pageOf = new Map(); // page d'origine → sa page (traduite) dans ce fichier
    this.links = []; // écrits à la fin, quand toutes les pages sont connues
    this.outline = [];
    this.fonts = new Map();
    this.images = new Map();
    this.nextId = 8; // 1 = catalogue, 2 = arbre des pages, 3 à 7 = polices
    this.write("%PDF-1.4\n%\xe2\xe3\xcf\xd3\n", true);
  }

  write(data, binaryString = false) {
    let bytes = data;
    if (typeof data === "string") {
      bytes = binaryString ? Uint8Array.from(data, (c) => c.charCodeAt(0)) : encoder.encode(data);
    }
    this.chunks.push(bytes);
    this.length += bytes.length;
  }

  object(id, body, stream) {
    this.offsets[id] = this.length;
    this.write(`${id} 0 obj\n${body}\n`);
    if (stream) {
      this.write("stream\n");
      this.write(stream);
      this.write("\nendstream\n");
    }
    this.write("endobj\n");
  }

  addPage({ widthPt, heightPt, widthPx, heightPx, jpeg, scale, textOps, links = [], num: source }) {
    const imageId = this.nextId;
    const contentId = this.nextId + 1;
    const pageId = this.nextId + 2;
    this.nextId += 3;

    this.object(
      imageId,
      `<< /Type /XObject /Subtype /Image /Width ${widthPx} /Height ${heightPx} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>`,
      jpeg
    );

    let content = `q ${num(widthPt)} 0 0 ${num(heightPt)} 0 0 cm /Im0 Do Q\n`;
    textOps.forEach((op) => {
      const size = parseFloat(/(\d+(?:\.\d+)?)px/.exec(op.font)?.[1] || "10") / scale;
      // Étire le texte invisible à la largeur réelle de la ligne visible,
      // pour que la sélection tombe au bon endroit.
      measureCtx.font = `${size}px Helvetica, Arial, sans-serif`;
      const simple = isWinAnsi(op.text);
      // Police Unicode (F2) : chaque caractère y mesure un demi-corps.
      const natural = simple ? measureCtx.measureText(op.text).width || 1 : op.text.length * size * 0.5;
      const stretch = Math.max(40, Math.min(250, ((op.textWidth / scale) / natural) * 100));
      const x = op.textLeft / scale;
      const y = heightPt - op.baseline / scale;
      content += `BT 3 Tr /${simple ? "F1" : "F2"} ${num(size)} Tf ${num(stretch)} Tz 1 0 0 1 ${num(x)} ${num(y)} Tm ${simple ? pdfHexString(op.text) : `<${utf16Hex(op.text)}>`} Tj ET\n`;
    });
    const contentBytes = encoder.encode(content);
    this.object(contentId, `<< /Length ${contentBytes.length} >>`, contentBytes);

    this.addPageObject({ pageId, contentId, widthPt, heightPt, links, source, resources: `/XObject << /Im0 ${imageId} 0 R >> /Font << /F1 3 0 R /F2 4 0 R >>` });
  }

  addPageObject({ pageId, contentId, widthPt, heightPt, links, source, resources }) {
    const annots = links.flatMap((link) =>
      link.boxes.map((box) => {
        const id = this.nextId++;
        this.links.push({ id, link, rect: [box.left, heightPt - box.bottom, box.right, heightPt - box.top].map(num).join(" ") });
        return `${id} 0 R`;
      })
    );
    this.object(
      pageId,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${num(widthPt)} ${num(heightPt)}] /Resources << ${resources} >> /Contents ${contentId} 0 R${annots.length ? ` /Annots [${annots.join(" ")}]` : ""} >>`
    );
    if (source) this.pageOf.set(source, `${pageId} 0 R`);
    this.pageRefs.push(`${pageId} 0 R`);
  }

  writeLinks() {
    this.links.forEach(({ id, link, rect }) => {
      const page = link.page && this.pageOf.get(link.page);
      // Page hors de l'extrait exporté : le lien reste, sans effet.
      const action = link.url ? ` /A << /S /URI /URI ${pdfHexString(encodeURI(decodeSafe(link.url)))} >>` : page ? ` /Dest [${page} /Fit]` : "";
      this.object(id, `<< /Type /Annot /Subtype /Link /Rect [${rect}] /Border [0 0 0]${action} >>`);
    });
  }

  /** Signets ; retourne le numéro de l'objet racine, ou null. */
  writeOutline() {
    if (!this.outline.length) return null;
    const root = this.nextId++;
    const write = (items, parent) => {
      const ids = items.map(() => this.nextId++);
      items.forEach((item, i) => {
        const inner = item.items.length ? write(item.items, ids[i]) : null;
        const near = `${i ? ` /Prev ${ids[i - 1]} 0 R` : ""}${i < ids.length - 1 ? ` /Next ${ids[i + 1]} 0 R` : ""}`;
        const below = inner ? ` /First ${inner[0]} 0 R /Last ${inner.at(-1)} 0 R /Count -${item.items.length}` : "";
        this.object(ids[i], `<< /Title ${pdfTitle(item.title)} /Parent ${parent} 0 R${near}${below} /Dest [${this.pageOf.get(item.page)} /Fit] >>`);
      });
      return ids;
    };
    const ids = write(this.outline, root);
    this.object(root, `<< /Type /Outlines /First ${ids[0]} 0 R /Last ${ids.at(-1)} 0 R /Count ${ids.length} >>`);
    return root;
  }

  // Polices d'une page de vrai texte (document converti). Latin : police
  // ordinaire. Ailleurs (russe, grec…) : codes Unicode, comme F2.
  textFont(name, simple, widthOf) {
    const key = `${name}${simple ? "" : "U"}`;
    const known = this.fonts.get(key);
    if (known) return known;
    const id = this.nextId++;
    this.fonts.set(key, { key, id });
    if (simple) {
      const chars = Array.from({ length: 224 }, (_, i) => WIN_ANSI_CHARS.get(i + 32) || String.fromCharCode(i + 32));
      this.object(id, `<< /Type /Font /Subtype /Type1 /BaseFont /${name} /Encoding /WinAnsiEncoding /FirstChar 32 /LastChar 255 /Widths [${chars.map((c) => Math.round(widthOf(c) * 1000)).join(" ")}] >>`);
    } else {
      const inner = this.nextId++;
      const descriptor = this.nextId++;
      const widths = Array.from({ length: 0x530 - 0x20 }, (_, i) => Math.round(widthOf(String.fromCharCode(i + 0x20)) * 1000));
      this.object(id, `<< /Type /Font /Subtype /Type0 /BaseFont /${name} /Encoding /Identity-H /DescendantFonts [${inner} 0 R] /ToUnicode 6 0 R >>`);
      this.object(inner, `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /${name} /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor ${descriptor} 0 R /DW 500 /W [32 [${widths.join(" ")}] 8192 [${Array.from({ length: 112 }, (_, i) => Math.round(widthOf(String.fromCharCode(0x2000 + i)) * 1000)).join(" ")}]] >>`);
      this.object(descriptor, `<< /Type /FontDescriptor /FontName /${name} /Flags ${/Courier/.test(name) ? 33 : 34} /FontBBox [-168 -218 1000 898] /ItalicAngle ${/Italic|Oblique/.test(name) ? -15 : 0} /Ascent 891 /Descent -216 /CapHeight 662 /StemV ${/Bold/.test(name) ? 139 : 84} >>`);
    }
    return this.fonts.get(key);
  }

  // Une même image (logo de chaque diapositive) n'est écrite qu'une fois.
  imageObject({ jpeg, mask, widthPx, heightPx }) {
    if (this.images.has(jpeg)) return this.images.get(jpeg);
    const size = `/Type /XObject /Subtype /Image /Width ${widthPx} /Height ${heightPx} /BitsPerComponent 8`;
    const maskId = mask ? this.nextId++ : null;
    if (mask) this.object(maskId, `<< ${size} /ColorSpace /DeviceGray /Filter /FlateDecode /Length ${mask.length} >>`, mask);
    const id = this.nextId++;
    this.object(id, `<< ${size} /ColorSpace /DeviceRGB /Filter /DCTDecode${mask ? ` /SMask ${maskId} 0 R` : ""} /Length ${jpeg.length} >>`, jpeg);
    this.images.set(jpeg, id);
    return id;
  }

  /** Page de vrai texte : `items` de type text, rule, path (m, l, c, h) ou image
   *  (origine en haut). */
  addTextPage({ widthPt, heightPt, items, links = [], num: source }) {
    const images = [];
    let content = "";
    items.forEach((item) => {
      const before = content;
      if (item.type === "image") {
        const id = this.imageObject(item);
        content += `q ${num(item.width)} 0 0 ${num(item.height)} ${num(item.x)} ${num(heightPt - item.y - item.height)} cm /Im${images.length} Do Q\n`;
        images.push(`/Im${images.length} ${id} 0 R`);
      } else if (item.type === "path") {
        const at = item.ops.map(([op, ...p]) => (op === "h" ? "h" : `${p.map((v, i) => num(i % 2 ? heightPt - v : v)).join(" ")} ${op}`)).join(" ");
        const paint = item.fill && item.stroke ? "B" : item.fill ? "f" : "S";
        content += `q ${item.fill ? `${item.fill} rg ` : ""}${item.stroke ? `${item.stroke} RG ${num(item.width || 0.75)} w ` : ""}${at} ${paint} Q\n`;
      } else if (item.type === "rule") {
        content += `${num(item.gray ?? 0.6)} G 0.6 w ${num(item.x)} ${num(heightPt - item.y)} m ${num(item.x2)} ${num(heightPt - item.y2)} l S\n`;
      } else {
        const simple = isWinAnsi(item.text);
        const { key } = this.textFont(item.font, simple, item.widthOf);
        content += `BT ${item.color || "0 0 0"} rg /${key} ${num(item.size)} Tf 1 0 0 1 ${num(item.x)} ${num(heightPt - item.y)} Tm ${simple ? pdfHexString(item.text) : `<${utf16Hex(item.text)}>`} Tj ET\n`;
      }
      if (item.turn) content = before + turned(content.slice(before.length), item.turn, heightPt);
    });
    const bytes = encoder.encode(content);
    const contentId = this.nextId++;
    this.object(contentId, `<< /Length ${bytes.length} >>`, bytes);
    const pageId = this.nextId++;
    this.addPageObject({ pageId, contentId, widthPt, heightPt, links, source, resources: `/XObject << ${images.join(" ")} >> /Font << ${[...this.fonts.values()].map((f) => `/${f.key} ${f.id} 0 R`).join(" ")} >>` });
  }

  finish(title) {
    this.writeLinks();
    const outline = this.writeOutline();
    const infoId = this.nextId;
    this.object(1, `<< /Type /Catalog /Pages 2 0 R${outline ? ` /Outlines ${outline} 0 R /PageMode /UseOutlines` : ""} >>`);
    this.object(2, `<< /Type /Pages /Kids [${this.pageRefs.join(" ")}] /Count ${this.pageRefs.length} >>`);
    this.object(3, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
    // Police du texte invisible hors alphabet latin : jamais dessinée, elle
    // n'a pas besoin d'être incluse, seulement sa correspondance Unicode.
    this.object(4, "<< /Type /Font /Subtype /Type0 /BaseFont /Helvetica /Encoding /Identity-H /DescendantFonts [5 0 R] /ToUnicode 6 0 R >>");
    this.object(5, "<< /Type /Font /Subtype /CIDFontType2 /BaseFont /Helvetica /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor 7 0 R /DW 500 >>");
    const map = encoder.encode(unicodeMap());
    this.object(6, `<< /Length ${map.length} >>`, map);
    this.object(7, "<< /Type /FontDescriptor /FontName /Helvetica /Flags 32 /FontBBox [-166 -225 1000 931] /ItalicAngle 0 /Ascent 718 /Descent -207 /CapHeight 718 /StemV 88 >>");
    this.object(infoId, `<< /Title ${pdfTitle(title)} /Creator ${pdfHexString("Lectio")} /Producer ${pdfHexString("Lectio")} >>`);

    const xrefOffset = this.length;
    let xref = `xref\n0 ${infoId + 1}\n0000000000 65535 f \n`;
    for (let id = 1; id <= infoId; id += 1) xref += `${String(this.offsets[id]).padStart(10, "0")} 00000 n \n`;
    this.write(`${xref}trailer\n<< /Size ${infoId + 1} /Root 1 0 R /Info ${infoId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);
    return new Blob(this.chunks, { type: "application/pdf" });
  }
}
