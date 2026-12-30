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
| Logique et tracé | **Le Trait impossible** | Tracer une figure géométrique d'un seul trait, sans lever le doigt ni repasser sur un segment. |
| Puzzle | **Anneaux enchevêtrés** | Tourner les anneaux pour défaire les liens. |
| Quiz | **Le Grand Défi des devinettes** | Questions à choix de couleurs, classées par catégorie (amusantes, logique, pièges, animaux, objets, nature, réflexion, vocabulaire, calcul mental, culture générale, liens de famille) et par niveau (facile, intermédiaire, expert), avec administration des questions. |
| Puzzle spatial | **Le Défi des formes** | Assembler des pièces triangulaires dans la silhouette cible, en 60 secondes. |
| Rapidité | **Réflexe** | Annoncé, pas encore construit. |

## Comment jouer

- **Tester tout de suite** : « Tester le jeu maintenant, sans inscrits » lance Mon Correspondant avec des joueurs simulés. Chaque jeu du catalogue a aussi son bouton « Voir … », qui ouvre le **mode test** : joueurs fictifs (rapides, lents, sujets aux erreurs, déconnexions simulées…), réglages par jeu, écran central et téléphone d'un joueur, rapport de simulation.
- **Créer une partie** : « Créer une partie Mon Correspondant » génère un code de partie et sauvegarde la soirée dans le navigateur. La connexion des participants avec le code n'est pas encore construite : pour l'instant, la partie se joue en répétition avec des joueurs simulés.
- **Administrer** : « Gérer les devinettes » permet d'ajouter, approuver, corriger ou remplacer les questions du Grand Défi ; les figures du Trait impossible peuvent être validées une à une.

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
