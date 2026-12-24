// Texte mis en forme (.rtf) → blocs à composer (voir convert.js).
// Un fichier RTF est une suite de mots de commande (\b, \par…) et de groupes
// { … } : chaque groupe hérite de l'état du précédent et le rend en sortant.

const friendly = (message) => Object.assign(new Error(message), { friendly: true });
const TOKEN = /\\([a-z]+)(-?\d+)? ?|\\'([0-9a-f]{2})|\\([^a-z])|([{}])|([^\\{}\r\n]+)/giu;
const SUPER = "⁰¹²³⁴⁵⁶⁷⁸⁹";
const SIGNS = { emdash: "—", endash: "–", bullet: "•", lquote: "‘", rquote: "’", ldblquote: "“", rdblquote: "”", tab: "   ", line: "\n", emspace: " ", enspace: " " };
// Groupes sans texte à lire.
const SILENT = new Set(["colortbl", "info", "header", "headerl", "headerr", "headerf", "footer", "footerl", "footerr", "footerf", "nonshppict", "listtable", "listoverridetable", "generator", "themedata", "datastore", "xmlnstbl", "object", "bkmkstart", "bkmkend", "annotation", "atnid", "atnauthor", "ftnsep", "ftnsepc"]);
const HEARD = new Set(["shppict", "fldinst", "listtext", "pntext"]); // connus malgré « \* »
const CHARSETS = { 128: "shift_jis", 129: "euc-kr", 134: "gbk", 136: "big5", 161: "windows-1253", 162: "windows-1254", 163: "windows-1258", 177: "windows-1255", 178: "windows-1256", 186: "windows-1257", 204: "windows-1251", 222: "windows-874", 238: "windows-1250" };
const PAGES = { 932: "shift_jis", 936: "gbk", 949: "euc-kr", 950: "big5", 10000: "macintosh" };

const decode = (bytes, charset) => {
  try {
    return new TextDecoder(charset).decode(new Uint8Array(bytes));
  } catch {
    return new TextDecoder("windows-1252").decode(new Uint8Array(bytes));
  }
};
const pageName = (page) => PAGES[page] || (page >= 1250 && page <= 1258 ? `windows-${page}` : "windows-1252");
const newParagraph = () => ({ style: null, outline: null, align: undefined, level: 0, table: false });
const newSink = () => ({ blocks: [], runs: [], after: [], marker: "", cells: [], cell: [], rows: [] });

export async function readRtf(file) {
  const source = new TextDecoder("windows-1252").decode(await file.arrayBuffer());
  if (!/^\s*\{\\rtf/u.test(source)) throw friendly("Ce fichier RTF n'a pas pu être lu.");
  return { title: "", blocks: new Reader(source).read() };
}

class Reader {
  fonts = new Map(); // numéro → jeu de caractères
  styles = new Map(); // numéro → { name, outline }
  charset = "windows-1252";
  sink = newSink();
  notes = [];
  paragraph = newParagraph();
  state = { dest: "text", uc: 1 };
  stack = [];
  bytes = []; // octets \'hh à décoder ensemble (une lettre peut en prendre deux)
  toSkip = 0; // signes de remplacement après \u

  constructor(source) {
    this.source = source;
  }

  read() {
    TOKEN.lastIndex = 0;
    let starred = false;
    for (let m = TOKEN.exec(this.source); m; m = TOKEN.exec(this.source)) {
      const [, word, number, hex, sign, brace, text] = m;
      if (hex) {
        if (this.toSkip) this.toSkip -= 1;
        else this.bytes.push(parseInt(hex, 16));
        continue;
      }
      this.flushBytes();
      if (brace) {
        this.toSkip = 0;
        if (brace === "{") this.enter();
        else this.leave();
      } else if (sign) {
        if (sign === "*") starred = true;
        else if (sign === "~") this.put("\u00a0");
        else if (sign === "_") this.put("-");
        else if (/[\\{}]/u.test(sign)) this.put(sign);
        else if (/[\r\n]/u.test(sign)) this.endParagraph();
        if (sign === "*") continue;
      } else if (word) {
        const value = number === undefined ? null : Number(number);
        if (word === "bin") TOKEN.lastIndex += Math.max(0, value || 0);
        else if (starred && !HEARD.has(word)) this.state.dest = "silent";
        else this.command(word, value);
      } else if (text) {
        const skipped = Math.min(this.toSkip, text.length);
        this.toSkip -= skipped;
        this.put(text.slice(skipped));
      }
      starred = false;
    }
    this.flushBytes();
    this.endParagraph();
    this.endTable();
    return [...this.sink.blocks, ...(this.notes.length ? [{ type: "rule" }, ...this.notes] : [])];
  }

  enter() {
    this.stack.push(this.state);
    this.state = { ...this.state, owner: null };
  }

  leave() {
    const { owner } = this.state;
    this.state = this.stack.pop() || this.state;
    owner?.();
  }

  flushBytes() {
    if (!this.bytes.length) return;
    const text = decode(this.bytes, this.fonts.get(this.state.font) || this.charset);
    this.bytes = [];
    this.put(text);
  }

  put(text) {
    const { dest, style, field, picture } = this.state;
    if (!text || dest === "silent") return;
    if (dest === "marker") this.sink.marker += text;
    else if (dest === "instruction") field.code += text;
    else if (dest === "picture") picture.hex.push(text);
    else if (dest === "styles") style.name += text;
    else if (dest === "text" && !this.state.hidden) {
      const { bold, italic, raised, url } = this.state;
      this.sink.runs.push({ text: raised && /^\d+$/u.test(text) ? text.replace(/\d/gu, (d) => SUPER[d]) : text, bold, italic, url: url?.address });
    }
  }

  command(word, value) {
    const { state, paragraph } = this;
    const on = value !== 0;
    if (SILENT.has(word)) state.dest = "silent";
    else if (state.dest === "silent") return;
    else if (word === "fonttbl") state.dest = "fonts";
    else if (word === "stylesheet") {
      state.dest = "styles";
      state.style = { name: "" };
    } else if (state.dest === "fonts") {
      if (word === "f") state.font = value;
      else if (word === "fcharset" && CHARSETS[value]) this.fonts.set(state.font, CHARSETS[value]);
    } else if (state.dest === "styles") {
      if (word === "s") {
        state.style = { name: "", outline: null };
        this.styles.set(value, state.style);
      } else if (word === "outlinelevel") state.style.outline = value;
      else if (word === "cs" || word === "ts") state.style = { name: "" };
    } else if (word === "ansicpg") this.charset = pageName(value);
    else if (word === "mac") this.charset = "macintosh";
    else if (word === "uc") state.uc = value ?? 1;
    else if (word === "u") {
      this.put(String.fromCharCode(value < 0 ? value + 65_536 : value));
      this.toSkip = state.uc;
    } else if (SIGNS[word]) this.put(SIGNS[word]);
    else if (word === "f") state.font = value;
    else if (word === "b") state.bold = on;
    else if (word === "i") state.italic = on;
    else if (word === "v") state.hidden = on;
    else if (word === "super") state.raised = on;
    else if (word === "nosupersub") state.raised = false;
    else if (word === "plain") Object.assign(state, { bold: false, italic: false, hidden: false, raised: false });
    else if (word === "pard") this.paragraph = newParagraph();
    else if (word === "s") paragraph.style = value;
    else if (word === "outlinelevel") paragraph.outline = value;
    else if (word === "ilvl") paragraph.level = value || 0;
    else if (word === "pagebb") paragraph.broken = on;
    else if (word === "intbl") paragraph.table = true;
    else if (word === "qc") paragraph.align = "center";
    else if (word === "qr") paragraph.align = "right";
    else if (word === "ql" || word === "qj") paragraph.align = undefined;
    else if (word === "listtext" || word === "pntext") state.dest = "marker";
    else if (word === "par" || word === "sect") this.endParagraph();
    else if (word === "page") {
      this.endParagraph();
      this.endTable();
      this.sink.blocks.push({ type: "break" });
    } else if (word === "cell" || word === "nestcell") this.endCell();
    else if (word === "row") this.endRow();
    else if (word === "field") state.url = state.field = { code: "", address: undefined };
    else if (word === "fldinst") {
      state.dest = "instruction";
      const { field } = state;
      state.owner = () => {
        if (!field) return;
        const [, address] = /HYPERLINK\s+"?([^"\s]+)/iu.exec(field.code) || [];
        if (/^(?:https?:|mailto:)/iu.test(address || "")) field.address = address;
      };
    } else if (word === "footnote") this.openNote();
    else if (word === "pict") this.openPicture();
    else if (state.dest === "picture") {
      if (word === "pngblip") state.picture.type = "image/png";
      else if (word === "jpegblip") state.picture.type = "image/jpeg";
      else if (word === "picwgoal") state.picture.width = value / 20;
      else if (word === "picscalex") state.picture.scale = value / 100;
    }
  }

  openNote() {
    const sign = String(this.notes.length + 1).replace(/\d/gu, (d) => SUPER[d]);
    this.sink.runs.push({ text: sign });
    const note = { type: "text", kind: "note", runs: [{ text: `${sign} ` }] };
    this.notes.push(note);
    const [sink, paragraph] = [this.sink, this.paragraph];
    this.sink = newSink();
    this.paragraph = newParagraph();
    this.state.raised = false;
    this.state.owner = () => {
      this.endParagraph();
      const runs = this.sink.blocks.flatMap((block) => block.runs || []);
      // Le numéro est parfois écrit aussi dans la note : le nôtre suffit.
      while (runs.length && /^[\s⁰¹²³⁴⁵⁶⁷⁸⁹]*$/u.test(runs[0].text)) runs.shift();
      note.runs.push(...runs);
      this.sink = sink;
      this.paragraph = paragraph;
    };
  }

  openPicture() {
    const picture = { hex: [], type: null, width: undefined, scale: 1 };
    Object.assign(this.state, { dest: "picture", picture });
    this.state.owner = () => {
      const hex = picture.hex.join("").replace(/[^\da-f]/giu, "");
      if (!picture.type || hex.length < 20) return; // dessin Windows (WMF) : illisible ici
      const bytes = Uint8Array.from({ length: hex.length >> 1 }, (_, i) => parseInt(hex.slice(i * 2, i * 2 + 2), 16));
      this.sink.after.push({ type: "image", blob: new Blob([bytes], { type: picture.type }), width: picture.width && picture.width * picture.scale });
    };
  }

  kind() {
    const style = this.styles.get(this.paragraph.style);
    const name = (style?.name || "").replace(/;.*$/su, "").trim().toLowerCase();
    if (name === "title") return "title";
    const level = this.paragraph.outline ?? style?.outline ?? (/^heading (\d)/u.exec(name)?.[1] ?? 10) - 1;
    if (level < 9) return `h${Math.min(3, level + 1)}`;
    return /quot/u.test(name) ? "quote" : /caption|footnote/u.test(name) ? "note" : "body";
  }

  endParagraph() {
    const { sink, paragraph } = this;
    const { runs, after } = sink;
    const sign = sink.marker.trim();
    sink.runs = [];
    sink.after = [];
    sink.marker = "";
    if (paragraph.table) {
      if (runs.length) sink.cell.push(...(sink.cell.length ? [{ text: "\n" }] : []), ...runs);
      return;
    }
    if (runs.some((run) => run.text.trim()) || after.length) this.endTable();
    if (paragraph.broken && sink.blocks.length) {
      sink.blocks.push({ type: "break" });
      paragraph.broken = false;
    }
    if (runs.some((run) => run.text.trim())) {
      const kind = this.kind();
      const heading = /^(?:title|h\d)$/u.test(kind);
      if (heading && /[\p{L}\p{N}]/u.test(sign)) runs.unshift({ text: `${sign} ` });
      // Une puce dessinée avec une police de symboles n'a pas de sens ailleurs.
      const marker = /[\p{L}\p{N}]/u.test(sign) && !/^o$/u.test(sign) ? sign : "•";
      sink.blocks.push({ type: "text", kind, runs: heading ? runs.map((run) => ({ ...run, bold: undefined })) : runs, align: paragraph.align, ...(sign && !heading ? { marker, level: paragraph.level } : {}) });
    }
    sink.blocks.push(...after);
  }

  endCell() {
    this.paragraph.table = true;
    this.endParagraph();
    this.sink.cells.push(this.sink.cell);
    this.sink.cell = [];
  }

  endRow() {
    if (this.sink.cells.length) this.sink.rows.push(this.sink.cells);
    this.sink.cells = [];
  }

  endTable() {
    if (this.sink.rows.length) this.sink.blocks.push({ type: "table", rows: this.sink.rows });
    this.sink.rows = [];
  }
}
