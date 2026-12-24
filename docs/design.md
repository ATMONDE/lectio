# Système de design de Lectio

**L'idée** : un livre annoté, dans la maison Atmonde. La page est **Nuit / Bleu onde / Blanc** ; le prune de Lectio ne reste que sur son icône (charte : dépôt `ATMONDE/atmonde`, `docs/marque/README.md`).

## Principes

1. **Chaque bouton important porte son nom**, en mots de tous les jours (« Traduire », « Mode lecture », « Mes documents »). Une icône seule est réservée aux gestes que tout le monde connaît (retour, fermer, corbeille, + et −) et garde un `aria-label` et un `title`.
2. **Une chose à faire par écran.** À l'accueil : ouvrir ou continuer. En lecture : la page, rien d'autre par-dessus. Aucune fenêtre ne s'ouvre d'elle-même.
3. **Les textes de présentation sont ceux du propriétaire** (« Lis dans leur langue. Comprends dans la tienne. », la phrase qui suit, les trois principes) : on ne les réécrit pas sans son accord.
4. **Une seule couleur d'accent**, le bleu onde, que le lecteur peut changer.
5. **Aucune couleur hors de `src/design/tokens.css`.** `tests/design.test.js` le vérifie, avec les contrastes de chaque thème et de chaque encre.

## Fondations

| | Jetons | Fichier |
|---|---|---|
| Couleurs | `--desk` bureau, `--surface`, `--page` papier, `--text`, `--text-muted`, `--rule`, `--accent` (aplats), `--accent-text` (écriture), `--danger`, `--ok` | `src/design/tokens.css` |
| Espaces (base 4) | `--s1` 4 · `--s2` 8 · `--s3` 12 · `--s4` 16 · `--s5` 24 · `--s6` 32 · `--s7` 48 · `--s8` 72 | `src/design/tokens.css` |
| Texte | `--t-micro` 11,5 · `--t-small` 13 · `--t-body` 14,5 · `--t-read` 16 · `--t-title` 24 · `--t-display` fluide | `src/design/tokens.css` |
| Rayons | `--radius-s` 6 · `--radius-m` 10 · `--radius-l` 16 | `src/design/tokens.css` |
| Mouvement | `--quick` 0,15 s · `--calm` 0,32 s · `--ease-out` ; « réduire les animations » respecté | les deux |

Polices (`src/fonts.css`, servies par Lectio) : **Newsreader** pour ce qui se lit, **Karla** pour l'interface, **DM Mono** pour les chiffres. Thèmes : clair, sépia, nuit ; cinq encres.

## Feuilles de style

Un fichier par partie de l'écran dans `src/styles/`, chargés dans cet ordre par `index.html` : `base`, `boutons`, `barre`, `accueil`, `lecteur`, `bulle`, `tiroir`, `dialogues`, `liseuse`, `revision`, `glossaire`, `animations`, `ecrans` (téléphone, doigt), `systeme` (composants communs), `outils` (barre d'outils, en dernier). Un nouveau fichier s'ajoute aussi à `APP_SHELL` (`sw.js`).

## Trois formats

| | Téléphone < 720 | Tablette 720–1179 | Ordinateur ≥ 1180 |
|---|---|---|---|
| Accueil | phrase, bouton « Ouvrir un document », Reprendre, Mes autres documents | idem | idem, exemple à droite à la première visite |
| Lecteur | titre et langues en haut ; cinq outils nommés en bas ; pastille des pages | outils en haut, réglette (pages, mot/phrase, zoom, vues) | idem, et **marge vivante** (≥ 1280) |
| Bulle, réglages, fenêtres | feuille en bas d'écran | près du mot / tiroir | près du mot / tiroir |
| Cibles | 40 px au moins | 40 px au moins | 36 px |

## Composants propres à Lectio

- **Les outils** (`.tools`, `src/styles/outils.css`) : les mêmes boutons en haut ou en bas ; `src/phone-layout.js` les déplace.
- **Une ligne de document** (`src/document-list.js`) : la même à l'accueil et dans le tiroir.
- **La marge vivante** (`.margin-notes`, `src/kept-marks.js`) : les passages gardés, traduits, à la hauteur de leur ligne.
- **La bulle**, **la réglette**, **la liseuse**.
- **La barre des résultats** (`.hit-nav`, `src/hit-nav.js`) : d'un mot trouvé au suivant.
- Réglages : `row(icône, nom, commande, infobulle)` et `tile(...)` dans `src/settings-panel.js`.

## Ajouter une icône

Un `<symbol id="i-nom" viewBox="0 0 24 24">` dans `index.html` : trait, bouts ronds, aucun remplissage (sauf état actif). Puis `icon("nom")`.
