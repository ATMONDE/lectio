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
//
// Stratégie de cache pour NOS PROPRES fichiers (HTML/CSS/JS) — corrigée le
// 10/09/2026, voir "Correction du cache" dans docs/handoff-technique.md :
// "cache-first" pour l'app shell donnait l'impression qu'un déploiement
// n'avait servi à rien — une fois un fichier en cache, il n'était plus
// jamais redemandé au réseau, quel que soit le contenu réellement en ligne.
// Ces fichiers passent donc en "network-first" : on essaie toujours le
// réseau d'abord (donc la dernière version poussée sur GitHub/Vercel), et
// on ne retombe sur le cache qu'en cas d'échec réseau (hors-ligne) — le
// hors-ligne continue de fonctionner, mais en ligne on ne voit plus jamais
// une version périmée. Les scripts CDN externes (pdf.js, Tesseract.js),
// eux, restent en "cache-first" : leur URL est figée à une version précise
// qui ne change jamais, cache-first y est donc sans risque et évite de
// re-télécharger ~1 Mo à chaque visite pour rien.
const CACHE_VERSION = "lectio-shell-v2";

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

  event.respondWith(isSameOrigin ? networkFirst(request) : cacheFirst(request));
});

// Nos propres fichiers : toujours essayer le réseau d'abord, pour ne
// jamais servir une version périmée tant qu'on est en ligne. Voir le
// commentaire sur CACHE_VERSION en tête de fichier.
async function networkFirst(request) {
  const cache = await caches.open(CACHE_VERSION);
  try {
    const response = await fetch(request);
    if (response && response.ok) cache.put(request, response.clone());
    return response;
  } catch (err) {
    // Hors-ligne : on retombe sur la dernière version mise en cache.
    const cached = await cache.match(request);
    if (cached) return cached;
    if (request.mode === "navigate") {
      const fallback = await cache.match("./index.html");
      if (fallback) return fallback;
    }
    throw err;
  }
}

// Scripts CDN externes à version figée dans leur URL (pdf.js, Tesseract.js) :
// leur contenu ne change jamais pour une URL donnée, cache-first est donc
// sans risque et évite un re-téléchargement inutile à chaque visite.
async function cacheFirst(request) {
  const cache = await caches.open(CACHE_VERSION);
  const cached = await cache.match(request);
  if (cached) return cached;

  const response = await fetch(request);
  if (response && response.ok) cache.put(request, response.clone());
  return response;
}
