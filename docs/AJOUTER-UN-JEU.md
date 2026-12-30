# Ajouter un jeu ou un quiz à THE ARENA

Le catalogue est extensible sans reconstruire l'application.

## 1. Déclarer le jeu
Dans l'espace administrateur, « Ajouter un jeu ou un quiz » : nom + catégorie.
Le jeu apparaît au catalogue avec le statut « Bientôt » et peut être
activé/désactivé comme les autres.

## 2. Brancher son module
Chaque jeu est un module qui expose la même interface que les jeux existants :

- `nom` : nom affiché
- `R` : réglages (niveau, nombre de manches, durée…)
- `reglages` : options proposées à l'animateur
- `debut(S)` : préparer une partie (état `S`, joueurs `S.J`)
- `attendus(S)` : identifiants des joueurs dont on attend une réponse
- `vue(S, i)` : ce que voit le téléphone du joueur `i` (jamais les secrets des autres)
- `image(S)` : ce qu'affiche l'écran public télévision (aucune commande, aucun secret)
- `ecran(S)` : résumé pour l'animateur
- `valide(S, i, v)` : valider la réponse `v` du joueur `i`
- `bot(S, p)` : réponse d'un joueur simulé (simulateur)
- `clore(S)` : fermer la manche, calculer les points, passer à la suite
- `bilan(S)` : classement final

## 3. L'enregistrer
Ajouter le module au catalogue (`JEUX` dans `index.html`) et au simulateur.
Le même module servira ensuite aux vrais téléphones via la synchronisation :
le serveur reste la référence pour les scores.
