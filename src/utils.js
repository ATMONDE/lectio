// Petites fonctions utilitaires sans état, utilisées par plusieurs modules
// — extrait de main.js le 10/09/2026 (voir "Modularisation" dans
// docs/handoff-technique.md).

// Échappe le texte inséré via innerHTML (titres de fichiers, contenu
// traduit) — évite qu'un nom de fichier ou une traduction contenant des
// caractères spéciaux ne casse le balisage du panneau.
export function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str ?? "";
  return div.innerHTML;
}

// Filet de sécurité générique : rejette après `ms` millisecondes plutôt que
// de laisser une promesse bloquer indéfiniment (utilisé par la traduction
// au survol — voir hover-translate.js).
export function withTimeout(promise, ms, timeoutMessage) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(timeoutMessage)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}
