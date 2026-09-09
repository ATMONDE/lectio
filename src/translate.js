// Fournisseur de traduction 100% côté client : aucun serveur à payer/héberger,
// le calcul se fait sur l'appareil de chaque utilisateur.
//
// Historique des deux essais précédents (voir docs/handoff-technique.md) :
//   1. API `Translator` intégrée à Chrome/Edge → retirée : exige un vrai
//      clic pour télécharger son modèle, incompatible avec un survol auto.
//   2. Modèle unique multilingue NLLB-200-distilled-600M → retiré : trop
//      gros pour la mémoire WASM du navigateur ("failed to allocate a
//      buffer of size 1181496152" ≈ 1,1 Go — plantage systématique).
//
// Solution actuelle : un petit modèle OPUS-MT dédié par paire de langues
// (Xenova/opus-mt-{source}-{cible}), ~75-150 Mo, largement testé avec
// transformers.js. Exactement l'idée d'origine : on télécharge la langue
// dont on a besoin, pas un mégamodèle universel.
//
// Paires vérifiées disponibles pour l'instant (voir la note dans
// docs/handoff-technique.md pour en ajouter d'autres en toute sécurité).
const MODEL_TABLE = {
  "en-fr": "Xenova/opus-mt-en-fr",
  "fr-en": "Xenova/opus-mt-fr-en",
  "en-es": "Xenova/opus-mt-en-es",
  "es-en": "Xenova/opus-mt-es-en",
  "en-de": "Xenova/opus-mt-en-de",
  "de-en": "Xenova/opus-mt-de-en",
};

export const LANGUAGES = {
  en: { label: "Anglais" },
  fr: { label: "Français" },
  es: { label: "Espagnol" },
  de: { label: "Allemand" },
};

const TRANSFORMERS_CDN_URL = "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1/+esm";

let transformersModulePromise = null;
function getTransformersModule() {
  if (!transformersModulePromise) {
    transformersModulePromise = import(TRANSFORMERS_CDN_URL);
  }
  return transformersModulePromise;
}

const pipelineCache = new Map(); // pairKey -> Promise<pipeline>
const resolvedPairs = new Set();

function getPipeline(pairKey, onProgress) {
  if (!pipelineCache.has(pairKey)) {
    const modelId = MODEL_TABLE[pairKey];
    const promise = getTransformersModule()
      .then(({ pipeline }) =>
        pipeline("translation", modelId, {
          progress_callback: (p) => {
            if (p.status === "progress" && typeof p.progress === "number") {
              onProgress?.(p.progress);
            }
          },
        })
      )
      .then((translator) => {
        resolvedPairs.add(pairKey);
        return translator;
      })
      .catch((err) => {
        pipelineCache.delete(pairKey);
        throw err;
      });
    pipelineCache.set(pairKey, promise);
  }
  return pipelineCache.get(pairKey);
}

/**
 * Trouve le chemin de traduction : direct (ex. "en-fr") si le couple existe,
 * sinon en passant par l'anglais (ex. "es-de" → "es-en" puis "en-de").
 * Retourne `null` si le couple n'est pas encore pris en charge.
 */
function resolveRoute(sourceLang, targetLang) {
  if (sourceLang === targetLang) return [];
  const direct = `${sourceLang}-${targetLang}`;
  if (MODEL_TABLE[direct]) return [direct];

  if (sourceLang !== "en" && targetLang !== "en") {
    const toEn = `${sourceLang}-en`;
    const fromEn = `en-${targetLang}`;
    if (MODEL_TABLE[toEn] && MODEL_TABLE[fromEn]) return [toEn, fromEn];
  }
  return null;
}

function unsupportedPairError(sourceLang, targetLang) {
  const names = Object.entries(LANGUAGES)
    .map(([, { label }]) => label)
    .join(", ");
  return new Error(
    `Paire non prise en charge pour l'instant : ${sourceLang} → ${targetLang}. Langues disponibles : ${names}.`
  );
}

export function isEngineReady(sourceLang, targetLang) {
  const route = resolveRoute(sourceLang, targetLang);
  if (route === null) return false;
  return route.every((key) => resolvedPairs.has(key));
}

export async function loadEngine(sourceLang, targetLang, onProgress) {
  const route = resolveRoute(sourceLang, targetLang);
  if (route === null) throw unsupportedPairError(sourceLang, targetLang);

  for (const pairKey of route) {
    await getPipeline(pairKey, onProgress);
  }
}

export async function translateText(text, sourceLang, targetLang) {
  const route = resolveRoute(sourceLang, targetLang);
  if (route === null) throw unsupportedPairError(sourceLang, targetLang);
  if (route.length === 0) return text; // même langue source et cible

  let current = text;
  for (const pairKey of route) {
    const translator = await getPipeline(pairKey);
    const result = await translator(current);
    current = result?.[0]?.translation_text ?? current;
  }
  return current;
}
