// Apparence : thème (papier / sépia / nuit / automatique), encre (couleur
// d'accent) et teinte des pages du PDF. Stocké dans localStorage plutôt que
// dans IndexedDB : il faut pouvoir le lire de façon synchrone avant le
// premier affichage (voir theme-boot.js).

const STORAGE_KEY = "lectio:appearance";
const DEFAULT_INK = "onde"; // le bleu d'Atmonde, voir design/tokens.css
// Anciennes valeurs : « bordeaux » était enregistré sans avoir été choisi.
const RETIRED_INKS = new Set(["bordeaux", "indigo"]);

export const THEMES = [
  { value: "auto", label: "Auto" },
  { value: "paper", label: "Clair" },
  { value: "sepia", label: "Sépia" },
  { value: "night", label: "Nuit" },
];

export const INKS = [
  { value: "onde", label: "Bleu onde" },
  { value: "prune", label: "Prune" },
  { value: "foret", label: "Forêt" },
  { value: "terre", label: "Terre de Sienne" },
  { value: "ardoise", label: "Ardoise" },
];

const systemDark = window.matchMedia("(prefers-color-scheme: dark)");

export function getAppearance() {
  let prefs = {};
  try {
    prefs = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}") || {};
  } catch {
    // stockage indisponible (navigation privée stricte) : valeurs par défaut
  }
  const ink = !prefs.ink || RETIRED_INKS.has(prefs.ink) ? DEFAULT_INK : prefs.ink;
  return { theme: prefs.theme || "auto", ink, tint: prefs.tint !== false };
}

export function resolvedTheme() {
  const { theme } = getAppearance();
  if (theme !== "auto") return theme;
  return systemDark.matches ? "night" : "paper";
}

export function setAppearance(patch) {
  const next = { ...getAppearance(), ...patch };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // tant pis : le réglage vaudra pour cette session
  }
  applyAppearance();
}

export function applyAppearance() {
  const { ink, tint } = getAppearance();
  const theme = resolvedTheme();
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.dataset.ink = ink;
  root.dataset.tint = tint ? "on" : "off";
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", getComputedStyle(root).getPropertyValue("--desk").trim());
  document.dispatchEvent(new CustomEvent("lectio:appearance"));
}

systemDark.addEventListener("change", applyAppearance);
applyAppearance();
