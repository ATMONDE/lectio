# Lectio — Dossier de décisions techniques (MVP)

Objectif de ce document : plus aucune décision ouverte pour le MVP. Tout ce qui restait à trancher est tranché ci-dessous. Un développeur peut démarrer directement.

## Refonte de l'interface et corrections de fond — le 24/11/2026

Demande : inspecter tout le projet, corriger ce qui doit l'être et repenser l'interface pour qu'elle ait une vraie personnalité (« pas un site qui ressemble à tous les autres »), animations comprises.

### Parti pris : le manuscrit glosé

« Lectio » est la lecture des copistes, qui notaient la traduction d'un mot entre les lignes ou dans la marge : une *glose*. C'est exactement ce que fait l'application ; toute l'interface en découle.

- **Papier, encre, rubrique.** Fond papier chaud (léger grain), texte encre, et une seule couleur d'accent — la « rubrique », l'encre rouge des copistes. Le bordeaux d'origine (`oklch(40% 0.15 340)`) reste l'encre par défaut.
- **Un signe pour la traduction.** Un filet rubriqué à gauche marque toute traduction : glose, carnet, spécimen.
- **Typographie.** Newsreader (titres et texte de lecture, italiques), Karla (interface, conservée), DM Mono (numéros de page).
- **Vocabulaire.** Le pupitre (accueil), l'étagère (bibliothèque), la glose (bulle), le carnet (anciens « surlignages »), la réglette (barre d'outils basse), l'encre (couleur d'accent).

### Ce qui change à l'écran

- **Pupitre** : au lieu d'un texte d'aide, un spécimen manipulable (phrase de Bacon, gloses écrites à la main, aucun modèle chargé) qui montre le produit ; l'étagère avec couvertures (première page, enregistrée à l'import) et signet de progression.
- **Lecteur** : barre du haut réduite à l'essentiel (titre, paire de langues, « Tout traduire », carnet, bibliothèque, réglages) ; **réglette** flottante en bas (pages, mode de traduction, zoom, affichage), à portée de pouce sur téléphone.
- **Glose** : carte papier (plus un aplat de couleur) avec rappel du texte d'origine, placée au-dessus ou en dessous selon la place, bornée à l'écran, qui suit le défilement ; feuille basse sur téléphone. Actions : garder, copier, écouter (synthèse vocale du navigateur, sur le texte d'origine).
- **Paire de langues** : une pastille « Anglais → Français » avec témoin d'état du traducteur ; son popover permet d'inverser les langues et de télécharger le traducteur à l'avance (l'ancien bouton « Activer la traduction »).
- **Réglages** : thèmes Papier / Sépia / Nuit / Auto, cinq encres, teinte des pages du PDF selon le thème (filtre CSS, le fichier n'est pas modifié).
- **Divers** : glisser-déposer, dialogues de confirmation maison (plus de `window.confirm`), messages éphémères avec « Annuler », raccourcis clavier (`?`), pages fantômes pendant le rendu.

### Animations

[Motion](https://motion.dev) 11.18 (la version sans framework de Framer Motion, qui lui est réservée à React) est copiée dans `vendor/motion.js` : pas de requête externe, compatible avec la CSP (`script-src 'self'`) et le hors-ligne. `src/fx.js` l'enveloppe avec deux garanties : si le script ne se charge pas, rien ne casse (les éléments apparaissent sans animation) ; et le réglage système « réduire les animations » est respecté. Les éléments animés par Motion ne sont jamais centrés avec `transform` (Motion pilote cette propriété) — d'où le centrage de la réglette par marges automatiques.

### Bugs corrigés

1. **Hors-ligne cassé depuis la modularisation** : `sw.js` ne pré-cachait que 4 des modules de `src/`. Tous sont listés désormais (`CACHE_VERSION` v3, avec un avertissement en tête de fichier) ; les polices sont aussi mises en cache.
2. **Rendu flou** sur téléphones et écrans Retina : le canvas était rendu à 1 pixel par pixel CSS. Il l'est maintenant à la densité de l'écran (plafonnée à 12 Mpx par page).
3. **Texte désaligné après un redimensionnement** (rotation du téléphone, fenêtre) : les pages sont re-rendues à la nouvelle largeur.
4. **Traductions qui se chevauchent** : en survolant vite, une réponse ancienne pouvait écraser la plus récente. Chaque demande est numérotée ; seule la dernière écrit dans la glose, et le worker abandonne celles devenues inutiles.
5. **Bulle hors de l'écran** près des bords, et qui restait figée pendant le défilement.
6. **Mémoire** : en défilement continu, toutes les pages visitées gardaient leur canvas. Les pages éloignées le libèrent (traductions et OCR restent en cache).
7. **Sauts de mise en page** en défilement continu (gabarit fixe de 375×500) : les pages en attente ont maintenant les dimensions réelles du document. La page courante est calculée au défilement, plus avec un seuil de visibilité de 50 % jamais atteint par une page plus haute que l'écran.
8. **Sélection libre** : `selection.toString()` renvoyait les mots collés (chaque mot est un élément séparé). Le texte est reconstruit mot par mot.
9. **Clavier** : chaque mot était un arrêt de tabulation (des centaines de Tab par page). Un seul arrêt par page, puis ← →.
10. **Doublons** dans la bibliothèque en rouvrant le même fichier ; suppression d'un document sans confirmation ; messages d'erreur techniques affichés tels quels.
11. **OCR** : un moteur Tesseract était recréé à chaque page ; il est gardé en vie et les pages sont mises en file. Le résultat est conservé par page (zoom, retour sur la page).

### Qualité de traduction

- **Moteur dans un Web Worker** (`translate-worker.js`, cœur dans `translate-core.js`) : l'interface ne se fige plus pendant un calcul. Si le worker ne démarre pas, `translate.js` retombe seul sur le fil principal (testé en sabotant le worker).
- **Phrase par phrase** : paragraphes et sélections sont découpés en phrases (`Intl.Segmenter`) avant traduction — les modèles OPUS-MT tronquent les textes longs.
- **« Tout traduire » par paragraphe**, plus par ligne (une ligne est un fragment de phrase, traduit hors contexte). Le texte traduit est réparti sur les lignes d'origine ; la sur-couche est en HTML (nette à tout zoom) et reprend la couleur réelle de la page. Cela lève la « limite MVP assumée » de l'étape 6.
- **Césures** (« trans- / lation ») recollées ; ponctuation retirée du mot traduit ; largeur des mots mesurée plutôt que répartie au nombre de caractères ; saut de paragraphe détecté d'après l'interligne dominant de la page.
- Progression de téléchargement cumulée sur tous les fichiers du modèle (elle ne recule plus) ; mémoire des traductions déjà faites.

### Décisions conservées

- Changer de mode de lecture revient à la page 1 (consigne explicite de l'étape 6). Le zoom, lui, garde la page.
- CSP : passée en mode bloquant le même jour, après validation réelle — voir la section suivante.
- Aucune langue ajoutée : la règle « seulement les paires vérifiées » tient toujours.

### Vérification — et ce qui n'a pas pu l'être

Tests automatisés (Chromium headless, PDF de test de 3 pages + un PDF scanné) à 1360 px et 390 px tactile : ouverture, glose aux quatre modes, garder / copier, navigation (boutons, champ, flèches, miniatures), zoom, « Tout traduire », bascule de mode, carnet, réglages et thèmes, sélection libre, correction d'un mot OCR, suppression, repli sans worker, erreur réseau, rechargement hors connexion. Aucune erreur JavaScript.

Cette première passe utilisait des doublures à la place de `transformers.js` et de Tesseract (réseau indisponible). La validation avec les vraies librairies a été faite ensuite — section suivante.

## Mise en production, « Tout traduire » fidèle à l'original, sécurité — le 24/11/2026 (suite)

Demande : mettre en ligne, et que « Tout traduire » marche quel que soit le document (long, scanné), s'adapte à sa forme (taille, police), masque proprement l'ancien texte, sans que l'utilisateur sente la moindre difficulté ; soigner la sécurité.

### Validation avec les vraies librairies

L'environnement de travail a été autorisé à joindre `cdn.jsdelivr.net`, `huggingface.co` et ses serveurs de fichiers. Tout a donc été rejoué **sans doublure**, dans Chromium, avec les en-têtes de `vercel.json` appliqués en mode bloquant :

- le modèle OPUS-MT se charge et traduit bien **dans le Web Worker** (première traduction ≈ 4 s, téléchargement compris ; une phrase ≈ 0,7 s) ;
- l'OCR Tesseract réel lit une page scannée texturée et sa traduction complète s'affiche proprement ;
- une page entière (≈ 10 paragraphes) se traduit en ≈ 12 s sur cette machine sans carte graphique ; la page suivante, préparée en avance, s'affiche en ≈ 0,15 s.

### « Tout traduire » : la traduction prend la forme de l'original

`src/full-doc-overlay.js`, réécrit :

- **Police** : famille (serif / sans / mono), **gras** et *italique* du paragraphe, lus dans les polices du PDF (`page.commonObjs`, disponible après le rendu) ; corps identique à l'original.
- **Couleur** : l'encre est relevée sur la page (pixels les plus éloignés du papier) — un titre bordeaux reste bordeaux, un sous-titre gris reste gris.
- **Alignement** : même ligne de base que l'original ; un paragraphe justifié reste justifié.
- **Place** : une traduction plus longue utilise d'abord la fin de la dernière ligne, puis l'espace libre sous le paragraphe (jusqu'à 3 lignes, sans jamais toucher le bloc suivant), et seulement ensuite réduit le corps. Les corps restent ainsi homogènes d'un paragraphe à l'autre.
- **Cache propre** : la couleur du papier est relevée à gauche de chaque ligne ; le cache couvre aussi les jambages (g, p, y). Sur un fond non uni (scan, photo, encadré), ses bords sont estompés : plus de rectangles visibles.
- **Ressenti** : un reflet passe sur les paragraphes en attente, chacun s'écrit dès qu'il est prêt, la page regardée est traitée en premier. Les **deux pages suivantes sont traduites en avance** pendant la lecture (`prefetchAhead`), et interrompues dès qu'une page visible a besoin du traducteur.
- Un traducteur déjà utilisé sur l'appareil est rechargé en mémoire dès l'ouverture d'un document (`warmEngine` dans `lang.js`) : la première glose n'attend plus. Jamais de téléchargement non demandé.

Limites assumées : la police est une police proche (Newsreader / Karla / DM Mono), pas la police exacte du PDF ; le gras n'est pas détecté sur une page scannée ; les tableaux serrés et le texte pivoté ne sont pas recomposés spécialement.

### Sécurité

1. **Faille pdf.js corrigée (CVE-2024-4367)** : pdf.js 3.11 compile certaines polices avec `new Function` ; un PDF piégé pouvait ainsi exécuter du JavaScript dans la page. Tous les documents sont désormais ouverts avec `isEvalSupported: false` (parade recommandée par Mozilla), dans `loadPdf()`.
2. **CSP en mode bloquant.** Le test réel a montré que l'ancienne politique, si elle avait été activée telle quelle, **cassait l'ouverture des PDF** (worker pdf.js d'un autre domaine) et les polices sous service worker. Corrigé, puis validé avec service worker actif, en ligne et hors ligne.
3. **pdf.js, Tesseract.js et Motion servis depuis `vendor/`** (fichiers identiques, octet pour octet, à ceux de cdnjs — empreintes comparées). `cdnjs.cloudflare.com` disparaît de la politique : un tiers de moins à qui faire confiance, et l'app démarre hors ligne sans dépendre d'un CDN. Restent externes : `transformers.js`, le moteur et les données de Tesseract (jsDelivr), les modèles (Hugging Face), les polices (Google Fonts).
4. En-têtes ajoutés : `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Resource-Policy: same-origin`.
5. Couvertures de la bibliothèque : seule une image `data:image/…` produite par l'app est acceptée. Tout texte venant d'un PDF ou d'un nom de fichier est inséré échappé.
6. `navigator.storage.persist()` est demandé à l'import : le navigateur évite alors d'effacer la bibliothèque s'il manque de place.

`CACHE_VERSION` passe à `lectio-shell-v4`.

## Traduire un mot dans le sens de sa phrase — le 24/11/2026 (suite)

Demande : une traduction « dans le sens des mots », pas mot à mot — un mot traduit seul peut prendre un sens qui n'a rien à voir avec ce qui est écrit.

**Constat mesuré sur le vrai modèle.** Traduit isolément, OPUS-MT donne le sens le plus fréquent : « bank » → *banque* (même au bord d'une rivière), « bat » → *chauve-souris* (même pour une batte), « book a table » → *livre*, « spring » → *printemps* (pour un ressort), « bear » → *ours*, « la tour Eiffel » → *turn*. En revanche, quand il traduit la **phrase entière**, il choisit le bon sens à chaque fois.

**Méthode (`src/word-in-context.js`).** Le mode « Mot » ne traduit donc plus le mot seul :

1. la phrase complète est traduite (et gardée en mémoire : les autres mots de la même phrase ne l'attendent plus) ;
2. la phrase est retraduite en remplaçant le mot par un repère (`XXXX`) que le modèle recopie tel quel. En comparant les deux traductions (plus longue sous-suite commune de mots), ce qui occupe la place du repère dans la première est la traduction du mot **en contexte** ; les articles et prépositions des bords sont retirés (« à la banque » → *banque*) ;
3. si le repère n'est pas recopié, seconde tentative avec la phrase sans le mot ;
4. si le repérage échoue, ou pour un mot outil (« of », « de »…) sans équivalent stable, on donne le sens courant du mot **en le disant**.

La glose affiche le résultat et, dessous, la phrase traduite avec le mot surligné ; sa ligne d'en-tête précise « dans sa phrase » ou « sens courant ». La phrase traduite apparaît dès qu'elle est prête, pendant que le mot est repéré.

**Résultats** (29 cas réels, anglais↔français, plus espagnol et allemand) : tous les mots à double sens testés sortent dans le bon sens — *bord*, *batte*, *réserver*, *ressort*, *supporter*, *allumette*, *pound*, *Tower*, *est partie* (« left »), *lente* (« Slow » dans un titre, au lieu de *Lentement*). Coût : deux traductions de phrase pour le premier mot d'une phrase (≈ 0,7 à 1,5 s sur la machine de test), une seule pour les suivants ; résultat mis en cache par mot.

**Limites assumées** : le passage repéré contient parfois un mot de trop (« book » → *Veuillez réserver*, « poser » → *gonna ask you*) — le sens est juste, la découpe approximative ; la traduction de la phrase reste celle d'un petit modèle embarqué, moins fine qu'un grand modèle en ligne. Les modes Phrase, Paragraphe, Sélection et « Tout traduire » traduisaient déjà par phrase entière.

`CACHE_VERSION` passe à `lectio-shell-v5`.

## Export PDF, contexte de paragraphe, installation — le 24/11/2026 (suite)

### Export du document traduit en PDF (`src/export-pdf.js`)

Bouton ⤓ dans la barre du haut (et dans Réglages, seul accès sur téléphone). Pour chaque page : rendu de la page d'origine sur un canvas (≈ 180 ppp), texte natif ou OCR, traduction, puis la **même composition qu'à l'écran** (`composeParagraph` / `paintParagraph` de `full-doc-overlay.js`, désormais partagées) dessinée par-dessus. Le fichier PDF est écrit directement, sans librairie : une image JPEG par page (filtre `DCTDecode`) et une **couche de texte invisible** (Helvetica, WinAnsi) pour la recherche et le copier-coller. Tout reste sur l'appareil.

- Réutilise les traductions et l'OCR déjà faits à l'écran (corrections manuelles comprises).
- Progression page par page, annulable (croix de la pastille) ; abandonné proprement si on ouvre un autre document.
- Vérifié avec le vrai modèle : 3 pages mises en forme en ≈ 15 s, une page scannée en ≈ 5 s ; fichiers relus avec un lecteur PDF indépendant (pages, dimensions A4, titre, texte extrait corrects).
- Limites : le PDF est une image de chaque page (≈ 0,3 Mo par page) — le texte n'est pas redimensionnable ; sur un long document, compter quelques secondes par page.

### Traduire une phrase dans le sens de son paragraphe

Question posée : après le mot dans sa phrase, la phrase dans son paragraphe ? **Mesuré sur le vrai modèle** : donner au modèle la phrase précédente corrige bien certains sens (« The table is very old. It was made… » → *elle a été faite* au lieu de *C'était fait*), **mais le modèle oublie parfois une phrase entière** quand il en reçoit plusieurs (« My sister bought a new car. She loves it. It is red and very fast. » → *Ma sœur a acheté une voiture neuve, elle adore.* — la troisième phrase a disparu). Un oubli silencieux est pire qu'un pronom imprécis.

D'où la règle retenue dans `translateLongText` (`translate.js`), utilisée par Paragraphe, Sélection, « Tout traduire » et l'export :

1. une phrase qui commence par un pronom ou un démonstratif (« It », « She », « Elle », « Cela »…) est regroupée avec celle(s) qui la précède(nt) (3 phrases / 320 caractères au plus) ;
2. le groupe est traduit d'un bloc ET phrase par phrase ;
3. la version « avec contexte » n'est gardée que si rien ne manque : longueur comparable (entre 72 % et 135 % de la version phrase par phrase) et tous les nombres de l'original présents. Sinon, on garde la version phrase par phrase.

Limite assumée : c'est un petit modèle de traduction (OPUS-MT, ≈ 75 Mo par paire), pas un grand modèle de langage. Il ne « comprend » pas un document entier ; certains pronoms restent faux (« J'ai perdu mon livre. Il était sur la table. » → *He was on the table*). Un vrai modèle de langage dans le navigateur (WebLLM, 1 à 2 Go, carte graphique récente) reste l'idée en suspens notée plus bas — trop lourd pour un téléphone aujourd'hui.

### Proposition d'installation selon le navigateur (`src/install.js`)

À la première visite, après 3,5 s sur l'accueil (jamais pendant une lecture), une carte propose d'installer Lectio. « Plus tard » la fait taire définitivement ; elle reste accessible dans Réglages → Application et en pied de page. Il n'existe pas une façon unique d'installer une application web :

| Navigateur | Ce que fait Lectio |
|---|---|
| Chrome, Edge, Brave, Opera, Samsung Internet (Android et ordinateur) | bouton « Installer » qui ouvre la vraie fenêtre d'installation du navigateur (`beforeinstallprompt`) ; consignes de menu si le navigateur ne confie pas l'évènement |
| iPhone / iPad (Safari, Chrome, Edge, Firefox) | consignes : Partager → « Sur l'écran d'accueil ». Apple ne permet aucun bouton programmable |
| Safari sur Mac | consignes : Fichier → « Ajouter au Dock » (Safari 17+) |
| Firefox sur Android | consignes : menu ⋮ → « Ajouter à l'écran d'accueil » |
| Firefox sur ordinateur | pas d'installation possible : on le dit, et on suggère Chrome / Edge / Brave |
| Navigateur intégré (Instagram, WhatsApp, Facebook, TikTok…) | on demande d'abord d'ouvrir le site dans le vrai navigateur |

Corrige au passage la note du 10/09 : depuis iOS 16.4, Chrome et Edge sur iPhone peuvent aussi ajouter un site à l'écran d'accueil (menu Partager). Testé avec dix identités de navigateur ; le chemin « bouton natif » est testé en simulant l'évènement (un navigateur sans interface ne l'émet pas) — **le vrai clic d'installation reste à essayer une fois sur un téléphone et un ordinateur réels**.

`CACHE_VERSION` passe à `lectio-shell-v6`.

## Bulle réglable, texte dans les images, confort sur téléphone — le 24/11/2026 (suite)

### Bulle de traduction réglable

Trois tailles (normale, grande, très grande), mémorisées : bouton « Aa » dans la bulle, et Réglages → Apparence. La taille agit sur le texte comme sur la largeur de la bulle (`--gloss-scale`).

### Texte dans les images et pages scannées

- **Images à l'intérieur d'une page de texte** (figures, captures d'écran, affiches) : jusqu'ici, seules les pages sans aucun texte natif passaient par l'OCR. `findImageRegions()` relit maintenant la liste des opérations de la page pour situer ses images ; celles qui occupent au moins 3 % de la page et ne portent pas déjà du texte natif sont lues en arrière-plan (`recognizeRegions`, ≈ 1 s par image), et leurs mots rejoignent la couche de texte : glose, « Tout traduire » et export les traitent comme le reste.
- **Reconnaissance sur un rendu dédié** de ≈ 2000 px de large, au lieu du canvas d'affichage (≈ 900 px sur ordinateur, trop peu pour un petit corps).
- **Corps et ligne de base réels** : on lit dans la sortie de Tesseract le corps (`x_size`) et la ligne de base de chaque ligne, au lieu de la boîte des mots dont la hauteur varie d'un mot à l'autre. Les lignes au corps proche du corps courant de la page y sont ramenées. Tailles retrouvées à ≈ 2 % de l'original sur les pages de test.
- **Gras sur un scan** : un paragraphe dont l'encre est nettement plus dense (× 1,4) que le reste de la page est composé en gras.
- **Bruit écarté** : paragraphes de confiance moyenne < 48 (photos, taches), signes isolés peu sûrs, et puces ou pictogrammes lus comme « ® », « @ », « • » — les garder ferait masquer le dessin d'origine.
- Un net changement de corps entre deux lignes ouvre un nouveau paragraphe (Tesseract colle parfois un titre à la ligne suivante).

### Mise en forme de « Tout traduire »

- **Centrage** : titres, sous-titres et légendes centrés restent centrés (axe de chaque ligne conservé).
- **Respect des images et des cadres** : avant d'ajouter une ligne sous un paragraphe, on vérifie sur la page elle-même que la place est bien du papier vide (`paperBelow`) — plus seulement l'absence de texte. Sinon, le corps est réduit. Le cache d'une ligne s'arrête aussi avant un trait ou un cadre placé juste dessous.

### Téléphone

- **Toucher sans viser** : un tap entre deux mots ou juste à côté prend le mot le plus proche (22 px au doigt, 10 px à la souris).
- **Balayer pour tourner la page** (lecture page par page, hors sélection libre et hors page agrandie).
- **La barre du haut s'efface** quand on descend, revient dès qu'on remonte.
- **La bulle** est une feuille qu'on ferme en la tirant vers le bas ; si le mot touché se retrouve dessous, la page remonte pour le garder visible.

Vérification : tests automatisés des gestes en émulation tactile, et documents réels (texte + image, scan) avec le vrai modèle et le vrai OCR. **Non testé sur un téléphone physique** — le ressenti des gestes est à confirmer en main.

`CACHE_VERSION` passe à `lectio-shell-v7`.

## Nouveau moteur de traduction : Bergamot (celui de Firefox) — le 27/11/2026

**Le rapport de plantage reçu de l'iPhone de l'utilisateur** (iOS 26.5, Chrome, écran 430×932) a tranché : l'ouverture du PDF passait, l'onglet était fermé pendant « Tout traduire », après six phrases, juste après le chargement du traducteur (français → espagnol).

**Mesure dans WebKit** (moteur de Safari, installé dans l'environnement de travail) : l'ancien moteur (transformers.js + ONNX Runtime + OPUS-MT) occupe **800 Mo dès le chargement et ≈ 1 Go pendant la traduction**, quel que soit le réglage (décodage glouton, arène mémoire, version sans WebGPU : tous mesurés). C'est structurel.

**Remplacement par Bergamot** (Mozilla, MPL-2.0, `vendor/bergamot/`), le moteur de traduction locale de Firefox, avec les **modèles officiels de Mozilla** publiés pour Firefox Android (≈ 35 Mo par langue, `src/translation-models.json` : URL du CDN de Mozilla et empreinte SHA-256 de chaque fichier, vérifiée au téléchargement). Chaque langue a un modèle vers et depuis l'anglais ; les autres paires passent par l'anglais (comme dans Firefox).

Mesures (WebKit, iPhone émulé) :

| | Ancien moteur | Bergamot |
|---|---|---|
| Un modèle (anglais → français), pic | ≈ 1 Go | ≈ 400 Mo |
| Scénario du rapport (français → espagnol, deux modèles), pic de l'onglet | ≈ 1 950 Mo | ≈ 1 270 Mo |
| Une phrase | 700 ms | 70 à 110 ms |
| « Tout traduire » d'une page (Chrome) | ≈ 15 s | ≈ 1,4 s |
| Premier téléchargement | 107 Mo | ≈ 35 Mo par langue |

Réglages et intégration :
- `worker/translator-worker.js` **modifié** : espace de travail 32 Mo au lieu de 128, sans alignement mot à mot (inutile pour du texte brut) — pic 398 au lieu de 507 Mo par modèle, traduction identique.
- `translator.js` **modifié** : les fichiers de modèle sont *transférés* au worker au lieu d'être copiés.
- Téléchargement écrit directement dans le cache de l'appareil (Cache API, `lectio-models-v1`) puis relu une seule fois — une seule copie en mémoire ; barre de progression sur la taille réelle des fichiers ; **traduction hors connexion** ensuite (vérifiée).
- Le moteur garde les mêmes protections : un seul moteur lourd à la fois sur téléphone, déchargé après une minute d'inactivité ; une erreur du moteur fait échouer la demande aussitôt (au lieu d'attendre).
- Sécurité : `connect-src` autorise désormais `firefox-settings-attachments.cdn.mozilla.net` et n'autorise plus Hugging Face.
- Note pour les tests automatisés : le CDN de Mozilla refuse les navigateurs « sans interface » (agent `HeadlessChrome`). Les tests servent donc une copie locale des fichiers publics (empreintes vérifiées) ; les vrais navigateurs, iPhone compris, sont servis normalement.

`CACHE_VERSION` passe à `lectio-shell-v16`.

## Android et Chrome : « Le traducteur n'a pas pu être téléchargé » — le 29/11/2026

**Cause** : le CDN de Mozilla (`firefox-settings-attachments.cdn.mozilla.net`) répond **406** à tous les navigateurs Chrome — Chrome Android, Samsung Internet, Opera, mais aussi Chrome et Edge sur ordinateur — et n'accepte que Safari (donc tous les navigateurs d'iPhone) et Firefox. Vérifié requête par requête. C'est pour cela que l'iPhone marchait et pas Android.

**Correction** : les modèles viennent maintenant du stockage public du projet Bergamot (`storage.googleapis.com/bergamot-models-sandbox/0.3.3`, celui de la démo officielle), qui ne filtre aucun navigateur. Comme ce stockage n'envoie pas d'en-têtes CORS, Lectio le sert **depuis son propre domaine** : `vercel.json` réécrit `/models/*` vers ce stockage. Conséquences :
- `src/translation-models.json` : chemins `/models/<paire>/<fichier>` et empreintes SHA-256 de ce registre (vérifiées sur les fichiers décompressés : identiques), toujours contrôlées au téléchargement.
- CSP : `connect-src` n'a plus besoin du CDN de Mozilla (`'self'` suffit).
- Service worker : `/models/` n'est **pas** mis dans le cache du site (le traducteur a son propre cache, `lectio-models-v2` ; l'ancien `lectio-models-v1` est effacé).
- Modèles plus légers : ≈ 17 Mo + lexique, **≈ 25 Mo par langue** au lieu de 35, et moins de mémoire (bon pour l'iPhone). Néerlandais et russe sont des modèles « dev » (qualité un peu inférieure).

`CACHE_VERSION` passe à `lectio-shell-v17`.

**Suite (Android plus lent que l'iPhone)** : hors iPhone et mode économe, le traducteur reste chargé **cinq minutes** après la dernière traduction (une minute sur iPhone) et il est **préparé dès l'ouverture** du document quand l'appareil a plus de 4 Go de mémoire. Les fichiers `/models/*` sont envoyés avec un cache d'un an (contenu immuable, vérifié par empreinte), pour que le réseau de Vercel les garde au plus près de l'utilisateur. `CACHE_VERSION` : `lectio-shell-v18`.

## Ne pas traduire ce qui n'est pas de la langue — le 29/11/2026

Mesuré avec le moteur de Lectio : sans précaution, « E = mc² » devenait « E x mc2 », « parse_input(data, strict=True) » « parse-input (data, strict - Vraie) », « p < 0.05 » « p x 0,05 », « [12, 14] » perdait son crochet, « npm install » devenait « npm installation ».

Nouveau module **`src/protect.js`** :
- **Passages protégés dans une phrase** : formules en ligne (autour d'un opérateur `= < > ≤ ≥ ≠ ≈ ∈ → …`, étendues sur les variables, nombres, exposants, lettres grecques, f(x)…), adresses web, courriels, DOI/arXiv, références `[12]`, `[3–5]`, identifiants `snake_case` / `camelCase`, appels `fonction(…)`, `objet.méthode(…)`, noms de fichiers, chemins, `code`, lettres grecques ; plus, d'après le PDF, tout texte en **police mathématique** (CMMI, CMSY, Cambria Math, Symbol, STIX…) ou en **chasse fixe** au milieu d'un paragraphe ordinaire. Ils sont remplacés avant traduction par des nombres de six chiffres (le moteur recopie les nombres à la bonne place ; avec quatre chiffres, « in 7338 » passait pour une année), puis remis à l'identique. Si un repère se perd, on retombe sur la traduction ordinaire.
- **Paragraphes laissés tels quels** (`keepReason`) : formule isolée, bloc de code (accolades, mots-clés, opérateurs ; plus tolérant en chasse fixe — une prose en police machine reste traduite), chiffres/tableaux de nombres, numéros et symboles, et **texte lu dans une image** sauf s'il s'agit de vraies phrases bien lues (≥ 4 mots, confiance ≥ 70) — les étiquettes de figures ne sont plus recouvertes.
- « Tout traduire » et l'export PDF ne posent **rien** sur ces paragraphes (ni cache ni texte : l'original reste visible). La bulle explique « Formule… / Code… : gardé tel quel » au lieu d'une fausse traduction ; un passage choisi est traduit avec ses formules protégées.
- Lecture des PDF : un **exposant/indice** (« mc² ») reste sur sa ligne au lieu d'ouvrir un nouveau paragraphe, ses chiffres sont écrits ², ₁… et la ligne garde sa vraie ligne de base ; deux fragments séparés de plus de 2,4 corps (cellules de tableau) forment des blocs distincts (3,5 avant).
- Vérifié : aucun faux positif sur de la prose ordinaire (« bien-être », « 3-2 », « 24/7 », « and/or », « élève(s) », ponctuation française et espagnole…).

`CACHE_VERSION` : `lectio-shell-v19`.

**Suite — formules recopiées, export sur téléphone, revoir l'original** :
- **Formules recopiées au pixel près** : dans « Tout traduire » et l'export, un passage protégé (formule, code, adresse…) n'est plus retapé dans la police de la traduction. `translateParagraph` rend des marques `\uE000n\uE001` ; `formulaChips()` (full-doc-overlay.js) découpe l'image exacte du passage sur la page d'origine (boîtes des mots gardées dans `paragraph.boxes`, début et fin mesurés au caractère) et la pose dans la ligne traduite, sur la même ligne de base, à l'échelle du texte, avec un peu d'air. Exposants, symboles, police de code restent intacts. Repli en texte si le passage tient sur deux lignes, dépasse 60 % de la ligne, ou n'a pas de position (scans). Le texte invisible de l'export garde le texte d'origine (`op.plain`).
- **Export repensé** (`export-pdf.js`) : fenêtre « Télécharger la traduction » (feuille en bas de l'écran sur téléphone) — *Traduction seule* ou *Bilingue* (chaque page d'origine suivie de sa traduction), tout le document ou un intervalle de pages. Sur téléphone/tablette, fenêtre « Ton PDF est prêt » : *Partager ou enregistrer…* (feuille de partage du système : Fichiers, Drive, WhatsApp, e-mail — via `navigator.share`), *Télécharger sur l'appareil*, *Ouvrir pour le lire* ; ces actions partent d'un geste de l'utilisateur (indispensable sur iPhone). Sur ordinateur : téléchargement direct + « Partager » dans le message.
- Le bouton d'export est désormais **visible sur téléphone** (il était masqué sous 480 px), et après la première page traduite un message propose « Télécharger ».
- **Revoir l'original** : appui long sur un paragraphe traduit → sa traduction s'efface tant qu'on appuie (le relâchement n'ouvre pas la glose) ; touche Alt maintenue → toute la page.

`CACHE_VERSION` : `lectio-shell-v20`.

**Retour sur un vrai cours (diapositives d'électromagnétisme, 22 pages, export bilingue)** — corrigé :
- *Étiquettes empilées fusionnées* (« reduced pattern function / impedance / directivity » traduit d'un bloc en charabia) : l'interligne de référence n'est plus calculé que sur les lignes de texte courant (fragments larges, au moins 3 mesures) ; une ligne qui commence à droite de la fin de la précédente (ou à gauche de son début) ouvre un nouveau bloc (« EUT as a receiving antenna » et « antenna impedance » étaient mêlés).
- *Formules en image traduites* (« stored energy / dissipated power » d'une fraction) : un texte lu dans une image n'est remplacé que sans aucun signe mathématique ni lettres isolées.
- *Traduction qui recouvrait une formule voisine* (« skin depth δ = √… ») : une ligne ne s'étend plus à droite au-delà du premier obstacle — autre bloc de texte ou pixels dessinés (`paperRight`).
- *Texte traduit deux fois dans les encadrés dessinés en image* : le texte lu dans une image qui double du texte natif est écarté.
- *« ★ » devenu « - »* : puces et symboles de tête mis de côté puis remis tels quels.
- *Parenthèse orpheline* (« Einc(Ω » + « ) » dans deux polices) : les passages protégés sont complétés jusqu'à la parenthèse fermante.
- *Paragraphe « ★stored energy Us = V.u » laissé en anglais* : la part des polices mathématiques ne suffit plus à tout garder s'il reste des mots hors formules.
- *Étiquettes courtes* : « remember » → « Rappelez- », « consider » → « d'envisager » ; un fragment court en minuscule est traduit avec une majuscule puis la casse est rendue (« rappelez-vous », « envisager »). Apostrophe typographique normalisée (« let’s define » donnait « Détermyons »).
- *Titres de diapositive* : centrés par rapport à la page, peuvent occuper sa largeur, et un titre d'une ligne réduit légèrement son corps avant de passer sur deux lignes.

`CACHE_VERSION` : `lectio-shell-v21`.

## Glossaire personnel et second retour sur le cours — le 29/11/2026

**Glossaire** (`src/glossary.js`, `src/glossary-ui.js`) : « ce terme se traduit toujours ainsi », par paire de langues, stocké sur l'appareil (réglage `glossary`), importable / exportable en CSV (colonnes : source, cible, terme, traduction).
- Application dans `protect.js` (`translateCore`), donc partout : bulle, « Tout traduire », export PDF. Deux méthodes : (1) la phrase est traduite normalement puis le mot choisi par le moteur pour le terme est remplacé par celui du glossaire — articles et accords restent naturels (« L'épaisseur de peau diminue… ») ; (2) si ce mot est introuvable ou ambigu, le terme est mis de côté comme une formule (repère numérique) puis remplacé. Élision française corrigée autour du terme (le/la → l', du → de l', de → d'…). Terme le plus long d'abord, casse indifférente, majuscule d'origine reportée.
- Interface : bouton « Glossaire » dans la bulle (pré-remplit le terme et la traduction affichée), fenêtre « Fixer une traduction », section « Glossaire » des Réglages (liste de la paire en cours, modifier, retirer avec annulation, import / export CSV). Un terme du glossaire touché s'affiche aussitôt, avec la mention « ton glossaire ».
- Un changement de glossaire refait les pages déjà traduites (`onGlossaryChange`) ; le moteur garde ses traductions en mémoire, c'est donc immédiat.

**Mot dans sa phrase** (`word-in-context.js`) : avant le repérage par marqueur, on cherche la traduction habituelle du mot (même racine) dans la phrase traduite — « ornament » donnait « capacité » quand le moteur reformulait la phrase à repère. Le sens en contexte reste trouvé par repère quand la traduction habituelle est absente (« bank » → « rive »).

**Second export du cours** — corrigé :
- Parenthèse fermante écrite à part (« Einc(Ω » … « ) ») : un signe isolé collé à la fin d'une ligne la rejoint.
- Puce d'une police de symboles (étoile Wingdings = caractère privé `\uF0AB`, que le moteur changeait en « « » ou « - ») : protégée et recopiée en image.
- Police d'un paragraphe mêlant texte et formules : décidée sur le texte seul (il passait en serif italique à cause de Cambria Math).
- Texte d'image : remplacé seulement si ce sont de vraies phrases (≥ 5 mots, ≥ 85 % de mots, aucun signe mathématique ni lettre isolée) — la fraction « stored energy / dissipated power » reste intacte.
- Liste de définitions (« lᵢ … », « μ … ») : chaque ligne commençant par une variable est un bloc.
- Texte écrit deux fois au même endroit (« EEmmeeaann ») dédoublonné ; texte tourné (mention verticale) laissé tel quel.
- Cache : couleur dominante du papier au lieu de la moyenne (plus de rectangle bleuté près d'un trait) ; une ligne ne dépasse plus le bord de la page ; le centrage « sur la page » est réservé aux gros corps (titres).

`CACHE_VERSION` : `lectio-shell-v22`.

**Glossaire, accords** : la traduction fixée peut être écrite avec son article (« la chambre », « le savoir-faire », « l'épaisseur de peau ») — `termForm()` en tire le genre et retire l'article ; `fixGender()` accorde alors les articles placés juste devant le terme (le/la, du/de la, au/à la, un/une, ce/cette). Sans article indiqué, seules les élisions sont corrigées, dans les deux sens (« le épaisseur » → « l'épaisseur », « l'parure » → « la parure », genre déduit de la terminaison). `CACHE_VERSION` : `lectio-shell-v23`.

## Apprendre avec Lectio : révision et termes clés — le 20/12/2026

**Révision** (`src/review.js`) : les passages du carnet (tous documents) deviennent des cartes à retourner, revues à intervalles croissants (méthode de Leitner : boîtes 0 à 5 → 0, 1, 3, 7, 16, 35 jours). « Je savais » monte la carte d'une boîte ; « À revoir » la ramène à la première et la représente dans la séance. Les champs `box`, `due`, `reviewedAt` sont enregistrés sur le passage lui-même (`highlights`, pas de changement de schéma). Séances de 20 cartes, les plus en retard d'abord ; écoute du passage ; clavier : Espace pour retourner, 1 / 2 (ou ← →) pour répondre. Entrées : bouton « Réviser (n) » du carnet, et « Réviser · n cartes » sur l'étagère de l'accueil dès qu'un carnet n'est pas vide.

**Termes clés du document** (`src/key-terms.js`) : lit le texte du document (80 premières pages au plus ; pages scannées déjà lues), compte les mots pleins et les groupes de deux mots qui se suivent sans ponctuation, garde les groupes « soudés » (fréquence du groupe / √(fréquences des deux mots) ≥ 0,6 : « skin depth », pas « studies serve ») et les mots qui ne sont pas déjà portés par un groupe, puis affiche les 24 premiers avec la traduction du moteur. « Corriger » ouvre la fenêtre du glossaire pré-remplie ; la ligne passe alors en « glossaire » (retirable). Entrées : Réglages › Glossaire › « Termes clés du document », et lien « Vérifier d'abord les termes clés » dans la fenêtre d'export. Sur un texte technique d'essai, la liste fait ressortir d'un coup « mode stirrer → agtirateur en mode », « skin depth → profondeur cutanée », « enclosure → pièce jointe ».

`CACHE_VERSION` : `lectio-shell-v24`.

**Audit visuel (accueil, lecteur, tiroirs ; clair et sombre ; ordinateur et téléphone)** — corrigé : le bouton « Glossaire » poussait le bouton de taille « Aa » hors de la bulle (« Copier » et « Écouter » sont désormais des icônes seules, avec leur libellé pour les lecteurs d'écran) ; sur l'accueil, le point final du spécimen passait seul à la ligne.

**Passages gardés visibles dans la page** (`src/kept-marks.js`) : chaque passage du carnet est souligné à sa place (un trait fin sous la ligne de base). Repérage par le texte, espaces et traits d'union ignorés (une césure n'empêche rien) ; un mot gardé est souligné partout sur sa page. Mis à jour à chaque dessin de page (évènement `lectio:textlayer`) et à chaque changement du carnet (`lectio:highlights-changed`) ; masqué pendant « Tout traduire » (`body.fulldoc-on`).

`CACHE_VERSION` : `lectio-shell-v25`.

## Mémoire de l'appareil et douze corrections — le 24/12/2026

**Mémoire** (`src/memory.js`, base IndexedDB `lectio-memory`, séparée de la bibliothèque) : chaque phrase passée par le moteur et chaque page scannée lue (corrections manuelles comprises) sont gardées sur l'appareil. Un document déjà traduit se rouvre traduit en ≈ 0,3 s (contre ≈ 3 s) **sans charger le modèle**, donc sans ses ≈ 400 Mo de mémoire. Le traducteur se charge à la demande : `translateText` appelle `options.onEngineNeeded` seulement si une phrase est inconnue. Écritures groupées ; 60 000 phrases au plus (les plus anciennes partent) ; effacées avec le document ou avec « Vider la bibliothèque ». Changer `MODEL_TAG` si les modèles changent.

**Corrigé** : rechargement normal ou second onglet pris pour un plantage (étapes marquées par onglet, effacées au `pagehide`) ; premier téléchargement du traducteur abandonné après 90 s sur connexion lente (délai repoussé tant que ça avance, téléchargement partagé entre deux essais) ; message d'erreur de « Tout traduire » écrasé ; glossaire ou mot corrigé pendant une traduction en cours ignoré (`invalidateTranslation`, numéro de révision) ; défilement continu bloqué par la lecture de la première page scannée ; document supprimé qui réapparaissait ; connexion IndexedDB perdue jamais rouverte ; geste avalé après un appui long ; deux ouvertures rapprochées : la dernière gagne ; phrase affichée en mode « Mot » conforme au glossaire et aux formules ; PDF exporté en russe cherchable (police Unicode F2) ; nouvel essai possible sur le même mot après une erreur.

`CACHE_VERSION` : `lectio-shell-v26`.

## Liseuse — le 24/12/2026

**`src/liseuse.js`** : `<dialog>` plein écran où le document est recomposé en texte à la taille voulue (six tailles), en traduction, en original ou les deux ; bouton « Liseuse » sur téléphone, icône de livre sur ordinateur, touche L. Les pages se préparent une à une, en avance sur la lecture ; ce qui grandit au-dessus de l'écran est compensé (`place`, `overflow-anchor: none` : Safari compris). En sortant, on revient à la page lue.
- Mise en page (`layoutOf`) : titres, intertitres et notes d'après le corps ; formules isolées, code et figures découpés sur la page (`growToBlank`, `blankBands` : bandes sans texte, colonne par colonne, donc dessins vectoriels compris) ; formules en ligne = mêmes images que « Tout traduire » (`formulaChips`), en `em` ; tableaux (deux rangées de trois cases ou plus) gardés en image, **traduits sur le dessin** ; diapositives : l'image traduite puis le texte.
- Toucher un paragraphe montre l'autre langue. Écoute : voix de l'appareil, paragraphe suivi des yeux.
- `src/page-model.js` : dessin + paragraphes d'une page hors écran, partagé avec l'export PDF.

**Lecture des PDF** : `splitTableRows` (en-tête serré séparé en cases d'après une rangée voisine), intertitre gras séparé du texte (`headed`), découpe des formules au blanc le plus proche (`nearestGap`). **Mot isolé** (`translateLoneWord`) : quatre formulations, on garde une réponse confirmée au moins deux fois.

`CACHE_VERSION` : `lectio-shell-v27`.

## Vitesse et accessibilité — le 24/12/2026

Mesures (téléphone émulé, processeur ralenti 4 fois, PDF de 200 pages) :

| | Avant | Après |
|---|---|---|
| Tourner la page | 190 ms | ≈ 45 ms |
| Défilement continu | 3 images/s | 30 images/s |
| Première recherche / suivantes | 3,3 s / 0,85 s | 0,9 s / 0,25 s |
| « Tout traduire », par page | ≈ 4 s | ≈ 2 s |
| Réouverture du site (réseau à 400 ms) | 3,9 s | ≈ 0,35 s |

- **Le service worker effaçait les modèles de traduction à chaque mise à jour du site** (il supprimait tous les caches sauf le sien) : il ne touche plus qu'aux `lectio-shell-*`.
- Fichiers du site servis depuis l'appareil d'abord. **Chaque publication doit changer `CACHE_VERSION`** : la mise en ligne y ajoute le numéro du commit (`mise-en-ligne.yml`, étape « Numéroter la version »). Moteur (2 Mo) gardé au premier usage dans `lectio-engine-v1`.
- Traduction par lots de 8 phrases (`pump`), paragraphes lancés en avance (`translateParagraphs`) ; page suivante dessinée d'avance (`schedulePreload`, sauf iPhone et mode économe) ; worker pdf.js démarré sur l'accueil ; Tesseract chargé au premier scan ; pages en attente non animées et `content-visibility`.
- Accessibilité : bulle à côté du mot quand l'écran est couché ; annonces regroupées (`announce`) ; modes nommés ; focus rendu à la fermeture ; fond inerte derrière le tiroir ; Tab du mot vers sa bulle ; F2 pour corriger un mot mal lu ; cibles d'au moins 40 px au doigt ; « réduire les animations » respecté par le défilement.

`CACHE_VERSION` : `lectio-shell-v29`.

## Refonte de l'interface et sécurité — le 24/12/2026

**Interface** : voir `docs/design.md`. Accueil en deux états (`data-returning` sur `<html>`, posé avant l'affichage par `theme-boot.js`) ; icônes et infobulles à la place des textes ; marge vivante ; réglages redessinés.

**Liseuse** : toucher un mot de l'original ouvre la bulle (`touchWord`). La bulle et les messages sont déplacés dans la fenêtre modale tant qu'elle est ouverte. Échap ferme d'abord la bulle.

**Sécurité**
- Plus aucun code venu d'un autre site : moteur de Tesseract dans `vendor/tesseract/` (identique au paquet npm 7.0.0), polices dans `vendor/fonts/`. CSP réduite à `script-src 'self' 'wasm-unsafe-eval'`, `worker-src 'self'`, `style-src 'self'`, `font-src 'self'`. Seul tiers restant : les données de langue de Tesseract (jsDelivr, non exécutables).
- `escapeHtml` échappe aussi les guillemets (un nom de fichier pouvait ajouter un attribut) ; `csvCell` neutralise les formules de tableur dans les exports ; `/api/report` refuse les autres sites et les corps de plus de 8 Ko.
- Vérifié sous la CSP réelle dans Chromium et WebKit : aucune violation.

`CACHE_VERSION` : `lectio-shell-v30`.

## Mots de passe, sauvegarde, marque-page exact — le 24/12/2026

- **PDF protégés** (`loadPdf`, `askPassword`) : mot de passe demandé, transmis à pdf.js sur l'appareil, jamais gardé (redemandé à chaque ouverture). Document marqué `locked` : pas de couverture sur l'étagère, ni phrases ni texte reconnu dans `lectio-memory`.
- **Sauvegarde** (`src/backup.js`, `src/zip.js`) : un fichier `.lectio`, ZIP sans compression lisible par n'importe quel outil (`lectio.json` + `documents/N.pdf`) : documents, progression, carnet, glossaire. À la restauration, le contenu est traité comme inconnu (champs filtrés un par un, couvertures `data:image` seulement, signature `%PDF-` exigée) et rien d'existant n'est écrasé.
- **Liseuse** : place exacte (`meta.reading` : page, bloc, hauteur dans le bloc), relevée quand le défilement se pose ; sommaire du PDF ; `place()` garde le bloc du haut de l'écran immobile quoi qui change au-dessus.

`CACHE_VERSION` : `lectio-shell-v31`.

## Export EPUB — le 24/12/2026

- `src/epub.js` (`EpubWriter`) : EPUB 3 écrit page par page, avec table des matières (titres du document), repères des pages d'origine, couverture, version bilingue. Validé par EpubCheck 5.
- `src/layout.js` : analyse de page (`layoutOf`, `translateOnPage`, `cropBlob`, `markedOriginal`) sortie de la liseuse et partagée avec l'export.
- `exportDocument` (`src/export-pdf.js`) : même progression et même annulation pour les deux formats ; seul l'écrivain change.

`CACHE_VERSION` : `lectio-shell-v32`.

## Qualité de traduction, mesurée — le 24/12/2026

Le moteur ne change pas ; c'est la façon de lui présenter le texte qui a été mesurée (`src/protect.js`) :
- **Références** : après une préposition ou un verbe (« As shown in [12] »), la référence est présentée comme un auteur (« Martin 190273 »), retiré ensuite ; ailleurs, entre parenthèses. « Comme le montre la [12] » → « Comme le montre [12] ». Pas de nom prêté vers l'espagnol (il ajoute « a ») ni le russe (il le translittère). Un nom resté seul fait refuser la traduction.
- **Repère des formules** : 190273, le plus neutre de neuf nombres essayés (730117 attirait un article : « Pour le n > 10 »).
- **Abréviations** anglaises devant un numéro écrites en entier (« Fig. 2 » donnait « la figure. 2 »).
- **Tableaux** : les cases d'une même rangée (`linkTableRows`, au moins trois) sont traduites ensemble, « Table: Trial, mass, speed. », puis redécoupées ; en cas de doute (nombre de cases différent), chacune est traduite seule comme avant. « Procès » → « Essai » ; en espagnol, « Misa, Vela » → « Masa, Velocidad ».

`CACHE_VERSION` : `lectio-shell-v33`.

## Recherche dans la liseuse — le 24/12/2026

- Une loupe (« / » ou Ctrl+F) ouvre recherche et sommaire dans le même panneau. `findInDocument` (`src/search-panel.js`) est partagé avec la recherche principale ; la liseuse y ajoute les traductions des pages déjà préparées (`extra`).
- `showHit` : retrouve le paragraphe par les lettres autour du mot, montre l'original s'il était caché, surligne avec `CSS.highlights` (`lis-found`). Mot trouvé dans un tableau ou une diapositive : la page est affichée, sans surlignage.
- Entrée tapée avant la fin de l'attente cherche d'abord le mot en cours (elle ouvrait un résultat de la recherche précédente), ici et dans le panneau principal.
- Largeurs en `100%` et non `100vw` : sur ordinateur, la place réservée à la barre de défilement coupait 15 px à droite.

`CACHE_VERSION` : `lectio-shell-v34`.

## Mot touché : alignement du moteur — le 24/12/2026

- `mapWords` (`src/translate.js`) : chaque mot de la phrase est entouré d'une balise que le moteur replace dans sa traduction (`html: true`, `alignment: soft` dans `translator-worker.js`). Une traduction de plus par phrase (15 à 80 ms) donne la carte de tous ses mots.
- Mesuré sur 40 mots ambigus : tous bien repérés, contre 37 avec l'ancien repère « XXXX », qui prenait parfois le mot voisin (« present » → « esprit actuel », « book » → « Veuillez réserver »). Il reste en secours, sauf si le passage trouvé prend toute la traduction d'autres mots.
- Coût de l'alignement : 1 à 2 % de vitesse, mémoire inchangée (WebKit : 1 061 Mo au pic, dans la variation habituelle).
- Liseuse : quand les deux langues sont affichées, la traduction du mot touché s'allume avec lui (`markAnswer`).

`CACHE_VERSION` : `lectio-shell-v35`.

## Bulle bloquée sur « Traduction » — le 24/12/2026

Un mot demande plusieurs calculs à la suite sur le canal « gloss ». Les derniers calculs d'un ancien mot pouvaient remplacer, dans la file, la demande d'un mot plus récent : celle-ci était annulée sans message et la bulle attendait sans fin. `run` reçoit maintenant `order` (numéro de la demande) : une demande plus ancienne que la dernière vue est refusée. Ne jamais appeler le canal « gloss » sans `order`. Test : dix enchaînements rapides de trois mots, traducteur prêt ou non.

`CACHE_VERSION` : `lectio-shell-v36`.

## Audit visuel, nuit sur téléphone — le 24/12/2026

- `nightTint` (`src/pdf-viewer.js`) : sur appareil modeste, la page est peinte comme le filtre CSS du PC (papier 31, encre 224), et chaque couleur garde sa teinte. L'ancienne « différence » verdissait le papier et rendait les gris clairs plus sombres que lui, donc illisibles. Coût pour une page de 1,9 Mpx : 12 ms (Chromium), 30 ms (WebKit).
- Marge vivante : notes dans l'ordre de lecture, y compris sur une même ligne.
- Liseuse : le texte s'efface avant le sélecteur du bas. Réglages : « Tout effacer » sur sa propre ligne.

`CACHE_VERSION` : `lectio-shell-v37`.

## « Tout traduire » : texte plus grand, rien de coupé — le 24/12/2026

- Newsreader a un axe de taille optique : sous 16 px, Chrome (Android, ordinateur) l'élargit jusqu'à 26 %. La traduction rétrécissait donc sur téléphone (corps moyen 85 à 88 % de l'original, contre 96 à 99 % maintenant) et changeait avec le zoom. Les pages gardent le dessin du corps 24 (`OPTICAL_SIZE`, `measureAs`, `drawnFont` et `unit` pour l'export). Safari n'est pas concerné : détecté par `detectOptical`.
- Ligne justifiée : la boîte suit maintenant la largeur du texte étiré (des mots de fin de ligne étaient coupés).
- Test : aucune ligne ne dépasse sa boîte, cinq documents, téléphone et ordinateur, Chromium et WebKit.
- Piège : le WebKit Linux de Playwright (26.6) dessine parfois mal une page de PDF (blocs décalés ou absents), au hasard, avec des ordres de dessin strictement identiques et pdf.js seul. Ce n'est pas un défaut de Lectio ; ne pas juger l'image de fond sur ses captures.

`CACHE_VERSION` : `lectio-shell-v38`.

## Glossaire par alignement, lignes exactes — le 24/12/2026

- Glossaire : `alignTerms` (`src/protect.js`) remplace le passage que le moteur relie au terme (`mapWords`), même s'il diffère de sa traduction isolée. Sur 24 phrases d'essai, 6 sont corrigées et aucune n'est moins bonne (« La rivière berge » → « La berge de la rivière »). Si un terme est mal situé, ou si un mot de la phrase n'est relié à rien : anciennes méthodes. Coût : une traduction de plus par paragraphe contenant un terme. Accords ajoutés : « de le » → « du », « à le » → « au », « sa aptitude » → « son aptitude ».
- « Tout traduire » : tous les textes passent au-dessus de tous les caches (`z-index` sur `.overlay-line > span`), le bas des g, p, q n'est plus rogné quand les lignes sont serrées. Ligne de base exacte : place entière en `top`, reste en `transform` (le navigateur arrondissait, d'où des interlignes inégaux).
- Tests : `desc.js` (aucune encre perdue), `pitch.js` (écart de ligne de base), `glo3.js`.

`CACHE_VERSION` : `lectio-shell-v39`.

## Termes clés en contexte — le 24/12/2026

- `translateTerm` (`src/key-terms.js`) traduit chaque terme dans 4 phrases au plus du document, retrouve sa traduction par alignement (`termSpan`, `src/protect.js`) et garde la plus fréquente (« judgment » → « jugement » au lieu de « arrêt »). Sans phrase utilisable : traduction isolée, comme avant.
- Les autres traductions rencontrées (2 au plus) sont des boutons : un toucher les fixe au glossaire. « Corriger » devient un crayon.
- Mot touché : un passage de plusieurs mots est refusé si un mot de la phrase n'est relié à rien (`hasOrphan`), même règle que le glossaire.
- Limite : des groupes sans intérêt restent listés dans un texte littéraire. Test : `terms.js`.

`CACHE_VERSION` : `lectio-shell-v40`.

## Recherche : le bon mot, même dans un tableau — le 24/12/2026

- `locate` (`src/search-panel.js`) retrouve un résultat par les 40 lettres qui l'entourent, sans tenir compte des espaces ni des césures. Vue normale et liseuse s'en servent. Avant, tout résultat menait au premier mot de la page.
- Mot coupé en fin de ligne (« quan-/tity ») : recollé dans le texte cherché. Contrepartie : un mot composé coupé à son trait d'union se cherche sans ce trait.
- Liseuse : `wordsIn` garde la place des mots de chaque découpe (`boxes` du texte natif, `places` du texte reconnu) ; le mot trouvé est marqué sur l'image d'origine (`.lis-spot`). Toucher un tableau montre son autre langue (`block.flipped`).
- « Tout traduire » : l'original du paragraphe reparaît le temps de montrer le mot.
- Tests : `hits.js`, `hits2.js`.

`CACHE_VERSION` : `lectio-shell-v41`.

## D'un résultat au suivant — le 24/12/2026

- `src/hit-nav.js` : barre « ‹ 3 / 12 › ✕ », une dans la page (`pageHits`), une dans la liseuse (`hitNav`). F3 ou Ctrl+G : suivant ; avec Maj : précédent ; Échap ferme. La liste est partagée avec la recherche, qui peut encore l'allonger.
- Le mot reste marqué jusqu'au suivant (`clearFound`) ; pendant « Tout traduire », 2,6 s seulement, puis la traduction revient. Un zoom redessine la page et ôte la marque.
- Seul le dernier résultat demandé s'affiche (`reveal`, `hitRun`) ; la liseuse referme ce que le précédent avait déplié (`refold`).
- Test : `nav.js`.

`CACHE_VERSION` : `lectio-shell-v42`.

## Chercher dans sa langue, tests dans le dépôt — le 24/12/2026

- `src/cross-search.js` : quand un mot n'est pas dans le document, Lectio traduit le vocabulaire du document (4 000 mots les plus fréquents au plus, gardés en mémoire) et cherche les mots dont la traduction est celle qu'on a tapée : « cuivre » → « copper ». Plusieurs mots : ils doivent se suivre à moins de 60 lettres. Le glossaire compte aussi.
- Vue normale et liseuse. Premiers résultats en moins d'une seconde sur 109 pages (ordinateur de test) ; la liste se complète ensuite.
- Traducteur jamais téléchargé pour cette paire : un bouton le propose, rien ne part tout seul.
- Limites : un mot qui existe tel quel dans le document n'est pas cherché par le sens ; un synonyme que le traducteur n'emploie pas (« enceinte » quand il dit « enclos ») n'est pas trouvé.
- **Tests** : `tests/lancer.sh` (tous, ou les noms donnés). `essentiel` couvre ouverture, bulle, « Tout traduire », export, carnet et hors connexion. Les anciens scripts cités plus haut (`desc.js`, `fit.js`, `race.js`…) étaient hors du dépôt et sont perdus ; `glo3`, `terms`, `hits`, `hits2` et `nav` s'appellent maintenant `glossaire`, `termes-cles`, `recherche`, `recherche-traduite-et-scan` et `resultat-suivant`. `tests/` n'est pas mis en ligne (`.vercelignore`).

`CACHE_VERSION` : `lectio-shell-v43`.

## EPUB réparé, termes clés sans répétitions — le 24/12/2026

- **Bug** : l'export EPUB échouait en ligne dès que le document avait une couverture, avec un message parlant à tort du traducteur. `connect-src` interdit `fetch("data:…")` ; la couverture est maintenant décodée à la main (`src/epub.js`). Ne jamais utiliser `fetch` sur une adresse `data:` ou `blob:`.
- Termes clés : une ligne identique d'une page à l'autre (en-tête, pied de page, passage recopié) ne compte qu'une fois (`withoutRepeats`). Les groupes de hasard des textes littéraires disparaissent.
- Le mot trouvé reste marqué après un zoom (`marked`, remis à l'évènement `lectio:textlayer`).
- Tests ajoutés : `formats` (PDF protégé, EPUB, sauvegarde, nuit), `texte-traduit` (mots touchés très vite, débordements, corps), `marque-et-termes`. Le serveur de test applique les en-têtes de `vercel.json` : c'est ce qui a révélé le bug.

`CACHE_VERSION` : `lectio-shell-v44`.

## Des pannes bien expliquées — le 24/12/2026

- `friendlyTranslationError(err, secours)` n'accuse le traducteur que si son téléchargement a échoué. Un message destiné à l'utilisateur se crée avec `readableError` (`src/utils.js`) ; tout autre message technique est remplacé par la phrase de secours, jamais montré.
- Appareil plein (`QuotaExceededError`) : le modèle est utilisé sans être gardé (`keepModelFile`), la traduction marche quand même.
- Lecture à voix haute : « Aucune voix » seulement si la voix manque vraiment.
- Test `pannes` : traducteur injoignable, autre panne, appareil plein, reprise après plantage, voix simulée, noms des boutons.

`CACHE_VERSION` : `lectio-shell-v45`.

## Recherche : les synonymes — le 24/12/2026

- Rien trouvé en traduisant le vocabulaire du document : la requête est traduite dans l'autre sens (`findByQuery`, `src/cross-search.js`). « enceinte » → « enclosure », que le traducteur rend, lui, par « enclos ».
- Le groupe entier est essayé d'abord (« brasseur de modes » → « mode stirrer »), puis chaque mot seul et avec un article (sans article, « enceinte » donne « pregnant »).
- L'autre sens est un second modèle : jamais téléchargé sans un geste (bouton avec le poids, `engineSize`). Une fois sur l'appareil (`rememberPair`), la recherche enchaîne toute seule.

`CACHE_VERSION` : `lectio-shell-v46`.

## Un seul traducteur en mémoire sur téléphone — le 24/12/2026

- Le moteur gardait tous les modèles chargés : mesuré dans Chromium (Pixel 7 simulé), 430 Mo avec un sens, 541 avec deux, 701 avec trois. Sur les appareils `constrained`, `loadEngine` décharge le moteur avant de charger une autre paire.
- Vitesse mesurée sur 109 pages, processeur ralenti 4 fois : ouverture 1,3 s, page suivante 140 à 195 ms, saut à la page 80 en 0,3 s. Les longs calculs vus au profileur sont dans des workers, pas sur l'écran.

`CACHE_VERSION` : `lectio-shell-v47`.

## Mises en page variées — le 24/12/2026

Essai sur des pages fabriquées (`varie.pdf`, test `mise-en-page`). Corrigé :

- Sommaire : les points de conduite sont du dessin (`splitLeaders`, `src/text-layer.js`). Le titre se traduit seul et peut avancer dessus (`leaderRight`) ; le numéro de page reste en place, et disparaît de la liseuse (`folio`).
- Listes : la puce ou le numéro détaché du texte reste celui de la page (`marker`, `hung`), le texte s'aligne après. Listes serrées et bibliographies : un bloc par élément (`listKind`).
- Bibliographie laissée telle quelle (`isReference`, raison « référence ») ; la liseuse la montre en texte.
- Appel de note : mis entre parenthèses avant le point pour le moteur, puis remis en exposant. « 300 °C », « 45° » protégés. Dates avec un mois en lettres traduites.
- Nom propre seul : une parenthèse inventée par le moteur est retirée. Espace insécable française avant « : ; ! ? ».
- Un jambage de la ligne du dessus n'est plus pris pour un obstacle (`paperRight`).

Reste : une étiquette de schéma traduite peut couper un trait.

`CACHE_VERSION` : `lectio-shell-v48`.

## Une page, un corps — le 24/12/2026

- `columnEdge` : la traduction va jusqu'au bord de la colonne (le plus loin où finissent les paragraphes voisins), plus seulement jusqu'à la fin de chaque ligne d'origine.
- `squeeze` : sur au moins quatre lignes, une à trois lignes de plus dans la même hauteur avant de réduire fortement le corps.
- `evenSizes` : une fois la page traduite, les paragraphes de même corps d'origine prennent une taille commune (jamais moins de 86 % pour cela). Même calcul à l'export PDF.
- Mesuré sur `long.pdf` (part du corps d'origine, page 2) : de 83 à 97 % avant, 89 % partout après. Le plus petit de la page 1 passe de 72 à 78 %.
- Gras en début de paragraphe repris (« Avertissement. », « Figure 2. ») : `boldLead`, marque U+2063 devant chaque mot gras, retirée du texte copié.

`CACHE_VERSION` : `lectio-shell-v49`.

## Gras et italique au milieu d'une phrase — le 24/12/2026

- `emphasisOf` (`text-layer.js`) relève les passages dont le style s'écarte de celui du paragraphe ; `src/emphasis.js` retrouve leurs mots dans la traduction (`mapWords`, `termSpan`) et les marque (U+2063 gras, U+2064 italique) au moment de composer.
- La page s'affiche d'abord traduite, les styles suivent. Le résultat est gardé dans la mémoire des traductions ; le moteur n'est jamais réveillé pour un simple style.
- En cas de doute sur les mots à marquer, le passage reste dans le style du paragraphe.
- Export PDF : mêmes styles ; les puces et numéros sont dans le texte copiable.
- Une étiquette que le dessin traverse déjà dans l'original reste recouverte par son cache.

`CACHE_VERSION` : `lectio-shell-v50`.

## Revue des écrans — le 24/12/2026

Quatorze écrans, trois formats, clair et nuit. Corrigé :

- Liseuse et EPUB : `findDrawings` (`layout.js`) garde un schéma entier avec ses étiquettes, traduites dans le dessin ; gras et italique repris (`styledTranslation`, `styledSource`). Le gras coupe le texte en balises : `textIn` rend la recherche et la surbrillance insensibles à ces coupures.
- Phrases : un appel de note en exposant tient à la phrase qui finit, plus à la suivante.
- « Tout traduire » efface la marque du dernier mot touché ; `columnEdge` ne déborde plus dans un encadré.
- Infobulle au clavier seulement après une touche ; les messages de la page ne couvrent plus la liseuse.

`CACHE_VERSION` : `lectio-shell-v51`.

## Mises en ligne groupées — règle depuis le 24/12/2026

Le compte Vercel est limité à 100 mises en ligne par 24 h, tous projets confondus. Seul un envoi sur `main` en déclenche une pour Lectio. On travaille donc sur la branche (`git push origin HEAD:<branche>`), et `tests/publier.sh` (qui pousse aussi `main`) ne sert que pour un lot complet : une à deux fois par jour.

## Lot v52

- `src/links.js` : liens d'un PDF. À la souris, un clic suit le lien ; au doigt, la bulle traduit et montre un bouton (page ou site). Adresses écrites en clair reconnues. Seuls `http(s)` et `mailto` s'ouvrent, à part et sans référent. « Retour » après un renvoi.
- Export PDF : liens et sommaire (signets) gardés, sommaire traduit, limités aux pages exportées.
- Liseuse et EPUB : listes en retrait, éléments rapprochés.
- `src/photos.js` : une ou plusieurs photos deviennent un document scanné (rotation, ombres effacées si c'est du papier clair, affiches intactes). Ouvrir, glisser, coller, ou « Partager → Lectio » sur Android (`share_target`, `receiveShare` dans `sw.js`). Pas de redressement de la perspective.
- Documents autres que PDF : `src/convert.js` compose des blocs en vrai PDF (texte, tableaux, images, liens, sommaire) ; un lecteur par format rend ces blocs : `read-docx.js`, `read-html.js` (HTML et EPUB), `read-text.js` (texte, Markdown). Un nouveau format = un nouveau lecteur. Les scripts et images distantes d'un document ne sont jamais chargés ; la taille décompressée est limitée (`zip.js`). Non lus : .doc, .odt, .rtf, EPUB protégés (DRM).
- Couleurs alignées sur la charte d'Atmonde (Nuit, Bleu onde, Blanc). Toutes dans `src/design/tokens.css`. L'ancienne feuille unique est découpée dans `src/styles/` (voir `docs/design.md`). Les mélanges se font en `oklab` : en `oklch`, un bleu mêlé à du blanc vire au rose. L'ancienne encre « bordeaux », enregistrée d'office, devient « onde » ; le prune se choisit dans les Réglages.

## Lot v53

- Gros modules découpés par rôle, sans changement de comportement. `full-doc-overlay.js` → `overlay-compose.js`, `formula-chips.js`, `page-colors.js`, `peek.js`. `pdf-viewer.js` → `pdf-file.js`, `open-files.js`, `page-images.js`, `page-tint.js`, `page-gestures.js`. `text-layer.js` → `paragraph-model.js`, `scan-text.js`, `sentences.js`. `protect.js` → `keep.js`, `terms.js`, `brief.js`. `export-pdf.js` → `pdf-writer.js`, `deliver.js`. `liseuse.js` → `liseuse-dom.js`, `liseuse-search.js`, `liseuse-listen.js`, `liseuse-links.js`. Un module qui n'agit que par ses écouteurs s'importe dans `main.js` ; `tests/design.test.js` signale tout module que personne n'importe.
- `src/straighten.js` : photo de biais. Feuille repérée (zone claire, quatre bords nets et droits) puis remise à plat ; sinon, pente des lignes corrigée. Au moindre doute, rien n'est touché.
- `src/share-card.js` : un passage du carnet en image carrée, aux couleurs d'Atmonde.
- Liseuse : les liens d'un paragraphe sont des boutons à sa fin.
- `src/outline.js` : le sommaire, celui du PDF ou, à défaut, déduit des titres (corps au moins 15 % plus grand que le texte courant, trois niveaux, en-têtes répétés écartés ; sur des diapositives, une entrée par partie). Sert au panneau Rechercher, à la liseuse et au PDF traduit.
- `icons/partage.png` : aperçu du lien partagé (balises `og:` de `index.html`), aux couleurs d'Atmonde.
- `src/read-odt.js` et `src/read-rtf.js` : documents LibreOffice et RTF, mêmes blocs que Word (`convert.js` les compose). Fichiers d'essai enregistrés par LibreOffice dans `tests/exemples/`.
- PowerPoint (`.pptx`) : `read-pptx.js` lit chaque diapositive (héritage mise en page → modèle → thème), aidé de `pptx-colors.js`, `pptx-shapes.js` et `pptx-charts.js` ; `compose-slides.js` et `compose-charts.js` la dessinent en vrai PDF, une page par diapositive. Non repris : animations, dessins Windows (EMF, WMF).
- `src/typeset.js` (mesure et coupe du texte, images) et `src/xml.js` : outils communs aux lecteurs de documents.
- v54 : textes de présentation d'origine rétablis à l'accueil.
- Pages scannées : `splitByLayout` (`src/ocr.js`) redécoupe les blocs de Tesseract, qui réunit parfois titres et paragraphes selon un détail de l'image. Appliqué aussi aux scans déjà en mémoire. `tests/scan-structure.test.js`.
- Version des rapports de panne : elle vient de `CACHE_VERSION` (`sw.js`), seul endroit où elle est écrite ; le service worker en service la donne à `src/device.js`. `tests/version.test.js` échoue si un changement du site garde le numéro déjà en ligne.
- v56 (sur la branche, pas en ligne) : code mort retiré (styles, icônes, exports et paramètres sans usage). Gardés exprès : les exports `extractTerms`, `headingsOf`, `drawCard`, `textSlope` (utilisés par les essais), les jetons `--s8`, `--calm`, `--t-title`, `--t-display` (échelle documentée dans `design.md`), le champ `reviewedAt` (déjà dans les données des lecteurs).
- v55 : deux pages pour les moteurs de recherche, `traduire-un-pdf-en-francais/` et `lire-un-pdf-scanne/`. Liens en bas de l'accueil. Style et images dans `guides/`, essais dans `tests/guides.test.js`. Une nouvelle page s'ajoute à `sitemap.xml` ET à `isGuide` dans `sw.js`, sinon l'accueil s'ouvre à sa place chez ceux qui ont déjà Lectio.
- Accueil et barre d'outils refaits : boutons nommés, « Reprendre » et « Mes autres documents » à la place du bureau et de l'étagère, installation proposée seulement sur demande, diapositives entières sur grand écran. Voir `docs/design.md`.
- Sous-puces (« – » sous « • », « a) » sous « 1. ») : chacune est un paragraphe (`changesLevel`, `paragraph-model.js`).
- Repères pour les lecteurs d'écran : titre du document en `h1`, barre de lecture dans un `nav`, bulle en `region`. Contrôle axe sans remarque sur treize écrans, clair et sombre, ordinateur et téléphone.
- Ouvrir un autre document ferme le tiroir : son contenu parlait du précédent.

## Plantages iPhone : mesures dans le vrai moteur de Safari — le 27/11/2026 (suite)

Les plantages continuaient sur iPhone. Le moteur de Safari (WebKit 26.6, via Playwright) a pu être installé dans l'environnement de travail : toutes les mesures précédentes, faites dans Chromium, sous-estimaient fortement le problème. Mémoire des processus WebKit, iPhone 15 émulé, site réel :

| Étape | Avant | Après |
|---|---|---|
| Accueil | 735 Mo | 450 Mo |
| Ouverture d'un PDF texte | 827 Mo | 530 Mo |
| PDF de 12 photos | 1 158 Mo | 856 Mo |
| + traduction | 1 953 Mo | 1 624 Mo |

Causes trouvées par élimination (chaque élément retiré puis mesuré) :
1. **En-tête `Cross-Origin-Opener-Policy`** (ajouté le 24/11) : **+220 Mo** dans WebKit, qui isole alors le site dans un processus supplémentaire. Lectio n'ouvre aucune fenêtre : retiré de `vercel.json`.
2. **Ombres floutées et spécimen incliné** de l'accueil : ≈ 80 Mo chacun. Sur appareil modeste, ombres fines et plus d'inclinaison ; les pages du lecteur perdent aussi leur grande ombre floutée.
3. **Rangement du PDF refusé par WebKit** (fichier Blob dans IndexedDB, notamment en navigation privée) : repli sur ses octets.
4. Décodage d'images de pdf.js par OffscreenCanvas : vérifié plus coûteux dans WebKit (pic 1 145 contre 884 Mo) — reste désactivé sur iPhone.

Reste le traducteur (≈ +800 Mo dans WebKit) : risqué sur les iPhone à 4 Go de mémoire ou moins. Pour savoir où l'appareil de l'utilisateur cède, un **rapport de plantage** peut maintenant être envoyé après un arrêt forcé (bouton dans le message, ou dans Réglages → Application) : `api/report.js` (fonction Vercel) l'écrit dans les journaux du projet, préfixé `LECTIO_REPORT`. Il ne contient que l'étape en cours, les 12 dernières étapes, l'agent utilisateur, l'écran et la mémoire déclarée — jamais le contenu d'un document — et n'est envoyé que sur clic. Mentionné dans « Mentions et crédits ».

`CACHE_VERSION` passe à `lectio-shell-v15`.

## Plantages sur téléphone : le traducteur, cause principale — le 27/11/2026 (suite)

Mesure qui a tout éclairé (Chromium, iPhone émulé, vrai modèle) : **le traducteur occupe ≈ 500 Mo une fois chargé et ≈ 650 à 870 Mo pendant une traduction**, pour 107 Mo de fichiers (moteur ONNX Runtime en WebAssembly). Décomposition : chargement de la librairie +18 Mo, découpeur de mots +60 Mo, modèle +450 à 500 Mo, première traduction +150 Mo. Aucun réglage du moteur ne le réduit sensiblement (arène mémoire, pré-assemblage des poids, niveau d'optimisation, version sans WebGPU : tous essayés et mesurés, ±5 %). En revanche, **arrêter son worker rend la mémoire** (+638 → +65 Mo).

Or ce traducteur était **préchargé à l'ouverture d'un PDF** pour toute paire de langues déjà utilisée sur l'appareil — y compris sur téléphone, par un chemin oublié (changement de langue pendant qu'un document est ouvert, `lang.js`). Traducteur + rendu de la page dépassent la part de mémoire d'un onglet sur iPhone : c'est l'explication la plus probable des plantages « quand on met le PDF ».

Corrections :
- **Jamais de préchargement sur téléphone** (les deux chemins sont maintenant soumis à `budget.warmEngineOnOpen`).
- **Un seul moteur lourd en mémoire à la fois** sur téléphone (`useEngine` dans `device.js`) : la lecture des scans et le traducteur se passent la main, le précédent est déchargé.
- **Traducteur déchargé après une minute sans traduction** sur téléphone (rechargé depuis le cache en quelques secondes) ; un seul fil de calcul.
- **Pas de second chargement de secours** sur le fil principal si le worker s'arrête faute de mémoire (ce qui doublerait la mise) : message clair à la place.
- **Effets visuels allégés sur téléphone** (`:root[data-lite="on"]`) : plus de flou d'arrière-plan ni de filtre CSS sur les pages (chacun impose une copie cachée de ce qu'il recouvre) ; la teinte sépia ou nuit est appliquée une fois sur les pixels de la page.

Limite restante, à connaître : traduire demande toujours ≈ 650 Mo pendant quelques secondes. Les iPhone récents le supportent ; les plus anciens (3 Go de mémoire ou moins) peuvent encore fermer l'onglet au moment de traduire — le journal de plantage l'indiquera (« chargement du traducteur »). La seule parade complète serait de traduire sur un serveur (voir la discussion avec l'auteur).

## Plantage sur iPhone (suite) : journal de plantage et mode économe réel — le 27/11/2026

Après le premier correctif, l'onglet a encore été fermé sur iPhone (le message « mode économe » l'a confirmé). Sans Safari dans l'environnement de travail, plutôt que de deviner la cause :

- **Journal de plantage** (`beginStep` / `trackStep` dans `src/device.js`) : chaque opération lourde (analyse du PDF, dessin d'une page, lecture d'une page scannée ou du texte des images, chargement du traducteur, traduction, export) est notée avant de commencer et effacée une fois finie. Si l'onglet est fermé au milieu, le rechargement suivant affiche **l'étape exacte** (« … pendant : lecture du texte de la page scannée 1 »), la mémorise dans Réglages → Application et active le mode économe.
- **Mode économe réel** : la lecture d'une page scannée (moteur Tesseract, le plus gourmand) n'est plus automatique — un bouton « Page scannée — toucher pour lire son texte » la déclenche ; pas de lecture automatique du texte des images ; pages dessinées à densité 1,25 et 1,5 Mpx au plus ; pas de traduction en avance.
- **Fiche enregistrée avant l'affichage** : un document dont la première ouverture fait planter l'onglet reste dans l'étagère et peut être rouvert en mode économe (auparavant il disparaissait).
- **Safari** : décodage d'images de pdf.js via OffscreenCanvas désactivé sur iPhone/iPad (chemin classique, éprouvé) ; canvas libérés en largeur ET hauteur (`freeCanvas`).
- **Exemple intégré** (`samples/exemple-of-studies.pdf`, Bacon, domaine public, 3 Ko) : bouton « essaie avec un exemple » sur le pupitre, pour savoir si un problème vient d'un document ou de l'appareil.

`CACHE_VERSION` passe à `lectio-shell-v13`.

## Plantage sur iPhone à l'ouverture d'un PDF — le 27/11/2026

Signalement : sur iPhone (Safari), ouvrir un PDF menait à « La page a rencontré un problème à plusieurs reprises ». Ce message de Safari signifie que l'onglet a été fermé parce qu'il dépassait la mémoire que iOS lui accorde — bien moins que sur un ordinateur, avec en plus une limite séparée pour les canvas. Ce n'est pas un problème de connexion.

Safari ne peut pas être lancé dans l'environnement de travail (téléchargement de WebKit bloqué) : le correctif s'appuie sur une **mesure** dans Chromium, en émulant un iPhone (390 px, densité 3) avec un PDF de 12 pages photographiées (12 Mpx par page, le cas typique d'un cours pris en photo), en défilement continu.

Causes trouvées et corrigées :

1. **pdf.js gardait chaque photo décodée** (≈ 48 Mo pour 12 Mpx) de chaque page déjà affichée, jusqu'à la fermeture du document. `releasePage()` (`page.cleanup()`) est maintenant appelé après chaque usage d'une page : affichage, couverture, miniature, lecture du texte, export.
2. **Le PDF existait en trois copies** en mémoire à l'ouverture. pdf.js reçoit désormais les octets, et la bibliothèque range le fichier lui-même (Blob), sans copie. Les documents rangés avant gardent leur format et se rouvrent normalement.
3. **Miniatures jamais libérées** (≈ 270 Ko de canvas chacune) : remplacées par de petites images JPEG une fois dessinées.
4. **Moteur de reconnaissance de texte** gardé en mémoire en permanence : libéré après 20 s sans usage.
5. **Budget par appareil** (`src/device.js`) : sur iPhone/iPad, téléphone ou appareil à 4 Go de mémoire ou moins, pages dessinées à densité 2 au plus (au lieu de 3) et 4 Mpx par page au plus, moins de pages gardées dessinées autour de l'écran, lecture de texte sur une image plus petite, une seule page traduite en avance, et le traducteur ne se charge qu'à la première demande (pas dès l'ouverture).
6. **Filet de sécurité** : si l'onglet est fermé par le navigateur pendant une ouverture, Lectio le détecte au rechargement, passe en **mode économe** (réglages encore plus sobres) et le dit. Ce mode s'active ou se désactive aussi à la main (Réglages → Application).

Mesure (mémoire des processus de rendu, PDF de 12 photos, iPhone émulé) : pic **714 à 879 Mo** avant, **≈ 490 Mo** après, dont ≈ 240 Mo pour le navigateur à vide — la part due au document est divisée par deux à trois. Canvas vivants : 26 Mo → 8 Mo.

À confirmer sur un vrai iPhone : l'émulation Chromium ne reproduit pas les limites exactes de Safari. Si un PDF précis plante encore, le mode économe s'active seul à l'ouverture suivante. `CACHE_VERSION` passe à `lectio-shell-v12`.

## Audit et nouvelles fonctions — le 26/11/2026

### Trois nouvelles langues et des paires directes

Italien, néerlandais et russe rejoignent l'anglais, le français, l'espagnol et l'allemand. Pour chaque paire, le modèle a été téléchargé et essayé sur une vraie phrase avant d'être retenu (20 nouveaux modèles, tous corrects). Surtout, les **paires directes** existantes sont maintenant utilisées : français ↔ espagnol / allemand / russe, espagnol ↔ allemand / italien / russe, italien → français, néerlandais → français. Jusqu'ici, « espagnol → allemand » passait par l'anglais, ce qui ajoute une seconde traduction et ses pertes. Les autres combinaisons continuent de passer par l'anglais. OCR (Tesseract `ita`, `nld`, `rus`), voix et mots outils ont suivi.

Non ajoutés : le **portugais** (aucun modèle navigateur disponible), l'**arabe** et le **chinois** (modèles disponibles, mais l'écriture de droite à gauche et l'absence d'espaces entre les mots demandent de revoir la couche de mots, la recomposition et l'export : à traiter à part).

### Langue du document détectée

`src/lang-detect.js` : comptage des mots outils de chaque langue (articles, prépositions…) dans les trois premières pages, plus la proportion de cyrillique pour le russe. On ne conclut que si une langue couvre au moins 12 % des mots et devance nettement la suivante. À l'ouverture, la langue source est réglée en conséquence (message avec « Annuler »), et mémorisée dans la fiche du document ; un changement manuel prime ensuite. Pas de détection sur une page scannée sans texte (il faudrait l'OCR, qui dépend lui-même de la langue).

### Recherche et sommaire

`src/search-panel.js`, panneau « Rechercher » (bouton loupe, Ctrl+F, /). Recherche insensible aux accents et à la casse dans toutes les pages (texte natif, et texte reconnu des pages scannées déjà lues), extraits avec le passage surligné, Entrée pour aller au premier résultat ; le clic mène à la page et fait briller les mots trouvés. Sans requête, le panneau affiche le **sommaire** du PDF (signets intégrés, jusqu'à 4 niveaux).

### Défauts trouvés par l'audit, et corrigés

Relecture complète du code par une seconde passe indépendante, chaque défaut reproduit avant correction puis couvert par un test :

1. **Fichier enregistré sous le mauvais document** (grave) : ouvrir un document pendant qu'un autre s'ouvrait encore (lecture d'une page scannée, plusieurs secondes) faisait écrire le PDF du second sous la fiche du premier — rouvrir ensuite le premier ouvrait le mauvais fichier. L'ouverture travaille désormais sur la fiche de SON document (`showDocument` dans `pdf-viewer.js`), jamais sur « le document courant ».
2. **Faux message « PDF endommagé »** en revenant au pupitre pendant la lecture d'un scan, et document perdu. Même cause, même correction.
3. **Fiche sans fichier** : si l'enregistrement du PDF échouait (espace plein), l'étagère gardait une fiche impossible à rouvrir, jamais réparée. Le fichier est maintenant rangé avant la fiche ; un document connu dont le fichier manque est réenregistré.
4. **Pages d'un autre format** (un tableau en paysage dans un document en portrait) rendues trop larges, et balayage bloqué sur ces pages : chaque page est dimensionnée selon sa propre largeur.
5. **Reconnaissance de texte lancée deux fois** quand on zoomait ou tournait le téléphone pendant qu'elle tournait ; en défilant vite dans un livre scanné, la page affichée attendait derrière toutes les pages dépassées. Les reconnaissances sont partagées entre les rendus d'une même page (`ocrJob`), et celles des pages sorties de l'écran sont abandonnées puis relancées si la page revient.
6. **Changer la langue source ne relisait pas les pages scannées** (lues avec la langue précédente : accents perdus). Elles sont relues dans la nouvelle langue, et les phrases redécoupées selon ses règles.
7. **Recherche** : une page scannée pas encore lue restait considérée comme vide pour toute la session.
8. **Téléphones de 320 px** : le bouton « Sélection » de la réglette était coupé.
9. **Passage gardé avec la mauvaise page** : une sélection faite sur une autre page que la page courante (défilement continu) était rangée sous la page courante.
10. **Messages d'état effacés à tort** : un minuteur d'une tâche (« Traducteur prêt ») effaçait le message d'une autre (lecture d'une page). Chaque message a désormais un numéro ; un minuteur n'efface que le sien.
11. **Mise à jour de l'application** : la nouvelle version du service worker prenait la main sous une page encore ouverte (fichiers de deux versions mélangés). Elle attend maintenant le clic sur « Recharger » du bandeau (ou la fermeture des onglets). `CACHE_VERSION` passe à `lectio-shell-v11`.

Vérifié sans défaut : échappement de tout texte venant d'un PDF ou d'un nom de fichier (pas d'injection), aucune violation de la politique de sécurité, liste des fichiers hors connexion complète, PDF exporté valide.

### Téléphone

La barre du haut débordait de l'écran sous 360 px (titre réduit à rien, page décalée horizontalement). En lecture sur téléphone, le bouton Bibliothèque est retiré (le logo ramène au pupitre) et le titre cède la place aux outils sous 480 px ; vérifié à 390, 360 et 320 px.

## Licence AGPL 3.0 — le 24/11/2026 (décision finale)

Après discussion (« open source ou fermé ? »), l'auteur retient l'**AGPL-3.0-or-later**, qui remplace le « tous droits réservés » adopté quelques heures plus tôt (section suivante, conservée pour l'historique).

Raisons : le code d'une application 100 % côté client est de toute façon envoyé à chaque visiteur — le fermer ne le cache pas ; l'ouverture rend vérifiable la promesse « rien ne quitte ton appareil » ; et, contrairement à MIT, l'AGPL oblige quiconque modifie Lectio et le met en ligne à publier ses modifications sous la même licence, en conservant la mention de l'auteur. L'auteur, seul titulaire des droits, reste libre de proposer d'autres conditions plus tard.

Concrètement : `LICENSE` contient le texte officiel de l'AGPL 3.0, `NOTICE.md` l'avis de droit d'auteur et l'historique des licences ; le pied de page et la fenêtre « Mentions et crédits » affichent l'auteur, la licence et un lien vers le code source (l'AGPL demande que les utilisateurs d'une version en ligne puissent l'obtenir). Les licences des composants tiers (Apache 2.0, MIT, CC BY 4.0, OFL) sont compatibles avec cette distribution. `CACHE_VERSION` passe à `lectio-shell-v9`.

## Mentions, auteur et licence — le 24/11/2026 (suite)

Décision de l'auteur : le site affiche « Conçu et développé par Mamadou Djouldé DIALLO — © 2026, tous droits réservés » (pied de l'accueil, bas des Réglages), et le dépôt passe de la licence MIT à « tous droits réservés » (`LICENSE`). Conséquence à connaître : les versions publiées avant ce jour restent sous MIT pour ceux qui les avaient déjà récupérées.

Une fenêtre « Mentions et crédits » réunit l'auteur, le traitement des données (rien n'est collecté ; Vercel, Hugging Face, jsDelivr et Google Fonts voient l'adresse IP lors des téléchargements), l'avertissement sur les traductions automatiques et les composants tiers avec leurs licences — l'attribution des modèles OPUS-MT (CC BY 4.0) est une obligation de leur licence. Détail dans `vendor/LICENCES-TIERS.md`.

Ce ne sont pas des « mentions légales » complètes au sens du droit français (elles exigeraient notamment un moyen de contact de l'éditeur et les coordonnées de l'hébergeur) : à compléter par l'auteur s'il veut s'y conformer.

`CACHE_VERSION` passe à `lectio-shell-v8`.

## En-têtes de sécurité HTTP (`vercel.json`) — le 10/09/2026

Suite à une fausse alerte ("le site refuse de s'ouvrir pour mes amis", en réalité l'authentification Vercel — voir plus bas — puis un souci réseau du côté de l'ami, sans rapport avec notre code) : demande explicite de vérifier que "toutes les normes de sécurité" sont respectées.

**Constat** : le site n'avait jusqu'ici aucun en-tête de sécurité HTTP configuré, à part le HSTS que Vercel ajoute automatiquement par défaut sur tout domaine `*.vercel.app`. Vérifié directement sur le déploiement réel (pas une supposition).

**Ajouté dans `vercel.json` (nouveau fichier), sans risque de casser l'app** :
- `X-Content-Type-Options: nosniff` — empêche le navigateur de deviner un autre type de fichier que celui déclaré (protection basique contre certaines attaques par injection de contenu).
- `X-Frame-Options: DENY` — empêche que Lectio soit chargé dans une `<iframe>` sur un autre site (protection contre le "clickjacking"). **Remplacé le 24/12/2026** par `frame-ancestors https://atmonde.com` dans la Content-Security-Policy : seule l'application Atmonde peut afficher Lectio, sans la barre du navigateur.
- `Referrer-Policy: strict-origin-when-cross-origin` — limite les informations envoyées à un autre site quand on clique un lien sortant.
- `Permissions-Policy` — désactive explicitement l'accès caméra/micro/géolocalisation/paiement/USB, qu'on n'utilise nulle part dans l'app.

### Mise à jour du 10/09/2026 — la vraie `Content-Security-Policy`, ajoutée en mode "observation"

Demande explicite : ne rien laisser en suspens, y compris la CSP restrictive mentionnée ci-dessus comme risquée à deviner. Plutôt que de deviner les domaines exacts contactés par `transformers.js` et `tesseract.js`, ils ont été **vérifiés dans le code source réel des deux librairies** (paquets npm installés et lus directement, pas une supposition) :
- `tesseract.js@7.0.0` : quand `workerPath`/`corePath`/`langPath` ne sont pas explicitement fournis (notre cas, voir `src/ocr.js`), les trois — le script du worker, le "core" WASM, et les données de langue — sont téléchargés depuis **`cdn.jsdelivr.net`** (vérifié dans `src/worker/browser/defaultOptions.js` et `src/worker-script/browser/getCore.js` du paquet).
- `@huggingface/transformers@3.8.1` : `remoteHost` par défaut est **`https://huggingface.co/`** (vérifié dans `src/env.js` du paquet) ; les fichiers de modèles volumineux sont ensuite redirigés vers les CDN de stockage de Hugging Face (domaines `*.huggingface.co` et `*.hf.co`, sujets à changement — d'où le sous-domaine générique plutôt qu'une liste figée).
- `pdf.js` et `tesseract.js` (les deux scripts `<script>` de `index.html`) viennent de `cdnjs.cloudflare.com`, déjà connu.
- Polices : `fonts.googleapis.com` (feuille de style) + `fonts.gstatic.com` (fichiers de police), déjà dans `index.html`.

CSP écrite à partir de cette liste vérifiée (`script-src`, `worker-src`, `style-src`, `font-src`, `img-src`, `connect-src`, etc. — voir `vercel.json`). `'wasm-unsafe-eval'` (pas `'unsafe-eval'`, plus dangereux) autorise la compilation WebAssembly dont `tesseract.js` et le moteur de traduction ont besoin, sans autoriser `eval()` généraliste. `worker-src` inclut `blob:` car `tesseract.js` crée son worker via un Blob (`importScripts(...)`) plutôt qu'une URL directe.

**Mais toujours pas envoyée en mode bloquant — envoyée en mode "observation" (`Content-Security-Policy-Report-Only`).** C'est la différence entre "j'ai lu le code source" et "j'ai vu ce qui se passe vraiment dans un vrai navigateur, avec un vrai réseau" — cet environnement de développement ne peut pas faire le second (accès réseau restreint côté sandbox vers `cdn.jsdelivr.net`/`huggingface.co`). En mode "observation", le navigateur n'bloque RIEN : il continue de charger toutes les ressources normalement, mais note dans la console (F12) toute requête qui aurait été bloquée si la politique était active. C'est la méthode standard pour déployer une CSP sans risque de casser l'app en silence (le même genre de bug qu'on vient de corriger pour la traduction plein document, voir plus haut) : observer d'abord, activer ensuite.

**Pour valider et passer en mode bloquant** (à faire par l'utilisateur, avec un vrai navigateur) : ouvrir le site en ligne, ouvrir un PDF, utiliser la traduction au survol, activer "Traduire tout le document", et — si un PDF scanné est disponible — laisser l'OCR se lancer. Puis ouvrir la console du navigateur (F12 → onglet "Console") et chercher des lignes commençant par "Content-Security-Policy". **Aucune ligne de ce type après ce test = la politique peut passer en mode bloquant réel** : dans `vercel.json`, renommer la clé `Content-Security-Policy-Report-Only` en `Content-Security-Policy` (la valeur ne change pas). Une ligne de violation trouvée = un domaine manque dans la liste ci-dessus — l'ajouter au bon endroit (`connect-src` pour un téléchargement, `script-src`/`worker-src` pour un script) avant de bloquer.

Implémenté dans `vercel.json` (racine du projet).

## Modularisation de `src/main.js` — le 10/09/2026

Demande explicite : rendre le projet modulaire pour faciliter la maintenance, maintenant que le MVP est complet. Le tableau "Stack technique" du `README.md` avait déjà anticipé ce moment : "à revoir seulement si `src/main.js` devient difficile à maintenir" — c'était le cas (1684 lignes, 67 Ko, toutes les fonctionnalités des 6 étapes dans un seul fichier).

**Découpage** : `src/main.js` ne contient plus que l'amorçage (préférences de langue, touche Échap) et l'import de chaque module — chaque import déclenche l'enregistrement des écouteurs d'évènements du module, exactement comme le faisait autrefois le code correspondant directement dans main.js. Aucun changement de comportement, seulement une réorganisation.

- `state.js` — état partagé (un seul objet mutable exporté), remplace les variables `let` qui étaient au niveau du fichier.
- `dom.js` — toutes les références aux éléments HTML, cherchées une seule fois.
- `utils.js` — `escapeHtml`, `withTimeout` (sans état, utilisées par plusieurs modules).
- `pdf-viewer.js` — ouverture d'un PDF, navigation, rendu des pages (page par page ou défilement continu).
- `text-layer.js` — couche de texte transparente (texte natif et OCR), rattachement mot → phrase/paragraphe.
- `hover-translate.js` — bulle de traduction au survol/tap/sélection libre.
- `full-doc-overlay.js` — traduction plein document (sur-couche).
- `thumbnails.js` — colonne de miniatures.
- `view-controls.js` — bascule de mode de lecture, synchronisation barre d'outils ↔ réglages.
- `pwa-update.js` — enregistrement du service worker, bandeau de mise à jour, préchargement hors-ligne.
- `side-panel.js` / `library-panel.js` / `highlights-panel.js` / `settings-panel.js` — panneau latéral et ses trois contenus.
- `status-bar.js` — barre de statut générique (chargement moteur, OCR, traduction plein document).

**Dépendances circulaires, volontaires et sans risque.** Certains modules s'importent mutuellement (ex. : `pdf-viewer.js` appelle `buildThumbnails()` de `thumbnails.js`, qui appelle en retour `goToPage()` de `pdf-viewer.js`). Une dépendance circulaire entre modules ES est sûre tant qu'aucun module n'utilise la valeur importée pendant le chargement du graphe de modules lui-même (seulement plus tard, depuis une fonction ou un gestionnaire d'évènement) — c'est le cas ici : chaque import circulaire de ce projet n'est utilisé que depuis l'intérieur d'une fonction, jamais exécuté au chargement. Chaque cas est signalé par un commentaire à l'endroit de l'import.

**Vérification** : le découpage d'un fichier de cette taille en 15 modules à la main est le genre de changement où une faute de frappe (mauvais nom exporté, import oublié) casse silencieusement une fonctionnalité sans erreur de syntaxe. Deux passes de vérification avant la livraison :
1. Vérification statique automatisée : chaque `import { x } from "./y.js"` du projet comparé à la liste réelle des `export` de `y.js` — confirmé que tous les imports résolvent vers un export existant.
2. Test automatisé (navigateur headless, même méthode que pour l'étape 6) : ouverture d'un PDF, navigation ◀/▶, alignement texte/canvas, traduction aux 3 modes de survol + sélection libre, bascule de mode de lecture (retour à la page 1 confirmé), miniatures, clic sur une miniature, panneau Réglages synchronisé, traduction plein document (chemin d'erreur visible, voir plus haut), bibliothèque, touche Échap (ferme bulle + panneau, deux modules différents), et le même test en largeur mobile (390px). Aucune erreur JavaScript, aucune régression détectée sur l'ensemble de ces parcours.

Fichiers concernés : tous les fichiers sous `src/` sauf `translate.js`, `ocr.js` et `db.js` (déjà des modules autonomes depuis les étapes précédentes, non touchés par cette réorganisation).

## Installation sur PC et téléphone — clarification du 10/09/2026

Remarque du 10/09/2026 : "jusqu'ici on ne peut même pas l'installer sur le bureau du PC [...] ou aussi sur mon téléphone". Vérification faite directement sur le déploiement réel (`lectio-ivory.vercel.app`, pas une supposition) : le manifeste (`manifest.webmanifest`), les trois icônes et le service worker (`sw.js`) sont tous servis avec le bon contenu et le code 200 — **l'installation PWA (PC et Android) fonctionne déjà**, exactement comme vérifié et documenté à l'étape 5 (voir plus bas, "Installation PWA sur mobile") ; rien dans les changements de cette session ne l'a cassée.

Ce qui explique probablement la confusion : contrairement à une app installée depuis un store, il n'y a pas de bouton "Télécharger" visible sur la page elle-même — l'installation se déclenche depuis le navigateur :
- **PC (Chrome, Edge, Opera)** : une icône d'installation (⊕ ou un écran avec une flèche) apparaît directement dans la barre d'adresse, à droite de l'URL, une fois le site chargé ; sinon, menu ⋮ (trois points) → "Installer Lectio…". Une fois installée, l'app s'ouvre dans sa propre fenêtre (comme un vrai logiciel de bureau, avec une icône dans le menu Démarrer/le Dock), pas dans un onglet du navigateur — c'est le fonctionnement normal d'une PWA installée, et c'est plus proche d'un "vrai logiciel" qu'un onglet classique.
- **Android (Chrome)** : menu ⋮ → "Installer l'application" (ou un bandeau automatique proposant l'installation apparaît après quelques visites). Une icône apparaît alors sur l'écran d'accueil, exactement comme une app du Play Store.
- **iPhone** : limite d'Apple, pas un bug — voir "Installation PWA sur mobile" ci-dessous, seul Safari peut installer une PWA sur iOS.

**Coût et sécurité** : gratuit (aucun compte développeur, aucun frais de store — contrairement à une vraie app Android publiée sur le Play Store, qui demande des frais et un compilateur natif, voir la réponse donnée plus tôt dans la conversation), et pas moins sécurisé qu'une app de store : le code tourne dans le même bac à sable que n'importe quel site https, avec les en-têtes de sécurité ajoutés dans cette même session.

## Idée en suspens — application "intelligente" via un modèle de langage, le 10/09/2026

Idée proposée le 10/09/2026 : rendre l'app plus "intelligente" plus tard, en utilisant un modèle Llama déjà installé sur le PC de l'utilisateur (probablement via Ollama). Mise en suspens explicitement par l'utilisateur ("on peut garder en suspens") — pas de développement lancé, mais le point technique important est noté ici pour ne pas repartir sur une mauvaise piste le jour où on y revient.

**Le modèle installé sur le PC de l'utilisateur (via Ollama ou équivalent) ne peut pas servir de "cerveau" pour le site public.** Lectio est actuellement 100% côté client : chaque visiteur télécharge et fait tourner lui-même (dans son propre navigateur) les modèles de traduction et d'OCR — aucun serveur à héberger, coût nul quel que soit le nombre d'utilisateurs (voir tableau "Stack technique" du `README.md`). Brancher le site sur le Llama local du PC de l'utilisateur casserait ce principe de deux façons : (1) ça ne marcherait que lorsque l'utilisateur lit lui-même le PDF sur cette machine précise — impossible pour ses amis ou sur son téléphone ; (2) pour que ça marche pour d'autres, il faudrait transformer ce PC personnel en serveur exposé sur internet 24h/24 — risque de sécurité réel (exactement le genre de chose qu'on vient de vouloir éviter avec les en-têtes de sécurité ci-dessus) et fragile (le site tombe si le PC est éteint ou hors ligne).

**La bonne approche, cohérente avec le reste du projet : un petit modèle de langage tournant directement dans le navigateur de chaque visiteur**, exactement comme pour la traduction (transformers.js) et l'OCR (Tesseract.js) aujourd'hui. Concrètement : un modèle "quantifié" (compressé) de taille réduite — par exemple Llama 3.2 1B/3B, Phi-3-mini ou Gemma 2B — chargé via `transformers.js` (déjà utilisé dans le projet) ou WebLLM, qui tourne ensuite en local dans l'onglet du visiteur, sans aucun serveur. Différences à anticiper par rapport à la traduction actuelle : ces modèles sont sensiblement plus gros et plus lents qu'un modèle de traduction dédié à une paire de langues, et le résultat dépend beaucoup de la machine du visiteur (WebGPU disponible ou pas, mémoire) — à tester sérieusement avant de s'engager, pas à supposer.

**Utilité concrète à discuter plus tard** (pas tranché) : résumer une page ou tout le document, répondre à une question sur le contenu du PDF ouvert, expliquer un passage difficile en tenant compte du contexte autour (contrairement à la traduction actuelle, ligne par ligne et sans mémoire du reste du texte). À ce stade, ce n'est qu'une piste — reste "en suspens" comme demandé, pas dans le `README.md` "Fonctionnalités MVP" tant que rien n'est construit.

## Étape 6 — lecture au défilement, miniatures, barre d'outils fixe, traduction plein document, le 10/09/2026

Demande du 10/09/2026 : pouvoir lire le PDF en défilement continu (pas seulement page par page), un panneau de réglages pour configurer l'interface (mode de lecture, colonne de miniatures), une barre d'outils qui ne bouge jamais pendant qu'on défile, et — validation explicite de l'idée proposée la veille — la traduction plein document en sur-couche, avec sa couleur de fond réglable.

**Mode de lecture : "page par page" (inchangé) ou "défilement continu" (nouveau), réglable dans "Réglages".** En défilement continu, toutes les pages du document reçoivent un `".page-wrapper"` dès l'ouverture, mais leur contenu (canvas + couche de texte) n'est rendu qu'au moment où elles approchent réellement de l'écran (`IntersectionObserver`, marge de 800px) — rendre les 200 pages d'un document dès l'ouverture serait lent et gourmand en mémoire pour rien. Un second `IntersectionObserver`, séparé, détecte en continu quelle page est la plus visible pour tenir "Page X / Y" à jour pendant qu'on défile. **Changer de mode revient toujours à la page 1 du document** (consigne explicite) plutôt que d'essayer de faire correspondre une position de lecture entre deux mises en page très différentes.

**Bug réel trouvé et corrigé en testant ce mode : la page affichée pouvait "reculer" juste après un clic sur une miniature.** En cliquant sur la miniature de la page 4, `goToPage()` demande bien un défilement fluide (`scrollIntoView({behavior:"smooth"})`) vers la page 4 et met à jour "Page 4 / 5" immédiatement — mais pendant les quelques centaines de millisecondes de l'animation, la page 3 défile encore à plus de 50% visible à l'écran, ce qui déclenchait le second `IntersectionObserver` (celui qui suit "quelle page est visible") et écrasait "Page 4" par "Page 3" juste après. Corrigé avec un drapeau `suppressVisibilityTracking` : le temps d'un défilement demandé par le code (miniature, ◀/▶, "Aller à la page"…), ce second observateur est mis en pause (`scrollToWrapper()`, écouteur `scrollend` ou, à défaut, un délai de repli). Trouvé et vérifié par un test automatisé (navigateur headless, PDF de test à 5 pages) plutôt qu'à l'œil — voir "Vérification" plus bas.

**Barre d'outils qui ne bouge jamais (`<header>`)** : `position: sticky; top: 0;` avec un fond opaque déjà présent — reste collée en haut de l'écran quel que soit le défilement, dans les deux modes de lecture. **Effet de bord trouvé et corrigé** : passer `<header>` en `position: sticky` avec un `z-index` lui donne son propre contexte d'empilement, qui se retrouvait par-dessus le panneau latéral (`#side-panel`, resté à un `z-index` plus bas) — le bouton "Fermer" du panneau devenait alors inatteignable au clic, cliquer dessus revenait à cliquer sur la barre d'outils. Corrigé en remontant le `z-index` du panneau latéral au-dessus de celui de la barre d'outils. Là aussi trouvé par le test automatisé, pas en relisant le CSS.

**Colonne de miniatures ("voir toutes les pages même si pas sélectionnées")** : réglable dans "Réglages", elle liste une miniature par page du document — y compris celles jamais visitées, contrairement au contenu principal qui ne se rend qu'à la demande. Chaque miniature se rend elle aussi en différé (son propre `IntersectionObserver`, limité à la colonne), à une échelle réduite (~100px de large) qui coûte peu même sur un document de plusieurs centaines de pages. Cliquer sur une miniature revient à un `goToPage()` normal — fonctionne pareil dans les deux modes de lecture. La colonne est elle-même "sticky" sous la barre d'outils, avec son propre défilement interne si elle dépasse la hauteur de l'écran ; sa position exacte dépend de la vraie hauteur de `<header>` (qui change selon la largeur d'écran, les contrôles passant à la ligne), republiée dans une variable CSS (`--header-height`) à chaque redimensionnement plutôt que devinée en dur.

**Traduction plein document — sur-couche non destructive (idée validée le 10/09/2026).** Question posée le 09/09/2026 : remplacer directement le texte du PDF dans la langue cible. Deux approches étaient possibles :
- **Sur-couche visuelle (retenue)** : par-dessus le canvas du PDF, on dessine un second canvas transparent qui recouvre chaque ligne d'un rectangle opaque (couleur choisie dans "Réglages") puis écrit la traduction à la même position. Le fichier PDF original n'est jamais touché — désactiver l'option fait immédiatement réapparaître l'original. Réalisable avec ce qu'on avait déjà (position exacte de chaque ligne, déjà calculée pour la traduction au survol) et sans risque de casser autre chose.
- **Réécriture réelle du contenu du PDF** (écartée) : la mise en page d'un PDF est calculée au caractère près, et une traduction n'a presque jamais la même longueur que l'original — il aurait fallu réajuster dynamiquement tailles de police et espacements, gérer les polices non intégrées et les PDF protégés. Beaucoup trop fragile pour un MVP sans backend.

Concrètement : le bouton "Traduire tout le document" (barre d'outils) traduit, ligne par ligne, chaque ligne de la page (une seule ligne à la fois, pour ne pas bombarder le moteur de traduction de dizaines d'appels en parallèle si plusieurs pages deviennent visibles d'un coup en défilant vite), et dessine le résultat sur un canvas de sur-couche placé entre le PDF et la couche de mots transparents (qui reste par-dessus : les deux systèmes de traduction — au survol/clic et plein document — restent utilisables ensemble). Chaque page traduite est mise en cache (texte traduit, pas juste le rendu) : revenir sur une page déjà traduite, ou juste changer la couleur de fond dans les réglages, redessine instantanément sans repasser par le moteur de traduction. Changer de langue source/cible pendant que l'option est active la désactive (le cache ne vaudrait plus rien pour la nouvelle paire) plutôt que de mélanger les langues sans prévenir.

**Réglage de la couleur de fond** : simple sélecteur de couleur dans "Réglages". Le texte traduit passe automatiquement en noir ou blanc selon la luminance perçue de la couleur choisie (pas un vrai calcul de contraste WCAG, juste un choix binaire suffisant pour rester lisible quelle que soit la couleur retenue).

**Limite MVP assumée** : la traduction n'ayant presque jamais la même longueur que l'original, le texte de la sur-couche réduit sa taille de police pour tenir dans la largeur de la ligne plutôt que de revenir à la ligne (un retour à la ligne décalerait les lignes suivantes, bien plus complexe à gérer proprement). Sur une traduction beaucoup plus longue que l'original, le texte peut donc apparaître plus petit que le reste de la page — acceptable pour un MVP, à revisiter si le besoin se confirme.

**Vérification** : plutôt que de relire le code à l'œil pour une modification de cette taille, un test automatisé (navigateur headless, bibliothèque pdf.js vendée localement pour contourner le blocage réseau de l'environnement de build, PDF de test généré à 5 pages) a exercé le parcours complet — import, bascule de mode (et retour), navigation ◀/▶ en défilement, clic sur une miniature, clic de traduction au tap, activation de la traduction plein document. Deux vrais bugs ont été trouvés et corrigés de cette façon (la course de `IntersectionObserver` sur la page affichée, et le `z-index` qui rendait le panneau latéral inutilisable) — aucun n'aurait été évident à la seule lecture du code.

Implémenté dans `src/main.js` (`openViewer`, `goToPage`, `scrollToWrapper`, `buildPageWrapper`/`renderPageIntoWrapper`, `buildThumbnails`/`renderThumbnail`, `applyFullPageOverlay`/`drawOverlayFromCache`, `renderSettingsPanel`), `index.html` (`#viewer`, `#thumbnail-rail`, `#pages-scroll`, bouton "Traduire tout le document") et `src/style.css` (`.page-wrapper`, `.thumbnail-rail`, `.overlay-canvas`, en-tête `position: sticky`, réglages).

## Correction du cache, alignement mobile, réglages visibles dans la barre d'outils, design responsive — le 10/09/2026

Remarque du 10/09/2026 : après un push (déploiement automatique Vercel), le mode défilement continu semblait ne pas fonctionner en ligne — "rien n'a changé sur le site", diagnostiqué par l'utilisateur lui-même comme un problème de cache navigateur. Demande associée : que la plateforme ne subisse plus jamais ce problème, que le design de toute l'application soit pensé pour web/mobile/PC quelle que soit la taille d'écran, et que les réglages de lecture (mode, miniatures) soient accessibles directement depuis la barre d'outils plutôt qu'enfouis dans "Réglages".

**Cause réelle du cache (`sw.js`).** Le service worker mettait TOUS nos fichiers (HTML/CSS/JS) en cache avec une stratégie "cache-first" : une fois un fichier en cache, il n'était plus jamais redemandé au réseau, quel que soit son contenu réellement en ligne — un push pouvait donc changer le code sur GitHub/Vercel sans que ça change quoi que ce soit pour un navigateur qui avait déjà visité le site une fois. Aggravant : `CACHE_VERSION` n'était jamais incrémenté entre deux déploiements, donc le nettoyage de cache prévu à l'activation (`activate`, suppression des caches dont la clé diffère de `CACHE_VERSION`) ne se déclenchait jamais non plus.

**Correction : "network-first" pour nos propres fichiers.** Nos fichiers (HTML/CSS/JS, listés dans `APP_SHELL`) essaient désormais toujours le réseau en premier ; on ne retombe sur le cache que si le réseau échoue (hors-ligne) — le mode hors-ligne continue de fonctionner, mais en ligne on ne voit plus jamais une version périmée. Les scripts CDN externes à version figée dans leur URL (pdf.js, Tesseract.js) restent en "cache-first" : leur contenu ne change jamais pour une URL donnée, donc aucun risque, et ça évite de re-télécharger ~1 Mo à chaque visite pour rien. `CACHE_VERSION` passé à `"lectio-shell-v2"` pour ce déploiement (à incrémenter à chaque changement futur de `sw.js`, par prudence, même si la stratégie network-first rend ça moins critique qu'avant).

**Filet de sécurité en plus : bandeau "nouvelle version disponible".** Même avec le cache corrigé, un onglet resté ouvert longtemps garde un service worker déjà actif en mémoire tant qu'on ne recharge pas la page. `index.html`/`src/main.js` écoutent maintenant l'évènement `updatefound` du service worker : si une nouvelle version s'installe alors qu'une ancienne contrôlait déjà la page (`navigator.serviceWorker.controller` déjà présent — donc une vraie mise à jour, pas la toute première installation), un bandeau apparaît en haut avec un bouton "Recharger". Après ce déploiement-ci, il faudra un rechargement manuel une dernière fois pour recevoir le service worker corrigé lui-même — ensuite, les futurs déploiements seront visibles immédiatement (network-first) et ce bandeau ne sera plus qu'un filet de sécurité pour les onglets restés ouverts très longtemps.

**Bug réel trouvé (pas signalé explicitement, mais directement lié à la demande de design responsive et de traduction sur mobile) : le texte n'était pas aligné avec le PDF sur téléphone.** Le canvas du PDF se rendait toujours à une échelle fixe (`scale = 1.5`, ~918px de large pour une page Letter), puis CSS (`max-width: 100%`) le réduisait visuellement pour qu'il rentre dans un écran de téléphone plus étroit — mais la couche de texte transparente (les zones cliquables pour la traduction) gardait ses positions calculées dans l'échelle d'origine, non réduite. Résultat : sur mobile, les zones de tap/traduction ne correspondaient plus à l'endroit où le texte apparaissait visuellement. **Corrigé** avec `computeRenderScale()`, qui calcule l'échelle de rendu pdf.js directement à partir de la largeur réellement disponible du conteneur (plafonnée à 1.5, la valeur fixe d'avant, pour ne rien changer sur desktop où elle s'appliquait déjà) — le canvas se rend désormais toujours à sa taille d'affichage CSS réelle, sans jamais être réduit visuellement par le navigateur, donc la couche de texte reste toujours alignée avec ce qu'on voit, à n'importe quelle taille d'écran.

**Réglages rendus visibles directement dans la barre d'outils.** Deux boutons ajoutés à côté de la navigation ◀ ▶ : ⇕ (bascule page-par-page / défilement continu) et ▥ (affiche/masque la colonne de miniatures) — `aria-pressed` reflète l'état actif, et l'état reste synchronisé avec le panneau "Réglages" dans les deux sens (changer depuis la barre d'outils met à jour le panneau, et inversement). Les réglages plus fins (couleur de la sur-couche, etc.) restent dans "Réglages" — seuls ceux qu'on veut changer souvent pendant la lecture sont montés dans la barre d'outils.

**Passe de design responsive.** Nouvelles règles CSS (`@media (max-width: 700px)` et `@media (max-width: 360px)`) : la colonne de miniatures, verticale et collée à gauche sur desktop, devient un bandeau horizontal défilant sous le contenu sur petit écran (`position: static`, `flex-direction: row`, `overflow-x: auto`) ; les marges et la taille du titre se réduisent ; la bulle de traduction limite sa largeur à celle de l'écran pour ne jamais dépasser. Combiné à la correction d'alignement ci-dessus, l'app reste utilisable et alignée à n'importe quelle largeur d'écran (testé à 1200px et 390px).

**Vérification** : même méthode que pour l'étape 6 (test automatisé headless, PDF de test à 5 pages, pdf.js vendé localement) — testé à deux largeurs d'écran (1200px desktop, 390px mobile). Vérifié : alignement canvas/texte correct aux deux largeurs, les deux boutons de la barre d'outils fonctionnent et restent synchronisés avec le panneau "Réglages", le canvas ne dépasse jamais la largeur de l'écran sur mobile, le tap-to-translate fonctionne sur mobile, et la colonne de miniatures devient bien horizontale (`position: static`) sur petit écran. Aucune régression détectée.

Implémenté dans `sw.js` (stratégie network-first/cache-first, `CACHE_VERSION`), `index.html` (`#update-banner`, `.view-controls`), `src/main.js` (`computeRenderScale`, écouteur `updatefound`, `scrollModeToggleBtn`/`thumbnailsToggleBtn`, `syncViewControlButtons`) et `src/style.css` (`.update-banner`, `.icon-btn[aria-pressed="true"]`, `.view-controls`, la passe `@media`).

### Message d'erreur manquant sur la traduction plein document — trouvé le 10/09/2026

Remarque du 10/09/2026 (après un premier correctif de cache) : "la traduction plein document ne marche toujours pas". En rejouant le parcours en test automatisé (avec le réseau volontairement coupé, pour simuler un vrai échec de téléchargement du moteur de traduction), **un vrai bug indépendant du cache est apparu** : dans `applyFullPageOverlay()`, l'échec du chargement du moteur (`loadEngine()`, ~75-150 Mo téléchargés depuis un CDN externe) ou toute autre erreur pendant la traduction n'étaient signalés qu'en console (F12) — jamais dans l'interface. Pour l'utilisateur, cliquer sur "Traduire tout le document" dans ce cas ne faisait strictement rien de visible : pas de sur-couche, pas de message, le bouton restait même affiché comme "actif". Le bouton "Activer la traduction" séparé, lui, affichait déjà correctement ses échecs ("Échec du chargement — détail dans la console") — seul le chemin du bouton "Traduire tout le document" avait ce trou.

**Corrigé** : le `catch` de `applyFullPageOverlay()` affiche maintenant clairement l'échec dans la barre de statut (fond/texte rouge déjà prévus par le CSS via `isError`, mais jamais utilisés jusqu'ici), remet le bouton "Traduire tout le document" à l'état désactivé (`aria-pressed="false"`) et masque les sur-couches déjà dessinées, plutôt que de laisser l'option "activée" en apparence sans rien afficher.

**Vérification** : test automatisé avec réseau coupé (reproduit fidèlement un vrai échec de téléchargement du modèle) — confirmé que le message d'erreur s'affiche bien (`engine-status` visible, classe `status-error`, texte explicite) et que le bouton repasse à `aria-pressed="false"`. Si le problème initialement signalé persiste après ce correctif et le prochain rechargement, le message affiché à l'écran (au lieu de rien) donnera la vraie cause (ex. : réseau, mémoire insuffisante pour le modèle, paire de langues non prise en charge) plutôt que de deviner.

Implémenté dans `src/main.js` (`applyFullPageOverlay`).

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

Jusqu'ici l'app fonctionnait avec une mise en forme générique (placeholder), sans lien avec les maquettes réelles du projet (`Lectio - App Shell.dc.html` et `Lectio - MVP Design.dc.html`). Repris dans `src/style.css` :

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
