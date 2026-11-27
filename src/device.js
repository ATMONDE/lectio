// Budget mémoire de l'appareil.
//
// Safari sur iPhone/iPad ferme l'onglet sans prévenir (« Un problème est
// survenu à plusieurs reprises ») dès qu'une page dépasse sa part de mémoire,
// bien plus basse que sur un ordinateur, et compte à part la mémoire des
// canvas. Lectio ajuste donc la taille de ce qu'il dessine et garde en
// mémoire selon l'appareil — et se met de lui-même en mode économe si une
// ouverture de document a déjà fait planter l'onglet.

const ua = navigator.userAgent;
const isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const lowMemory = typeof navigator.deviceMemory === "number" && navigator.deviceMemory <= 4;
const isPhone = window.matchMedia("(pointer: coarse)").matches && Math.min(screen.width, screen.height) < 600;

const CRASH_KEY = "lectio:opening";
const SAFE_KEY = "lectio:safe-mode";

function readFlag(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function writeFlag(key, value) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // stockage indisponible : sans conséquence
  }
}

// Une ouverture de document commencée il y a moins de deux minutes et jamais
// terminée : l'onglet a été fermé par le navigateur pendant l'ouverture.
const pendingOpen = Number(readFlag(CRASH_KEY));
export const recoveredFromCrash = pendingOpen > 0 && Date.now() - pendingOpen < 120_000;
if (recoveredFromCrash) writeFlag(SAFE_KEY, "1");
writeFlag(CRASH_KEY, null);

const safeMode = readFlag(SAFE_KEY) === "1";
/** Appareil où chaque mégaoctet compte. */
export const constrained = isIOS || lowMemory || isPhone || safeMode;
export const veryConstrained = safeMode;

export const budget = constrained
  ? {
      pagePixels: veryConstrained ? 2_000_000 : 4_000_000, // pixels d'un canvas de page
      maxOutputScale: veryConstrained ? 1.5 : 2, // densité maximale (écran Retina : 3)
      keepAroundPx: veryConstrained ? 500 : 900, // marge de pages gardées dessinées en défilement
      ocrWidth: veryConstrained ? 1200 : 1500, // largeur de la page lue par la reconnaissance de texte
      ocrPixels: veryConstrained ? 1_800_000 : 3_000_000,
      prefetchPages: veryConstrained ? 0 : 1, // pages traduites en avance (« Tout traduire »)
      warmEngineOnOpen: false, // le traducteur ne se charge qu'à la première demande
      autoImageText: !veryConstrained, // lecture du texte des images d'une page
    }
  : {
      pagePixels: 12_000_000,
      maxOutputScale: 3,
      keepAroundPx: 1400,
      ocrWidth: 2000,
      ocrPixels: 7_000_000,
      prefetchPages: 2,
      warmEngineOnOpen: true,
      autoImageText: true,
    };

/** À appeler avant / après l'ouverture d'un document (détection des plantages). */
export function markOpening() {
  writeFlag(CRASH_KEY, String(Date.now()));
}
export function markOpened() {
  writeFlag(CRASH_KEY, null);
}

/** Mode économe choisi (ou désactivé) depuis les Réglages ; effet au rechargement. */
export function isSafeMode() {
  return safeMode;
}
export function setSafeMode(on) {
  writeFlag(SAFE_KEY, on ? "1" : null);
}
