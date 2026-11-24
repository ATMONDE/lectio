// Proposition d'installation de l'application, adaptée au navigateur.
//
// Il n'existe pas UNE façon d'installer une application web : chaque
// famille de navigateurs a la sienne, et certaines n'en ont pas.
//  - Chrome, Edge, Brave, Opera, Samsung Internet… (moteur Chromium) :
//    le navigateur nous confie un évènement « beforeinstallprompt » ; notre
//    bouton « Installer » ouvre alors sa vraie fenêtre d'installation.
//  - iPhone / iPad : Apple n'offre aucun bouton programmable. On ne peut
//    qu'indiquer le geste (Partager → « Sur l'écran d'accueil »).
//  - Safari sur Mac, Firefox sur Android : un menu du navigateur.
//  - Firefox sur ordinateur : pas d'installation d'applications web.
//  - Navigateur intégré à une appli (Instagram, WhatsApp, Facebook…) :
//    il faut d'abord ouvrir le site dans le vrai navigateur.
// La carte apparaît une fois, à la première visite ; « Plus tard » la fait
// taire, et elle reste accessible depuis les Réglages.
import { dom } from "./dom.js";
import { animate, spring } from "./fx.js";
import { toast } from "./toast.js";

const DISMISS_KEY = "lectio:install-dismissed";
const card = dom.installCard;
const titleEl = card.querySelector("#install-title");
const textEl = card.querySelector("#install-text");
const stepsEl = card.querySelector("#install-steps");
const installBtn = card.querySelector("#install-now-btn");
const laterBtn = card.querySelector("#install-later-btn");

let deferredPrompt = null; // l'évènement confié par les navigateurs Chromium

export function isInstalled() {
  return window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
}

/** Identifie le navigateur et l'appareil (assez pour choisir les bonnes consignes). */
export function detectBrowser(ua = navigator.userAgent, nav = navigator) {
  const isIOS = /iPad|iPhone|iPod/.test(ua) || (nav.platform === "MacIntel" && nav.maxTouchPoints > 1);
  const isAndroid = /Android/.test(ua);
  const inApp = /FBAN|FBAV|FB_IAB|Instagram|Line\/|WhatsApp|Snapchat|TikTok|musical_ly|Twitter|LinkedInApp|Pinterest|MicroMessenger|; wv\)/.test(ua);
  let name = "other";
  if (/SamsungBrowser/.test(ua)) name = "samsung";
  else if (/FxiOS|Firefox/.test(ua)) name = "firefox";
  else if (/EdgiOS|EdgA|Edg\//.test(ua)) name = "edge";
  else if (/OPR\/|OPT\/|OPiOS/.test(ua)) name = "opera";
  else if (/CriOS|Chrome|Chromium/.test(ua)) name = "chrome";
  else if (/Safari/.test(ua)) name = "safari";
  return { name, isIOS, isAndroid, isMobile: isIOS || isAndroid, inApp };
}

function instructions() {
  const b = detectBrowser();
  if (b.inApp) {
    return {
      text: "Tu regardes Lectio depuis une autre application. Pour l'installer, il faut d'abord l'ouvrir dans ton vrai navigateur.",
      steps: ["Touche le menu ⋯ (ou ⋮) en haut de l'écran", "Choisis « Ouvrir dans le navigateur » (Chrome, Safari…)", "L'installation te sera proposée là-bas"],
    };
  }
  if (b.isIOS) {
    const share =
      b.name === "safari"
        ? "Touche le bouton Partager (le carré avec une flèche vers le haut), en bas de l'écran"
        : "Touche le bouton Partager (le carré avec une flèche vers le haut), près de la barre d'adresse";
    return {
      text: "Sur iPhone et iPad, l'installation se fait en trois gestes :",
      steps: [share, "Fais défiler et choisis « Sur l'écran d'accueil »", "Touche « Ajouter » — l'icône Lectio apparaît avec tes autres applications"],
      note: b.name === "safari" ? "" : "Si « Sur l'écran d'accueil » n'apparaît pas, ouvre ce site dans Safari.",
    };
  }
  if (b.name === "safari") {
    return {
      text: "Dans Safari sur Mac :",
      steps: ["Ouvre le menu Fichier, tout en haut de l'écran", "Choisis « Ajouter au Dock… »", "Valide avec « Ajouter » — Lectio s'ouvre ensuite comme une application"],
      note: "Il faut Safari 17 (macOS Sonoma) ou plus récent. Sinon, Chrome ou Edge savent aussi installer Lectio.",
    };
  }
  if (b.name === "firefox" && b.isAndroid) {
    return {
      text: "Dans Firefox sur Android :",
      steps: ["Touche le menu ⋮", "Choisis « Ajouter à l'écran d'accueil » (ou « Installer »)", "Confirme — l'icône Lectio apparaît sur ton écran d'accueil"],
    };
  }
  if (b.name === "firefox") {
    return {
      text: "Firefox sur ordinateur ne sait pas installer d'applications web. Lectio fonctionne très bien ici, dans un onglet.",
      steps: ["Pour une vraie installation, ouvre lectio-ivory.vercel.app dans Chrome, Edge ou Brave", "Ou garde cette page en marque-page (Ctrl + D)"],
    };
  }
  if (b.name === "samsung") {
    return {
      text: "Dans Samsung Internet :",
      steps: ["Touche le menu ☰ en bas de l'écran", "Choisis « Ajouter la page à », puis « Écran d'accueil »", "Confirme — l'icône Lectio apparaît sur ton écran d'accueil"],
    };
  }
  if (b.isAndroid) {
    return {
      text: "Sur Android :",
      steps: ["Touche le menu ⋮ en haut à droite", "Choisis « Ajouter à l'écran d'accueil » ou « Installer l'application »", "Confirme — l'icône Lectio apparaît sur ton écran d'accueil"],
    };
  }
  return {
    text: "Sur ordinateur (Chrome, Edge, Brave, Opera…) :",
    steps: ["Clique sur l'icône d'installation à droite de la barre d'adresse (un écran avec une flèche)", "Ou ouvre le menu ⋮ puis « Caster, enregistrer et partager » → « Installer Lectio »", "Lectio s'ouvre alors dans sa propre fenêtre, avec son icône"],
  };
}

function render() {
  titleEl.textContent = "Installer Lectio";
  stepsEl.textContent = "";
  if (deferredPrompt) {
    textEl.textContent =
      "Comme une vraie application : son icône, sa propre fenêtre, et la lecture même sans connexion. Gratuit, sans compte.";
    stepsEl.hidden = true;
    installBtn.hidden = false;
    laterBtn.textContent = "Plus tard";
    return;
  }
  const { text, steps, note } = instructions();
  textEl.textContent = text;
  steps.forEach((step) => {
    const li = document.createElement("li");
    li.textContent = step;
    stepsEl.appendChild(li);
  });
  if (note) {
    const li = document.createElement("li");
    li.className = "install-note";
    li.textContent = note;
    stepsEl.appendChild(li);
  }
  stepsEl.hidden = false;
  installBtn.hidden = true;
  laterBtn.textContent = "J'ai compris";
}

export function showInstallCard() {
  if (isInstalled()) {
    toast("Lectio est déjà installée sur cet appareil.");
    return;
  }
  render();
  const wasHidden = card.hidden;
  card.hidden = false;
  if (wasHidden) animate(card, { opacity: [0, 1], y: [24, 0] }, spring(380, 32));
}

function hideInstallCard(remember) {
  card.hidden = true;
  if (!remember) return;
  try {
    localStorage.setItem(DISMISS_KEY, String(Date.now()));
  } catch {
    // stockage indisponible : la carte pourra réapparaître, sans gravité
  }
}

function wasDismissed() {
  try {
    return Boolean(localStorage.getItem(DISMISS_KEY));
  } catch {
    return false;
  }
}

window.addEventListener("beforeinstallprompt", (event) => {
  // On garde la main : c'est notre carte qui propose, au bon moment.
  event.preventDefault();
  deferredPrompt = event;
  if (!card.hidden) render();
});

window.addEventListener("appinstalled", () => {
  deferredPrompt = null;
  hideInstallCard(true);
  toast("Lectio est installée. Tu la retrouveras avec tes autres applications.");
});

installBtn.addEventListener("click", async () => {
  if (!deferredPrompt) return;
  const promptEvent = deferredPrompt;
  deferredPrompt = null; // un évènement ne sert qu'une fois
  promptEvent.prompt();
  const choice = await promptEvent.userChoice.catch(() => null);
  // Acceptée ou non, on ne repose pas la question tout seul (elle reste dans les Réglages).
  hideInstallCard(true);
  if (choice?.outcome !== "accepted") toast("Pas de souci — tu pourras installer Lectio depuis les Réglages.");
});

laterBtn.addEventListener("click", () => hideInstallCard(true));
card.querySelector("#install-close-btn").addEventListener("click", () => hideInstallCard(true));
document.getElementById("install-link")?.addEventListener("click", showInstallCard);

// Première visite : on laisse le temps de découvrir la page (et au
// navigateur de nous confier son évènement), puis on propose — seulement
// sur l'accueil, jamais au milieu d'une lecture.
if (!isInstalled() && !wasDismissed()) {
  setTimeout(() => {
    if (document.body.dataset.view === "home" && card.hidden && !document.querySelector("dialog[open]")) showInstallCard();
  }, 3500);
}
if (isInstalled()) document.getElementById("install-link")?.setAttribute("hidden", "");
