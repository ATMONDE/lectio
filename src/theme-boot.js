// Applique le thème et l'encre choisis AVANT le premier affichage, pour ne
// jamais flasher du clair au sombre. Script classique (pas un module) et
// synchrone, chargé dans <head> — il doit rester minuscule.
// Les mêmes clés sont lues/écrites par src/appearance.js.
(function () {
  var root = document.documentElement;
  var prefs = {};
  try {
    prefs = JSON.parse(localStorage.getItem("lectio:appearance") || "{}") || {};
  } catch (e) {}
  var theme = prefs.theme || "auto";
  if (theme === "auto") {
    theme = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "night" : "paper";
  }
  root.dataset.theme = theme;
  root.dataset.ink = !prefs.ink || prefs.ink === "bordeaux" || prefs.ink === "indigo" ? "onde" : prefs.ink;
  // Déjà venu : l'accueil s'ouvre directement sur ses documents.
  try {
    if (localStorage.getItem("lectio:has-docs")) root.dataset.returning = "on";
  } catch (e) {}
  root.dataset.tint = prefs.tint === false ? "off" : "on";
})();
