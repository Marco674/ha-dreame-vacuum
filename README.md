# homebridge-dreame-robot-vacuum

Plugin [Homebridge](https://homebridge.io) pour les aspirateurs robots **Dreame**, **MOVA**, **Trouver** et les Xiaomi basés sur Dreame.
Portage en TypeScript de la partie « contrôle » de l'intégration Home Assistant [Tasshack/dreame-vacuum](https://github.com/Tasshack/dreame-vacuum) (mêmes protocoles et mêmes identifiants MIoT).

## Connexions possibles

| `connection` | Pour qui | Ce qu'il faut |
|---|---|---|
| `dreame` | Robot ajouté dans l'app **Dreamehome** | identifiant + mot de passe + région |
| `mova` / `trouver` | Apps MOVAhome / Trouver | identifiant + mot de passe + région |
| `xiaomi` | Robot ajouté dans **Mi Home** | identifiant + mot de passe + région. Le token est récupéré dans le cloud puis le robot est piloté **en local** (ou via le cloud avec `useCloudForCommands`) |
| `local` | Token déjà connu | `ip` + `token` (32 caractères hex) |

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

Apple n'accepte les aspirateurs que via **Matter** : il faut **Homebridge 2**. Le plugin tourne dans **son propre bridge** (bridge enfant), avec Matter limité à l'aspirateur et **sans HomeKit classique (HAP)**. Ton bridge principal ne change pas.

Ce bridge est configuré automatiquement quand tu enregistres les réglages du plugin dans Homebridge UI (bouton **Activer** si le bandeau l'indique). Sans Homebridge UI, ajoute ce bloc dans la configuration de la plateforme `DreameRobotVacuum` :

```json
"_bridge": {
  "username": "0E:12:34:56:78:9A",
  "port": 52300,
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

1. **+ Ajouter un aspirateur**, puis choisis l'app que tu utilises (Dreamehome, Mi Home, MOVAhome, Trouver ou Local).
2. Saisis ton identifiant, ton mot de passe et la région, puis **Rechercher mes aspirateurs** : le plugin se connecte au compte et liste les robots trouvés.
3. **Ajouter** sur ton robot, puis choisis l'apparence dans Maison (aspirateur Matter ou classique) et ajoute tes pièces.

Chaque aspirateur a un bouton **Tester** qui se connecte au robot et affiche son état, sa batterie et l'usure des consommables. Les changements sont enregistrés directement ; redémarre Homebridge pour les appliquer.

### À la main (config.json)

```json
{
  "platform": "DreameRobotVacuum",
  "devices": [
    {
      "name": "Aspirateur",
      "connection": "dreame",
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

Si le compte contient plusieurs aspirateurs, les `did` sont listés dans les logs au démarrage : renseignez `deviceId`.

### Lavage : humidité et fréquence

Le bouton **Lavage** de chaque aspirateur, dans les réglages du plugin, lit et règle directement dans le robot (comme l'app Dreame) :

- **l'humidité de la serpillière**, de 1 à 32 (32 = le plus humide) ;
- **la fréquence de lavage de la serpillière en m²** (robots avec station de lavage).

Comme dans l'app Dreame, une humidité au-dessus de 26 limite la fréquence à 20 m².

Le même panneau propose **Nettoyer la base de la station** (base et plaque de lavage), comme dans l'app Dreame. Le robot doit être sur la station ; un second bouton arrête le nettoyage en cours. Pendant ce nettoyage, Maison continue d'afficher l'aspirateur sur la base. Pour le lancer depuis Maison (ou une automatisation), coche **Interrupteur HomeKit « Nettoyer la station »** dans les réglages de l'aspirateur : le plugin publie alors un interrupteur classique (allumé = nettoyage de la station, il reste allumé pendant ce nettoyage ; éteint = retour du robot à la station). Il passe par HomeKit classique : ajoute une fois le bridge « Dreame Robot Vacuum » dans Maison, avec le code affiché dans Homebridge UI. Si la station est réglée pour laver « par pièce » ou « intelligent », la valeur en m² n'est utilisée qu'en mode « par surface » (ce choix se fait dans l'app Dreame).

### Pièces

Dans les réglages du plugin, le bouton **Importer les pièces** lit les cartes enregistrées sur le robot et propose leurs pièces (noms et numéros), étage par étage. **Utiliser ces pièces** remplace la liste ; le nombre de passages déjà réglé est conservé. Il faut une connexion cloud (Dreamehome, MOVAhome, Trouver ou Mi Home) : les cartes ne sont disponibles que par le cloud.

À la main, chaque pièce a un numéro (`segmentId`) : 1, 2, 3… dans l'ordre où l'app Dreame les a créées.

## Limites par rapport à l'intégration Home Assistant

- Pas de carte (le décodage des cartes Dreame est très volumineux et HomeKit ne sait pas les afficher).
- Pas de push MQTT : l'état est interrogé toutes les 10 s (local) ou 20 s (cloud) — `pollInterval`.
- Xiaomi : si le compte demande une vérification 2FA, l'URL est affichée dans les logs ; validez-la dans un navigateur puis redémarrez Homebridge.
- Les réglages avancés (mode serpillière, station, etc.) ne sont pas exposés : HomeKit n'a pas de service « aspirateur ».

## Développement

```bash
npm install
npm run build
```

Licence MIT — basé sur le travail de [Tasshack](https://github.com/Tasshack/dreame-vacuum).
