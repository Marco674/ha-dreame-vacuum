import type { CharacteristicValue, PlatformAccessory, Service, WithUUID } from 'homebridge';
import { ERROR_NAMES, SUCTION_LEVELS } from './constants';
import type { DreameVacuumDevice } from './device';
import type { DeviceConfig, DreameVacuumPlatform } from './platform';

type ServiceType = WithUUID<typeof Service>;

const CONSUMABLES = [
  { key: 'mainBrush', prop: 'MAIN_BRUSH_LEFT', label: 'Brosse principale' },
  { key: 'sideBrush', prop: 'SIDE_BRUSH_LEFT', label: 'Brosse latérale' },
  { key: 'filter', prop: 'FILTER_LEFT', label: 'Filtre' },
  { key: 'mopPad', prop: 'MOP_PAD_LEFT', label: 'Serpillière' },
] as const;

/** Maps a DreameVacuumDevice to HomeKit services. */
export class DreameVacuumAccessory {
  private readonly C;
  private readonly S;
  private readonly fan: Service;
  private readonly battery: Service;
  private readonly used = new Set<Service>();
  private readonly updaters: Array<() => void> = [];

  constructor(
    private readonly platform: DreameVacuumPlatform,
    private readonly accessory: PlatformAccessory,
    private readonly device: DreameVacuumDevice,
    private readonly cfg: DeviceConfig,
  ) {
    this.C = platform.Characteristic;
    this.S = platform.Service;
    const { C, S } = this;

    const info = accessory.getService(S.AccessoryInformation)!;
    info
      .setCharacteristic(C.Manufacturer, 'Dreame')
      .setCharacteristic(C.Model, device.info.model ?? 'Robot Vacuum')
      .setCharacteristic(C.SerialNumber, cfg.deviceId ?? cfg.ip ?? 'Dreame');
    this.used.add(info);

    // --- Main control: a fan (on = cleaning, speed = suction level) ---
    this.fan = this.service(S.Fanv2, cfg.name, 'main');
    this.fan.getCharacteristic(C.Active).onSet((v) => this.run('marche/arrêt', () => this.setActive(v)));
    this.fan
      .getCharacteristic(C.RotationSpeed)
      .setProps({ minValue: 0, maxValue: 100, minStep: 25 })
      .onSet((v) => this.run('puissance', () => this.setSpeed(v)));
    this.fan.getCharacteristic(C.CurrentFanState);
    this.updaters.push(() => {
      const cleaning = this.device.isCleaning;
      this.fan.updateCharacteristic(C.Active, cleaning ? C.Active.ACTIVE : C.Active.INACTIVE);
      this.fan.updateCharacteristic(
        C.CurrentFanState,
        cleaning ? C.CurrentFanState.BLOWING_AIR : this.device.hasTask ? C.CurrentFanState.IDLE : C.CurrentFanState.INACTIVE,
      );
      if (this.device.suctionLevel !== undefined) {
        this.fan.updateCharacteristic(C.RotationSpeed, (this.device.suctionLevel + 1) * 25);
      }
    });

    // --- Battery ---
    this.battery = this.service(S.Battery, 'Batterie', 'battery');
    this.updaters.push(() => {
      const level = this.device.battery;
      if (level !== undefined) {
        this.battery.updateCharacteristic(C.BatteryLevel, level);
        this.battery.updateCharacteristic(
          C.StatusLowBattery,
          level <= 20 ? C.StatusLowBattery.BATTERY_LEVEL_LOW : C.StatusLowBattery.BATTERY_LEVEL_NORMAL,
        );
      }
      this.battery.updateCharacteristic(
        C.ChargingState,
        this.device.isCharging ? C.ChargingState.CHARGING : C.ChargingState.NOT_CHARGING,
      );
    });

    // --- Optional switches ---
    if (cfg.showDockSwitch !== false) {
      const dock = this.service(S.Switch, `${cfg.name} retour base`, 'dock');
      dock.getCharacteristic(C.On).onSet((v) =>
        this.run('retour à la base', () => (v ? this.device.returnToBase() : this.device.pause())),
      );
      this.updaters.push(() => dock.updateCharacteristic(C.On, this.device.isReturning));
    }

    if (cfg.showPauseSwitch) {
      const pause = this.service(S.Switch, `${cfg.name} pause`, 'pause');
      pause.getCharacteristic(C.On).onSet((v) =>
        this.run('pause', () => (v ? this.device.pause() : this.device.startOrResume())),
      );
      this.updaters.push(() => pause.updateCharacteristic(C.On, this.device.hasTask && this.device.isPaused));
    }

    if (cfg.showLocateSwitch !== false) {
      const locate = this.service(S.Switch, `${cfg.name} localiser`, 'locate');
      locate.getCharacteristic(C.On).onSet((v) => {
        if (v) {
          this.run('localiser', () => this.device.locate()).catch(() => undefined);
          setTimeout(() => locate.updateCharacteristic(C.On, false), 1500);
        }
      });
      locate.updateCharacteristic(C.On, false);
    }

    // --- Rooms ---
    for (const room of cfg.rooms ?? []) {
      if (!room?.name || room.segmentId === undefined) {
        continue;
      }
      const sw = this.service(S.Switch, room.name, room.mapId !== undefined ? `room-${room.mapId}-${room.segmentId}` : `room-${room.segmentId}`);
      sw.getCharacteristic(C.On).onSet((v) =>
        this.run(`nettoyage ${room.name}`, () =>
          v ? this.device.cleanSegments([Number(room.segmentId)], room.repeats ?? 1) : this.device.returnToBase(),
        ),
      );
      this.updaters.push(() =>
        sw.updateCharacteristic(C.On, this.device.hasTask && this.device.activeSegments.includes(Number(room.segmentId))),
      );
    }

    // --- Consumables (filter maintenance) ---
    if (cfg.showConsumables !== false) {
      for (const c of CONSUMABLES) {
        const subtype = `consumable-${c.key}`;
        // only expose consumables the device actually reports
        const existing = accessory.getServiceById(S.FilterMaintenance, subtype);
        let svc: Service | undefined = existing;
        const ensure = (): Service => {
          if (!svc) {
            svc = this.service(S.FilterMaintenance, c.label, subtype);
            svc.getCharacteristic(C.ResetFilterIndication).onSet(() =>
              this.run(`réinitialisation ${c.label}`, () => this.device.resetConsumable(c.key)),
            );
          }
          this.used.add(svc);
          return svc;
        };
        if (existing) {
          ensure();
        }
        this.updaters.push(() => {
          const left = this.device.state[c.prop];
          if (left === undefined) {
            return;
          }
          const s = ensure();
          s.updateCharacteristic(C.FilterLifeLevel, Math.max(0, Math.min(100, left)));
          s.updateCharacteristic(
            C.FilterChangeIndication,
            left <= 5 ? C.FilterChangeIndication.CHANGE_FILTER : C.FilterChangeIndication.FILTER_OK,
          );
        });
      }
    }

    // --- Sensors ---
    if (cfg.showDockedSensor) {
      const docked = this.service(S.ContactSensor, `${cfg.name} sur la base`, 'docked');
      this.updaters.push(() =>
        docked.updateCharacteristic(
          C.ContactSensorState,
          this.device.isDocked ? C.ContactSensorState.CONTACT_DETECTED : C.ContactSensorState.CONTACT_NOT_DETECTED,
        ),
      );
    }

    if (cfg.showErrorSensor) {
      const err = this.service(S.OccupancySensor, `${cfg.name} erreur`, 'error');
      let lastError = 0;
      this.updaters.push(() => {
        const code = this.device.error;
        if (code !== lastError && code !== 0) {
          this.platform.log.warn(`[${cfg.name}] Erreur ${code} : ${ERROR_NAMES[code] ?? 'inconnue'}`);
        }
        lastError = code;
        err.updateCharacteristic(
          C.OccupancyDetected,
          code !== 0 ? C.OccupancyDetected.OCCUPANCY_DETECTED : C.OccupancyDetected.OCCUPANCY_NOT_DETECTED,
        );
      });
    }

    // Remove services left over from a previous configuration
    for (const svc of [...accessory.services]) {
      const keep = this.used.has(svc) || CONSUMABLES.some((c) => svc.subtype === `consumable-${c.key}`);
      if (!keep) {
        accessory.removeService(svc);
      }
    }
    this.fan.setPrimaryService(true);

    device.on('update', () => this.refresh());
    device.on('unavailable', () => {
      // Signal "No Response" in the Home app
      const e = new this.platform.api.hap.HapStatusError(this.platform.api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE);
      this.fan.updateCharacteristic(C.Active, e);
    });
  }

  private service(type: ServiceType, name: string, subtype: string): Service {
    const { C } = this;
    let svc = this.accessory.getServiceById(type, subtype);
    if (!svc) {
      svc = this.accessory.addService(type, name, subtype);
      svc.addOptionalCharacteristic(C.ConfiguredName);
      svc.setCharacteristic(C.ConfiguredName, name);
    }
    svc.setCharacteristic(C.Name, name);
    this.used.add(svc);
    return svc;
  }

  private refresh(): void {
    if (this.device.info.model) {
      this.accessory.getService(this.S.AccessoryInformation)!.updateCharacteristic(this.C.Model, this.device.info.model);
    }
    if (this.device.info.firmware) {
      this.accessory
        .getService(this.S.AccessoryInformation)!
        .updateCharacteristic(this.C.FirmwareRevision, this.device.info.firmware);
    }
    for (const update of this.updaters) {
      try {
        update();
      } catch (err) {
        this.platform.log.debug('Erreur de mise à jour HomeKit', err);
      }
    }
  }

  private async setActive(value: CharacteristicValue): Promise<void> {
    const C = this.C;
    if (value === C.Active.ACTIVE) {
      if (!this.device.isCleaning) {
        await this.device.startOrResume();
      }
      return;
    }
    if (!this.device.hasTask && !this.device.isReturning) {
      return;
    }
    switch (this.cfg.offAction ?? 'dock') {
      case 'pause':
        await this.device.pause();
        break;
      case 'stop':
        await this.device.stopCleaning();
        break;
      default:
        await this.device.returnToBase();
    }
  }

  private async setSpeed(value: CharacteristicValue): Promise<void> {
    const speed = Number(value);
    if (speed <= 0) {
      // HomeKit sends 0 when the slider is dragged to the bottom: handled by Active
      return;
    }
    const level = Math.min(3, Math.max(0, Math.round(speed / 25) - 1));
    this.platform.log.info(`[${this.cfg.name}] Puissance d'aspiration : ${SUCTION_LEVELS[level]}`);
    await this.device.setSuctionLevel(level);
  }

  /** Runs a command, logging and translating failures into a HomeKit error. */
  private async run(label: string, fn: () => Promise<unknown>): Promise<void> {
    try {
      this.platform.log.info(`[${this.cfg.name}] Commande : ${label}`);
      await fn();
    } catch (err) {
      this.platform.log.error(`[${this.cfg.name}] Échec de la commande "${label}" : ${(err as Error).message}`);
      throw new this.platform.api.hap.HapStatusError(this.platform.api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE);
    }
  }
}
