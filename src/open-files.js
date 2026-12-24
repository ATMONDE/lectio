// Ce que l'utilisateur ouvre : un PDF tel quel, des photos ou un autre document
// après conversion sur l'appareil.
import { dom } from "./dom.js";
import { openPdfFile } from "./pdf-viewer.js";
import { showStatusBar, hideStatusBar } from "./status-bar.js";
import { toast } from "./toast.js";

// voir device.js

// ─── Ouverture ─────────────────────────────────────────────────────────

dom.fileInput.addEventListener("change", async (event) => {
  const files = [...event.target.files];
  event.target.value = ""; // permet de rouvrir le même fichier ensuite
  await openFiles(files);
});

export const isPdfFile = (file) => file.type === "application/pdf" || /\.pdf$/i.test(file.name);

/** Un PDF, ou des photos : elles sont alors réunies en un document. */
export async function openFiles(files) {
  const list = [...files];
  if (!list.length) return;
  const pdf = list.find(isPdfFile);
  const { isPhoto, photosToPdf } = await import("./photos.js");
  const photos = list.filter(isPhoto).slice(0, 60);
  if (!pdf && !photos.length) return openOther(list[0]);
  if (pdf) return openPdfFile(pdf);
  let file;
  try {
    file = await photosToPdf(photos, (i, total) => showStatusBar(total > 1 ? `Photo ${i + 1} sur ${total}…` : "Préparation de la photo…", (i / total) * 100));
  } catch (err) {
    console.error("Photo illisible :", err);
    toast("Cette photo n'a pas pu être lue. Essaie en JPEG ou PNG.", { isError: true });
    return;
  } finally {
    hideStatusBar();
  }
  await openPdfFile(file);
}

// Word, EPUB, HTML, texte : composé en PDF sur l'appareil, puis ouvert.
async function openOther(file) {
  const { isConvertible, convertToPdf } = await import("./convert.js");
  if (!isConvertible(file)) {
    const old = /\.(?:doc|pages|wpd|ppt|odp|key)$/iu.test(file.name);
    toast(old ? "Enregistre d'abord ce document en .docx ou en PDF." : "Lectio ouvre les PDF, Word, PowerPoint, LibreOffice, RTF, EPUB, textes et photos.", { isError: true });
    return;
  }
  let pdf;
  try {
    showStatusBar("Mise en page…", 0);
    pdf = await convertToPdf(file, (done) => showStatusBar("Mise en page…", done * 100));
  } catch (err) {
    console.error("Conversion impossible :", err);
    toast(err.friendly ? err.message : "Ce document n'a pas pu être ouvert.", { isError: true });
    return;
  } finally {
    hideStatusBar();
  }
  await openPdfFile(pdf);
}
