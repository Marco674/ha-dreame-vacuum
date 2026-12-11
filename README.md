# homebridge-dreame-robot-vacuum

Plugin [Homebridge](https://homebridge.io) pour les aspirateurs robots **Dreame** ajoutés dans l'app **Dreamehome**.
Portage en TypeScript de la partie « contrôle » de l'intégration Home Assistant [Tasshack/dreame-vacuum](https://github.com/Tasshack/dreame-vacuum) (mêmes protocoles et mêmes identifiants MIoT).

## Connexion

Le plugin se connecte au robot par le **cloud Dreamehome** : il faut l'identifiant et le mot de passe du compte Dreamehome, et la région du serveur (« Europe » en France). La connexion locale (IP + token), le cloud Xiaomi Mi Home et les comptes MOVAhome / Trouver ne sont plus pris en charge.

## Ce qui apparaît dans l'app Maison

### Mode Matter (par défaut) : un vrai aspirateur

L'aspirateur apparaît comme un **aspirateur robot** dans Maison (iOS 18.4 ou plus récent) :

- **Démarrer / pause / reprendre / retour à la base**, avec l'état réel (nettoyage, en pause, retour, en charge, sur la base, erreur).
- **Pièces et étages** : importées depuis la carte du robot (ou saisies à la main), elles apparaissent dans Maison ; tu choisis lesquelles nettoyer avant de lancer. Si le robot a plusieurs cartes (étages), chaque étage apparaît avec ses pièces ; un lancement ne peut concerner que les pièces d'un seul étage.
- **Modes de nettoyage** : aspiration (Silencieux, Standard, Intense, Max, comme dans l'app Dreame) et, si ton robot a une serpillière, « Serpillière », « Aspiration + serpillière » et « Serpillière après aspiration ». Maison n'affiche pas ces noms : il construit ses propres choix à partir des étiquettes Matter. Tu y vois « Aspirer », « Laver », « Aspirer et laver » et « Nettoyage en profondeur » (= serpillière après aspiration) ; les niveaux d'aspiration apparaissent comme intensités d'« Aspirer » (Silencieux, Automatique, Max…). Après une mise à jour qui change ces modes, il peut falloir retirer l'aspirateur de Maison et le rajouter pour que Maison relise la liste. Le plugin détecte tout seul les modes que ton robot accepte :
  - robot avec station qui relève la serpillière (L10s Ultra, L20, X30, X40…) : les 4 modes ;
  - robot avec station de lavage sans relevage : serpillière, ou aspiration + serpillière (pour aspirer seul, retire la serpillière) ;
  - robot sans station avec réservoir d'eau : aspiration, serpillière, ou les deux.
- **Lavage** : sous « Laver », Maison propose 3 intensités (Silencieux, Automatique, Max) ; chacune règle l'humidité de la serpillière sur une valeur que tu choisis dans les réglages du plugin (par défaut 6, 16 et 26 sur 32).
- **Batterie** et **erreurs** : chaque code d'erreur Dreame est traduit vers l'erreur Matter correspondante (robot coincé, bac à poussière plein ou absent, réservoir d'eau propre vide ou absent, réservoir d'eau sale plein ou absent, serpillière absente, batterie faible, roues ou brosse bloquées, capteur de navigation masqué, zone inaccessible, base introuvable). Les autres erreurs sont transmises comme erreur du fabricant, avec le texte Dreame.
- **Identifier** fait sonner le robot (« localiser »).

L'usure des consommables (brosses, filtre, serpillière) n'apparaît pas dans Maison : Matter ne la prévoit pas pour un aspirateur. Elle reste visible avec le bouton **Tester** des réglages du plugin.

Apple n'accepte les aspirateurs que via **Matter** : il faut **Homebridge 2**. Le plugin tourne dans **son propre bridge** (bridge enfant), avec Matter limité à l'aspirateur et **sans HomeKit classique (HAP)**. Ton bridge principal ne change pas.

Ce bridge est configuré automatiquement quand tu enregistres les réglages du plugin dans Homebridge UI (bouton **Activer** si le bandeau l'indique). Il reçoit son propre code d'appairage HomeKit, tiré au hasard, utile seulement pour les éléments HomeKit classiques (interrupteur « Nettoyer la station », mode classique). Sans Homebridge UI, ajoute ce bloc dans la configuration de la plateforme `DreameRobotVacuum` (choisis ton propre `pin`) :

```json
"_bridge": {
  "username": "0E:12:34:56:78:9A",
  "port": 52300,
  "pin": "482-91-573",
  "name": "Dreame Robot Vacuum",
  "hap": { "enabled": false },
  "matter": { "externalsOnly": true, "enabled": false }
}
```

Au redémarrage, Homebridge publie l'aspirateur comme un appareil Matter indépendant et affiche son **code d'appairage** dans les logs. Dans Maison : « Ajouter un accessoire » → « Plus d'options » → saisir le code.

Si Matter n'est pas activé, l'aspirateur n'est pas publié et les logs expliquent quoi faire (plus de repli automatique sur HomeKit classique).

### Mode classique (`"homekitType": "classic"`)

L'ancien affichage, uniquement si tu le choisis (Homebridge 1.x par exemple) ; l'écran de réglages réactive alors HomeKit (HAP) sur le bridge du plugin : un **ventilateur** (allumé = nettoyage, vitesse = puissance), la batterie, des interrupteurs (retour base, localiser, pause, une pièce par interrupteur), l'entretien des consommables et des capteurs optionnels.

## Configuration

### Avec Homebridge UI (recommandé)

Ouvre les réglages du plugin (Plugins → Dreame Robot Vacuum → ⋮ → Plugin Config) :

1. **+ Ajouter un aspirateur**.
2. Saisis ton identifiant, ton mot de passe et la région, puis **Rechercher mes aspirateurs** : le plugin se connecte au compte et liste les robots trouvés.
3. **Ajouter** sur ton robot.
4. Étape **Pièces** : **Scanner les pièces du robot** lit les pièces enregistrées sur sa carte ; **Utiliser ces pièces** les enregistre (ou **Plus tard**).
5. Les **réglages** de l'aspirateur s'ouvrent : apparence dans Maison, intensités de lavage, pièces, etc.

Les changements sont enregistrés directement ; redémarre Homebridge pour les appliquer.

Chaque aspirateur de la liste a :

- une rangée de boutons de **configuration** : **Tester** (se connecte au robot et affiche son état, sa batterie et l'usure des consommables), **Scanner les pièces**, **Réglages** et **Supprimer** (deux clics pour confirmer) ;
- en dessous, une ligne **Robot** avec le bouton **Lavage et station**, qui ouvre le panneau de pilotage décrit plus bas.

### À la main (config.json)

```json
{
  "platform": "DreameRobotVacuum",
  "devices": [
    {
      "name": "Aspirateur",
      "username": "moi@example.com",
      "password": "••••••",
      "country": "eu",
      "rooms": [
        { "name": "Salon", "segmentId": 1 },
        { "name": "Cuisine", "segmentId": 3, "repeats": 2 }
      ]
    }
  ]
}
```

Si le compte contient plusieurs aspirateurs, les `did` sont listés dans les logs au démarrage : renseigne `deviceId`.

### Lavage et station

Le bouton **Lavage et station** (ligne **Robot** de chaque aspirateur) ouvre un panneau qui agit directement sur le robot, comme l'app Dreame.

**Lavage** (en haut du panneau) : lit et règle, puis **Appliquer au robot** :

- **l'humidité de la serpillière**, de 1 à 32 (32 = le plus humide) ;
- **la fréquence de lavage de la serpillière en m²** (robots avec station de lavage).

Comme dans l'app Dreame, une humidité au-dessus de 26 limite la fréquence à 20 m². Si la station est réglée pour laver « par pièce » ou « intelligent », la valeur en m² n'est utilisée qu'en mode « par surface » (ce choix se fait dans l'app Dreame).

**Station** (en bas du panneau, fais défiler si besoin) :

- **Laver les serpillières** (ou reprendre un lavage en pause) ;
- **Vider le bac** à poussière (station de vidage) ;
- **Nettoyer la base de la station** (base et plaque de lavage ; le robot doit être sur la station), avec un bouton pour arrêter ce nettoyage.

Pour laver les serpillières ou vider le bac, si le robot n'est pas sur la station, il y retourne d'abord.

Pendant le nettoyage de la base, Maison continue d'afficher l'aspirateur sur la base. Pour lancer ce nettoyage depuis Maison (ou une automatisation), coche **Interrupteur HomeKit « Nettoyer la station »** dans les réglages de l'aspirateur : le plugin publie alors un interrupteur classique (allumé = nettoyage de la station, il reste allumé pendant ce nettoyage ; éteint = retour du robot à la station). Il passe par HomeKit classique : ajoute une fois le bridge « Dreame Robot Vacuum » dans Maison, avec le code affiché dans Homebridge UI.

### Pièces

Dans les réglages du plugin, le bouton **Scanner les pièces** lit les cartes enregistrées sur le robot et propose leurs pièces (noms et numéros), étage par étage. **Utiliser ces pièces** remplace la liste ; le nombre de passages déjà réglé est conservé.

À la main, chaque pièce a un numéro (`segmentId`) : 1, 2, 3… dans l'ordre où l'app Dreame les a créées.

## Limites par rapport à l'intégration Home Assistant

- Pas de carte dans Maison : Matter n'en prévoit pas pour un aspirateur.
- Pendant un nettoyage complet, Maison n'affiche pas la pièce où se trouve le robot (seulement quand une seule pièce a été lancée).
- Pas de push MQTT : l'état est interrogé toutes les 20 s — `pollInterval`.
- Les réglages avancés de l'app Dreame (lavage « par pièce » ou « intelligent », eau chaude, séchage, serpillière extensible…) ne sont pas repris : seuls l'humidité, la fréquence en m² et les commandes de la station le sont, dans le panneau **Lavage et station**.

## Développement

```bash
npm install
npm run build
```

Licence MIT — basé sur le travail de [Tasshack](https://github.com/Tasshack/dreame-vacuum).
