# Lectio

Lectio est une application de lecture de PDF avec **traduction interactive au survol** : on survole un mot, une phrase ou un bloc de texte et sa traduction apparaît dans une bulle flottante, directement dans le document — sans changer de page, sans copier-coller dans un traducteur externe.

Pensé pour la lecture d'articles, de cours et de documents dans une langue étrangère.

## Fonctionnalités MVP

- Import et lecture de PDF (texte natif + PDF scannés/images)
- Traduction au survol via une bulle flottante (debounce 200ms, fermeture au clic ailleurs / Échap / survol d'un autre bloc)
- OCR pour le texte présent dans des images (scans)
- Surlignages et notes personnelles sur les blocs de texte
- Bibliothèque de documents, historique de lecture, réglages
- Application installable (PWA) sur PC et mobile, utilisable hors connexion pour la lecture
- Aucun compte requis pour le MVP — tout reste sur l'appareil (IndexedDB)

## Stack technique (MVP à 0 €)

| Besoin | Choix retenu | Pourquoi |
|---|---|---|
| Lecture PDF (texte + position) | [pdf.js](https://mozilla.github.io/pdf.js/) | Open source, donne les coordonnées pour positionner la bulle |
| OCR (texte dans une image) | [Tesseract.js](https://tesseract.projectnaptha.com/) | Tourne dans le navigateur, aucun serveur/clé API |
| Traduction | [LibreTranslate](https://libretranslate.com/) (auto-hébergé) | Gratuit à volonté, qualité correcte pour un MVP |
| Stockage | IndexedDB (navigateur) | Aucun backend, aucune base de données |
| Comptes utilisateurs | Aucun pour le MVP | Écran conservé pour une V2 post-MVP |
| Distribution | PWA installable | Un seul code pour PC + mobile, pas de frais de store |
| Hébergement | Netlify / Vercel / GitHub Pages (site statique) + Render / Fly.io free tier (LibreTranslate) | Tiers gratuits suffisants pour démarrer |

Le détail complet des décisions, du modèle de données et des cas limites est dans [`docs/handoff-technique.md`](docs/handoff-technique.md).

## Séquence de développement recommandée

1. Lecteur PDF de base (pdf.js) : import + affichage, sans traduction.
2. Traduction du texte natif au survol (LibreTranslate) — le cœur de la proposition de valeur, à valider en premier.
3. OCR sur les images (Tesseract.js) — partie la plus incertaine techniquement, à tester tôt sur de vrais PDF scannés.
4. États restants : bibliothèque, réglages, historique de surlignages.
5. Mise en PWA installable (manifest + service worker) + écrans de lancement.
6. (Post-MVP) Comptes utilisateurs + synchronisation multi-appareils, si le besoin est confirmé par les premiers utilisateurs.

## Design

Les maquettes (App Shell et MVP Design) ont été réalisées avec Claude Design et se trouvent dans le dossier de travail local du projet. Elles seront ajoutées à ce dépôt (export images/specs) au fur et à mesure de l'implémentation.

## Licence

MIT — voir [`LICENSE`](LICENSE).
