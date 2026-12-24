// Petites fonctions sans état, utilisées par plusieurs modules.

/** Nom de fichier rendu lisible : « cours_de_maths » → « cours de maths ». */
export const prettyTitle = (title) => String(title || "Document").replace(/_+/gu, " ").replace(/\s+/gu, " ").trim() || "Document";

export function escapeHtml(str) {
  // Guillemets compris : le résultat sert aussi dans des attributs (un nom de
  // fichier contenant « " » ne doit pas pouvoir en ajouter un).
  const entities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  return String(str ?? "").replace(/[&<>"']/g, (char) => entities[char]);
}

/**
 * Fait échouer une promesse trop lente. Le compte à rebours peut être suspendu :
 * le téléchargement du traducteur n'est pas une traduction qui traîne.
 */
export function pausableTimeout(ms, message) {
  let timer = null;
  let fail;
  const expired = new Promise((_, reject) => {
    fail = () => reject(readableError(message));
  });
  expired.catch(() => {});
  const resume = () => {
    clearTimeout(timer);
    timer = setTimeout(fail, ms);
  };
  const pause = () => clearTimeout(timer);
  return {
    pause,
    resume,
    race(promise) {
      resume();
      return Promise.race([promise, expired]).finally(pause);
    },
  };
}

// Annonce discrète aux lecteurs d'écran. Un message qui ne diffère que par
// ses chiffres (« 12 % », « 13 % »…) n'est pas répété.
let lastAnnounced = "";
export function announce(message) {
  const gist = message.replace(/[\d%\s]+/gu, " ");
  if (gist === lastAnnounced) return;
  lastAnnounced = gist;
  document.getElementById("announcer").textContent = message;
}

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function debounce(fn, ms) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

/** Cellule de CSV. Une valeur qui commence comme une formule de tableur est
 *  neutralisée : un texte venu d'un PDF ne doit rien exécuter dans Excel. */
export function csvCell(value) {
  let text = String(value ?? "");
  if (/^[=+\-@\t\r]/.test(text) && !/^-?\d/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

/** Icône du sprite défini dans index.html. */
export function icon(name) {
  return `<svg class="icon" aria-hidden="true"><use href="#i-${name}" /></svg>`;
}

/** « il y a 3 jours », « hier », « à l'instant »… */
export function timeAgo(timestamp) {
  if (!timestamp) return "";
  const seconds = Math.round((timestamp - Date.now()) / 1000);
  const abs = Math.abs(seconds);
  if (abs < 60) return "à l'instant";
  const rtf = new Intl.RelativeTimeFormat("fr", { numeric: "auto" });
  if (abs < 3600) return rtf.format(Math.round(seconds / 60), "minute");
  if (abs < 86400) return rtf.format(Math.round(seconds / 3600), "hour");
  if (abs < 86400 * 30) return rtf.format(Math.round(seconds / 86400), "day");
  if (abs < 86400 * 365) return rtf.format(Math.round(seconds / (86400 * 30)), "month");
  return rtf.format(Math.round(seconds / (86400 * 365)), "year");
}

/** Demande de confirmation dans le style de l'app (remplace window.confirm). */
export function confirmDialog({ title, text, okLabel = "Supprimer" }) {
  const dialog = document.getElementById("confirm-dialog");
  document.getElementById("confirm-title").textContent = title;
  document.getElementById("confirm-text").textContent = text;
  document.getElementById("confirm-ok").textContent = okLabel;
  return new Promise((resolve) => {
    dialog.addEventListener("close", () => resolve(dialog.returnValue === "ok"), { once: true });
    dialog.returnValue = "cancel";
    dialog.showModal();
  });
}

export function downloadTextFile(filename, content, mime = "text/plain") {
  const url = URL.createObjectURL(new Blob([content], { type: `${mime};charset=utf-8` }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Erreur dont le message est écrit pour l'utilisateur (montré tel quel). */
export function readableError(message) {
  return Object.assign(new Error(message), { readable: true });
}
