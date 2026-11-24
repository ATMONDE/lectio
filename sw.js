// Service worker de Lectio — voir docs/handoff-technique.md ("Étape 5" et
// "Correction du cache").
//
// Stratégie :
//  - nos propres fichiers (HTML/CSS/JS) : "network-first" — toujours la
//    version en ligne quand le réseau répond, le cache seulement hors
//    connexion. Un déploiement est donc visible dès le rechargement suivant ;
//  - scripts CDN à version figée dans l'URL (pdf.js, Tesseract.js) :
//    "cache-first" — leur contenu ne change jamais pour une URL donnée.
//
// Volontairement hors de portée : les modèles de traduction et les données
// d'OCR, qui gèrent déjà leur propre cache persistant.
//
// ⚠ À CHAQUE NOUVEAU FICHIER sous src/ ou vendor/ : l'ajouter à APP_SHELL
// et incrémenter CACHE_VERSION. Un fichier oublié ici n'est pas disponible
// au premier lancement hors connexion (c'était le cas de tous les modules
// issus de la modularisation jusqu'à la v3).
const CACHE_VERSION = "lectio-shell-v3";

const APP_SHELL = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./vendor/motion.js",
  "./src/style.css",
  "./src/theme-boot.js",
  "./src/main.js",
  "./src/appearance.js",
  "./src/db.js",
  "./src/dom.js",
  "./src/full-doc-overlay.js",
  "./src/fx.js",
  "./src/highlights-panel.js",
  "./src/home.js",
  "./src/hover-translate.js",
  "./src/lang.js",
  "./src/library-panel.js",
  "./src/ocr.js",
  "./src/pdf-viewer.js",
  "./src/pwa-update.js",
  "./src/segmented.js",
  "./src/settings-panel.js",
  "./src/shortcuts.js",
  "./src/side-panel.js",
  "./src/state.js",
  "./src/status-bar.js",
  "./src/text-layer.js",
  "./src/thumbnails.js",
  "./src/toast.js",
  "./src/translate.js",
  "./src/translate-core.js",
  "./src/translate-worker.js",
  "./src/utils.js",
  "./src/view-controls.js",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-maskable-512.png",
];

const EXTERNAL_SHELL = [
  "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js",
  "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js",
  "https://cdnjs.cloudflare.com/ajax/libs/tesseract.js/7.0.0/tesseract.min.js",
];

// Polices (Google Fonts) : mises en cache au fil de l'eau pour que
// l'interface garde sa typographie hors connexion.
const FONT_ORIGINS = ["https://fonts.googleapis.com", "https://fonts.gstatic.com"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_VERSION);
      // { cache: "reload" } : on ne veut pas pré-remplir le cache avec une
      // copie périmée venue du cache HTTP du navigateur.
      await cache.addAll(APP_SHELL.map((url) => new Request(url, { cache: "reload" })));

      // Ressources externes : au mieux. Un CDN momentanément injoignable ne
      // doit pas faire échouer l'installation de l'app.
      await Promise.all(
        EXTERNAL_SHELL.map(async (url) => {
          try {
            const response = await fetch(url, { mode: "cors" });
            if (response.ok) await cache.put(url, response);
          } catch (err) {
            console.warn("[sw] Ressource externe non mise en cache à l'installation :", url, err);
          }
        })
      );
    })()
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((key) => key !== CACHE_VERSION).map((key) => caches.delete(key)));
      await self.clients.claim();
    })()
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  const isSameOrigin = url.origin === self.location.origin;
  const isExternalShell = EXTERNAL_SHELL.includes(request.url);
  const isFont = FONT_ORIGINS.includes(url.origin);

  // Tout le reste (modèles de traduction, données OCR…) part directement
  // au réseau / à son propre cache.
  if (!isSameOrigin && !isExternalShell && !isFont) return;

  event.respondWith(isSameOrigin ? networkFirst(request) : cacheFirst(request));
});

async function networkFirst(request) {
  const cache = await caches.open(CACHE_VERSION);
  try {
    const response = await fetch(request);
    if (response && response.ok) cache.put(request, response.clone());
    return response;
  } catch (err) {
    const cached = await cache.match(request, { ignoreSearch: request.mode === "navigate" });
    if (cached) return cached;
    if (request.mode === "navigate") {
      const fallback = await cache.match("./index.html");
      if (fallback) return fallback;
    }
    throw err;
  }
}

async function cacheFirst(request) {
  const cache = await caches.open(CACHE_VERSION);
  const cached = await cache.match(request);
  if (cached) return cached;

  const response = await fetch(request);
  // "opaque" : réponse d'un autre domaine sans CORS (feuille de style des
  // polices) — utilisable telle quelle, donc on la garde aussi.
  if (response && (response.ok || response.type === "opaque")) cache.put(request, response.clone());
  return response;
}
