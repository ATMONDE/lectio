// Service worker — Étape 5 (PWA). Rôle unique : mettre en cache l'app
// shell (nos fichiers + les 2 scripts CDN nécessaires au démarrage) pour
// rendre l'app installable et utilisable dès le premier chargement
// hors-ligne. Voir docs/handoff-technique.md — section "Étape 5".
//
// Important : ce service worker ne touche à RIEN d'autre. Les modèles de
// traduction (transformers.js) et Tesseract.js gèrent déjà leur propre
// cache persistant (Cache Storage / IndexedDB) — les intercepter ici
// risquerait de doubler le stockage ou d'entrer en conflit avec leur
// mécanisme. On les laisse filer directement au réseau/à leur cache.

const CACHE_VERSION = "lectio-shell-v1";

// Nos propres fichiers, chemins relatifs à la racine du site.
const APP_SHELL = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./src/main.js",
  "./src/translate.js",
  "./src/ocr.js",
  "./src/db.js",
  "./src/style.css",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-maskable-512.png",
];

// Scripts externes indispensables au démarrage (pdf.js + Tesseract.js).
// Mis en cache un par un (pas via cache.addAll) : si l'un des trois est
// injoignable au moment de l'installation, ça ne doit pas empêcher tout
// le reste de se mettre en cache.
const EXTERNAL_SHELL = [
  "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js",
  "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js",
  "https://cdnjs.cloudflare.com/ajax/libs/tesseract.js/7.0.0/tesseract.min.js",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_VERSION);
      await cache.addAll(APP_SHELL);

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
      // Nettoyage des anciennes versions du cache (si CACHE_VERSION change
      // dans une future mise à jour de l'app).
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

  // On ne répond nous-mêmes que pour l'app shell (nos fichiers + les 3
  // scripts CDN listés ci-dessus). Tout le reste (modèles de traduction,
  // Google Fonts, etc.) n'est pas intercepté — voir le commentaire en
  // tête de fichier.
  if (!isSameOrigin && !isExternalShell) return;

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_VERSION);
      const cached = await cache.match(request);
      if (cached) return cached;

      try {
        const response = await fetch(request);
        if (response && response.ok) {
          cache.put(request, response.clone());
        }
        return response;
      } catch (err) {
        // Hors-ligne et pas encore en cache : pour une navigation de page,
        // on retombe sur l'app shell déjà installée plutôt qu'une erreur.
        if (request.mode === "navigate") {
          const fallback = await cache.match("./index.html");
          if (fallback) return fallback;
        }
        throw err;
      }
    })()
  );
});
