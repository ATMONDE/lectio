# Lectio

Lectio est une application de lecture de PDF avec **traduction interactive** : survole un mot, une phrase, un paragraphe — ou sélectionne librement un passage — et sa traduction apparaît dans une bulle flottante, directement dans le document.

Pensé pour la lecture d'articles, de cours et de documents dans une langue étrangère.

## Fonctionnalités MVP

- Import et lecture de PDF (texte natif + PDF scannés/images)
- Traduction interactive avec 4 modes : mot, phrase, paragraphe (au survol) ou sélection libre d'un passage
- 100% côté client : aucun serveur de traduction, aucune clé API, gratuit à tout volume
- OCR pour le texte présent dans des images (scans)
- Surlignages et notes personnelles sur les blocs de texte
- Bibliothèque de documents, historique de lecture, réglages
- Application installable (PWA) sur PC et mobile, utilisable hors connexion pour la lecture
- Aucun compte requis pour le MVP — tout reste sur l'appareil (IndexedDB)

## Stack technique (MVP à 0 €, même à l'échelle)

| Besoin | Choix retenu | Pourquoi |
|---|---|---|
| Lecture PDF (texte + position) | [pdf.js](https://mozilla.github.io/pdf.js/) | Open source, donne les coordonnées pour positionner la bulle |
| Traduction | Petit modèle OPUS-MT par paire de langues, côté client ([transformers.js](https://huggingface.co/docs/transformers.js)) | Calcul sur l'appareil de chacun → coût nul quel que soit le nombre d'utilisateurs. ~100 Mo par paire au lieu d'un modèle universel trop lourd (voir `docs/handoff-technique.md`) |
| OCR (texte dans une image) | [Tesseract.js](https://tesseract.projectnaptha.com/) | Tourne dans le navigateur, aucun serveur/clé API |
| Stockage | IndexedDB (navigateur) | Aucun backend, aucune base de données |
| Comptes utilisateurs | Aucun pour le MVP | Écran conservé pour une V2 post-MVP |
| Distribution | PWA installable | Un seul code pour PC + mobile, pas de frais de store |
| Hébergement | Netlify / Vercel / GitHub Pages (site statique) | Aucun serveur de traduction à héberger — tout tourne côté client |

Le détail complet des décisions (y compris l'historique des deux mises à jour sur la traduction) est dans [`docs/handoff-technique.md`](docs/handoff-technique.md).

## Séquence de développement

1. ✅ Lecteur PDF de base (pdf.js) : import + affichage.
2. ✅ Traduction interactive — 100% côté client, modes mot/phrase/paragraphe/sélection libre.
3. OCR sur les images (Tesseract.js) — partie la plus incertaine techniquement, à tester tôt sur de vrais PDF scannés.
4. États restants : bibliothèque, réglages, historique de surlignages.
5. Mise en PWA installable (manifest + service worker) + écrans de lancement.
6. (Post-MVP) Comptes utilisateurs + synchronisation multi-appareils, si le besoin est confirmé par les premiers utilisateurs.

## Lancer le projet

Pour l'instant, ouvrir `index.html` dans un navigateur fonctionne. Recommandé : l'extension VS Code "Live Server" (clic droit sur `index.html` → "Open with Live Server") plutôt qu'un double-clic direct — ce sera nécessaire de toute façon à partir de l'étape 5 (service worker).

À la première traduction (ou via le bouton "Activer la traduction"), un modèle se télécharge une fois puis reste en cache — une barre de progression l'indique.

Langues disponibles pour l'instant : anglais, français, espagnol, allemand (dans les deux sens). D'autres seront ajoutées au fur et à mesure qu'elles sont vérifiées — voir `docs/handoff-technique.md`.

## Design

Les maquettes (App Shell et MVP Design) ont été réalisées avec Claude Design et se trouvent dans le dossier de travail local du projet. Elles seront ajoutées à ce dépôt (export images/specs) au fur et à mesure de l'implémentation.

## Licence

MIT — voir [`LICENSE`](LICENSE).
