// Traduction plein document (sur-couche non destructive) — extrait de
// main.js le 10/09/2026 (voir "Modularisation" dans
// docs/handoff-technique.md). Principe validé le 10/09/2026 : on ne
// modifie jamais le PDF source. On dessine, par-dessus le canvas du PDF,
// un rectangle opaque (couleur réglable dans "Réglages") suivi du texte
// traduit, ligne par ligne — voir "Traduction plein document" dans
// docs/handoff-technique.md pour l'analyse complète.

import { dom } from "./dom.js";
import { state } from "./state.js";
import { translateText, loadEngine, isEngineReady } from "./translate.js";
import { saveSetting, getSetting } from "./db.js";
import { showStatusBar, hideStatusBar } from "./status-bar.js";

getSetting("overlayBackgroundColor", state.overlayBackgroundColor).then((value) => {
  state.overlayBackgroundColor = value;
});

dom.translateDocBtn.addEventListener("click", () => {
  if (!state.pdfDoc) return;
  state.fullDocTranslationEnabled = !state.fullDocTranslationEnabled;
  dom.translateDocBtn.setAttribute("aria-pressed", String(state.fullDocTranslationEnabled));

  if (state.fullDocTranslationEnabled) {
    state.pageState.forEach((pState, num) => {
      if (pState.rendered) queueOverlay(num);
    });
  } else {
    hideAllOverlays();
    hideStatusBar();
  }
});

// Changer de langue rend caduques les traductions plein document déjà en
// cache pour l'ancienne paire — plutôt que de les mélanger avec la
// nouvelle langue, on désactive simplement le mode (le cache par page reste
// disponible si on revient à cette paire de langues, voir
// applyFullPageOverlay()).
[dom.sourceLangSelect, dom.targetLangSelect].forEach((select) => {
  select.addEventListener("change", () => {
    if (!state.fullDocTranslationEnabled) return;
    state.fullDocTranslationEnabled = false;
    dom.translateDocBtn.setAttribute("aria-pressed", "false");
    hideAllOverlays();
    showStatusBar(
      "Changement de langue : traduction plein document désactivée — réactive-la pour retraduire.",
      100
    );
    setTimeout(hideStatusBar, 3000);
  });
});

export function overlayLangKey() {
  return `${dom.sourceLangSelect.value}:${dom.targetLangSelect.value}`;
}

// Sérialise les traductions plein document (une page à la fois, chaque
// page traduisant ses lignes une à une) — évite de bombarder le moteur de
// traduction de dizaines d'appels en parallèle si plusieurs pages
// deviennent visibles d'un coup pendant qu'on défile vite.
export function queueOverlay(num) {
  state.overlayChain = state.overlayChain.then(() => applyFullPageOverlay(num)).catch((err) => {
    console.error("Traduction plein document impossible pour la page", num, err);
  });
  return state.overlayChain;
}

async function applyFullPageOverlay(num) {
  if (!state.fullDocTranslationEnabled) return;
  const pState = state.pageState.get(num);
  if (!pState || !pState.rendered || !pState.lines.length) return;

  const langKey = overlayLangKey();

  // Déjà traduite pour cette paire de langues (page déjà vue avec la
  // traduction plein document active) : on redessine juste depuis le
  // cache, aucun nouvel appel de traduction nécessaire.
  if (pState.translatedLines && pState.overlayLangKey === langKey) {
    drawOverlayFromCache(num);
    return;
  }

  const sourceLang = dom.sourceLangSelect.value;
  const targetLang = dom.targetLangSelect.value;

  try {
    if (!isEngineReady(sourceLang, targetLang)) {
      showStatusBar("Traduction du document — chargement du moteur de traduction…", 0);
      await loadEngine(sourceLang, targetLang, (progress) =>
        showStatusBar(`Traduction du document — chargement du moteur… ${Math.round(progress)}%`, progress)
      );
    }

    const translatedLines = [];
    for (let i = 0; i < pState.lines.length; i += 1) {
      if (!state.fullDocTranslationEnabled) return; // désactivé pendant la boucle : on arrête proprement
      const line = pState.lines[i];
      showStatusBar(
        `Traduction du document — page ${num}, ligne ${i + 1}/${pState.lines.length}…`,
        ((i + 1) / pState.lines.length) * 100
      );

      let translated = line.text;
      try {
        translated = (await translateText(line.text, sourceLang, targetLang)) || line.text;
      } catch (err) {
        // On garde le texte original plutôt que de laisser un rectangle
        // vide — une ligne non traduite reste lisible, un trou ne l'est pas.
        console.error(`Ligne non traduite (page ${num}) :`, err);
      }
      translatedLines.push({ ...line, translated });
    }

    pState.translatedLines = translatedLines;
    pState.overlayLangKey = langKey;
    hideStatusBar();
    drawOverlayFromCache(num);
  } catch (err) {
    // Bug réel trouvé le 10/09/2026 (voir docs/handoff-technique.md,
    // "Message d'erreur manquant") : cette erreur n'était affichée qu'en
    // console (F12) — pour l'utilisateur, cliquer sur "Traduire tout le
    // document" semblait alors ne rien faire du tout, sans aucune
    // indication de la cause (échec réseau au chargement du moteur, paire
    // de langues non prise en charge, etc.). On affiche maintenant
    // clairement l'échec, et on désactive proprement l'option plutôt que
    // de la laisser "activée" (bouton enfoncé) sans rien afficher.
    console.error("Traduction plein document impossible :", err);
    state.fullDocTranslationEnabled = false;
    dom.translateDocBtn.setAttribute("aria-pressed", "false");
    hideAllOverlays();
    showStatusBar(
      `Traduction plein document impossible : ${err?.message || "erreur inconnue"} (détail dans la console, F12).`,
      null,
      true
    );
  }
}

// Dessine (ou redessine) la sur-couche d'une page à partir des traductions
// déjà en cache — utilisé aussi bien après une traduction fraîche que
// lorsqu'on change juste la couleur de fond dans les réglages (pas besoin
// de retraduire pour ça, voir settings-panel.js).
export function drawOverlayFromCache(num) {
  const pState = state.pageState.get(num);
  if (!pState || !pState.translatedLines || !pState.overlayCanvas) return;

  const canvas = pState.overlayCanvas;
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  const textColor = pickReadableTextColor(state.overlayBackgroundColor);

  pState.translatedLines.forEach((line) => {
    const padY = 2;
    ctx.fillStyle = state.overlayBackgroundColor;
    ctx.fillRect(line.left - 1, line.top - padY, line.width + 2, line.height + padY * 2);

    // La traduction n'a presque jamais la même longueur que l'original : on
    // réduit la taille de police jusqu'à ce qu'elle rentre dans la largeur
    // de la ligne (repli MVP plutôt qu'un retour à la ligne, qui déplacerait
    // le texte des lignes suivantes).
    let fontSize = Math.max(6, Math.round(line.height));
    ctx.font = `${fontSize}px Karla, sans-serif`;
    while (fontSize > 6 && ctx.measureText(line.translated).width > line.width) {
      fontSize -= 1;
      ctx.font = `${fontSize}px Karla, sans-serif`;
    }

    ctx.fillStyle = textColor;
    ctx.textBaseline = "top";
    const verticalOffset = Math.max(0, (line.height - fontSize) / 2);
    ctx.fillText(line.translated, line.left, line.top + verticalOffset);
  });

  canvas.hidden = false;
}

// Choix simple noir/blanc selon la luminance perçue de la couleur de fond
// choisie dans les réglages — pas un vrai calcul de contraste WCAG (pas
// nécessaire ici, juste garder le texte traduit lisible quelle que soit la
// couleur choisie).
function pickReadableTextColor(hexColor) {
  const hex = hexColor.replace("#", "");
  if (hex.length !== 6) return "#1a1a1a";
  const r = parseInt(hex.slice(0, 2), 16) / 255;
  const g = parseInt(hex.slice(2, 4), 16) / 255;
  const b = parseInt(hex.slice(4, 6), 16) / 255;
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return luminance > 0.55 ? "#1a1a1a" : "#ffffff";
}

export function hideAllOverlays() {
  state.pageState.forEach((pState) => {
    if (pState.overlayCanvas) pState.overlayCanvas.hidden = true;
  });
}

// Réglage "Couleur de fond de la traduction plein document" (voir
// settings-panel.js) — un changement de couleur redessine juste les pages
// déjà traduites depuis le cache, sans retraduire.
export function updateOverlayBackgroundColor(newColor) {
  state.overlayBackgroundColor = newColor;
  saveSetting("overlayBackgroundColor", state.overlayBackgroundColor).catch((err) =>
    console.error("Sauvegarde de la couleur de traduction plein document impossible :", err)
  );
  if (state.fullDocTranslationEnabled) {
    state.pageState.forEach((pState, num) => {
      if (pState.translatedLines) drawOverlayFromCache(num);
    });
  }
}
