# Backlog

Idées et corrections à faire plus tard. Rien ici n'est lancé sans feu vert.

## À faire

- **Compatibilité Node.js 26** — Homebridge affiche :
  « The plugin "homebridge-dreame-robot-vacuum" requires a Node.js version of ^18.20.4 || ^20.15.1 || ^22 || ^24 which does not satisfy the current Node.js version of v26.14.0 ».
  - Statut : la ligne `engines.node` de `package.json` accepte déjà `^26` dans la version 0.2.0 (faite pendant la refonte de l'interface, avant cette demande ; commit local, pas encore poussé). Reste à valider : tester le plugin sous Node 26 sur le serveur, puis publier.

- **Import automatique des pièces depuis la carte du robot** (noms et numéros) au lieu de les saisir à la main, et position du robot pendant un nettoyage complet. Nécessite de télécharger et décoder la carte Dreame (connexion cloud uniquement).
- **Plusieurs étages** : un plan Matter par carte, avec ses pièces.
