import type { PlatformAccessory } from 'homebridge';
import type { DeviceConfig } from './connect';
import type { DreameVacuumDevice } from './device';
import type { DreameVacuumPlatform } from './platform';

/**
 * Plain HomeKit (HAP) switch « Nettoyer la station », published next to the Matter vacuum:
 * on = clean the station base / wash board (it stays on while the station cleans),
 * off = send the robot back to the station, which ends the cleaning.
 */
/** Names HomeKit accepts: letters, digits, spaces and simple punctuation, starting and ending with a letter or digit. */
const VALID_HOMEKIT_NAME = /^[\p{L}\p{N}](?:[\p{L}\p{N} '.,-]*[\p{L}\p{N}])?$/u;

/** Name of the switch accessory, valid for HomeKit. */
export function stationSwitchName(vacuumName: string): string {
  const clean = String(vacuumName ?? '')
    .replace(/[^\p{L}\p{N} '.,-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
  return `Nettoyer la station${clean ? ` ${clean}` : ''}`;
}

export class StationCleaningSwitch {
  private device?: DreameVacuumDevice;

  constructor(
    private readonly platform: DreameVacuumPlatform,
    private readonly accessory: PlatformAccessory,
    private readonly cfg: DeviceConfig,
  ) {
    const { Service: S, Characteristic: C } = platform;

    // HomeKit names: letters, digits, spaces and simple punctuation only, starting and ending with a letter or digit
    const name = stationSwitchName(cfg.name);
    if (accessory.displayName !== name) {
      accessory.displayName = name;
      platform.api.updatePlatformAccessories([accessory]);
    }

    accessory
      .getService(S.AccessoryInformation)!
      .setCharacteristic(C.Manufacturer, 'Dreame')
      .setCharacteristic(C.Model, 'Nettoyage de la station')
      .setCharacteristic(C.SerialNumber, `${cfg.deviceId ?? cfg.ip ?? 'Dreame'}-station`)
      .setCharacteristic(C.Name, name);

    // Keep only the switch (an accessory may come from the cache with older services)
    for (const svc of [...accessory.services]) {
      if (svc.UUID !== S.AccessoryInformation.UUID && !(svc.UUID === S.Switch.UUID && svc.subtype === 'station-cleaning')) {
        accessory.removeService(svc);
      }
    }
    let sw = accessory.getServiceById(S.Switch, 'station-cleaning');
    if (!sw) {
      sw = accessory.addService(S.Switch, name, 'station-cleaning');
      sw.addOptionalCharacteristic(C.ConfiguredName);
      sw.setCharacteristic(C.ConfiguredName, name);
    }
    sw.setCharacteristic(C.Name, name);
    // Keep a name chosen in the Home app, but replace one HomeKit would reject
    const configured = String(sw.getCharacteristic(C.ConfiguredName).value ?? '');
    if (!VALID_HOMEKIT_NAME.test(configured)) {
      sw.setCharacteristic(C.ConfiguredName, name);
    }
    if (!VALID_HOMEKIT_NAME.test(sw.displayName)) {
      sw.displayName = name;
    }
    const service = sw;

    // On = clean the station base / wash board; off = send the robot back to the station (ends the cleaning)
    service.getCharacteristic(C.On).onSet(async (value) => {
      const device = this.device;
      if (!device?.available) {
        throw new platform.api.hap.HapStatusError(platform.api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE);
      }
      try {
        if (value) {
          platform.log.info(`[${cfg.name}] Nettoyage de la station`);
          await device.startStationCleaning();
        } else {
          platform.log.info(`[${cfg.name}] Retour à la station`);
          await device.returnToBase();
        }
      } catch (err) {
        platform.log.error(`[${cfg.name}] Commande de la station impossible : ${(err as Error).message}`);
        // Put the switch back to the real state
        setTimeout(() => service.updateCharacteristic(C.On, device.stationCleaning), 500);
        throw new platform.api.hap.HapStatusError(platform.api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE);
      }
    });
    service.updateCharacteristic(C.On, false);
  }

  /** The switch follows the real station cleaning state. */
  attach(device: DreameVacuumDevice): void {
    this.device = device;
    const { Service: S, Characteristic: C } = this.platform;
    const service = this.accessory.getServiceById(S.Switch, 'station-cleaning')!;
    const refresh = () => service.updateCharacteristic(C.On, device.stationCleaning);
    device.on('update', refresh);
    if (device.available) {
      refresh();
    }
  }
}
