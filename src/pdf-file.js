// Lecture d'un fichier par pdf.js : options de sécurité, moteur préparé d'avance,
// mot de passe.
import { state } from "./state.js";
import { isIOS, trackStep } from "./device.js";

// pdf.js et son worker sont servis depuis notre propre origine (vendor/).
pdfjsLib.GlobalWorkerOptions.workerSrc = new URL("../vendor/pdf.worker.min.js", import.meta.url).href;

// Ouvre un PDF avec les options de sécurité voulues.
// isEvalSupported: false — pdf.js 3.x compile sinon certaines polices avec
// `new Function`, ce qui permettait à un PDF piégé d'exécuter du JavaScript
// dans la page (CVE-2024-4367). C'est la parade recommandée par Mozilla, et
// elle rend aussi pdf.js compatible avec une CSP sans 'unsafe-eval'.
// Le worker de pdf.js (1 Mo) et le découpage en phrases se préparent pendant
// que l'accueil est affiché : le premier document s'ouvre ≈ 0,15 s plus tôt.
let warmWorker = null;
setTimeout(() => {
  if (state.pdfDoc) return;
  warmWorker = new pdfjsLib.PDFWorker();
  if ("Segmenter" in Intl) [...new Intl.Segmenter("en", { granularity: "sentence" }).segment("One. Two.")];
}, 900);

export function loadPdf(data) {
  const worker = warmWorker?.destroyed ? null : warmWorker;
  warmWorker = null; // un worker par document : il s'éteint avec lui
  const task = pdfjsLib.getDocument({
      data,
      ...(worker ? { worker } : {}),
      isEvalSupported: false,
      enableXfa: false,
      // Safari (iPhone/iPad) : le décodage d'images de pdf.js via
      // OffscreenCanvas y a connu des fuites et des plantages ; on garde le
      // chemin classique, éprouvé.
      isOffscreenCanvasSupported: !isIOS,
    });
  // PDF protégé : le mot de passe est demandé, donné à pdf.js sur l'appareil,
  // et jamais gardé.
  let locked = false;
  let cancelled = false;
  task.onPassword = async (answer, reason) => {
    locked = true;
    const password = await askPassword(reason === pdfjsLib.PasswordResponses.INCORRECT_PASSWORD);
    if (password === null) {
      cancelled = true;
      task.destroy();
    } else answer(password);
  };
  return trackStep("analyse du fichier PDF", task.promise).then(
    (pdfDoc) => {
      if (locked) lockedDocs.add(pdfDoc);
      return pdfDoc;
    },
    (err) => {
      if (cancelled) throw Object.assign(new Error("Ouverture annulée"), { cancelled: true });
      throw err;
    }
  );
}

document.getElementById("password-cancel").addEventListener("click", () => document.getElementById("password-dialog").close("cancel"));
export const lockedDocs = new WeakSet();
const passwordDialog = document.getElementById("password-dialog");
const passwordInput = document.getElementById("password-input");
function askPassword(wrong) {
  passwordInput.value = "";
  passwordDialog.classList.toggle("is-wrong", wrong);
  passwordInput.setAttribute("aria-invalid", String(wrong));
  passwordDialog.returnValue = "cancel";
  passwordDialog.showModal();
  passwordInput.focus();
  return new Promise((resolve) => {
    passwordDialog.addEventListener(
      "close",
      () => {
        const value = passwordInput.value;
        passwordInput.value = "";
        resolve(passwordDialog.returnValue === "ok" ? value : null);
      },
      { once: true }
    );
  });
}
