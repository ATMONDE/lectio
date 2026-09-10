# Lectio — Dossier de décisions techniques (MVP)

Objectif de ce document : plus aucune décision ouverte pour le MVP. Tout ce qui restait à trancher est tranché ci-dessous. Un développeur peut démarrer directement.

## Installation PWA sur mobile — pourquoi ça ne se propose pas sur iPhone, le 10/09/2026

Remarque du 10/09/2026 : "on ne peut ni l'installer sur PC ni sur téléphone". Vérification technique faite directement sur le déploiement réel (`lectio-ivory.vercel.app`) : le manifeste, le service worker et les trois icônes sont tous servis avec le bon type de contenu et le bon code 200, et le service worker est bien enregistré et actif (`scope: "https://lectio-ivory.vercel.app/"`). **Aucun bug côté code** pour PC et Android — c'est cohérent avec le test réussi de l'utilisateur en "mode bureau" sur Android, qui se comporte alors comme un vrai Chrome desktop.

**Sur iPhone, en revanche, c'est une limite d'Apple, pas un bug de l'app** : sur iOS, Apple réserve l'installation d'une PWA ("Ajouter à l'écran d'accueil") à Safari uniquement. Chrome et Edge sur iPhone tournent en réalité sur le même moteur que Safari (WebKit imposé par Apple) mais n'ont pas le droit d'installer une PWA, quels que soient le manifeste ou le service worker — ni `beforeinstallprompt`, ni bouton "Installer" ne peuvent apparaître dans ces deux navigateurs sur iOS. La seule façon d'installer Lectio sur iPhone est donc **Safari → bouton de partage → "Sur l'écran d'accueil"**. Aucune configuration ne peut contourner cette restriction : elle est imposée par le système, pas par le site.

## Support tactile (mobile) + fiabilité mot/phrase/paragraphe — le 10/09/2026

Remarque du 10/09/2026 (avec l'installation PWA ci-dessus) : sur téléphone, un tap sur un mot ne déclenchait aucune traduction (mots/phrase/paragraphe), le mode "sélection libre" ne fonctionnait pas non plus, et certains taps traduisaient parfois la mauvaise phrase (une autre ligne au-dessus).

**Cause du déclenchement manquant sur tap (modes mot/phrase/paragraphe).** Le seul déclencheur de traduction était `mouseenter`/`mouseleave` — des évènements souris, qui ne se déclenchent pas de façon fiable (souvent pas du tout) pour un tap tactile. Sur PC, le survol suffit ; sur mobile, il n'y a pas de "survol", seulement des taps. Correction dans `attachHoverHandlers()` (`src/main.js`) : ajout d'un écouteur `click`, qui se déclenche de façon uniforme aussi bien pour un clic souris que pour un tap tactile — c'est ce qui manquait comme déclencheur universel. Le survol reste en place pour l'expérience souris sur PC ; le clic/tap s'ajoute sans le remplacer.

**Cause du mode "sélection libre" cassé sur tactile.** Deux causes combinées :
1. La détection de fin de sélection utilisait `mouseup`, qui ne se déclenche pas pour une sélection tactile (appui long puis glisser les poignées). Remplacé par un écouteur `selectionchange` (universel : souris, tactile, clavier), débouncé à 150ms pour ne réagir qu'une fois le geste terminé.
2. `.text-block` avait `user-select: text` **partout**, y compris en dehors du mode "sélection" — sur mobile, ça fait apparaître le menu de sélection natif du navigateur au moindre tap, ce qui entre en conflit avec le tap-to-translate. Corrigé dans `src/style.css` : `user-select: none` + `touch-action: manipulation` par défaut sur `.text-block` (le tap déclenche la traduction, pas une sélection), et `user-select: text` + `touch-action: auto` réactivés seulement dans `#text-layer.selection-mode .text-block` (le mode où on veut justement la sélection native, souris ou tactile).

**Cause du mauvais rattachement phrase/paragraphe (le vrai sujet de la question "je ne sais pas comment on identifie une ligne, une phrase ou un paragraphe").** L'ancien algorithme (`renderNativeTextLayer` et `renderOcrTextLayer`) rattachait chaque mot à une phrase par un "budget de mots à consommer" : on comptait combien de mots contenait la phrase courante (`countWords`), puis on décomptait un mot à chaque span rendu jusqu'à épuisement du budget, pour passer à la phrase suivante. Ce comptage peut se désynchroniser du texte réel — une abréviation, un nombre décimal, ou simplement une différence entre la tokenisation par espaces et la regex de découpage de phrases suffit à décaler le compte, et donc à rattacher un mot à la mauvaise phrase (parfois une ligne entière plus haut ou plus bas), exactement le symptôme décrit.

**Correction : rattachement par position exacte en caractères, plus par comptage.** Nouvelles fonctions `splitIntoSentencesWithOffsets(text)` (découpe un texte en `{ text, start, end }` — la position de début/fin de chaque phrase dans le texte, pas juste son contenu) et `findSentenceAt(sentences, offset)` (retrouve la phrase qui contient une position donnée). Pour chaque mot rendu, on calcule sa position exacte de départ dans le texte du paragraphe (construit dans la même passe, sans jamais perdre les positions via un `.replace()` ou un `.split()` qui les jetterait), puis on cherche directement la phrase qui le contient. Plus de dérive possible : un mot ne peut être rattaché qu'à la phrase dont l'intervalle de caractères le contient réellement.
  - `renderNativeTextLayer` : le texte du paragraphe est reconstruit en concaténant `line.str` de chaque ligne (avec la position de départ de chaque ligne mémorisée), puis chaque token de chaque ligne (mots et espaces, conservés pour le positionnement visuel) reçoit sa position exacte pour la recherche de phrase.
  - `renderOcrTextLayer` : plus simple, car `paragraph.text` (voir `src/ocr.js`) est déjà une concaténation propre mot-par-mot avec un espace simple entre chaque mot (`lines.map(l => l.text).join(" ")`, `line.text = words.map(w => w.text).join(" ")`) — un curseur avancé mot par mot (longueur du mot, +1 pour l'espace sauf après le tout dernier mot) donne directement la position exacte de chaque mot.

Implémenté dans `src/main.js` (`splitIntoSentencesWithOffsets`, `findSentenceAt`, `renderNativeTextLayer`, `renderOcrTextLayer`, `attachHoverHandlers`, écouteur `selectionchange`) et `src/style.css` (`.text-block`, `#text-layer.selection-mode .text-block`).

## Déploiement Vercel — le 09/09/2026

Projet Vercel `lectio` créé et relié au dépôt GitHub `Djouldediallodalein/lectio` (branche `main` = production). URL : `lectio-ivory.vercel.app`. Aucune configuration de build nécessaire — site 100% statique (voir tableau "Décisions figées" plus bas), Vercel le sert tel quel.

**Pourquoi ça débloque le prompt d'installation PWA** (question posée le 09/09/2026, "je ne me fais pas proposer d'installer") : Chrome n'affiche le bouton "Installer" que si le service worker s'est enregistré, ce qui exige un contexte sécurisé — https, ou `localhost` en local. `file://` (double-clic sur `index.html`) ne l'est pas ; Live Server sur `http://localhost:...` l'est. Une fois servi sur `https://lectio-ivory.vercel.app`, l'enregistrement du service worker (voir "Étape 5" ci-dessous) et donc le bouton d'installation fonctionnent normalement.

**Pour configurer l'accès GitHub → Vercel**, une étape de sécurité GitHub ("Confirm access" / sudo mode, vérification par e-mail) a été nécessaire avant de pouvoir donner à l'app GitHub de Vercel l'accès au dépôt `lectio` — normal et attendu, propre à chaque compte, pas une erreur de configuration.

**Workflow retenu** : Vercel construit une nouvelle production à chaque `git push` sur `main` (déploiement Git connecté), pas de déploiement manuel à relancer à la main.

## Étape 5 (PWA installable) — implémentée le 09/09/2026

**Ce que le service worker (`sw.js`) met en cache, et ce qu'il ne touche pas.** Son seul rôle : l'"app shell" (nos fichiers `index.html`/`src/*.js`/`src/style.css`, le manifeste, les icônes, et les 3 scripts CDN nécessaires au démarrage — pdf.js ×2, Tesseract.js). Volontairement, il **n'intercepte rien d'autre** : les modèles de traduction (transformers.js) et Tesseract.js gèrent déjà leur propre cache persistant (Cache Storage / IndexedDB géré par ces librairies elles-mêmes) — les intercepter en plus aurait pu doubler le stockage ou entrer en conflit avec ce mécanisme. Concrètement : `fetch` ne répond que pour les requêtes vers notre propre origine ou vers les 3 URLs CDN listées ; tout le reste part directement au réseau/à son propre cache, sans passer par ce service worker.

**Stratégie de cache** : cache-first avec mise à jour en arrière-plan à chaque requête réussie (`cache.put` après un `fetch` qui réussit), et repli sur `index.html` en cache pour toute navigation de page qui échoue hors-ligne. Versionné par `CACHE_VERSION` (`lectio-shell-v1`) — changer cette constante à un futur déploiement invalide et recrée le cache proprement (nettoyage des anciennes versions dans `activate`).

**Manifeste (`manifest.webmanifest`)** : couleurs reprises tel quel du design system (`theme_color` = `--accent` en hex, `background_color` = `--bg` en hex — calculées avec le même script de contraste que la passe de lisibilité, pas choisies à l'œil). Trois icônes générées par script (`PIL`, palette identique au favicon existant — carré arrondi bordeaux, monogramme "L" blanc) : 192×192 et 512×512 standard, plus une version `purpose: "maskable"` (fond plein bord à bord, logo confiné à la zone de sécurité centrale) pour Android/Chrome OS qui découpe l'icône dans sa propre forme.

**Préchargement anglais↔français à l'installation** (ce qui avait été demandé lors de la discussion sur les packs de langue façon apps hors-ligne) : `main.js` écoute l'évènement `appinstalled` et, séparément, détecte si l'app tourne déjà en mode autonome (`matchMedia("(display-mode: standalone)")` — la fenêtre sans barre d'adresse d'une PWA installée). Dans les deux cas, `loadEngine("en","fr")` puis `loadEngine("fr","en")` sont lancés silencieusement en arrière-plan (barre de statut visible mais rien de bloquant). **Volontairement pas déclenché sur une simple visite web classique** : télécharger ~150 Mo sans le demander à quelqu'un qui ouvre juste la page par curiosité serait abusif — voir "Mise à jour 1" ci-dessous sur l'esprit "téléchargement à la demande". L'installation de l'app (un geste explicite) est le bon signal pour se dire que l'utilisateur veut vraiment s'en servir, hors-ligne compris.

**Limite connue, déjà anticipée dans le README avant cette étape** : les service workers exigent un contexte sécurisé (http**s** ou `localhost`) — ouvrir `index.html` en double-clic (`file://`) ne permet pas d'installer l'app ni de tester le cache hors-ligne (l'enregistrement échoue silencieusement, avec juste un `console.warn`, pas un crash). Il faut servir le dossier (Live Server, `npx serve .`, ou le vrai déploiement web) pour tester cette étape.

## Passe de lisibilité / accessibilité — le 09/09/2026

Demande explicite : l'app doit être "vraiment très lisible... sobre et professionnel", sans souci de couleur. Audit fait selon WCAG 2.1 AA (contraste, focus clavier, usage de la couleur seule). Plutôt que de juger "à l'œil", chaque couleur du design system a été convertie OKLCH → sRGB et son ratio de contraste calculé avec la vraie formule WCAG (script Python, résultats ci-dessous) — évite de se fier à une impression qui peut tromper en OKLCH.

**Textes : tous largement au-dessus du minimum AA (4.5:1).**

| Élément | Sur | Ratio | Minimum requis |
|---|---|---|---|
| Texte principal (`--text`) | fond / panneau | 15.4 – 16.8 : 1 | 4.5:1 |
| Texte atténué (`--text-muted`) | fond / panneau | 5.4 – 6.0 : 1 | 4.5:1 |
| Libellés de champs (`--text-label`) | panneau | 6.4 : 1 | 4.5:1 |
| Texte blanc sur bulle/boutons accent | `--accent` / `--accent-dark` | 10.0 – 12.2 : 1 | 4.5:1 |
| Chip langue cible (`--accent-dark` sur `--accent-tint`) | — | 10.1 : 1 | 4.5:1 |
| Messages d'erreur (`#a4392b`) | blanc / blanc | 6.6 : 1 | 4.5:1 |

**Deux couleurs corrigées, car trop discrètes pour ce qu'elles signalent** (contours de composants interactifs et indicateur "mot incertain" — la norme WCAG 1.4.11 demande 3:1 pour ce type d'élément, contre ~1.3-2.7:1 dans la version précédente) :
- `--border-strong` : `oklch(80% 0.06 340)` → `oklch(58% 0.09 340)` (1.9:1 → 4.4:1). Utilisée maintenant pour tous les contours vraiment interactifs : `<select>`, boutons (`.ghost-btn`, `.panel-btn`, `.icon-btn`, `.nav button`), cartes de la bibliothèque/surlignages. `--border` (plus doux, ~1.5:1) reste réservé aux séparateurs purement décoratifs (ligne sous l'en-tête, `<hr>`) où la norme ne l'exige pas.
- `--uncertain` (soulignement pointillé des mots OCR incertains) : `oklch(70% 0.05 340)` → `oklch(52% 0.09 340)` (2.7:1 → 5.8:1) — c'est un signal fonctionnel ("corrige ce mot"), pas une décoration, il doit être franchement visible.

**La couleur n'est jamais le seul signal (WCAG 1.4.1).** Les erreurs (bulle de traduction, barre de statut OCR) changent déjà de couleur ET affichent un message texte explicite ; un préfixe "⚠" a été ajouté en CSS (`::before`) pour que ce soit aussi repérable en un coup d'œil, y compris pour quelqu'un qui perçoit mal la différence bordeaux/rouge-brique.

**Focus clavier** : `.text-block:focus-visible` (le survol au clavier, via Tab + Entrée pour traduire) affichait seulement un fond clair, sans contour — insuffisant pour WCAG 2.4.7. Ajout d'un vrai contour (`outline: 2px solid var(--accent)`, ~10:1 sur une page blanche), séparé du simple `:hover` qui garde le fond seul (l'utilisateur souris voit déjà où est son curseur).

**Annonce des changements dynamiques aux lecteurs d'écran** : la bulle de traduction et la barre de statut (moteur de traduction / OCR) changent de contenu sans rechargement de page ; ajout de `role="status" aria-live="polite"` sur les deux (`index.html`) pour qu'un lecteur d'écran annonce automatiquement le résultat d'une traduction ou une progression, plutôt que de laisser l'utilisateur deviner qu'il faut aller relire la bulle.

**Boutons à icône seule** : `◀`/`▶` (navigation de page) et `✕` (fermer le panneau) ont maintenant un `aria-label` explicite ("Page précédente", "Page suivante", "Fermer") — un glyphe seul est ambigu pour un lecteur d'écran.

**Cibles tactiles** : légère augmentation des zones cliquables des boutons de navigation et du panneau latéral (`.nav button`, `.icon-btn`, `.panel-btn` : `min-width`/`min-height` ~30-36px) en vue de l'installation PWA mobile prévue à l'étape 5 — sans les grossir visuellement au point de casser la densité du bandeau d'outils sur desktop.

Rien de tout cela ne change la palette elle-même (toujours bordeaux/prune `oklch(340)`, Lora/Karla) : uniquement des ajustements de luminosité ciblés là où le contraste comptait, et quelques attributs HTML — pas une nouvelle passe de design.

## Étape 4 (bibliothèque, surlignages, réglages) — implémentée le 09/09/2026

**Stockage : IndexedDB, un seul module `src/db.js`.** 4 object stores :
- `documents` — métadonnées légères (titre, nombre de pages, dernière page lue, dates de création/dernière ouverture). Mises à jour à chaque changement de page (`renderPage()`), donc volontairement petites.
- `files` — le contenu binaire du PDF (`ArrayBuffer`), stocké **séparément** des métadonnées pour ne pas réécrire un gros blob à chaque tour de page — seule `documents` change souvent.
- `highlights` — un surlignage = texte source + traduction + langue source/cible + numéro de page, indexé par `documentId` (index IndexedDB `by-document`) pour lister rapidement les surlignages d'un document.
- `settings` — clé/valeur générique (seul réglage pour l'instant : le seuil de confiance OCR).

**Piège du buffer transférable évité.** `pdfjsLib.getDocument({ data: arrayBuffer })` peut transférer/détacher l'`ArrayBuffer` qu'on lui passe (transfert vers son worker) — le réutiliser ensuite pour la sauvegarde donnerait un buffer vide. Solution : à l'import, on fait `arrayBuffer.slice(0)` **deux fois** (une copie pour pdf.js, une copie indépendante pour IndexedDB) avant même d'appeler `getDocument()`.

**Bibliothèque** : chaque PDF importé reçoit un `id` (`crypto.randomUUID()`) et est sauvegardé automatiquement (métadonnées + fichier) — pas de bouton "Enregistrer" séparé, ça serait une friction inutile pour le MVP. Le panneau "Bibliothèque" liste les documents (triés par dernière ouverture), avec "Ouvrir" (recharge le fichier depuis IndexedDB et reprend à la dernière page lue) et "Supprimer" (suppression en cascade : document + fichier + tous ses surlignages, dans `deleteDocument()`).

**Surlignages** : la bulle de traduction a été refactorisée pour distinguer son texte (`#bubble-text`) de son contenu global, ce qui permet d'ajouter un bouton persistant "☆ Surligner" à l'intérieur sans qu'il soit effacé à chaque mise à jour de la traduction (avant l'étape 4, `bubble.textContent = ...` effaçait tout enfant). Le bouton n'apparaît que si la traduction a réellement réussi et qu'un document est ouvert ; un clic enregistre `{ documentId, page, sourceText, translatedText, sourceLang, targetLang }`. Le panneau "Surlignages" liste ceux du document ouvert, avec "Aller à la page" et "Supprimer".

**Réglages** : le seuil de confiance OCR (`OCR_CONFIDENCE_THRESHOLD`, jusqu'ici une constante à 60) est devenu une variable modifiable via un curseur dans le panneau "Réglages", persistée dans `settings` et restaurée au chargement de l'app. Le panneau expose aussi "Vider toute la bibliothèque" (confirmation native avant suppression complète — documents, fichiers, surlignages).

**Panneau unique plutôt que trois séparés** : les boutons "Bibliothèque" / "Surlignages" / "Réglages" ouvrent le même `<aside id="side-panel">`, dont le contenu (`#side-panel-body`) est reconstruit selon le bouton cliqué — plus proche du "Panneau d'actions" unique visible dans la maquette "App Shell" qu'une multiplication de tiroirs.

Implémenté dans `src/db.js` (nouveau) et `src/main.js` (import, `renderPage()`, `triggerTranslation()`, section "Panneau latéral" en fin de fichier). Styles dans `src/style.css` (`.side-panel`, `.library-item`, `.highlight-item`, `.settings-block`, `.bubble-highlight-btn`).

## Passe de design — application de la vraie maquette, le 09/09/2026

Jusqu'ici l'app fonctionnait avec une mise en forme générique (placeholder), sans lien avec les maquettes réelles du projet (`Lectio - App Shell.dc.html` et `Lectio - MVP Design.dc.html`, faites avec Claude Design). Repris dans `src/style.css` :

- **Typographie** : Lora (serif) pour les titres et le contenu de lecture, Karla (sans-serif) pour l'interface — chargées via Google Fonts.
- **Couleurs** : palette bordeaux/prune en `oklch(... 340)` (teinte 340), directement recopiée depuis les maquettes plutôt que réinventée. Accent principal `oklch(40% 0.15 340)`.
- **Bulle de traduction** : recolorée en accent plein (fond bordeaux, texte blanc) avec une petite pointe, comme la variante **1a "bulle flottante"** réellement choisie dans la maquette MVP Design — la structure qu'on avait déjà construite (positionnement, fermeture) était la bonne, seule l'habillage visuel manquait.
- **Survol du texte source** : fond en teinte accent très claire (`oklch(94% 0.035 340)`) au lieu d'un orange générique — reprend le traitement du texte survolé dans la maquette.
- Favicon : monogramme "L" sur fond accent, inspiré du logo de la maquette.

**Mise à jour le 09/09/2026 (étape 4)** : le panneau latéral bibliothèque/surlignages/réglages est maintenant construit et habillé dans ce même langage visuel (voir section "Étape 4" plus haut) — comme prévu, aucune nouvelle passe de design n'a été nécessaire.

**Ce qui n'est toujours pas repris** (délibérément, car ce sont des états pas encore construits fonctionnellement — pas la peine de faire une coquille visuelle vide) : la barre d'onglets multi-documents et la colonne de miniatures de pages visibles dans "App Shell". Réservé pour une étape ultérieure (multi-documents ouverts en parallèle) si le besoin est confirmé.

## Correctif d'affichage — barre de statut bloquée à "en cours… 100%", le 09/09/2026

L'OCR fonctionnait en réalité correctement (texte reconnu, mot incertain souligné) mais la barre "Reconnaissance de texte (OCR) en cours…" restait affichée indéfiniment, donnant l'impression que ça ne marchait pas. Cause : `.engine-status { display: flex; }` dans `src/style.css` a la même priorité que la règle `[hidden]` du navigateur, donc poser `engineStatus.hidden = true` en JS n'avait aucun effet visuel. Corrigé en ajoutant `#engine-status[hidden] { display: none; }` juste après. À garder en tête pour tout futur élément qui combine un `display` explicite en CSS et l'attribut `hidden` en JS.

## Étape 3 (OCR) — implémentée le 09/09/2026

**Détection automatique** : à chaque page rendue, si `pdf.js` ne trouve aucun texte natif (`getTextContent()` vide), la page est traitée comme un scan et passe à l'OCR via Tesseract.js — aucune action de l'utilisateur nécessaire.

**Choix technique important : sortie hOCR plutôt que l'API JS interne de Tesseract.js.** La structure `result.data.blocks` a changé de forme plusieurs fois entre les versions récentes de la librairie (mentionné jusque dans leur propre changelog). Pour éviter un 4e plantage sur une hypothèse de format non vérifiée, on demande une sortie **hOCR** (`{ hocr: true }`) — un standard ouvert et stable, indépendant des choix internes de Tesseract.js — puis on le parse nous-mêmes avec `DOMParser` pour extraire paragraphes / lignes / mots avec position et confiance (`src/ocr.js`).

**Confiance et correction manuelle** : chaque mot reconnu a un score de confiance (0-100, donné par Tesseract). Sous 70, le mot est souligné en pointillés et un double-clic permet de le corriger à la main (remplace le mot par un champ texte, Entrée pour valider, Échap pour annuler) — c'est l'équivalent fonctionnel de "l'écran traduction incertaine avec correction manuelle" prévu dans le design, sous une forme inline plus légère pour ce stade du MVP. Le mot corrigé redevient traduisible normalement.

**Langue de l'OCR** = la langue "Source" sélectionnée dans l'en-tête (Tesseract a besoin de savoir quelle langue reconnaître, comme pour la traduction). Limité aux 4 langues déjà vérifiées pour la traduction (anglais, français, espagnol, allemand) — Tesseract gère plus de langues nativement, mais on n'active que celles qu'on a réellement testées.

Implémenté dans `src/ocr.js` (reconnaissance + parsing hOCR) et `src/main.js` (`renderOcrTextLayer`, `startWordCorrection`).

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
3. OCR sur les images (Tesseract.js). **✅ fait** (détection auto des pages sans texte natif, sortie hOCR, correction manuelle des mots incertains — voir "Étape 3" ci-dessus)
4. Bibliothèque, réglages, historique de surlignages (IndexedDB). **✅ fait**
5. Mise en PWA installable (manifest + service worker) + préchargement anglais↔français à l'installation. **✅ fait** — voir "Étape 5" en tête de document. **Nécessite de servir le site en http(s), pas en `file://`** — voir note ci-dessous.
6. (Post-MVP) Comptes utilisateurs + synchronisation, si le besoin est confirmé par les premiers utilisateurs.

### Déploiement web + PWA et téléchargement des langues

Question posée le 09/09/2026 : une fois déployé (ex. Vercel) et installable PC/mobile, faut-il retélécharger la langue à chaque fois, ou est-ce configuré une fois pour toutes ? Priorité actuelle : français ↔ anglais.

**Réponse, telle que l'app fonctionne aujourd'hui :** le modèle de traduction d'une paire de langues se télécharge **une fois par navigateur/appareil**, puis reste en cache (Cache Storage, géré automatiquement par transformers.js) — pas de re-téléchargement à chaque visite, sur web comme dans une PWA installée. Mais c'est par appareil : un même utilisateur sur son téléphone ET son PC télécharge le modèle deux fois (un sur chaque appareil), et vider les données du navigateur force un nouveau téléchargement. C'est la même logique que les packs de langue hors-ligne d'autres apps.

**Fait à l'étape 5 :** la paire anglais↔français se précharge automatiquement dès l'installation de l'app (ou à l'ouverture si déjà installée) — exactement ce qui a été demandé, voir "Étape 5" en tête de document pour le détail. Les autres langues restent en "téléchargement à la demande" au premier usage, comme avant.

**Sur PC et mobile via un store natif (pas juste une PWA)** : hors scope MVP pour l'instant (voir "Distribution PC + mobile" ci-dessus) — la PWA installable couvre déjà "installable sur PC et mobile" sans passer par les stores.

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
- OCR incertain → mot souligné en pointillés + correction manuelle par double-clic (implémenté, forme inline plutôt qu'un écran dédié — voir "Étape 3").
- Page scannée illisible (aucun mot reconnu) → message explicite plutôt qu'une page qui semble juste ne rien faire.
- Échec ou lenteur anormale du moteur de traduction embarqué → message d'erreur après 20s, journalisé dans la console pour le débogage.
- Paire de langues sans modèle vérifié → message explicite listant les langues disponibles.
- PDF très long (100+ pages) → chargement page par page via pdf.js (comportement natif de la librairie, pas d'écran dédié nécessaire).
- Formulaires PDF interactifs, annotations déjà présentes dans le fichier source → **hors scope MVP**, décision actée, à ignorer pour l'instant.

Plus aucune décision de conception ou de faisabilité n'est laissée ouverte pour le MVP.
