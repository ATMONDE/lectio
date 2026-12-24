# Composants tiers utilisés par Lectio

Ces composants ne sont pas la propriété de l'auteur de Lectio. Ils sont
utilisés, sans modification, selon leurs licences respectives.

| Composant | Fichier ou source | Auteur | Licence |
|---|---|---|---|
| pdf.js 3.11.174 | `vendor/pdf.min.js`, `vendor/pdf.worker.min.js` | Mozilla Foundation | Apache License 2.0 |
| Tesseract.js 7.0.0 | `vendor/tesseract.min.js`, `vendor/tesseract/` (moteur) ; données de langue chargées depuis jsDelivr | Projet Naptha et contributeurs | Apache License 2.0 |
| Motion 11.18.2 | `vendor/motion.js` — texte complet dans `vendor/motion.LICENSE.md` | Framer B.V. | MIT |
| Bergamot translator 0.4.9 | `vendor/bergamot/` — texte complet dans `vendor/bergamot/LICENSE-MPL-2.0.txt` ; **`worker/translator-worker.js` modifié** (espace de travail 32 Mo, sans alignement : voir le commentaire « [Lectio] » dans le fichier) | Mozilla et projet Bergamot (browsermt) | Mozilla Public License 2.0 |
| Modèles de traduction (Firefox Translations, version 0.3.3) | servis via `/models/` (réécriture Vercel vers le stockage public `bergamot-models-sandbox`), empreintes SHA-256 vérifiées (`src/translation-models.json`) | Mozilla et projet Bergamot | Mozilla Public License 2.0 (dépôt firefox-translations-models) |
| Newsreader, Karla, DM Mono | `vendor/fonts/` | leurs auteurs respectifs | SIL Open Font License 1.1 |

Textes des licences : <https://www.apache.org/licenses/LICENSE-2.0>,
<https://www.mozilla.org/MPL/2.0/>, <https://openfontlicense.org>.
