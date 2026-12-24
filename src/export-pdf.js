// Export du document traduit en PDF.
//
// Chaque page est rendue comme à l'écran — la page d'origine, puis la
// traduction recomposée par-dessus (mêmes polices, couleurs, alignements :
// composeParagraph de full-doc-overlay.js) — et enregistrée comme une image
// dans un vrai fichier PDF, écrit ici même, sans librairie. Une couche de
// texte invisible est ajoutée pour que le PDF reste cherchable et copiable.
//
// Tout se passe sur l'appareil : rien n'est envoyé nulle part.
// Dépendance circulaire volontaire (utilisée seulement dans des fonctions).
import { freeCanvas, trackStep } from "./device.js";
import { releasePage } from "./pdf-viewer.js";
import { dom } from "./dom.js";
import { state } from "./state.js";
import { drawPage, modelOfPage } from "./page-model.js";
import { findEmphasis } from "./emphasis.js";
import { linksOf, destinationPage } from "./links.js";
import { translateParagraph, translateParagraphs, plainText } from "./protect.js";
import { LANGUAGES, loadEngine, friendlyTranslationError } from "./translate.js";
import { composeParagraph, evenSizes, paintParagraph, pageGeometry, ensureFonts } from "./full-doc-overlay.js";
import { showStatusBar, hideStatusBar } from "./status-bar.js";
import { toast } from "./toast.js";
import { initSegmented } from "./segmented.js";

const TARGET_WIDTH_PX = 1500; // ≈ 180 points par pouce pour une page A4
const MAX_PIXELS = 4_500_000;
const JPEG_QUALITY = 0.88;

let exporting = false;
let cancelled = false;
let ready = null; // { blob, file, name, url } : dernier PDF créé, prêt à partager

const exportDialog = document.getElementById("export-dialog");
const exportForm = document.getElementById("export-form");
const readyDialog = document.getElementById("export-ready-dialog");
const fromInput = document.getElementById("export-from");
const toInput = document.getElementById("export-to");

dom.exportBtn.addEventListener("click", () => openExportDialog());
dom.engineStatusClose.addEventListener("click", () => {
  if (exporting) cancelled = true;
});

/** Fenêtre de choix : traduction seule ou bilingue, tout ou partie. */
export function openExportDialog() {
  const doc = state.pdfDoc;
  if (!doc || exporting) return;
  const sourceLang = dom.sourceLangSelect.value;
  const targetLang = dom.targetLangSelect.value;
  if (sourceLang === targetLang) {
    toast("Choisis deux langues différentes avant d'exporter.", { isError: true });
    return;
  }
  const total = doc.numPages;
  document.getElementById("export-summary").textContent =
    `${LANGUAGES[sourceLang].label} → ${LANGUAGES[targetLang].label} · ${total} page${total > 1 ? "s" : ""}`;
  document.getElementById("export-all-label").textContent = total > 1 ? `Tout le document (${total} pages)` : "La page du document";
  document.getElementById("export-pages").hidden = total < 2;
  exportForm.elements["export-range"].value = "all";
  fromInput.max = toInput.max = String(total);
  fromInput.value = String(Math.min(state.currentPage || 1, total));
  toInput.value = String(Math.min(total, Number(fromInput.value) + 9));
  exportDialog.returnValue = "";
  exportDialog.showModal();
}

// Vérifier le vocabulaire avant de créer le PDF.
document.getElementById("export-terms-btn").addEventListener("click", async () => {
  exportDialog.close("cancel");
  (await import("./key-terms.js")).openKeyTerms();
});

// Taper un numéro de page choisit « De la page … à … ».
[fromInput, toInput].forEach((input) =>
  input.addEventListener("focus", () => {
    exportForm.elements["export-range"].value = "custom";
  })
);

exportDialog.addEventListener("close", () => {
  if (exportDialog.returnValue !== "go") return;
  const total = state.pdfDoc?.numPages || 1;
  const custom = exportForm.elements["export-range"].value === "custom";
  let from = custom ? Math.round(Number(fromInput.value)) || 1 : 1;
  let to = custom ? Math.round(Number(toInput.value)) || total : total;
  from = Math.min(Math.max(1, from), total);
  to = Math.min(Math.max(from, to), total);
  const make = exportForm.elements["export-format"].value === "epub" ? exportEpub : exportTranslatedPdf;
  make({ bilingual: exportForm.elements["export-layout"].value === "bilingual", from, to });
});

// Les deux formats se fabriquent page par page, avec la même progression et
// la même annulation ; seul l'écrivain change.
const exportTranslatedPdf = (options) =>
  exportDocument(options, {
    format: "PDF",
    start: () => new PdfWriter(),
    page: (doc, num, from, to, writer, more) => exportPage(doc, num, from, to, writer, more),
    outline: true,
    finish: (writer, title) => writer.finish(title),
    type: "application/pdf",
    ready: "Ton PDF est prêt",
  });
async function exportEpub(options) {
  const { EpubWriter } = await import("./epub.js");
  return exportDocument(options, {
    format: "EPUB",
    start: (info) => new EpubWriter(info),
    page: (doc, num, from, to, writer, more) => writer.addPage({ doc, num, ...more }),
    finish: (writer) => writer.finish(),
    type: "application/epub+zip",
    ready: "Ton livre est prêt",
  });
}

async function exportDocument({ bilingual = false, from = 1, to = null } = {}, maker) {
  const doc = state.pdfDoc;
  if (!doc || exporting) return;
  const sourceLang = dom.sourceLangSelect.value;
  const targetLang = dom.targetLangSelect.value;
  if (sourceLang === targetLang) {
    toast("Choisis deux langues différentes avant d'exporter.", { isError: true });
    return;
  }
  const last = Math.min(to || doc.numPages, doc.numPages);
  const count = last - from + 1;

  exporting = true;
  cancelled = false;
  dom.exportBtn.disabled = true;
  const progress = (message, value) => showStatusBar(message, value, false, true);

  try {
    const onEngineNeeded = async () => {
      progress("Préparation du traducteur…", 0);
      await loadEngine(sourceLang, targetLang, (p) => progress(`Préparation du traducteur… ${Math.round(p)} %`, p));
    };

    const writer = maker.start({ meta: state.currentDocMeta, from: sourceLang, to: targetLang, bilingual });
    for (let num = from; num <= last; num += 1) {
      if (cancelled || doc !== state.pdfDoc) break;
      progress(`${maker.format} — page ${num - from + 1} sur ${count}…`, ((num - from) / count) * 100);
      await trackStep(`export ${maker.format} (page ${num})`, maker.page(doc, num, sourceLang, targetLang, writer, { bilingual, onEngineNeeded, alive: () => !cancelled && doc === state.pdfDoc }));
      // Laisse l'interface respirer entre deux pages.
      await new Promise((resolve) => setTimeout(resolve, 0));
    }

    if (cancelled || doc !== state.pdfDoc) {
      hideStatusBar();
      toast("Export annulé");
      return;
    }

    if (maker.outline) writer.outline = await translatedOutline(doc, from, last, sourceLang, targetLang).catch((err) => console.warn("Sommaire non repris :", err)) || [];
    const title = state.currentDocMeta?.title || "document";
    const label = LANGUAGES[targetLang].label;
    const suffix = bilingual ? `bilingue ${LANGUAGES[sourceLang].label.toLowerCase()}-${label.toLowerCase()}` : label.toLowerCase();
    const part = count < doc.numPages ? ` p${from}-${last}` : "";
    const blob = await maker.finish(writer, `${title} (${bilingual ? "bilingue" : label})`);
    const name = `${safeFileName(title)} - ${safeFileName(suffix)}${part}.${maker.format.toLowerCase()}`;
    hideStatusBar();
    deliver(blob, name, `${count} page${count > 1 ? "s" : ""}${bilingual ? " en version bilingue" : ""} · ${formatSize(blob.size)}`, { type: maker.type, title: maker.ready });
  } catch (err) {
    console.error("Export impossible :", err);
    const why = friendlyTranslationError(err, "Réessaie, ou choisis moins de pages.");
    showStatusBar(`L'export a échoué. ${why}`, null, true);
  } finally {
    exporting = false;
    dom.exportBtn.disabled = false;
  }
}

// Sommaire (signets) du document, traduit, limité aux pages exportées.
async function translatedOutline(doc, from, to, sourceLang, targetLang) {
  let left = 400; // un sommaire démesuré ne doit pas retenir le fichier
  const walk = async (items, depth) => {
    const list = [];
    for (const item of items || []) {
      if (left <= 0 || cancelled) break;
      left -= 1;
      const page = await destinationPage(doc, item.dest);
      const items = depth < 4 ? await walk(item.items, depth + 1) : [];
      if (!page || page < from || page > to) {
        list.push(...items);
        continue;
      }
      const text = (item.title || "").replace(/\s+/gu, " ").trim();
      const paragraph = { text };
      const translated = /\p{L}{2}/u.test(text) ? await translateParagraph(paragraph, sourceLang, targetLang) : null;
      list.push({ title: translated ? plainText(translated, paragraph) : text || "—", page, items });
    }
    return list;
  };
  return walk(await doc.getOutline(), 0);
}

export function formatSize(bytes) {
  return bytes > 1e6 ? `${(bytes / 1e6).toFixed(1).replace(".", ",")} Mo` : `${Math.max(1, Math.round(bytes / 1e3))} Ko`;
}

// ─── Remise du fichier ─────────────────────────────────────────────────
// Ordinateur : téléchargement direct. Téléphone et tablette : une fenêtre
// « PDF prêt » — le partage (Fichiers, Drive, WhatsApp, e-mail…) et
// l'enregistrement doivent partir d'un geste de l'utilisateur, surtout sur
// iPhone, où un téléchargement lancé tout seul est souvent ignoré.
initSegmented(document.getElementById("export-format"));
const touchDevice = window.matchMedia("(pointer: coarse)").matches;

export function deliver(blob, name, details, { type = "application/pdf", title = "Ton PDF est prêt" } = {}) {
  if (ready?.url) URL.revokeObjectURL(ready.url);
  let file = null;
  try {
    file = new File([blob], name, { type });
  } catch {
    // très vieux navigateur : pas de partage de fichier
  }
  ready = { blob, file, name, url: URL.createObjectURL(blob) };

  const canShare = Boolean(file && navigator.canShare?.({ files: [file] }));
  if (!touchDevice) {
    saveFile();
    toast(`Enregistré — ${details}`, canShare ? { action: "Partager", onAction: shareFile, duration: 6000 } : {});
    return;
  }
  document.getElementById("export-ready-title").textContent = title;
  document.getElementById("export-open").hidden = type !== "application/pdf";
  document.getElementById("export-ready-text").textContent = `${name} — ${details}`;
  document.getElementById("export-share").hidden = !canShare;
  readyDialog.showModal();
}

function saveFile() {
  if (!ready) return;
  const link = document.createElement("a");
  link.href = ready.url;
  link.download = ready.name;
  document.body.appendChild(link);
  link.click();
  link.remove();
}

async function shareFile() {
  if (!ready?.file) return;
  try {
    await navigator.share({ files: [ready.file], title: ready.name });
    readyDialog.close();
  } catch (err) {
    if (err?.name !== "AbortError") {
      console.warn("Partage impossible :", err);
      saveFile();
    }
  }
}

document.getElementById("export-share").addEventListener("click", shareFile);
document.getElementById("export-save").addEventListener("click", () => {
  saveFile();
  toast("Téléchargement lancé — regarde dans tes téléchargements ou l'app Fichiers.", { duration: 5000 });
});
document.getElementById("export-open").addEventListener("click", () => {
  if (ready) window.open(ready.url, "_blank", "noopener");
});

// Nom de fichier accepté par tous les systèmes (pas de caractère réservé).
function safeFileName(name) {
  return name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim() || "document";
}

async function exportPage(doc, num, sourceLang, targetLang, writer, { bilingual = false, onEngineNeeded } = {}) {
  const page = await doc.getPage(num);
  const native = page.getViewport({ scale: 1 });
  let scale = Math.min(2.4, TARGET_WIDTH_PX / native.width);
  scale = Math.min(scale, Math.sqrt(MAX_PIXELS / (native.width * native.height)));
  const { canvas, ctx, viewport } = await drawPage(page, scale);
  // Version bilingue : la page d'origine, telle quelle, avant sa traduction.
  const original = bilingual ? await jpegOf(canvas) : null;
  const live = state.pageState.get(num);
  const model = await modelOfPage({ doc, page, num, canvas, viewport, scale, lang: sourceLang });

  const links = await linksOf(doc, page, native);
  const textOps = [];
  if (model.length) {
    await ensureFonts(model);
    const langKey = `${sourceLang}:${targetLang}`;
    const known = live?.overlayLangKey === langKey && live.translated?.length === model.length ? live.translated : null;
    const pseudo = { paragraphs: model, canvas, outputScale: 1, width: canvas.width, height: canvas.height };
    const geometry = pageGeometry(pseudo);

    // On compose TOUT avant de peindre : les couleurs sont relevées sur la
    // page d'origine, pas sur une page déjà partiellement recouverte.
    // `null` : paragraphe laissé tel quel (formule, code, chiffres…).
    const texts = known || [];
    if (!known) {
      await translateParagraphs(model, sourceLang, targetLang, { onEngineNeeded, onEach: (text) => texts.push(text), wanted: () => !cancelled, ahead: 5 });
    }
    if (cancelled) return;
    await findEmphasis(model, texts, sourceLang, targetLang, () => !cancelled);
    evenSizes(pseudo, geometry, texts);
    const all = texts.map((text, i) => (text == null ? [] : composeParagraph(pseudo, geometry, i, text)));
    // Tous les caches, puis tous les textes : la ligne du dessous ne rogne pas
    // les jambages (p, g, q) de celle du dessus.
    paintParagraph(ctx, all.flat());
    all.forEach((ops) => {
      textOps.push(...ops.filter((op) => op.text).map((op) => ({ ...op, text: op.plain ?? op.text })));
    });
  }

  const jpeg = await jpegOf(canvas);
  if (original) {
    writer.addPage({ widthPt: native.width, heightPt: native.height, widthPx: canvas.width, heightPx: canvas.height, jpeg: original, scale, textOps: [], links });
  }
  writer.addPage({
    widthPt: native.width,
    heightPt: native.height,
    widthPx: canvas.width,
    heightPx: canvas.height,
    jpeg,
    scale,
    textOps,
    links,
    num,
  });
  freeCanvas(canvas); // rend la mémoire tout de suite
  releasePage(page);
}

async function jpegOf(canvas) {
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", JPEG_QUALITY));
  return new Uint8Array(await blob.arrayBuffer());
}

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

  /** Page de vrai texte : `items` de type text, rule ou image (origine en haut). */
  addTextPage({ widthPt, heightPt, items, links = [], num: source }) {
    const images = [];
    let content = "";
    items.forEach((item) => {
      if (item.type === "image") {
        const id = this.nextId++;
        this.object(id, `<< /Type /XObject /Subtype /Image /Width ${item.widthPx} /Height ${item.heightPx} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${item.jpeg.length} >>`, item.jpeg);
        content += `q ${num(item.width)} 0 0 ${num(item.height)} ${num(item.x)} ${num(heightPt - item.y - item.height)} cm /Im${images.length} Do Q\n`;
        images.push(`/Im${images.length} ${id} 0 R`);
      } else if (item.type === "rule") {
        content += `${num(item.gray ?? 0.6)} G 0.6 w ${num(item.x)} ${num(heightPt - item.y)} m ${num(item.x2)} ${num(heightPt - item.y2)} l S\n`;
      } else {
        const simple = isWinAnsi(item.text);
        const { key } = this.textFont(item.font, simple, item.widthOf);
        content += `BT ${item.color || "0 0 0"} rg /${key} ${num(item.size)} Tf 1 0 0 1 ${num(item.x)} ${num(heightPt - item.y)} Tm ${simple ? pdfHexString(item.text) : `<${utf16Hex(item.text)}>`} Tj ET\n`;
      }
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
