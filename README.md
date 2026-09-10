# Lectio

Lectio est une application de lecture de PDF avec **traduction interactive** : survole un mot, une phrase, un paragraphe — ou sélectionne librement un passage — et sa traduction apparaît dans une bulle flottante, directement dans le document.

Pensé pour la lecture d'articles, de cours et de documents dans une langue étrangère.

**En ligne :** [lectio-ivory.vercel.app](https://lectio-ivory.vercel.app) — déployé sur Vercel, relié au dépôt GitHub : chaque `git push` sur `main` redéploie automatiquement (voir "Déploiement" plus bas).

## Fonctionnalités MVP

- Import et lecture de PDF (texte natif + PDF scannés/images), page par page ou en défilement continu (au choix, dans "Réglages")
- Traduction interactive avec 4 modes : mot, phrase, paragraphe (au survol/tap) ou sélection libre d'un passage — tactile et souris
- Traduction plein document en un clic : sur-couche non destructive qui recouvre chaque ligne de sa traduction (couleur réglable), sans jamais modifier le PDF d'origine
- Colonne de miniatures optionnelle pour naviguer dans tout le document d'un coup d'œil
- 100% côté client : aucun serveur de traduction, aucune clé API, gratuit à tout volume
- OCR automatique pour les pages scannées (aucun texte natif détecté), avec correction manuelle des mots incertains
- Surlignages et notes personnelles sur les blocs de texte
- Bibliothèque de documents, historique de lecture, réglages (mode de lecture, miniatures, seuil OCR, couleur de traduction)
- Application installable (PWA) sur PC et mobile (Android), utilisable hors connexion pour la lecture — sur iPhone, l'installation passe par Safari (limitation d'Apple, voir `docs/handoff-technique.md`)
- Aucun compte requis pour le MVP — tout reste sur l'appareil (IndexedDB)

## Stack technique (MVP à 0 €, même à l'échelle)

| Besoin | Choix retenu | Pourquoi |
|---|---|---|
| Langage / structure du code | **JavaScript natif (vanilla), HTML, CSS** — aucun framework (pas de React/Vue), aucun outil de build (pas de bundler), modules ES natifs du navigateur, un module par fonctionnalité sous `src/` (voir "Modularisation" dans `docs/handoff-technique.md`) | Pas de framework : la complexité ajoutée n'aurait pas de bénéfice ici. `src/main.js` étant devenu difficile à maintenir (toutes les fonctionnalités dans un seul fichier), il a été découpé le 10/09/2026 — sans bundler, juste des imports ES natifs, que tous les navigateurs modernes savent charger directement. |
| Lecture PDF (texte + position) | [pdf.js](https://mozilla.github.io/pdf.js/) | Open source, donne les coordonnées pour positionner la bulle |
| Traduction | Petit modèle OPUS-MT par paire de langues, côté client ([transformers.js](https://huggingface.co/docs/transformers.js)) | Calcul sur l'appareil de chacun → coût nul quel que soit le nombre d'utilisateurs. ~100 Mo par paire au lieu d'un modèle universel trop lourd (voir `docs/handoff-technique.md`) |
| OCR (texte dans une image) | [Tesseract.js](https://tesseract.projectnaptha.com/) | Tourne dans le navigateur, aucun serveur/clé API |
| Stockage | IndexedDB (navigateur) — bibliothèque, surlignages, réglages (voir `src/db.js`) | Aucun backend, aucune base de données |
| Comptes utilisateurs | Aucun pour le MVP | Écran conservé pour une V2 post-MVP |
| Distribution | PWA installable (`manifest.webmanifest` + `sw.js`) | Un seul code pour PC + mobile, pas de frais de store |
| Hébergement | Netlify / Vercel / GitHub Pages (site statique) | Aucun serveur de traduction à héberger — tout tourne côté client |

Le détail complet des décisions (y compris l'historique des deux mises à jour sur la traduction) est dans [`docs/handoff-technique.md`](docs/handoff-technique.md).

## Séquence de développement

1. ✅ Lecteur PDF de base (pdf.js) : import + affichage.
2. ✅ Traduction interactive — 100% côté client, modes mot/phrase/paragraphe/sélection libre.
3. ✅ OCR sur les pages scannées (Tesseract.js) — détection automatique, correction manuelle des mots incertains.
4. ✅ Bibliothèque de documents (IndexedDB, reprise de lecture), surlignages, réglages (seuil OCR configurable).
5. ✅ PWA installable (manifest + service worker) + préchargement automatique anglais↔français à l'installation.
6. ✅ Lecture au défilement continu, colonne de miniatures, traduction plein document (sur-couche), réglages d'interface — voir "Étape 6" dans `docs/handoff-technique.md`.
7. ✅ En-têtes de sécurité HTTP (`vercel.json`), y compris une `Content-Security-Policy` complète — envoyée pour l'instant en mode "observation" (`Report-Only`), à valider en conditions réelles avant de passer en mode bloquant. Voir "Mise à jour du 10/09/2026" dans `docs/handoff-technique.md`.
8. ✅ Modularisation de `src/main.js` (devenu trop volumineux) en modules ES par fonctionnalité — voir "Modularisation" dans `docs/handoff-technique.md`. Comportement inchangé, entièrement revérifié par test automatisé.
9. (Post-MVP) Onglets multi-documents (voir "Design" plus bas), comptes utilisateurs + synchronisation multi-appareils, et une éventuelle fonctionnalité "intelligente" (résumé, questions sur le document) via un petit modèle de langage tournant directement dans le navigateur — idée mise en suspens le 10/09/2026, voir `docs/handoff-technique.md`.

## Lancer le projet

**Servir le dossier en http(s), pas en double-clic direct sur `index.html` (`file://`)** — nécessaire depuis l'étape 5, le service worker de la PWA ne s'enregistre pas en `file://` (limitation des navigateurs, pas un bug). Recommandé : l'extension VS Code "Live Server" (clic droit sur `index.html` → "Open with Live Server"), ou `npx serve .` dans le dossier du projet. En double-clic direct, l'app reste utilisable mais sans installation ni fonctionnement hors-ligne.

À la première traduction (ou via le bouton "Activer la traduction"), un modèle se télécharge une fois puis reste en cache — une barre de progression l'indique.

Langues disponibles pour l'instant : anglais, français, espagnol, allemand (dans les deux sens). D'autres seront ajoutées au fur et à mesure qu'elles sont vérifiées — voir `docs/handoff-technique.md`.

## Déploiement

Le projet Vercel `lectio` est relié au dépôt GitHub `Djouldediallodalein/lectio` — un déploiement de production se relance automatiquement à chaque `git push` sur `main`, sans configuration (site 100% statique, aucune commande de build). URL de production : [lectio-ivory.vercel.app](https://lectio-ivory.vercel.app).

C'est aussi là que tester l'installation PWA (étape 5) a du sens : `file://` (double-clic) et même Live Server en local suffisent pour lire/traduire, mais le service worker et le bouton "Installer" de Chrome ne s'activent que sur une vraie origine https — ce que Vercel fournit.

## Design

Les maquettes (App Shell et MVP Design) ont été réalisées avec Claude Design et se trouvent dans le dossier de travail local du projet. Leur palette (bordeaux/prune, teinte `oklch(... 340)`) et leur typographie (Lora + Karla) sont déjà appliquées à l'app réelle depuis le 09/09/2026 — voir `docs/handoff-technique.md`, section "Passe de design". Les écrans pas encore construits (bibliothèque de documents, panneau de surlignages, onglets multi-documents) seront habillés dans ce même langage visuel au fur et à mesure.

## Licence

MIT — voir [`LICENSE`](LICENSE).
