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

const STEPS_KEY = "lectio:steps"; // opérations lourdes en cours (journal de plantage)
const INCIDENT_KEY = "lectio:incident"; // dernière opération pendant laquelle l'onglet a été fermé
const LEGACY_KEY = "lectio:opening";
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

// ─── Journal de plantage ───────────────────────────────────────────────
// Avant chaque opération lourde, on note son nom ; on l'efface une fois
// finie. Si l'onglet est fermé par le navigateur au milieu, la note reste :
// au rechargement suivant, on sait QUELLE opération a fait déborder la
// mémoire (affiché à l'utilisateur et dans les Réglages).
function readSteps() {
  try {
    return JSON.parse(readFlag(STEPS_KEY) || "[]");
  } catch {
    return [];
  }
}

// Chaque onglet a son nom : le travail en cours dans un autre onglet n'est
// pas un plantage de celui-ci. (Le nom survit au rechargement automatique
// qui suit un plantage.)
const TAB = (() => {
  try {
    const name = sessionStorage.getItem("lectio:tab") || Math.random().toString(36).slice(2, 10);
    sessionStorage.setItem("lectio:tab", name);
    return name;
  } catch {
    return "";
  }
})();
const RECENT_MS = 180_000;
const recentSteps = readSteps().filter((step) => Date.now() - step.t < RECENT_MS);
const mine = (step) => !step.tab || step.tab === TAB;
const unfinished = recentSteps.filter(mine);
const legacyOpening = Number(readFlag(LEGACY_KEY));
if (legacyOpening && Date.now() - legacyOpening < 120_000) unfinished.push({ label: "ouverture du document", t: legacyOpening });
writeFlag(LEGACY_KEY, null);
const saveSteps = (steps) => writeFlag(STEPS_KEY, steps.length ? JSON.stringify(steps) : null);
saveSteps(recentSteps.filter((step) => !mine(step)));
// Rechargement ou fermeture par l'utilisateur : la page est prévenue, ce
// n'est pas un plantage (un onglet tué par le système ne reçoit rien).
window.addEventListener("pagehide", () => saveSteps(readSteps().filter((step) => !mine(step))));

/** Étape pendant laquelle l'onglet a été fermé lors de la visite précédente. */
export const crashStep = unfinished.length ? unfinished[unfinished.length - 1].label : null;
export const recoveredFromCrash = Boolean(crashStep);
if (recoveredFromCrash) {
  writeFlag(SAFE_KEY, "1");
  writeFlag(INCIDENT_KEY, JSON.stringify({ label: crashStep, t: Date.now(), ua: navigator.userAgent }));
}

/** Dernier incident enregistré ({ label, t, ua }), pour les Réglages. */
export function lastIncident() {
  try {
    return JSON.parse(readFlag(INCIDENT_KEY) || "null");
  } catch {
    return null;
  }
}

// Les dernières étapes commencées (réussies ou non) : le contexte d'un
// plantage, joint au rapport.
const TRAIL_KEY = "lectio:trail";
function readTrail() {
  try {
    return JSON.parse(readFlag(TRAIL_KEY) || "[]");
  } catch {
    return [];
  }
}
/** Dernières étapes, au moment du chargement (celles de la visite qui a planté). */
const previousTrail = readTrail();

let stepId = 0;
/** Note le début d'une opération lourde ; retourne de quoi la clore. */
function beginStep(label) {
  stepId += 1;
  const id = stepId;
  writeFlag(STEPS_KEY, JSON.stringify([...readSteps(), { id, tab: TAB, label, t: Date.now() }]));
  const trail = readTrail();
  trail.push(`${new Date().toISOString().slice(11, 19)} ${label}`);
  writeFlag(TRAIL_KEY, JSON.stringify(trail.slice(-12)));
  let done = false;
  return () => {
    if (done) return;
    done = true;
    saveSteps(readSteps().filter((step) => step.id !== id || step.tab !== TAB));
  };
}

/** Suit une promesse comme une étape (close quand elle se termine). */
export function trackStep(label, promise) {
  const end = beginStep(label);
  return Promise.resolve(promise).finally(end);
}

const safeMode = readFlag(SAFE_KEY) === "1";
/** Appareil où chaque mégaoctet compte. */
export const constrained = isIOS || lowMemory || isPhone || safeMode;
export const veryConstrained = safeMode;
// « Allégé » : la feuille de style remplace les effets coûteux en mémoire
// graphique (flous d'arrière-plan, filtres sur les pages) par des équivalents
// plats — voir styles/, :root[data-lite="on"].
document.documentElement.dataset.lite = constrained ? "on" : "off";
export { isIOS };

export const budget = constrained
  ? {
      pagePixels: veryConstrained ? 1_500_000 : 4_000_000, // pixels d'un canvas de page
      maxOutputScale: veryConstrained ? 1.25 : 2, // densité maximale (écran Retina : 3)
      keepAroundPx: veryConstrained ? 500 : 900, // marge de pages gardées dessinées en défilement
      ocrWidth: veryConstrained ? 1100 : 1500, // largeur de la page lue par la reconnaissance de texte
      ocrPixels: veryConstrained ? 1_400_000 : 3_000_000,
      prefetchPages: veryConstrained ? 0 : 1, // pages traduites en avance (« Tout traduire »)
      // iPhone (mémoire très surveillée) : le traducteur ne se charge qu'à la
      // première demande. Android et autres : préparé dès l'ouverture.
      warmEngineOnOpen: !isIOS && !lowMemory && !veryConstrained,
      autoImageText: !veryConstrained, // lecture du texte des images d'une page
      autoOcr: !veryConstrained, // en mode économe, une page scannée se lit à la demande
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
      autoOcr: true,
    };

/** Rend tout de suite la mémoire d'un canvas (Safari la garde sinon jusqu'au ramasse-miettes). */
export function freeCanvas(canvas) {
  if (!canvas) return;
  canvas.width = 0;
  canvas.height = 0;
}

/** Mode économe choisi (ou désactivé) depuis les Réglages ; effet au rechargement. */
export function isSafeMode() {
  return safeMode;
}
export function setSafeMode(on) {
  writeFlag(SAFE_KEY, on ? "1" : null);
  if (!on) writeFlag(INCIDENT_KEY, null);
}

// ─── Un seul moteur lourd à la fois (appareils modestes) ──────────────
// Le traducteur (modèle neuronal) et la lecture des pages scannées
// (Tesseract) occupent chacun des dizaines à des centaines de mégaoctets.
// Sur téléphone, ils ne sont jamais en mémoire en même temps : avant de
// passer de l'un à l'autre, le précédent est déchargé (il se recharge depuis
// le cache du navigateur en quelques secondes s'il resservira).
const engineReleasers = {};
let engineChain = Promise.resolve();
let activeEngine = null;

export function registerEngine(name, release) {
  engineReleasers[name] = release;
}

export function useEngine(name, task) {
  if (!constrained) return task();
  const run = engineChain.then(async () => {
    if (activeEngine && activeEngine !== name) {
      try {
        await engineReleasers[activeEngine]?.();
      } catch {
        // déjà déchargé
      }
    }
    activeEngine = name;
    return task();
  });
  engineChain = run.catch(() => {});
  return run;
}

// La version vit à un seul endroit : CACHE_VERSION, dans sw.js, que chaque
// mise en ligne rend unique. Le service worker en service dit la sienne ;
// sans lui, les fichiers viennent du réseau, comme sw.js.
async function runningVersion() {
  const worker = navigator.serviceWorker?.controller;
  const name = worker
    ? await new Promise((resolve) => {
        const { port1, port2 } = new MessageChannel();
        port1.onmessage = (event) => resolve(event.data);
        setTimeout(resolve, 1500);
        worker.postMessage("version", [port2]);
      })
    : await fetch("./sw.js", { cache: "no-store" }).then((response) => response.text()).catch(() => "");
  return /lectio-shell-(v[\w-]+)/.exec(name || "")?.[1] || "inconnue";
}

/** Envoie le rapport du dernier plantage (sur demande de l'utilisateur). */
export async function sendCrashReport() {
  const incident = lastIncident();
  const body = {
    step: incident?.label || crashStep || "inconnue",
    trail: previousTrail,
    ua: navigator.userAgent,
    screen: `${screen.width}x${screen.height} @${window.devicePixelRatio}`,
    memory: navigator.deviceMemory ? `${navigator.deviceMemory} Go` : "inconnue",
    safeMode,
    version: await runningVersion(),
  };
  const response = await fetch("./api/report", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
}
