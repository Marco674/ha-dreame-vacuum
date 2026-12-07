import type { API, Characteristic, DynamicPlatformPlugin, Logging, PlatformAccessory, PlatformConfig, Service } from 'homebridge';
import { PLATFORM_NAME, PLUGIN_NAME } from './settings';
import { DreameVacuumAccessory } from './accessory';
import { DreameVacuumDevice } from './device';
import { createTransport, DeviceConfig } from './connect';

export type { DeviceConfig, RoomConfig } from './connect';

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
      const { transport, model } = await createTransport(this.log, cfg);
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
}
