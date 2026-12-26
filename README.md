# Lectio

Lectio est une application de lecture de PDF avec **traduction interactive** : survole un mot, une phrase, un paragraphe — ou sélectionne librement un passage — et sa traduction apparaît dans une bulle flottante, directement dans le document.

Pensé pour la lecture d'articles, de cours et de documents dans une langue étrangère.

**En ligne :** [lectio-ivory.vercel.app](https://lectio-ivory.vercel.app) — déployé sur Vercel, relié au dépôt GitHub : chaque `git push` sur `main` redéploie automatiquement (voir "Déploiement" plus bas).

## Fonctionnalités

- **Le pupitre** (accueil) : un spécimen manipulable qui montre le produit sans rien installer, et **l'étagère** — tes documents avec leur couverture, un signet dont la longueur indique où tu en es, reprise à la bonne page
- Import par bouton, **glisser-déposer** n'importe où, ou « Ouvrir avec Lectio » une fois l'app installée ; un même fichier rouvert ne crée pas de doublon
- Lecture page par page ou en défilement continu, **zoom**, miniatures, rendu net sur écrans haute densité, pages libérées de la mémoire quand elles s'éloignent (longs documents)
- **7 langues** : anglais, français, espagnol, allemand, italien, néerlandais, russe — traduisibles entre elles, en direct quand un modèle existe pour la paire (ex. espagnol → allemand), sinon via l'anglais
- **Langue du document détectée** à l'ouverture (et mémorisée par document ; un choix manuel prime)
- **Recherche dans le document** (Ctrl+F ou /), insensible aux accents et aux majuscules, pages scannées comprises, et **sommaire** du PDF quand il en a un
- **Le sens avant le mot** : un mot est traduit *dans le sens de sa phrase* (« bank » → *bord* au bord d'une rivière, *banque* au guichet), et la glose montre la phrase traduite avec le mot repéré
- **La glose** : traduction d'un mot, d'une phrase, d'un paragraphe (survol / tap / clavier) ou d'une sélection libre ; le passage entier s'allume, la glose suit le défilement et ne sort jamais de l'écran ; sur téléphone, c'est une feuille posée au-dessus de la réglette. Actions : garder, copier, écouter la prononciation
- **Tout traduire** : sur-couche non destructive, traduite par paragraphe et recomposée dans la forme de l'original — police, gras, italique, couleur d'encre, justification — avec un cache assorti au papier (bords estompés sur les scans) ; les pages suivantes sont préparées en avance
- **Ce qui n'est pas de la langue reste intact** : formules (« E = mc² »), code, adresses web, courriels, références [12], noms de fichiers et identifiants sont gardés à l'identique dans les phrases traduites ; formules isolées, blocs de code, tableaux de chiffres et étiquettes de figures ne sont pas recouverts du tout (`src/protect.js`)
- **Glossaire personnel** : fixe la traduction d'un terme de ton domaine (« skin depth » → « épaisseur de peau ») depuis la bulle ou les Réglages ; appliqué partout, avec les bons articles ; import / export CSV pour le partager
- **Export PDF** du document traduit, mis en page comme l'original, avec texte cherchable — *traduction seule* ou *bilingue* (page d'origine + traduction), tout ou partie ; sur téléphone, partage direct (Fichiers, Drive, WhatsApp, e-mail…)
- **Formules au pixel près** : dans la page traduite, chaque formule est l'image exacte de l'originale (exposants, symboles, police)
- **Revoir l'original** : appui long sur un paragraphe traduit (ou Alt maintenue)
- **Installation proposée** à la première visite, avec le bon geste selon le navigateur (bouton natif sur Chrome/Edge/Samsung, consignes sur iPhone, Safari, Firefox)
- 100 % côté client : aucun serveur, aucune clé API. Le moteur tourne dans un **Web Worker** (l'interface ne se fige plus), avec repli automatique
- OCR automatique des pages scannées **et du texte contenu dans les images** d'une page (figures, captures), correction des mots incertains d'un double-clic
- Sur téléphone : toucher un mot sans viser, balayer pour tourner la page, bulle de traduction agrandissable
- **Export EPUB** : la traduction recomposée pour une liseuse (Kobo, Kindle, Apple Livres), seule ou bilingue
- **PDF protégés** par mot de passe, et **sauvegarde** de toute la bibliothèque dans un fichier, à restaurer sur un autre appareil
- **Liseuse** : le document recomposé en texte confortable — traduction, original ou les deux — avec formules, figures et tableaux conservés, et **lecture à voix haute** qui suit le texte
- **Rien n'est calculé deux fois** : un document déjà traduit se rouvre traduit aussitôt, une page scannée déjà lue ne se relit pas (`src/memory.js`)
- **Révision** : les passages du carnet en cartes à retourner, revues à intervalles croissants (ce que tu sais revient de plus en plus tard)
- **Termes clés du document** : le vocabulaire qui revient le plus et sa traduction, à vérifier et corriger d'un geste avant de tout traduire
- **Le carnet** : passages gardés avec leur traduction, note personnelle, export CSV (Anki, tableur)
- **Personnalisation** : thèmes Papier / Sépia / Nuit / Auto, cinq encres (couleur d'accent), pages du PDF teintées selon le thème
- Raccourcis clavier (`?` pour la liste), navigation au clavier dans le texte, « réduire les animations » respecté
- Application installable (PWA), utilisable hors connexion — sur iPhone, l'installation passe par Safari (limitation d'Apple, voir `docs/handoff-technique.md`)
- Aucun compte — tout reste sur l'appareil (IndexedDB)

## Aperçus

Avec des documents inventés pour l'occasion.

| | |
|---|---|
| ![L'accueil sur ordinateur](docs/maquette/01-pupitre.jpg) | ![La traduction d'une phrase, dans sa bulle](docs/maquette/02-glose-phrase.jpg) |
| ![Une page entière traduite, mise en page gardée](docs/maquette/09-tout-traduire-fidele.jpg) | ![Le thème Nuit, encre Forêt](docs/maquette/05-nuit-encre-foret.jpg) |
| ![L'accueil sur téléphone](docs/maquette/08-mobile-pupitre.jpg) | ![La traduction d'une phrase sur téléphone](docs/maquette/07-mobile-glose.jpg) |

Et une [page scannée traduite](docs/maquette/10-tout-traduire-scan.jpg), et les [réglages](docs/maquette/04-reglages.jpg).

## Stack technique (MVP à 0 €, même à l'échelle)

| Besoin | Choix retenu | Pourquoi |
|---|---|---|
| Langage / structure du code | **JavaScript natif (vanilla), HTML, CSS** — aucun framework (pas de React/Vue), aucun outil de build (pas de bundler), modules ES natifs du navigateur, un module par fonctionnalité sous `src/` (voir "Modularisation" dans `docs/handoff-technique.md`) | Pas de framework : la complexité ajoutée n'aurait pas de bénéfice ici. `src/main.js` étant devenu difficile à maintenir (toutes les fonctionnalités dans un seul fichier), il a été découpé le 10/09/2026 — sans bundler, juste des imports ES natifs, que tous les navigateurs modernes savent charger directement. |
| Animations | [Motion](https://motion.dev) (version « vanilla » de Framer Motion), copie locale dans `vendor/` | Ressorts physiques pour la glose, le tiroir, la réglette ; aucune requête externe, compatible CSP et hors-ligne. L'app reste utilisable si le script manque |
| Lecture PDF (texte + position) | [pdf.js](https://mozilla.github.io/pdf.js/) 3.11 (copie locale dans `vendor/`) | Open source, donne les coordonnées pour positionner la bulle |
| Traduction | [Bergamot](https://browser.mt/), le moteur de traduction locale de Firefox, avec les modèles publics du projet Bergamot / Firefox Translations (copie du moteur dans `vendor/bergamot/`) | Calcul sur l'appareil de chacun → coût nul quel que soit le nombre d'utilisateurs ; ≈ 25 Mo par langue, ≈ 300 Mo de mémoire au plus par modèle — supporté par les téléphones, iPhone compris (voir `docs/handoff-technique.md`) |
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
7. ✅ En-têtes de sécurité HTTP (`vercel.json`), dont une `Content-Security-Policy` en mode bloquant depuis le 24/11/2026 (validée avec les vraies librairies), et correction de la faille pdf.js CVE-2024-4367.
8. ✅ Modularisation de `src/main.js` (devenu trop volumineux) en modules ES par fonctionnalité — voir "Modularisation" dans `docs/handoff-technique.md`. Comportement inchangé, entièrement revérifié par test automatisé.
9. ✅ Refonte de l'interface et de l'expérience (24/11/2026) : pupitre, étagère, glose, réglette, thèmes et encres, zoom, moteur de traduction en Web Worker, traduction complète par paragraphe, corrections de fond (hors-ligne, netteté, mémoire) — voir `docs/handoff-technique.md`.
10. (Post-MVP) Onglets multi-documents (voir "Design" plus bas), comptes utilisateurs + synchronisation multi-appareils, et une éventuelle fonctionnalité "intelligente" (résumé, questions sur le document) via un petit modèle de langage tournant directement dans le navigateur — idée mise en suspens le 10/09/2026, voir `docs/handoff-technique.md`.

## Lancer le projet

**Servir le dossier en http(s), pas en double-clic direct sur `index.html` (`file://`)** — nécessaire depuis l'étape 5, le service worker de la PWA ne s'enregistre pas en `file://` (limitation des navigateurs, pas un bug). Recommandé : l'extension VS Code "Live Server" (clic droit sur `index.html` → "Open with Live Server"), ou `npx serve .` dans le dossier du projet. En double-clic direct, l'app reste utilisable mais sans installation ni fonctionnement hors-ligne.

À la première traduction (ou via le bouton "Activer la traduction"), un modèle se télécharge une fois puis reste en cache — une barre de progression l'indique.

Langues disponibles : anglais, français, espagnol, allemand, italien, néerlandais, russe — chaque modèle a été vérifié avant d'être ajouté (voir `docs/handoff-technique.md`).

## Déploiement

Le projet Vercel `lectio` est relié au dépôt GitHub `Djouldediallodalein/lectio` — un déploiement de production se relance automatiquement à chaque `git push` sur `main`, sans configuration (site 100% statique, aucune commande de build). URL de production : [lectio-ivory.vercel.app](https://lectio-ivory.vercel.app).

C'est aussi là que tester l'installation PWA (étape 5) a du sens : `file://` (double-clic) et même Live Server en local suffisent pour lire/traduire, mais le service worker et le bouton "Installer" de Chrome ne s'activent que sur une vraie origine https — ce que Vercel fournit.

## Design

Refonte complète le 24/11/2026 — voir « Refonte de l'interface » dans `docs/handoff-technique.md`. Le langage visuel est celui du **manuscrit glosé** : papier chaud, encre, et une seule couleur « rubrique » (le bordeaux d'origine, `oklch(40% 0.15 340)`, conservé comme encre par défaut) réservée à la traduction et à l'action principale. Typographie : Newsreader (lecture, titres), Karla (interface, conservée), DM Mono (numéros de page). Toute traduction porte le même signe distinctif — un filet rubriqué à gauche — que ce soit dans la glose, le carnet ou le spécimen d'accueil.

## Auteur et licence

Lectio est conçu et développé par **Mamadou Djouldé DIALLO**.

© 2026 Mamadou Djouldé DIALLO — logiciel libre sous licence **GNU AGPL 3.0 ou ultérieure** : voir [`LICENSE`](LICENSE) et [`NOTICE.md`](NOTICE.md). Chacun peut utiliser, étudier, modifier et redistribuer Lectio ; toute version modifiée, y compris proposée en ligne comme service, doit rester sous la même licence, publier son code source et conserver la mention de l'auteur.

Les composants tiers (pdf.js, Tesseract.js, Motion, transformers.js, modèles OPUS-MT, polices) restent sous leurs propres licences : voir [`vendor/LICENCES-TIERS.md`](vendor/LICENCES-TIERS.md).
