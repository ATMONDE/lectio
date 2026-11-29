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
import { translateParagraph } from "./protect.js";
import { LANGUAGES, loadEngine, isEngineReady, friendlyTranslationError } from "./translate.js";
import { buildPageModel, renderOcrTextLayer, recognizePage, recognizeRegions, findImageRegions } from "./text-layer.js";
import { composeParagraph, paintParagraph, pageGeometry, ensureFonts } from "./full-doc-overlay.js";
import { showStatusBar, hideStatusBar } from "./status-bar.js";
import { toast } from "./toast.js";

const TARGET_WIDTH_PX = 1500; // ≈ 180 points par pouce pour une page A4
const MAX_PIXELS = 4_500_000;
const JPEG_QUALITY = 0.88;

let exporting = false;
let cancelled = false;

dom.exportBtn.addEventListener("click", exportTranslatedPdf);
dom.engineStatusClose.addEventListener("click", () => {
  if (exporting) cancelled = true;
});

export async function exportTranslatedPdf() {
  const doc = state.pdfDoc;
  if (!doc || exporting) return;
  const sourceLang = dom.sourceLangSelect.value;
  const targetLang = dom.targetLangSelect.value;
  if (sourceLang === targetLang) {
    toast("Choisis deux langues différentes avant d'exporter.", { isError: true });
    return;
  }

  exporting = true;
  cancelled = false;
  dom.exportBtn.disabled = true;
  const total = doc.numPages;
  const progress = (message, value) => showStatusBar(message, value, false, true);

  try {
    if (!isEngineReady(sourceLang, targetLang)) {
      progress("Téléchargement du traducteur…", 0);
      await loadEngine(sourceLang, targetLang, (p) => progress(`Téléchargement du traducteur… ${Math.round(p)} %`, p));
    }

    const writer = new PdfWriter();
    for (let num = 1; num <= total; num += 1) {
      if (cancelled || doc !== state.pdfDoc) break;
      progress(`Export du PDF traduit — page ${num} sur ${total}…`, ((num - 1) / total) * 100);
      await trackStep(`export PDF (page ${num})`, exportPage(doc, num, sourceLang, targetLang, writer));
      // Laisse l'interface respirer entre deux pages.
      await new Promise((resolve) => setTimeout(resolve, 0));
    }

    if (cancelled || doc !== state.pdfDoc) {
      hideStatusBar();
      toast("Export annulé");
      return;
    }

    const title = state.currentDocMeta?.title || "document";
    const blob = writer.finish(`${title} (${LANGUAGES[targetLang].label})`);
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${safeFileName(title)} - ${safeFileName(LANGUAGES[targetLang].label.toLowerCase())}.pdf`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    hideStatusBar();
    toast(`PDF traduit enregistré (${total} page${total > 1 ? "s" : ""})`);
  } catch (err) {
    console.error("Export PDF impossible :", err);
    showStatusBar(`L'export a échoué. ${friendlyTranslationError(err)}`, null, true);
  } finally {
    exporting = false;
    dom.exportBtn.disabled = false;
  }
}

// Nom de fichier accepté par tous les systèmes (pas de caractère réservé).
function safeFileName(name) {
  return name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim() || "document";
}

async function exportPage(doc, num, sourceLang, targetLang, writer) {
  const page = await doc.getPage(num);
  const native = page.getViewport({ scale: 1 });
  let scale = Math.min(2.4, TARGET_WIDTH_PX / native.width);
  scale = Math.min(scale, Math.sqrt(MAX_PIXELS / (native.width * native.height)));
  const viewport = page.getViewport({ scale });

  const canvas = document.createElement("canvas");
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport }).promise;

  // Texte de la page : natif, ou reconnu (page scannée). On réutilise l'OCR
  // déjà fait à l'écran — il contient les corrections manuelles.
  const live = state.pageState.get(num);
  const textContent = await page.getTextContent();
  let model;
  if (textContent.items.some((item) => item.str && item.str.trim())) {
    model = buildPageModel(textContent, viewport, sourceLang, page);
    // Texte des images de la page (figures, captures d'écran…).
    const images = live?.imageOcr ?? (await recognizeRegions(page, await findImageRegions(page, model, scale), sourceLang));
    if (images.length) renderOcrTextLayer(images, canvas.width, document.createElement("div"), sourceLang, model, model.length);
  } else {
    const ocr = live?.ocr ?? (await recognizePage(page, sourceLang));
    model = ocr.length ? renderOcrTextLayer(ocr, canvas.width, document.createElement("div"), sourceLang) : [];
  }

  const textOps = [];
  if (model.length) {
    await ensureFonts(model);
    const langKey = `${sourceLang}:${targetLang}`;
    const known = live?.overlayLangKey === langKey && live.translated?.length === model.length ? live.translated : null;
    const pseudo = { paragraphs: model, canvas, outputScale: 1, width: canvas.width, height: canvas.height };
    const geometry = pageGeometry(pseudo);

    // On compose TOUT avant de peindre : les couleurs sont relevées sur la
    // page d'origine, pas sur une page déjà partiellement recouverte.
    const all = [];
    for (let i = 0; i < model.length; i += 1) {
      if (cancelled) return;
      // `null` : paragraphe laissé tel quel (formule, code, chiffres…).
      const text = known ? known[i] : await translateParagraph(model[i], sourceLang, targetLang);
      if (text != null) all.push(composeParagraph(pseudo, geometry, i, text));
    }
    all.forEach((ops) => {
      paintParagraph(ctx, ops);
      textOps.push(...ops.filter((op) => op.text));
    });
  }

  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", JPEG_QUALITY));
  const jpeg = new Uint8Array(await blob.arrayBuffer());
  writer.addPage({
    widthPt: native.width,
    heightPt: native.height,
    widthPx: canvas.width,
    heightPx: canvas.height,
    jpeg,
    scale,
    textOps,
  });
  freeCanvas(canvas); // rend la mémoire tout de suite
  releasePage(page);
}

// ─── Écriture du fichier PDF ───────────────────────────────────────────
// Format minimal et standard (PDF 1.4) : une image JPEG par page (filtre
// DCTDecode : le JPEG est inséré tel quel) + du texte invisible en
// Helvetica pour la recherche et le copier-coller.

const encoder = new TextEncoder();
const measureCtx = document.createElement("canvas").getContext("2d");

// Caractères hors Latin-1 présents dans l'encodage WinAnsi des PDF.
const WIN_ANSI = { "€": 0x80, "…": 0x85, "Œ": 0x8c, "‘": 0x91, "’": 0x92, "“": 0x93, "”": 0x94, "–": 0x96, "—": 0x97, "œ": 0x9c, "Ÿ": 0x9f };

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

class PdfWriter {
  constructor() {
    this.chunks = [];
    this.length = 0;
    this.offsets = []; // offsets[n] = position de l'objet n
    this.pageRefs = [];
    this.nextId = 4; // 1 = catalogue, 2 = arbre des pages, 3 = police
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

  addPage({ widthPt, heightPt, widthPx, heightPx, jpeg, scale, textOps }) {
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
      const natural = measureCtx.measureText(op.text).width || 1;
      const stretch = Math.max(40, Math.min(250, ((op.textWidth / scale) / natural) * 100));
      const x = op.textLeft / scale;
      const y = heightPt - op.baseline / scale;
      content += `BT 3 Tr /F1 ${num(size)} Tf ${num(stretch)} Tz 1 0 0 1 ${num(x)} ${num(y)} Tm ${pdfHexString(op.text)} Tj ET\n`;
    });
    const contentBytes = encoder.encode(content);
    this.object(contentId, `<< /Length ${contentBytes.length} >>`, contentBytes);

    this.object(
      pageId,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${num(widthPt)} ${num(heightPt)}] /Resources << /XObject << /Im0 ${imageId} 0 R >> /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R >>`
    );
    this.pageRefs.push(`${pageId} 0 R`);
  }

  finish(title) {
    const infoId = this.nextId;
    this.object(1, "<< /Type /Catalog /Pages 2 0 R >>");
    this.object(2, `<< /Type /Pages /Kids [${this.pageRefs.join(" ")}] /Count ${this.pageRefs.length} >>`);
    this.object(3, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
    this.object(infoId, `<< /Title ${pdfHexString(title)} /Creator ${pdfHexString("Lectio")} /Producer ${pdfHexString("Lectio")} >>`);

    const xrefOffset = this.length;
    let xref = `xref\n0 ${infoId + 1}\n0000000000 65535 f \n`;
    for (let id = 1; id <= infoId; id += 1) xref += `${String(this.offsets[id]).padStart(10, "0")} 00000 n \n`;
    this.write(`${xref}trailer\n<< /Size ${infoId + 1} /Root 1 0 R /Info ${infoId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);
    return new Blob(this.chunks, { type: "application/pdf" });
  }
}
