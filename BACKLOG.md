# Backlog

Idées et corrections à faire plus tard. Rien ici n'est lancé sans feu vert.

## À faire

- **Pièce où se trouve le robot pendant un nettoyage complet.** Aujourd'hui, Maison n'affiche la pièce en cours que quand on a lancé une seule pièce. Pour le reste, il faudrait lire en continu la carte « en direct » du robot (position + plan des pièces, envoyés par morceaux pendant le nettoyage) et la décoder, ce qui représente une grosse partie de l'intégration d'origine.

## Fait

- **Compatibilité Node.js 26** (0.2.0) — `engines.node` accepte `^26` ; validé sur le serveur en Node 26.14.
- **Import automatique des pièces depuis la carte du robot** (0.5.0) — bouton « Scanner les pièces » dans les réglages du plugin, proposé aussi à l'ajout d'un aspirateur.
- **Plusieurs étages** (0.5.0) — chaque carte enregistrée devient un étage dans Maison, avec ses pièces.
