# THE ARENA

Plateforme de jeux de groupe en salle, en français. Observe, écoute, réfléchis, joue !

Le jeu tient dans un seul fichier, `index.html` : aucun outil de compilation, aucune dépendance. On peut l'ouvrir directement dans un navigateur, le servir avec le petit serveur inclus, ou le publier tel quel (par exemple avec GitHub Pages).

## Catalogue des jeux, par catégorie

| Catégorie | Jeu | Principe |
|---|---|---|
| Déduction et social | **Mon Correspondant** | Des paires secrètes s'échangent des indices ; chacun doit identifier son correspondant, le Grand Témoin parie sur les paires. |
| Observation | **L'Œil de Lynx** | Trois épreuves : Différences, Mémoire et Intrus. |
| Écoute | **Son Mystère** | Reconnaître des sons et répondre avant les autres. |
| Déduction et bluff | **L'Espion** | Tous connaissent le mot secret, sauf l'espion : indices, discussion, vote secret, dernière chance. Modes classique, double espion et expert. |
| Logique et tracé | **Le Trait impossible** | Tracer une figure géométrique d'un seul trait, sans lever le doigt ni repasser sur un segment. Partie de 3 manches exactement (Facile, Intermédiaire, Expert), puis la partie s'arrête et attend le prochain jeu ; « Terminer la session » (bouton visible chez l'animateur) met fin à la soirée, sans reprise possible. |
| Puzzle | **Anneaux enchevêtrés** | Tourner les anneaux pour défaire les liens. |
| Quiz | **Le Grand Défi des devinettes** | Questions à choix de couleurs, classées par catégorie (amusantes, logique, pièges, animaux, objets, nature, réflexion, vocabulaire, calcul mental, culture générale, liens de famille) et par niveau (facile, intermédiaire, expert), avec administration des questions. Banque côté serveur : 98 questions — 66 anciennes approuvées + 20 nouvelles devinettes de logique de Jean (2027-01-01) en attente d'approbation dans l'espace administrateur + 12 doublons refusés au nettoyage du 2027-01-01 (« pas de doublon : garder ce qui est mieux écrit et avec plus de logique » ; perdantes à l'état refusé, réapprouvables dans l'admin, nettoyage appliqué une seule fois aux états stockés, production Neon incluse) ; seules les questions approuvées sortent en partie, le serveur tire et mélange les 4 choix, et la correction avec explication s'affiche après chaque question (téléphones, TV, animateur). |
| Puzzle spatial | **Le Défi des formes** | Assembler des pièces triangulaires dans la silhouette cible, en 60 secondes. |
| Rapidité | **Réflexe** | Arrêter la voiture dans la zone d'arrêt, le plus précisément possible. |
| Mémoire et concentration | **Les 13 Boules** | Retourner les pierres dorées de 1 à 13 dans l'ordre ; une erreur et tout se retourne, on recommence à zéro. |
| Logique et déduction | **Le Code du cadenas** | Déduire un code secret (chiffres tous différents) à partir d'essais-indices : bien placés, mal placés, aucun correct. |

**Règle des parties (tous les jeux en direct)** : une partie compte exactement **3 manches**, puis le jeu s'arrête sur les résultats et l'animateur démarre un autre jeu dans la même session (participants et points conservés, aucun rescannage). Pour les jeux à niveaux, manche 1 **Facile**, manche 2 **Intermédiaire**, manche 3 **Expert/Difficile** — le niveau suit la manche automatiquement. L'Œil de Lynx et Son Mystère combinent rotation des 3 épreuves et progression des niveaux. Mon Correspondant n'a pas de niveaux : 3 manches, puis arrêt. Aucune 4e manche n'est possible (refus du serveur) ; relancer le même jeu via le menu repart à la manche 1. **Exception Devinettes (décision de Jean)** : l'animateur choisit le nombre de questions (1 à 30, défaut 10) et peut arrêter la partie à tout moment avec « Terminer la partie » ; difficulté par tiers (premier tiers Facile, deuxième Intermédiaire, dernier Expert), sans répéter une devinette dans la partie. **Exception 13 Boules (décision de Jean)** : une seule partie, sans limite de temps ; l'animateur met fin au jeu quand il le décide (« Terminer la partie (13 Boules) »), ou clôture automatique si tous les participants réussissent.

**Les 13 Boules** (règles de Jean, 2027-01-01) : grosses pierres plates à deux faces — face cachée dorée par défaut (couleur modifiable par l'administrateur, même couleur pour les 13), face retournée numérotée. **Boule 1 en haut, toute seule**, toujours à la même place ; les 12 autres en **trois rangées de quatre**, mélangées pour chaque participant (disposition secrète côté serveur), ordre obligatoire 1 à 13. Bonne boule : elle reste face visible. **Mauvaise boule : son numéro se montre à peine une seconde, puis toutes les boules retournent face cachée et on recommence à zéro, même disposition** (jeu de mémoire). **Aucune durée imposée** : l'animateur met fin au jeu selon son public ; clôture automatique si tous réussissent. Suivi animateur/TV : progression actuelle, meilleure progression, erreurs/recommencements, temps écoulé, jamais les positions. Barème proposé (à valider par Jean) : réussite complète = 200 pts + bonus rapidité jusqu'à 100 (décroît sur 10 minutes) + bonus précision jusqu'à 50 (−10 par erreur) ; arrêt par l'animateur = 10 pts par boule de la meilleure progression. Le maillon faible suit la partie comme pour les autres jeux.

**Le Code du cadenas** (nouveau jeu de Jean, 2027-01-01, d'après sa photo « Quel est le code du cadenas ? ») : un code secret à chiffres tous différents, des essais-indices affichés en grand sur la TV, les téléphones et chez l'animateur (pour chacun : chiffres corrects et bien placés, corrects mais mal placés, ou aucun correct, dans le style exact de la photo) ; le public déduit le code et chaque participant le valide sur son téléphone avec un pavé numérique — **une seule validation définitive** par manche. Partie de 3 manches : Facile (3 chiffres, 180 s), Intermédiaire (3 chiffres plus retors, sans indice « aucun correct », 240 s), Expert (4 chiffres, 300 s), puis arrêt sur les résultats et maillon faible comme les autres jeux. Banque côté serveur de **30 puzzles (10 par niveau) à solution unique vérifiée par programme exhaustive**, sans doublon, dont le puzzle de la photo de Jean (code 490, identifié) ; tirage aléatoire sans répétition dans la partie, solution côté serveur seulement jusqu'à la clôture, révélation + explication pas à pas de la déduction à la fin de chaque manche. Points : code exact = 100 / 150 / 200 selon le niveau + bonus rapidité jusqu'à 50 ; code faux = 20 points par chiffre bien placé ; pas de validation = 0. L'administrateur lit la banque (solution + explication) et peut désactiver/réactiver un puzzle, désactivations persistées dans la base (Neon en production, `data/cadenas.json` en local). Simulateur aligné avec puzzles générés et vérifiés à solution unique.

**Plans gratuit et premium (décision de Jean, 2027-01-01)** : le jeu est gratuit pour un animateur qui joue avec **10 participants maximum** par session ; au-delà, il doit payer un frais pour couvrir l'hébergement : **premium 5 $/mois ou 45 $/an** (modèle de Jean, prix modifiables par le propriétaire dans l'espace administrateur ; paiement en ligne plus tard). Le premium a une **date d'expiration** : le propriétaire peut l'accorder à la main pour 1 mois ou 1 an (prolongation depuis l'expiration en cours) ; expiré, le compte redevient gratuit automatiquement. Chaque compte a un plan stocké côté serveur (durable Neon) : `gratuit` par défaut, `premium` sinon, propriétaire illimité. Le plan n'est jamais lu depuis une requête d'utilisateur (même protection que le rôle). Limites du gratuit, réglables par le propriétaire dans l'espace administrateur (« Comptes et plans ») sans toucher au code : **10 participants par session** (le 11e est refusé avec un message clair ; une reconnexion ne compte jamais double ; chaises de Mon Correspondant limitées de la même façon) et **1 session active à la fois** (choix simple, à valider par Jean : terminer sa session avant d'en créer une autre). Premium : participants et sessions illimités. En attendant le paiement, le propriétaire bascule un compte en premium ou le remet gratuit à la main dans l'espace administrateur ; côté animateur, encadré plan au tableau de bord et à la page animateur, compteur « Participants : X/10 (plan gratuit) » pendant l'inscription, bouton « Passer au premium » expliquant que le paiement arrive bientôt.

## Comment jouer

- **Tester tout de suite** : « Tester le jeu maintenant, sans inscrits » lance Mon Correspondant avec des joueurs simulés. Chaque jeu du catalogue a aussi son bouton « Voir … », qui ouvre le **mode test** : joueurs fictifs (rapides, lents, sujets aux erreurs, déconnexions simulées…), réglages par jeu, écran central et téléphone d'un joueur, rapport de simulation.
- **Créer une partie** : « Créer une partie Mon Correspondant » génère un code de partie et sauvegarde la soirée dans le navigateur. La connexion des participants avec le code n'est pas encore construite : pour l'instant, la partie se joue en répétition avec des joueurs simulés.
- **Administrer** : « Gérer les devinettes » (espace administrateur, propriétaire seulement) permet de lire chaque question en entier, l'approuver, la refuser ou la modifier individuellement ; états et modifications persistent dans la base (Neon en production, `data/devinettes.json` en local). les figures du Trait impossible peuvent être validées une à une.

Les données (parties, devinettes, validations, progression des formes) sont conservées dans le navigateur de l'appareil (`localStorage`).

## Lancer en local

```bash
npm start
# puis ouvrir http://localhost:3000
```

Ou simplement ouvrir `index.html` dans un navigateur.

## Structure du projet

| Fichier | Rôle |
|---|---|
| `index.html` | Le jeu complet : accueil et catalogue, création de partie, les huit jeux, le mode test et l'administration. |
| `serveur.js` | Petit serveur statique sans dépendance (Node.js) pour jouer en local. |
| `package.json` | Métadonnées du projet et commande `npm start`. |
| `README.md` | Ce document. |

## État et prochaines étapes

- ✅ Huit jeux jouables en mode test / répétition avec joueurs simulés.
- ✅ Sauvegarde locale des parties, questions et progressions.
- ⏳ Connexion réelle des participants avec le code de partie (multijoueur en salle).
- ⏳ Jeu « Réflexe ».

## Architecture et plan

L'audit de l'existant et le plan d'organisation en 4 espaces
(administrateur, animateur, télévision, participant) sont dans
[`docs/AUDIT-ET-PLAN.md`](docs/AUDIT-ET-PLAN.md).

## Les 4 espaces (étape 1)

Une seule plateforme, quatre entrées : `/admin` (administrateur),
`/animateur` (contrôle des parties), `/tv` (écran public télévision),
`/jouer` (participant sur téléphone). L'accueil `/` permet de choisir
son espace. Vérification du serveur : `/api/sante`.


## Hébergement Internet (Render ou autre)

Le serveur écoute sur `PORT` (fourni par l'hébergeur). Attention : les
parties sont sauvegardées dans `data/parties.json`, sur le disque de la
machine. Sur Render en offre gratuite, ce disque est éphémère : chaque
redéploiement (par exemple après un nouvel envoi sur GitHub) et chaque
redémarrage efface les parties en cours, et les participants reçoivent
« Partie introuvable ». Pour une vraie soirée : créer la partie après le
dernier déploiement et ne rien pousser sur GitHub pendant la partie, ou
attacher un disque persistant et définir la variable `ARENA_DATA_DIR`
vers son chemin (par exemple `/var/data`).

## Stockage en dur (Neon Postgres) et inscription des participants

Par défaut, comptes et sessions vivent dans `data/comptes.json` et
`data/parties.json` (mode local / Wi-Fi sans Internet, aucun compte externe
requis). Sur un hébergeur au disque éphémère (Render gratuit), définir la
variable d'environnement **`DATABASE_URL`** avec la chaîne de connexion
d'une base Postgres durable (par exemple Neon, plan gratuit) : le serveur
crée alors la table `arena_etat(cle, valeur jsonb)`, y charge/sauvegarde
comptes, sessions de connexion et sessions Arena, et les données survivent
aux redéploiements. La chaîne de connexion est secrète : elle va uniquement
dans les réglages de l'hébergeur, jamais dans le code ni dans GitHub.
`/api/sante` indique le mode actif (`stockage: postgres-durable` ou
`fichier-local`). Sans `DATABASE_URL`, ou si la base est injoignable au
démarrage, le serveur continue en mode fichier local sans écraser la base.

Parcours animateur (libellés différenciés, décision de Jean) :
« Entrer comme animateur » = se connecter avec nom d'utilisateur et
mot de passe ; ensuite, « Créer un code pour commencer la partie » =
générer le code et le QR pour les participants. Inscription des
participants : à la création du code, l'écran
animateur est simple (invitation, code, QR, bouton « Mettre fin à
l'inscription ») et la télévision montre aussi le code et le QR. Dès que
l'animateur met fin à l'inscription, code et QR disparaissent des deux
écrans, l'invitation à commencer une partie apparaît, et aucun nouveau
participant ne peut entrer (refus côté serveur) jusqu'à ce que l'animateur
rouvre l'inscription. Un participant déjà inscrit peut toujours se
reconnecter avec le même appareil.

Connexion au compte : bouton « Se déconnecter » dans les espaces animateur
(première page, inscription, partie), administrateur et compte. Le cookie
de connexion est un cookie de session du navigateur (aucune durée de
30 jours) : fermer complètement le navigateur ferme la connexion, un
simple rechargement reste connecté. La page signale aussi sa fermeture au
serveur, qui invalide la connexion après un court délai de grâce si aucune
page du compte ne réapparaît (couvre les navigateurs de téléphone qui
restaurent les cookies). La session Arena en cours n'est jamais terminée
par une déconnexion ou une fermeture de page : elle reste vivante,
participants et points intacts, et reprenable après reconnexion
(encadré « Session en cours » ou « Mes sessions »).

## Maillon faible (après chaque partie)

Jeu collectif, pour l'animation : à la fin de chaque partie (page de
résultats), le serveur détermine le maillon faible — le moins de points
gagnés dans cette partie ; à égalité, le plus de temps total de
réponse/réalisation sur les manches (GO → réponse/validation, non-réponse
= temps plein de la manche). Candidat unique : désigné directement.
Égalité exacte (mêmes points, même temps) : l'animateur lance le vote en
public sur les téléphones — on vote pour **sauver** ; les plus sauvés sont
épargnés, le moins sauvé devient le maillon faible (l'animateur clôt le
vote et tranche en cas d'égalité des moins sauvés). Résultats du vote en
direct et en grand sur la télévision. Le désigné passe devant : danse,
chanson, défi du public ou défi écrit par l'animateur, puis « Défi
accompli » (ou « Passer »). L'historique des maillons faibles de chaque
jeu est conservé dans la session (durable avec Neon), visible chez
l'animateur et résumé sur la TV en fin de session. Avec un seul
participant, pas de maillon faible. Le simulateur (joueurs fictifs) ne
l'applique pas : c'est un moment d'animation en groupe réel.
