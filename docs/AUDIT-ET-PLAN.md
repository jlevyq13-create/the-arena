# THE ARENA — Audit de l'existant et plan d'organisation

Audit réalisé le 2026-12-29 sur le fichier reçu (`index.html`, ~91 Ko, 12 scripts),
par rapport à l'architecture demandée : 4 espaces (administrateur, animateur,
télévision publique, participant téléphone), synchronisation temps réel,
fonctionnement Internet **et** Wi-Fi local sans Internet, code + QR code,
scores centralisés côté serveur, simulateur conservé.

## Ce qui existe déjà

### Pages / écrans présents
- **Accueil** : titre, catalogue des jeux par catégorie, accès mode test,
  création de partie, liste « Mes parties ».
- **Créer une partie** (Mon Correspondant) : nom de soirée + code généré
  (5 caractères alphanumériques), sauvegarde locale.
- **Salle** : code affiché en grand, bouton de test avec joueurs simulés.
  L'écran dit lui-même que la connexion des participants n'est pas construite.
- **Répétition Mon Correspondant** : partie complète jouable en solo contre
  des joueurs simulés (question du Grand Témoin, indices, verrouillage,
  révélation, classement).
- **Mode test / simulateur** : joueurs fictifs avec comportements variés
  (rapide, lent, erreurs, hasard, muet, coupure, retour, manuel), écran
  central + « téléphone » d'un joueur, démarrage/pause/reprise, réglages par
  jeu, rapports de simulation sauvegardés.
- **Administration des devinettes** : ajout, approbation, correction,
  remplacement, filtres, sauvegarde locale.
- **Validation des figures** du Trait impossible (ok / à corriger).
- **Le Défi des formes** : jeu complet avec progression sauvegardée.

### Jeux présents et jouables (en simulateur / répétition)
| Jeu | État |
|---|---|
| Mon Correspondant | Complet (répétition solo + version simulateur) |
| L'Œil de Lynx | 3 épreuves : Différences, Mémoire, Intrus |
| Son Mystère | Jouable, sons générés |
| L'Espion | Jouable, modes classique / double espion / expert |
| Le Trait impossible | Jouable au doigt, figures par niveau |
| Anneaux enchevêtrés | Jouable |
| Le Défi des formes | Jouable, 60 s, score partiel |
| Le Grand Défi des devinettes | Jouable + administration des questions |
| Réflexe | **Absent** (annoncé « Bientôt ») — le jeu de la voiture reste à construire |

Chaque jeu du simulateur expose déjà une interface commune
(`debut`, `attendus`, `vue` par joueur, `image` écran central, `valide`,
`bot`, `clore`, `bilan`) : c'est une excellente base pour brancher de vrais
téléphones sans réécrire les jeux.

## Ce qui manque ou est incomplet

### Les 4 espaces ne sont pas séparés
- **Administrateur** : partiel (devinettes, figures). Pas de tableau de bord,
  pas d'activation/désactivation des jeux, pas de gestion des catégories,
  niveaux, participants, statistiques ni paramètres généraux.
- **Animateur** : partiel (créer une partie, code). Pas de liste de
  participants connectés, pas d'acceptation/retrait, pas de contrôle d'une
  vraie partie (démarrer, pause, manche suivante, arrêter) hors simulateur.
- **Télévision publique** : absente comme espace distinct. L'« écran central »
  du simulateur en tient lieu, mais mélangé aux commandes.
- **Participant téléphone** : absent en réel. Le « téléphone de X » du
  simulateur en est le prototype. Pas d'entrée de code, pas de prénom,
  pas de salle d'attente.

### Connexion et synchronisation : absentes
- Aucun serveur de parties : `serveur.js` ne fait que servir les fichiers.
- Aucune communication temps réel (ni WebSocket ni équivalent).
- Le code de partie ne permet pas de rejoindre ; pas de QR code.
- Code actuel alphanumérique (5 caractères) alors que la spécification
  demande un **code numérique** unique.
- Sauvegarde uniquement dans le navigateur (`localStorage`) : pas de base
  centrale, pas de reprise multi-appareils, scores calculés côté client.

### Scores
- Calculés dans chaque jeu, côté navigateur. Pas de moteur central,
  pas de classement général persistant entre les jeux d'une soirée.

### Points de vigilance
- **Le Grand Défi des devinettes** ressemble à un quiz de connaissances,
  alors que la spécification dit que THE ARENA ne doit pas devenir un quiz
  de connaissances générales, et il n'apparaît pas dans le catalogue officiel
  (5 jeux + activités). Décision à prendre : le garder comme activité
  secondaire, le transformer, ou le retirer du catalogue principal.
- Les niveaux Facile / Intermédiaire / Expert existent dans plusieurs jeux,
  à vérifier jeu par jeu pour une progression réelle.

## Plan proposé (ordre de priorité de la spécification)

Principe technique : **une seule plateforme**, servie par le serveur Node
inclus, sans dépendance obligatoire à Internet. Le même serveur tourne sur
un ordinateur / mini-PC / Raspberry Pi en Wi-Fi local, ou sur Internet.
Temps réel par événements serveur (SSE) + actions HTTP, ou WebSockets si
nécessaire — dans les deux cas, aucun service externe requis.
Données des parties et scores : fichier/base côté serveur, source de vérité.

1. **Architecture et navigation** : accueil de choix d'espace, routes
   `/admin`, `/animateur`, `/tv`, `/jouer`, rôles étanches, les jeux
   existants restent accessibles en mode test.
2. **Espace administrateur** : tableau de bord, activation des jeux,
   catégories/niveaux, contenus (questions, figures, sons), paramètres.
3. **Espace animateur** : création de partie (jeu, niveau, manches),
   code numérique + QR, participants en direct, contrôles complets.
4. **Espace télévision** : affichage public seul (code, QR, chrono,
   progression, classement), lisible à distance, aucune commande.
5. **Espace participant** : rejoindre par QR/code + prénom, salle
   d'attente, instructions, réponses, points personnels.
6. **Connexion et synchronisation** : serveur central de parties,
   temps réel, déconnexions/reconnexions sans perte.
7. **Simulateur** : brancher les joueurs fictifs sur le même protocole
   que les vrais téléphones.
8. **Jeux** : vérifier chaque jeu dans les 4 espaces, construire Réflexe
   (voiture, 60 s, précision d'arrêt).
9. **Scores et classements** : moteur central, classement de soirée.
10. **Tests complets** : Internet et Wi-Fi local sans Internet.

Chaque étape : sauvegarde, rechargement, vérification réelle du
fonctionnement (pas seulement de l'interface) avant de passer à la suivante.
