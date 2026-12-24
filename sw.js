// Service worker de Lectio — voir docs/handoff-technique.md ("Étape 5" et
// "Correction du cache").
//
// Stratégie :
//  - nos propres fichiers (HTML/CSS/JS) : "network-first" — toujours la
//    version en ligne quand le réseau répond, le cache seulement hors
//    connexion. Un déploiement est donc visible dès le rechargement suivant ;
//  - polices (Google Fonts) : "cache-first".
// pdf.js, Tesseract.js et Motion sont servis depuis vendor/ (notre propre
// origine) : ils font partie des fichiers de l'app.
//
// Volontairement hors de portée : les modèles de traduction et les données
// d'OCR, qui gèrent déjà leur propre cache persistant.
//
// ⚠ À CHAQUE NOUVEAU FICHIER sous src/ ou vendor/ : l'ajouter à APP_SHELL
// et incrémenter CACHE_VERSION. Un fichier oublié ici n'est pas disponible
// au premier lancement hors connexion (c'était le cas de tous les modules
// issus de la modularisation jusqu'à la v3).
const CACHE_VERSION = "lectio-shell-v27";

const APP_SHELL = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./vendor/motion.js",
  "./vendor/bergamot/translator.js",
  "./vendor/bergamot/worker/translator-worker.js",
  "./vendor/bergamot/worker/bergamot-translator-worker.js",
  "./vendor/bergamot/worker/bergamot-translator-worker.wasm",
  "./vendor/pdf.min.js",
  "./vendor/pdf.worker.min.js",
  "./vendor/tesseract.min.js",
  "./src/style.css",
  "./src/theme-boot.js",
  "./src/main.js",
  "./src/appearance.js",
  "./src/db.js",
  "./src/device.js",
  "./src/dom.js",
  "./src/export-pdf.js",
  "./src/full-doc-overlay.js",
  "./src/fx.js",
  "./src/highlights-panel.js",
  "./src/home.js",
  "./src/hover-translate.js",
  "./src/install.js",
  "./src/lang.js",
  "./src/lang-detect.js",
  "./src/library-panel.js",
  "./src/ocr.js",
  "./src/pdf-viewer.js",
  "./src/pwa-update.js",
  "./src/search-panel.js",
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
  "./src/translation-models.json",
  "./src/utils.js",
  "./src/view-controls.js",
  "./src/word-in-context.js",
  "./src/protect.js",
  "./src/glossary.js",
  "./src/glossary-ui.js",
  "./src/review.js",
  "./src/page-model.js",
  "./src/liseuse.js",
  "./src/memory.js",
  "./src/kept-marks.js",
  "./src/key-terms.js",
  "./samples/exemple-of-studies.pdf",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-maskable-512.png",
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
    })()
  );
  // Pas de skipWaiting() ici : une nouvelle version attend que l'utilisateur
  // clique « Recharger » (message ci-dessous) ou que tous les onglets soient
  // fermés. Sinon, elle prendrait la main sous une page encore ouverte, qui
  // chargerait ensuite certains fichiers dans l'ancienne version et d'autres
  // dans la nouvelle. La toute première installation, elle, s'active seule.
});

self.addEventListener("message", (event) => {
  if (event.data === "skip-waiting") self.skipWaiting();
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
  const isFont = FONT_ORIGINS.includes(url.origin);

  // Tout le reste (modèles de traduction, données OCR…) part directement
  // au réseau / à son propre cache.
  if (!isSameOrigin && !isFont) return;
  // Modèles de traduction (servis via /models/) : gros fichiers gérés par
  // leur propre cache dans translate.js — surtout pas en double ici.
  if (isSameOrigin && url.pathname.startsWith("/models/")) return;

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
