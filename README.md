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

- **Ventilateur** (accessoire principal) : allumé = nettoyage en cours ; la vitesse règle la puissance d'aspiration (25 % Silencieux, 50 % Standard, 75 % Fort, 100 % Turbo). Éteindre renvoie à la base (réglable avec `offAction` : `dock`, `pause` ou `stop`).
- **Batterie** : niveau, charge, batterie faible.
- **Interrupteurs** : retour base, localiser, pause (optionnel), **une pièce par interrupteur** (`rooms`).
- **Entretien** : brosse principale, brosse latérale, filtre, serpillière (si le robot les remonte), avec réinitialisation.
- **Capteurs optionnels** : « sur la base » (contact), « erreur » (occupation, pratique pour les notifications).

## Configuration

### Avec Homebridge UI (recommandé)

Ouvre les réglages du plugin (Plugins → Dreame Robot Vacuum → ⋮ → Plugin Config) :

1. **+ Ajouter un aspirateur**, puis choisis l'app que tu utilises (Dreamehome, Mi Home, MOVAhome, Trouver ou Local).
2. Saisis ton identifiant, ton mot de passe et la région, puis **Rechercher mes aspirateurs** : le plugin se connecte au compte et liste les robots trouvés.
3. **Ajouter** sur ton robot, puis règle ce qui doit apparaître dans l'app Maison et ajoute tes pièces.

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

### Trouver les ID de pièces (`segmentId`)

Les pièces sont numérotées 1, 2, 3… sur la carte du robot, dans l'ordre où l'app les a créées. Le plus simple : essayer un interrupteur et regarder quelle pièce part. (Dans Home Assistant avec l'intégration d'origine, ils sont visibles dans les attributs de l'entité `vacuum`.)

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
