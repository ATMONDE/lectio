// Remise d'un fichier prêt : partager, enregistrer, ouvrir.
import { initSegmented } from "./segmented.js";
import { toast } from "./toast.js";

let ready = null;
const readyDialog = document.getElementById("export-ready-dialog");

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
export function safeFileName(name) {
  return name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim() || "document";
}
