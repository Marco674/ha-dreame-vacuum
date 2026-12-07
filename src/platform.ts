import type { API, Characteristic, DynamicPlatformPlugin, Logging, PlatformAccessory, PlatformConfig, Service } from 'homebridge';
import { PLATFORM_NAME, PLUGIN_NAME } from './settings';
import { DreameVacuumAccessory } from './accessory';
import { DreameVacuumDevice } from './device';
import { MiioTransport } from './protocol/miio';
import { MiCloud, MiCloudTransport } from './protocol/miCloud';
import { DreameAccountType, DreameCloud, DreameCloudTransport } from './protocol/dreameCloud';
import type { DreameTransport } from './protocol/types';

export interface RoomConfig {
  name: string;
  segmentId: number;
  repeats?: number;
}

export interface DeviceConfig {
  name: string;
  connection?: 'local' | 'xiaomi' | 'dreame' | 'mova' | 'trouver';
  ip?: string;
  token?: string;
  username?: string;
  password?: string;
  country?: string;
  deviceId?: string;
  useCloudForCommands?: boolean;
  pollInterval?: number;
  offAction?: 'dock' | 'pause' | 'stop';
  showDockSwitch?: boolean;
  showPauseSwitch?: boolean;
  showLocateSwitch?: boolean;
  showConsumables?: boolean;
  showErrorSensor?: boolean;
  showDockedSensor?: boolean;
  rooms?: RoomConfig[];
}

const VACUUM_MODEL = /\.vacuum\./;

export class DreameVacuumPlatform implements DynamicPlatformPlugin {
  readonly Service: typeof Service;
  readonly Characteristic: typeof Characteristic;
  private readonly cached = new Map<string, PlatformAccessory>();
  private readonly devices: DreameVacuumDevice[] = [];

  constructor(readonly log: Logging, readonly config: PlatformConfig, readonly api: API) {
    this.Service = api.hap.Service;
    this.Characteristic = api.hap.Characteristic;
    api.on('didFinishLaunching', () => void this.setup());
    api.on('shutdown', () => this.devices.forEach((d) => d.stop()));
  }

  configureAccessory(accessory: PlatformAccessory): void {
    this.cached.set(accessory.UUID, accessory);
  }

  private async setup(): Promise<void> {
    const configs = (this.config.devices ?? []) as DeviceConfig[];
    const used = new Set<string>();
    for (const cfg of configs) {
      if (!cfg?.name) {
        this.log.error('Chaque aspirateur doit avoir un nom');
        continue;
      }
      const uuid = this.api.hap.uuid.generate(`${PLUGIN_NAME}:${cfg.deviceId ?? cfg.ip ?? cfg.name}`);
      used.add(uuid);
      let accessory = this.cached.get(uuid);
      if (!accessory) {
        accessory = new this.api.platformAccessory(cfg.name, uuid);
        this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory]);
      }
      void this.startDevice(cfg, accessory);
    }
    const stale = [...this.cached.values()].filter((a) => !used.has(a.UUID));
    if (stale.length) {
      this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, stale);
    }
  }

  private async startDevice(cfg: DeviceConfig, accessory: PlatformAccessory, attempt = 0): Promise<void> {
    try {
      const { transport, model } = await this.createTransport(cfg);
      const interval = Math.max(5, cfg.pollInterval ?? (transport.name === 'local' ? 10 : 20)) * 1000;
      const device = new DreameVacuumDevice(this.log, cfg.name, transport, interval);
      if (model) {
        device.info.model = model;
      }
      this.devices.push(device);
      new DreameVacuumAccessory(this, accessory, device, cfg);
      await device.start();
    } catch (err) {
      const delay = Math.min(30 * 2 ** attempt, 600);
      this.log.error(`[${cfg.name}] Initialisation impossible : ${(err as Error).message} — nouvel essai dans ${delay}s`);
      setTimeout(() => void this.startDevice(cfg, accessory, attempt + 1), delay * 1000);
    }
  }

  private async createTransport(cfg: DeviceConfig): Promise<{ transport: DreameTransport; model?: string }> {
    const connection = cfg.connection ?? (cfg.token ? 'local' : 'dreame');
    const country = (cfg.country ?? 'eu').toLowerCase();

    if (connection === 'local') {
      if (!cfg.ip || !cfg.token) {
        throw new Error('Connexion locale : "ip" et "token" sont requis');
      }
      return { transport: new MiioTransport(cfg.ip, cfg.token) };
    }

    if (!cfg.username || !cfg.password) {
      throw new Error('Connexion cloud : "username" et "password" sont requis');
    }

    const pick = <T extends { did: string; name: string; model: string; mac?: string }>(list: T[]): T => {
      const vacuums = list.filter((d) => VACUUM_MODEL.test(d.model));
      const found = cfg.deviceId
        ? list.find((d) => d.did === String(cfg.deviceId) || d.mac?.toLowerCase() === String(cfg.deviceId).toLowerCase())
        : vacuums.find((d) => d.name === cfg.name) ?? vacuums[0];
      if (!found) {
        throw new Error(
          `Aucun aspirateur trouvé sur le compte. Appareils : ${list.map((d) => `${d.name} [${d.model}] did=${d.did}`).join(', ') || 'aucun'}`,
        );
      }
      if (!cfg.deviceId && vacuums.length > 1) {
        this.log.warn(
          `[${cfg.name}] Plusieurs aspirateurs sur le compte, "${found.name}" est utilisé. Renseigne "deviceId" parmi : ` +
            vacuums.map((d) => `${d.name}=${d.did}`).join(', '),
        );
      }
      this.log.info(`[${cfg.name}] Appareil cloud : ${found.name} (${found.model}, did ${found.did})`);
      return found;
    };

    if (connection === 'xiaomi') {
      const cloud = new MiCloud(this.log, cfg.username, cfg.password, country);
      const device = pick(await cloud.getDevices());
      if (!cfg.useCloudForCommands && device.token && (cfg.ip || device.localip)) {
        const ip = cfg.ip ?? device.localip!;
        this.log.info(`[${cfg.name}] Token récupéré depuis le cloud Xiaomi, connexion locale à ${ip}`);
        return { transport: new MiioTransport(ip, device.token), model: device.model };
      }
      return { transport: new MiCloudTransport(cloud, device.did), model: device.model };
    }

    const cloud = new DreameCloud(this.log, cfg.username, cfg.password, country, connection as DreameAccountType);
    const device = pick(await cloud.getDevices());
    return { transport: new DreameCloudTransport(cloud, device.did, device.bindDomain), model: device.model };
  }
}
