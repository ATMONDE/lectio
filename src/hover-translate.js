// Traduction interactive : bulle flottante au survol/tap d'un mot, d'une
// phrase, d'un paragraphe, ou d'une sélection libre. Extrait de main.js le
// 10/09/2026 (voir "Modularisation" dans docs/handoff-technique.md).

import { dom } from "./dom.js";
import { state, TRANSLATE_TIMEOUT_MS } from "./state.js";
import { translateText, loadEngine, isEngineReady } from "./translate.js";
import { addHighlight } from "./db.js";
import { setEngineStatus } from "./status-bar.js";
import { withTimeout } from "./utils.js";

// --- Mode de traduction ----------------------------------------------------
dom.modeSelect.addEventListener("change", () => {
  state.currentMode = dom.modeSelect.value;
  hideBubble();
  hideSelectionButton();
  // Plusieurs ".text-layer" peuvent exister à la fois depuis l'étape 6
  // (mode "défilement continu" : une par page) — on les met toutes à jour,
  // et renderPageIntoWrapper() applique déjà le bon état aux pages
  // rendues plus tard pendant qu'on est en mode "sélection".
  document.querySelectorAll(".text-layer").forEach((el) => {
    el.classList.toggle("selection-mode", state.currentMode === "selection");
  });
});

export function getTextForMode(span) {
  if (state.currentMode === "sentence") return span.dataset.sentence;
  if (state.currentMode === "paragraph") return span.dataset.paragraph;
  return span.dataset.word;
}

// --- Mode "sélection libre" -------------------------------------------------
// "selectionchange" (plutôt que "mouseup") est l'événement fiable pour
// détecter la fin d'une sélection de texte quel que soit l'appareil :
// souris (glisser-déposer), tactile (appui long puis glisser les poignées
// de sélection), ou clavier (Maj + flèches). "mouseup" ne se déclenche pas
// du tout pour une sélection tactile — c'est ce qui empêchait le mode
// "sélection libre" de fonctionner sur téléphone. "selectionchange" se
// déclenche en continu pendant qu'on ajuste la sélection : on debounce
// pour ne réagir qu'une fois le geste terminé — voir "Support tactile"
// dans docs/handoff-technique.md.
document.addEventListener("selectionchange", () => {
  if (state.currentMode !== "selection") return;
  clearTimeout(state.selectionCheckTimer);
  state.selectionCheckTimer = setTimeout(() => {
    const selection = window.getSelection();
    const text = selection.toString().trim();
    const anchorNode = selection.anchorNode;
    const anchorEl = anchorNode && (anchorNode.nodeType === 1 ? anchorNode : anchorNode.parentElement);
    const insideTextLayer = anchorEl && anchorEl.closest(".text-layer");

    if (!text || !insideTextLayer) {
      hideSelectionButton();
      return;
    }
    showSelectionButton(selection, text);
  }, 150);
});

export function showSelectionButton(selection, text) {
  const range = selection.getRangeAt(0);
  const rect = range.getBoundingClientRect();

  // position: fixed (voir style.css) : coordonnées écran directement, pas
  // besoin de soustraire la position d'un conteneur — ça marche pareil
  // qu'il y ait une page ou cent (étape 6).
  dom.selectionButton.style.left = `${rect.left}px`;
  dom.selectionButton.style.top = `${rect.bottom + 6}px`;
  dom.selectionButton.hidden = false;
  dom.selectionButton.onclick = () => {
    triggerTranslation(text, dom.selectionButton);
    hideSelectionButton();
  };
}

export function hideSelectionButton() {
  dom.selectionButton.hidden = true;
}

// Fermeture de la bulle : clic ailleurs, ou survol d'un autre bloc
// (triggerTranslation() remplace alors le contenu de la bulle). La touche
// Échap est gérée dans main.js (elle ferme aussi le panneau latéral, qui
// vit dans un autre module).
document.addEventListener("click", (event) => {
  const clickedInsideBubble = dom.bubble.contains(event.target);
  const clickedTextBlock = event.target.classList?.contains("text-block");
  const clickedSelectionBtn = event.target === dom.selectionButton;
  if (!clickedInsideBubble && !clickedTextBlock && !clickedSelectionBtn) {
    hideBubble();
  }
});

// Changer de langue rend caduques les traductions plein document déjà en
// cache pour l'ancienne paire — voir full-doc-overlay.js, qui écoute aussi
// ce changement pour désactiver l'option.

// --- Traduction (avec filet de sécurité : jamais bloqué indéfiniment) -----
export async function triggerTranslation(text, anchorEl) {
  if (!text || !text.trim()) return;
  const sourceLang = dom.sourceLangSelect.value;
  const targetLang = dom.targetLangSelect.value;

  positionBubbleNear(anchorEl);
  dom.bubble.hidden = false;
  dom.bubble.classList.remove("bubble-error");
  dom.bubbleText.textContent = "Traduction…";
  // Réinitialisé à chaque traduction — le bouton ne réapparaît que si
  // celle-ci réussit vraiment (voir plus bas) et qu'un document est ouvert.
  dom.bubbleHighlightBtn.hidden = true;
  dom.bubbleHighlightBtn.disabled = false;
  dom.bubbleHighlightBtn.textContent = "☆ Surligner";
  state.lastTranslation = null;

  try {
    if (!isEngineReady(sourceLang, targetLang)) {
      dom.bubbleText.textContent = "Chargement du moteur de traduction (une seule fois)…";
      await loadEngine(sourceLang, targetLang, (progress) => {
        setEngineStatus(progress);
        dom.bubbleText.textContent = `Téléchargement du moteur de traduction… ${Math.round(progress)}%`;
      });
      dom.engineStatusText.textContent = "Moteur de traduction prêt ✅";
      setTimeout(() => (dom.engineStatus.hidden = true), 1500);
    }

    dom.bubbleText.textContent = "Traduction…";
    const translated = await withTimeout(
      translateText(text, sourceLang, targetLang),
      TRANSLATE_TIMEOUT_MS,
      `La traduction dépasse ${TRANSLATE_TIMEOUT_MS / 1000}s — vérifie la console (F12) pour le détail.`
    );
    dom.bubbleText.textContent = translated || "(traduction vide)";

    // Surlignage (étape 4) : seulement si la traduction a vraiment abouti
    // et qu'elle appartient à un document (pas de surlignage "hors sol").
    if (translated && state.currentDocumentId) {
      state.lastTranslation = {
        sourceText: text,
        translatedText: translated,
        sourceLang,
        targetLang,
        page: state.currentPage,
      };
      dom.bubbleHighlightBtn.hidden = false;
    }
  } catch (err) {
    console.error("Traduction indisponible :", err);
    dom.bubbleText.textContent = err?.message || "Traduction indisponible pour le moment.";
    dom.bubble.classList.add("bubble-error");
  }
}

// Bouton "☆ Surligner" dans la bulle — enregistre la traduction affichée
// comme surlignage du document courant (voir "Surlignages" dans
// docs/handoff-technique.md).
dom.bubbleHighlightBtn.addEventListener("click", async (event) => {
  event.stopPropagation(); // ne pas fermer la bulle (voir listener "click" plus haut)
  if (!state.lastTranslation || !state.currentDocumentId) return;

  dom.bubbleHighlightBtn.disabled = true;
  try {
    await addHighlight({
      id: crypto.randomUUID(),
      documentId: state.currentDocumentId,
      page: state.lastTranslation.page,
      sourceText: state.lastTranslation.sourceText,
      translatedText: state.lastTranslation.translatedText,
      sourceLang: state.lastTranslation.sourceLang,
      targetLang: state.lastTranslation.targetLang,
      createdAt: Date.now(),
    });
    dom.bubbleHighlightBtn.textContent = "★ Surligné";
  } catch (err) {
    console.error("Impossible d'enregistrer le surlignage :", err);
    dom.bubbleHighlightBtn.disabled = false;
  }
});

export function positionBubbleNear(el) {
  // position: fixed (voir style.css) : coordonnées écran directement.
  const rect = el.getBoundingClientRect();
  dom.bubble.style.left = `${rect.left}px`;
  dom.bubble.style.top = `${rect.bottom + 6}px`;
}

export function hideBubble() {
  dom.bubble.hidden = true;
}
