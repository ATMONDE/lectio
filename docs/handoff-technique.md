# Lectio — Dossier de décisions techniques (MVP)

Objectif de ce document : plus aucune décision ouverte pour le MVP. Tout ce qui restait à trancher est tranché ci-dessous. Un développeur peut démarrer directement.

## Mise à jour 3 (traduction) — modèle trop gros, remplacé par un modèle par paire, le 09/09/2026

Deuxième plantage en testant l'étape 2 : `Error: Can't create a session. failed to allocate a buffer of size 1181496152` (≈ 1,1 Go). Le modèle multilingue NLLB-200-distilled-600M, même quantifié en 4 bits, dépasse ce que le runtime WASM du navigateur arrive à allouer de façon fiable. Un seul gros modèle "universel" n'est pas une bonne idée pour du client-side.

**Remplacé par un petit modèle dédié par paire de langues** (`Xenova/opus-mt-{source}-{cible}`, ~75-150 Mo au lieu de plus d'1 Go) — ce qui correspond en fait mieux à l'idée d'origine ("télécharger seulement la langue dont on a besoin") que le modèle multilingue.

**Paires vérifiées et disponibles maintenant :** anglais ↔ français, anglais ↔ espagnol, anglais ↔ allemand. Une paire sans anglais des deux côtés (ex. espagnol → allemand) passe automatiquement par l'anglais (deux petits modèles à la suite) plutôt que d'échouer.

**Pour ajouter une langue plus tard**, dans `src/translate.js` :
1. Vérifier que le modèle existe : `https://huggingface.co/Xenova/opus-mt-{code}-{code}` doit répondre (page du modèle, pas une 404).
2. L'ajouter dans `MODEL_TABLE` et dans `LANGUAGES`.
3. Tester réellement le chargement avant de considérer la langue comme supportée — ne pas supposer qu'un modèle existe sans l'avoir vérifié (c'est exactement l'erreur qui a causé ce plantage-ci).

Une langue demandée mais non prise en charge affiche maintenant un message clair ("Paire non prise en charge pour l'instant : …") au lieu d'un plantage ou d'un blocage silencieux.

## Mise à jour 2 (traduction) — bug de blocage + modes mot/phrase/paragraphe/sélection, le 09/09/2026

En testant l'étape 2, la bulle de traduction restait bloquée sur "Traduction…" indéfiniment, sans jamais aboutir ni afficher d'erreur. Cause identifiée : l'API `Translator` intégrée à Chrome/Edge exige un vrai geste utilisateur (un clic) pour lancer le téléchargement de son modèle — un survol débounced par `setTimeout` n'en est pas un pour le navigateur, ce qui bloquait silencieusement la promesse au lieu de la rejeter proprement.

**Corrections apportées :**
- L'API `Translator` de Chrome/Edge est **retirée du flux automatique**. Réintroductible plus tard, mais uniquement derrière une action explicite (un bouton, jamais un survol).
- **Filet de sécurité systématique** : chaque appel de traduction est enveloppé dans un délai maximal (20s) ; au-delà, un message d'erreur explicite s'affiche au lieu d'un blocage silencieux. Toute erreur est aussi journalisée dans la console du navigateur (F12).

**Distinction mot / phrase / paragraphe / sélection libre**, pour rendre l'appli plus utile qu'un simple survol mot-à-mot :
- **Mot** (par défaut) : traduit uniquement le mot survolé.
- **Phrase** : traduit la phrase entière contenant le mot survolé.
- **Paragraphe** : traduit tout le paragraphe.
- **Sélection libre** : désactive la traduction auto au survol ; l'utilisateur sélectionne un passage à la souris, un bouton "Traduire la sélection" apparaît.

La couche de survol utilise de vrais mots (texte réel, rendu transparent) positionnés sur le PDF — même technique que le "text layer" officiel de pdf.js — pour permettre à la fois le survol précis et la sélection native du navigateur.

Implémenté dans `src/translate.js` et `src/main.js`.

## Mise à jour 1 (traduction) — architecture 100% client, le 09/09/2026

LibreTranslate.com n'a plus d'offre gratuite (passé payant, min. 29 $/mois), et l'auto-hébergement fait grossir le coût serveur avec le nombre d'utilisateurs. Décision : traduire directement sur l'appareil de la personne (suggestion du porteur du projet), comme les apps de lecture hors-ligne qui téléchargent un pack de langue à la demande — voir Mises à jour 2 et 3 pour l'implémentation réelle (deux essais infructueux avant la version qui fonctionne).

**Conséquence :** le calcul de traduction se fait sur l'appareil de chaque utilisateur, pas sur un serveur payé par le développeur. Le coût reste 0 € quel que soit le nombre d'utilisateurs.

## Verdict de faisabilité
**Faisable en gratuit ou quasi-gratuit**, à une réserve honnête près : la reconnaissance de texte dans les images (OCR) fonctionne bien sur des scans propres et du texte droit, moins bien sur des captures d'écran stylisées, penchées, ou en très petite taille. C'est une limite technique réelle, pas un choix de budget — même les outils payants (Google Vision, AWS Textract) ont ce problème à un degré moindre mais pas nul. Le design gère déjà ce cas (écran "traduction incertaine" avec correction manuelle) : on assume la limite plutôt que de la cacher.

## Décisions figées — pile technique (0 € pour démarrer, et 0 € à l'échelle pour la traduction)

| Besoin | Choix retenu | Pourquoi | Coût |
|---|---|---|---|
| Lire le PDF (texte natif + position) | **pdf.js** (Mozilla, open source) | Standard, gratuit, donne les coordonnées nécessaires pour positionner la bulle de traduction au bon endroit | 0 € |
| OCR (texte dans une image) | **Tesseract.js** (open source, tourne dans le navigateur) | Aucun serveur, aucune clé API, aucune limite d'usage | 0 € |
| Traduction du texte | **Un petit modèle OPUS-MT par paire de langues**, côté client (transformers.js), chargé au premier survol ou via un bouton explicite | Calcul sur l'appareil de l'utilisateur : coût nul quel que soit le nombre d'utilisateurs. Modèle par paire (~100 Mo) plutôt qu'un modèle universel (voir Mise à jour 3 : un modèle multilingue unique a fait planter le navigateur). | 0 € à tout volume |
| Stockage des documents/traductions/notes | **IndexedDB** dans le navigateur (rien côté serveur) | Élimine tout besoin de backend et de base de données payante ; cohérent avec "pas de compte" ci-dessous | 0 € |
| Comptes utilisateurs | **Aucun compte pour le MVP** — tout reste sur l'appareil | Supprime backend, base de données utilisateurs, authentification — la plus grosse source de coût et de complexité d'un MVP. L'écran de connexion déjà maquetté est marqué "Post-MVP". | 0 € |
| Distribution PC + mobile | **PWA installable** (un seul code, hébergé en site statique) | Pas de frais de store (Apple/Google demandent des frais et une revue) | 0 € |
| Hébergement du site | **Netlify/Vercel/GitHub Pages** (statique, gratuit) | Tiers gratuits suffisants pour un usage MVP à faible volume ; aucun serveur de traduction à héberger | 0 € au lancement |

**Conséquence :** l'application est gratuite pour l'utilisateur final et ne coûte rien à faire tourner, y compris à mesure que le nombre d'utilisateurs augmente.

## Ce qu'on sacrifie pour rester à 0 €
- Langues limitées au départ à celles dont le modèle a été vérifié (anglais, français, espagnol, allemand pour l'instant) — s'étend au fur et à mesure, voir Mise à jour 3.
- Qualité de traduction légèrement inférieure à DeepL (un petit modèle par paire reste correct pour du texte de cours/article, pas de la littérature).
- Premier lancement plus lent sur un nouveau couple de langues : téléchargement du modèle, à afficher clairement (barre de progression + bouton explicite "Activer la traduction").
- Pas de synchronisation entre appareils (un PDF importé sur PC n'apparaît pas sur le téléphone) — acceptable pour un MVP, réglable plus tard avec des comptes.
- OCR plus lent que du cloud (tourne sur la machine de l'utilisateur) — acceptable, déjà prévu dans l'écran de chargement.

## Séquence de développement recommandée
1. Lecteur PDF de base (pdf.js) + import + affichage, sans traduction. **✅ fait**
2. Traduction du texte natif au survol — le cœur de la proposition de valeur, à valider en premier. **✅ fait** (100% côté client, modes mot/phrase/paragraphe/sélection libre, 4 langues vérifiées)
3. OCR sur les images (Tesseract.js) — la partie la plus incertaine techniquement, à tester tôt sur de vrais PDF scannés pour confirmer la faisabilité réelle avant d'investir plus.
4. États restants : bibliothèque, réglages, historique de surlignages.
5. Mise en PWA installable (manifest + service worker) + écrans de lancement. **Nécessite de servir le site en http(s), pas en `file://`** — voir note ci-dessous.
6. (Post-MVP) Comptes utilisateurs + synchronisation, si le besoin est confirmé par les premiers utilisateurs.

### Note pratique : tester en local
Ouvrir `index.html` directement (double-clic, `file://...`) fonctionne pour l'essentiel, mais certaines fonctionnalités à venir (service worker pour la PWA, notamment) exigent un vrai serveur http(s). Autant en prendre l'habitude dès maintenant avec l'extension VS Code "Live Server" (clic droit sur `index.html` → "Open with Live Server") ou `npx serve .` dans le dossier du projet.

## Modèle de données (local, IndexedDB)
- `Document` : id, nom, langue source détectée, langue cible, date d'import, position de lecture, % de progression.
- `TextBlock` : id, document_id, page, bbox (position), texte original, texte traduit, source (`natif` | `ocr`), confiance OCR (si `ocr`).
- `Highlight` / `Note` : id, text_block_id, texte sélectionné, note libre.
- `UserSettings` : langue source par défaut, langue cible par défaut, mode de traduction préféré (mot/phrase/paragraphe/sélection) — actuellement stocké en `localStorage`, à migrer vers IndexedDB avec le reste — hors-ligne activé, qualité OCR, lecture audio auto.

## Interactions figées
- Debounce du survol : 200ms avant d'afficher la bulle (évite le clignotement en traversant plusieurs blocs).
- Fermeture de la bulle : clic ailleurs, touche Échap, ou survol d'un autre bloc.
- Accessibilité clavier : Tab pour naviguer entre blocs de texte, Entrée/Espace pour afficher la traduction.
- Quatre modes de traduction (mot / phrase / paragraphe / sélection libre), sélectionnables dans l'en-tête.
- Statut de traduction : pendant un premier téléchargement de modèle, la bulle affiche l'avancement en %. Au-delà de 20s sans réponse (hors téléchargement), un message d'erreur explicite s'affiche.
- Paire de langues non prise en charge → message clair plutôt qu'un plantage (voir Mise à jour 3).
- Variante de survol retenue : **bulle flottante** (1a) — voir la maquette "Lectio - App Shell".
- Comptes utilisateurs : **hors MVP**, écran conservé pour V2.

## Cas limites — tous couverts par le design ou par une décision
- PDF protégé par mot de passe → écran dédié.
- Mise en page multi-colonnes → détection + bandeau d'information.
- OCR incertain → écran d'erreur avec correction manuelle.
- Échec ou lenteur anormale du moteur de traduction embarqué → message d'erreur après 20s, journalisé dans la console pour le débogage.
- Paire de langues sans modèle vérifié → message explicite listant les langues disponibles.
- PDF très long (100+ pages) → chargement page par page via pdf.js (comportement natif de la librairie, pas d'écran dédié nécessaire).
- Formulaires PDF interactifs, annotations déjà présentes dans le fichier source → **hors scope MVP**, décision actée, à ignorer pour l'instant.

Plus aucune décision de conception ou de faisabilité n'est laissée ouverte pour le MVP.
