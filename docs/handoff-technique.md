# Lectio — Dossier de décisions techniques (MVP)

Objectif de ce document : plus aucune décision ouverte pour le MVP. Tout ce qui restait à trancher est tranché ci-dessous. Un développeur peut démarrer directement.

## Verdict de faisabilité
**Faisable en gratuit ou quasi-gratuit**, à une réserve honnête près : la reconnaissance de texte dans les images (OCR) fonctionne bien sur des scans propres et du texte droit, moins bien sur des captures d'écran stylisées, penchées, ou en très petite taille. C'est une limite technique réelle, pas un choix de budget — même les outils payants (Google Vision, AWS Textract) ont ce problème à un degré moindre mais pas nul. Le design gère déjà ce cas (écran "traduction incertaine" avec correction manuelle) : on assume la limite plutôt que de la cacher.

## Décisions figées — pile technique (0 € pour démarrer)

| Besoin | Choix retenu | Pourquoi | Coût |
|---|---|---|---|
| Lire le PDF (texte natif + position) | **pdf.js** (Mozilla, open source) | Standard, gratuit, donne les coordonnées nécessaires pour positionner la bulle de traduction au bon endroit | 0 € |
| OCR (texte dans une image) | **Tesseract.js** (open source, tourne dans le navigateur) | Aucun serveur, aucune clé API, aucune limite d'usage | 0 € |
| Traduction du texte | **LibreTranslate** (auto-hébergé, open source) | Gratuit à volonté une fois hébergé (contrairement à DeepL/Google qui facturent au volume) ; qualité correcte, suffisante pour un MVP | 0 € (hébergement inclus dans le plan gratuit ci-dessous) |
| Stockage des documents/traductions/notes | **IndexedDB** dans le navigateur (rien côté serveur) | Élimine tout besoin de backend et de base de données payante ; cohérent avec "pas de compte" ci-dessous | 0 € |
| Comptes utilisateurs | **Aucun compte pour le MVP** — tout reste sur l'appareil | Supprime backend, base de données utilisateurs, authentification — la plus grosse source de coût et de complexité d'un MVP. L'écran de connexion déjà maquetté est marqué "Post-MVP". | 0 € |
| Distribution PC + mobile | **PWA installable** (un seul code, hébergé en site statique) | Pas de frais de store (Apple/Google demandent des frais et une revue) | 0 € |
| Hébergement du site + de LibreTranslate | **Netlify/Vercel/GitHub Pages** (statique, gratuit) pour le site ; **Render/Fly.io free tier** ou une petite VM gratuite pour LibreTranslate | Tiers gratuits suffisants pour un usage MVP à faible volume | 0 € au lancement |

**Conséquence :** l'application peut être gratuite pour l'utilisateur final et ne coûte quasiment rien à faire tourner au démarrage. Le seul poste qui deviendrait payant plus tard est l'hébergement de LibreTranslate si le volume d'utilisateurs dépasse les tiers gratuits — à ce moment-là, ça reste un coût serveur classique, pas un coût par traduction.

## Ce qu'on sacrifie pour rester à 0 €
- Qualité de traduction légèrement inférieure à DeepL (mais LibreTranslate reste correct pour du texte de cours/article, pas de la littérature).
- Pas de synchronisation entre appareils (un PDF importé sur PC n'apparaît pas sur le téléphone) — acceptable pour un MVP, réglable plus tard avec des comptes.
- OCR plus lent que du cloud (tourne sur la machine de l'utilisateur) — acceptable, déjà prévu dans l'écran de chargement.

## Séquence de développement recommandée
1. Lecteur PDF de base (pdf.js) + import + affichage, sans traduction.
2. Traduction du texte natif au survol (LibreTranslate) — le cœur de la proposition de valeur, à valider en premier.
3. OCR sur les images (Tesseract.js) — la partie la plus incertaine techniquement, à tester tôt sur de vrais PDF scannés pour confirmer la faisabilité réelle avant d'investir plus.
4. États restants : bibliothèque, réglages, historique de surlignages.
5. Mise en PWA installable (manifest + service worker) + écrans de lancement.
6. (Post-MVP) Comptes utilisateurs + synchronisation, si le besoin est confirmé par les premiers utilisateurs.

## Modèle de données (local, IndexedDB)
- `Document` : id, nom, langue source détectée, langue cible, date d'import, position de lecture, % de progression.
- `TextBlock` : id, document_id, page, bbox (position), texte original, texte traduit, source (`natif` | `ocr`), confiance OCR (si `ocr`).
- `Highlight` / `Note` : id, text_block_id, texte sélectionné, note libre.
- `UserSettings` : langue par défaut, hors-ligne activé, qualité OCR, lecture audio auto.

## Interactions figées
- Debounce du survol : 200ms avant d'afficher la bulle (évite le clignotement en traversant plusieurs blocs).
- Fermeture de la bulle : clic ailleurs, touche Échap, ou survol d'un autre bloc.
- Accessibilité clavier : Tab pour naviguer entre blocs de texte, Entrée/Espace pour afficher la traduction.
- Timeout réseau (appel à LibreTranslate) : au-delà de 5s, afficher le message d'erreur déjà designé.
- Variante de survol retenue : **bulle flottante** (1a) — voir la maquette "Lectio - App Shell".
- Comptes utilisateurs : **hors MVP**, écran conservé pour V2.

## Cas limites — tous couverts par le design ou par une décision
- PDF protégé par mot de passe → écran dédié.
- Mise en page multi-colonnes → détection + bandeau d'information.
- OCR incertain → écran d'erreur avec correction manuelle.
- Latence réseau pendant le survol → indicateur de chargement + timeout 5s.
- PDF très long (100+ pages) → chargement page par page via pdf.js (comportement natif de la librairie, pas d'écran dédié nécessaire).
- Formulaires PDF interactifs, annotations déjà présentes dans le fichier source → **hors scope MVP**, décision actée, à ignorer pour l'instant.

Plus aucune décision de conception ou de faisabilité n'est laissée ouverte pour le MVP.
