// Cœur du moteur de traduction — 100 % côté client, modèles OPUS-MT par
// paire de langues via transformers.js (voir docs/handoff-technique.md).
//
// Ce fichier ne touche jamais au DOM : il tourne normalement dans un Web
// Worker (translate-worker.js) pour que l'interface reste fluide pendant
// qu'un modèle calcule, et sert aussi de solution de repli sur le fil
// principal si le worker ne peut pas démarrer (voir translate.js).

// Paires de langues disponibles, chacune vérifiée avec le vrai modèle avant
// d'être ajoutée (voir docs/handoff-technique.md). Une paire directe
// (ex. « es-de ») est toujours préférée au détour par l'anglais, qui fait
// perdre des nuances à chaque passage.
const DIRECT_PAIRS = [
  "en-fr", "fr-en", "en-es", "es-en", "en-de", "de-en",
  "en-it", "it-en", "en-nl", "nl-en", "en-ru", "ru-en",
  "fr-es", "es-fr", "fr-de", "de-fr", "fr-ru", "ru-fr",
  "es-de", "de-es", "es-it", "it-es", "es-ru", "ru-es",
  "it-fr", "nl-fr",
];
export const MODEL_TABLE = Object.fromEntries(DIRECT_PAIRS.map((pair) => [pair, `Xenova/opus-mt-${pair}`]));

export const LANGUAGES = {
  en: { label: "Anglais" },
  fr: { label: "Français" },
  es: { label: "Espagnol" },
  de: { label: "Allemand" },
  it: { label: "Italien" },
  nl: { label: "Néerlandais" },
  ru: { label: "Russe" },
};

const TRANSFORMERS_CDN_URL = "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1/+esm";

/**
 * Trouve le chemin de traduction : direct (ex. "en-fr") si le couple existe,
 * sinon en passant par l'anglais (ex. "es-de" → "es-en" puis "en-de").
 * Retourne `null` si le couple n'est pas pris en charge, `[]` si les deux
 * langues sont identiques.
 */
export function resolveRoute(sourceLang, targetLang) {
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

let transformersModulePromise = null;
function getTransformersModule() {
  if (!transformersModulePromise) {
    transformersModulePromise = import(TRANSFORMERS_CDN_URL)
      .then((mod) => {
        // Un seul fil de calcul : moins de mémoire, et c'est de toute façon
        // le seul mode possible sans isolation cross-origin.
        try {
          mod.env.backends.onnx.wasm.numThreads = 1;
        } catch {
          // ancienne version de la librairie : réglage absent
        }
        return mod;
      })
      .catch((err) => {
        transformersModulePromise = null; // un échec réseau ne doit pas être définitif
        throw err;
      });
  }
  return transformersModulePromise;
}

const pipelineCache = new Map(); // pairKey -> Promise<pipeline>

function getPipeline(pairKey, onProgress) {
  if (!pipelineCache.has(pairKey)) {
    // Un modèle = plusieurs fichiers téléchargés en parallèle. On additionne
    // les octets de tous les fichiers pour une progression qui ne recule
    // jamais (avant : le pourcentage du dernier fichier signalé, qui
    // sautait d'un fichier à l'autre).
    const files = new Map();
    const promise = getTransformersModule()
      .then(({ pipeline }) =>
        pipeline("translation", MODEL_TABLE[pairKey], {
          progress_callback: (p) => {
            if (p.status !== "progress" || !p.file || !p.total) return;
            files.set(p.file, { loaded: p.loaded || 0, total: p.total });
            let loaded = 0;
            let total = 0;
            files.forEach((f) => {
              loaded += f.loaded;
              total += f.total;
            });
            if (total) onProgress?.((loaded / total) * 100);
          },
        })
      )
      .catch((err) => {
        pipelineCache.delete(pairKey);
        throw err;
      });
    pipelineCache.set(pairKey, promise);
  }
  return pipelineCache.get(pairKey);
}

export async function loadRoute(route, onProgress) {
  for (let i = 0; i < route.length; i += 1) {
    // Deux modèles à la suite (ex. espagnol → anglais → allemand) :
    // chacun occupe sa moitié de la barre de progression.
    await getPipeline(route[i], (pct) => onProgress?.((i * 100 + pct) / route.length));
  }
}

export async function translateRoute(text, route) {
  let current = text;
  for (const pairKey of route) {
    const translator = await getPipeline(pairKey);
    const result = await translator(current);
    current = result?.[0]?.translation_text ?? current;
  }
  return current;
}
