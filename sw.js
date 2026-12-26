// Service worker de Lectio — voir docs/handoff-technique.md ("Étape 5" et
// "Correction du cache").
//
// Stratégie :
//  - nos propres fichiers : le cache d'abord, installés ensemble sous
//    CACHE_VERSION. Une nouvelle version arrive par le bandeau « Recharger » ;
//  - moteurs (traduction, lecture des scans) : gardés au premier usage.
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
const CACHE_VERSION = "lectio-shell-v56";

const APP_SHELL = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./vendor/motion.js",
  "./vendor/bergamot/translator.js",
  "./vendor/bergamot/worker/translator-worker.js",
  "./vendor/bergamot/worker/bergamot-translator-worker.js",
  "./vendor/pdf.min.js",
  "./vendor/pdf.worker.min.js",
  "./vendor/tesseract.min.js",
  "./src/design/tokens.css",
  "./src/styles/base.css",
  "./src/styles/boutons.css",
  "./src/styles/barre.css",
  "./src/styles/accueil.css",
  "./src/styles/lecteur.css",
  "./src/styles/bulle.css",
  "./src/styles/tiroir.css",
  "./src/styles/dialogues.css",
  "./src/styles/liseuse.css",
  "./src/styles/revision.css",
  "./src/styles/glossaire.css",
  "./src/styles/animations.css",
  "./src/styles/ecrans.css",
  "./src/styles/systeme.css",
  "./src/styles/outils.css",
  "./src/phone-layout.js",
  "./src/first-hint.js",
  "./src/document-list.js",
  "./src/fonts.css",
  "./vendor/fonts/dm-mono-latin-400.woff2",
  "./vendor/fonts/dm-mono-latin-500.woff2",
  "./vendor/fonts/karla-latin.woff2",
  "./vendor/fonts/newsreader-italic-latin.woff2",
  "./vendor/fonts/newsreader-latin.woff2",
  "./src/tips.js",
  "./src/theme-boot.js",
  "./src/main.js",
  "./src/appearance.js",
  "./src/db.js",
  "./src/device.js",
  "./src/dom.js",
  "./src/emphasis.js",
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
  "./src/brief.js",
  "./src/deliver.js",
  "./src/formula-chips.js",
  "./src/keep.js",
  "./src/liseuse-dom.js",
  "./src/liseuse-links.js",
  "./src/liseuse-listen.js",
  "./src/liseuse-search.js",
  "./src/open-files.js",
  "./src/outline.js",
  "./src/overlay-compose.js",
  "./src/page-colors.js",
  "./src/page-gestures.js",
  "./src/page-images.js",
  "./src/page-tint.js",
  "./src/paragraph-model.js",
  "./src/pdf-file.js",
  "./src/pdf-writer.js",
  "./src/pptx-charts.js",
  "./src/pptx-colors.js",
  "./src/pptx-shapes.js",
  "./src/peek.js",
  "./src/scan-text.js",
  "./src/sentences.js",
  "./src/terms.js",
  "./src/photos.js",
  "./src/pwa-update.js",
  "./src/search-panel.js",
  "./src/hit-nav.js",
  "./src/compose-charts.js",
  "./src/compose-slides.js",
  "./src/convert.js",
  "./src/cross-search.js",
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
  "./src/typeset.js",
  "./src/utils.js",
  "./src/xml.js",
  "./src/view-controls.js",
  "./src/word-in-context.js",
  "./src/protect.js",
  "./src/glossary.js",
  "./src/glossary-ui.js",
  "./src/read-docx.js",
  "./src/read-odt.js",
  "./src/read-pptx.js",
  "./src/read-rtf.js",
  "./src/read-html.js",
  "./src/read-text.js",
  "./src/review.js",
  "./src/share-card.js",
  "./src/straighten.js",
  "./src/layout.js",
  "./src/epub.js",
  "./src/zip.js",
  "./src/backup.js",
  "./src/page-model.js",
  "./src/links.js",
  "./src/liseuse.js",
  "./src/memory.js",
  "./src/kept-marks.js",
  "./src/key-terms.js",
  "./samples/exemple-of-studies.pdf",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-maskable-512.png",
];

// Moteurs (traduction 2 Mo, lecture des scans 4 Mo) : gardés au premier
// usage, et d'une version du site à l'autre. À renommer si un fichier change.
const ENGINE_CACHE = "lectio-engine-v1";
const isEngine = (url) => url.pathname.endsWith("/bergamot-translator-worker.wasm") || url.pathname.includes("/vendor/tesseract/");

const isGuide = (url) => /^\/(?:guides|traduire-un-pdf-en-francais|lire-un-pdf-scanne)(?:\/|$)/.test(url.pathname);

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
  if (event.data === "version") event.ports[0]?.postMessage(CACHE_VERSION);
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((key) => key.startsWith("lectio-shell-") && key !== CACHE_VERSION).map((key) => caches.delete(key)));
      await self.clients.claim();
    })()
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method === "POST" && new URL(request.url).pathname.endsWith("/partage")) {
    event.respondWith(receiveShare(request));
    return;
  }
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  const isSameOrigin = url.origin === self.location.origin;

  // Tout le reste (modèles de traduction, données OCR…) part directement
  // au réseau / à son propre cache.
  if (!isSameOrigin) return;
  // Modèles de traduction (servis via /models/) : gros fichiers gérés par
  // leur propre cache dans translate.js — surtout pas en double ici.
  if (url.pathname.startsWith("/models/")) return;

  if (url.pathname.startsWith("/api/")) return;
  // Les pages de présentation (dossier par dossier) ne sont pas l'application :
  // sans cette ligne, l'accueil s'ouvrirait à leur place.
  if (isGuide(url)) return;

  // Fichiers du site : le cache d'abord (l'application s'ouvre sans attendre
  // le réseau). Ils forment un tout, installé ensemble sous CACHE_VERSION :
  // une nouvelle version arrive par une nouvelle CACHE_VERSION et le bandeau
  // « Recharger ». La mise en ligne la rend unique à chaque publication.
  if (isEngine(url)) event.respondWith(cacheFirst(request, ENGINE_CACHE));
  else event.respondWith(shellFirst(request));
});

// « Partager → Lectio » : les fichiers restent sur l'appareil, mis de côté le
// temps que la page s'ouvre et les lise (voir home.js).
async function receiveShare(request) {
  try {
    const form = await request.formData();
    await caches.delete("lectio-partage");
    const box = await caches.open("lectio-partage");
    for (const [i, file] of form.getAll("files").entries()) {
      if (typeof file === "string") continue;
      await box.put(`./partage/${i}`, new Response(file, { headers: { "Content-Type": file.type, "X-Nom": encodeURIComponent(file.name) } }));
    }
  } catch (err) {
    console.error("Partage non reçu :", err);
  }
  return Response.redirect("./index.html?partage=1", 303);
}

async function shellFirst(request) {
  const cache = await caches.open(CACHE_VERSION);
  const navigate = request.mode === "navigate";
  const cached = (await cache.match(request, { ignoreSearch: navigate })) || (navigate && (await cache.match("./index.html")));
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok) cache.put(request, response.clone());
  return response;
}

async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  if (cached) return cached;

  const response = await fetch(request);
  if (response.ok) cache.put(request, response.clone());
  return response;
}
