# Savoir comment Lectio est utilisé (proposition, 26 déc. 2026)

Rien n'est installé. Le propriétaire tranche.

## Ce qu'on veut savoir

Combien d'ouvertures par jour, quelles pages amènent du monde, et ce qui tombe en panne.
Jamais : le nom ou le contenu d'un document, une langue lue, un cookie, un numéro qui suit une personne.

## À savoir avant de choisir

- L'accueil dit « rien n'est envoyé nulle part ». Compter, c'est envoyer un petit signal. Les documents restent sur l'appareil, mais la phrase
  devrait devenir plus précise, ou une ligne s'ajouter dans « Mentions et crédits ». C'est un texte du propriétaire : à décider avec lui.
- Lectio s'ouvre depuis l'appareil, même sans réseau. Compter les fichiers servis ne suffit donc pas : il faut un signal, et les
  ouvertures hors connexion ne seront pas comptées.

## Les deux chemins

| | A. Les chiffres de l'hébergeur (Vercel) | B. Un petit compteur à nous |
|---|---|---|
| Ce qu'on voit | Pages vues, visiteurs, pays, appareil, navigateur, site d'origine | Seulement ce qu'on choisit : jour, page, téléphone ou ordinateur, type d'erreur |
| Visiteurs différents | Oui : Vercel calcule un numéro de visiteur | Non : seulement des ouvertures |
| Erreurs | Pas d'office ; il faudrait envoyer un événement | Oui, une ligne de plus |
| Vie privée | Correcte, mais plus de données que nécessaire, chez Vercel | La meilleure : des totaux par jour, rien sur une personne |
| Travail | Très petit : l'activer, ajouter un script | Une petite fonction, un endroit où garder les totaux, des essais |
| Dans le bureau | Il faut confier au bureau une clé Vercel, qui peut ouvrir bien plus que Lectio | Par la prise, comme les autres outils |
| Prix | Gratuit dans une limite | Gratuit si l'on trouve une base gratuite |

## Ce qui reste à confirmer

- **Lu dans des résultats de recherche seulement** (26 déc. 2026, les pages de Vercel n'ont pas pu être ouvertes) : l'offre gratuite
  compterait 50 000 événements par mois, visibles pendant un mois. Au-delà, encore 3 jours de collecte puis 7 jours de pause, sans facture.
  Source à relire : vercel.com/docs/analytics/limits-and-pricing.
- **Pas vérifié du tout** : l'absence de cookie, et combien de temps vit le numéro de visiteur. **À lire avant d'activer** :
  vercel.com/docs/analytics/privacy-policy.
- Où garder les totaux de B. Les deux bases gratuites sont déjà prises par S2S et Scolaris. Les y mêler n'est pas souhaitable.
- L'offre actuelle de l'hébergeur est la gratuite, qui serait réservée à un usage personnel ou non commercial. Lectio, libre et gratuit,
  semble y entrer ; les conditions sont à relire si un outil devient payant.

## Recommandation : A pour commencer, réduit au minimum

Aujourd'hui, on ne sait même pas si dix ou mille personnes ouvrent Lectio. A répond vite, sans base à entretenir. On le règle ainsi :
l'adresse de la page sans ses paramètres, aucun événement sur les documents, et un réglage « Ne pas me compter ».
On regarde les chiffres chez Vercel, sans donner de clé au bureau.

Pour les erreurs, on garde ce qui existe : le rapport technique que la personne envoie elle-même (`api/report.js`).

On passe à B quand il y a une base pour Atmonde, ou si la limite gratuite est atteinte : les chiffres entrent alors dans le bureau par la prise.

## Ce que le propriétaire décide

1. A, B, ou rien.
2. La phrase sur la vie privée.
