import type { API, Characteristic, DynamicPlatformPlugin, Logging, MatterAccessory, PlatformAccessory, PlatformConfig, Service } from 'homebridge';
import { PLATFORM_NAME, PLUGIN_NAME } from './settings';
import { DreameVacuumAccessory } from './accessory';
import { DreameVacuumDevice } from './device';
import { createTransport, DeviceConfig } from './connect';
import { MatterVacuum, MatterVacuumContext } from './matterAccessory';
import { StationCleaningSwitch, stationSwitchName } from './stationSwitch';

export type { DeviceConfig, RoomConfig } from './connect';

export class DreameVacuumPlatform implements DynamicPlatformPlugin {
  readonly Service: typeof Service;
  readonly Characteristic: typeof Characteristic;
  private readonly cached = new Map<string, PlatformAccessory>();
  private readonly cachedMatter = new Map<string, MatterAccessory>();
  private readonly devices: DreameVacuumDevice[] = [];
  /**
   * The vacuum is an external Matter accessory: ask Homebridge to hand back its cache (context with the
   * detected cleaning modes). Never unregister one that is still configured: that would erase its pairing.
   */
  readonly restoreExternalMatterAccessories = true;

  constructor(readonly log: Logging, readonly config: PlatformConfig, readonly api: API) {
    this.Service = api.hap.Service;
    this.Characteristic = api.hap.Characteristic;
    api.on('didFinishLaunching', () => void this.setup());
    api.on('shutdown', () => this.devices.forEach((d) => d.stop()));
  }

  configureAccessory(accessory: PlatformAccessory): void {
    this.cached.set(accessory.UUID, accessory);
  }

  configureMatterAccessory(accessory: MatterAccessory): void {
    this.cachedMatter.set(accessory.UUID, accessory);
  }

  /**
   * Stable key of a vacuum, used to build its accessory UUIDs. Never change how it is computed: a new UUID makes
   * the previous Matter accessory look removed, and unregistering it erases its pairing. `ip` is kept for configs
   * written before local connections were dropped.
   */
  private deviceKey(cfg: DeviceConfig): string {
    return String(cfg.deviceId ?? (cfg as { ip?: string }).ip ?? cfg.name);
  }

  private async setup(): Promise<void> {
    const configs = (this.config.devices ?? []) as DeviceConfig[];
    const usedHap = new Set<string>();
    const usedMatter = new Set<string>();
    const matterOn = typeof this.api.isMatterEnabled === 'function' && this.api.isMatterEnabled() && Boolean(this.api.matter);

    for (const cfg of configs) {
      if (!cfg?.name) {
        this.log.error('Chaque aspirateur doit avoir un nom');
        continue;
      }
      const key = this.deviceKey(cfg);

      if ((cfg.homekitType ?? 'matter') === 'matter') {
        if (matterOn) {
          const uuid = this.api.hap.uuid.generate(`${PLUGIN_NAME}:matter:${key}`);
          // Marked as used before registering: a failed registration must not lead to unregistering it (pairing loss)
          usedMatter.add(uuid);
          const vacuum = new MatterVacuum(this.api, this.log, cfg, uuid, this.cachedMatter.get(uuid)?.context as MatterVacuumContext | undefined);
          try {
            await this.api.matter!.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [vacuum.build()]);
            this.log.info(
              `[${cfg.name}] Publié comme aspirateur Matter : ajoute-le dans l'app Maison avec son code d'appairage (Homebridge UI → Accessoires / logs).`,
            );
          } catch (err) {
            this.log.error(`[${cfg.name}] Publication Matter impossible : ${(err as Error).message}`);
            continue;
          }
          // Optional plain HomeKit switch to clean the station (needs HAP on the plugin bridge)
          let stationSwitch: StationCleaningSwitch | undefined;
          if (cfg.showStationCleaningSwitch) {
            if (typeof this.api.isHapEnabled === 'function' && !this.api.isHapEnabled()) {
              this.log.warn(
                `[${cfg.name}] Interrupteur « Nettoyer la station » : HomeKit (HAP) est désactivé pour ce bridge. ` +
                  'Enregistre les réglages du plugin dans Homebridge UI pour le réactiver, puis redémarre.',
              );
            } else {
              const switchUuid = this.api.hap.uuid.generate(`${PLUGIN_NAME}:station-switch:${key}`);
              usedHap.add(switchUuid);
              let accessory = this.cached.get(switchUuid);
              if (!accessory) {
                accessory = new this.api.platformAccessory(stationSwitchName(cfg.name), switchUuid);
                this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory]);
              }
              stationSwitch = new StationCleaningSwitch(this, accessory, cfg);
            }
          }
          void this.startDevice(cfg, (device) => {
            vacuum.attach(device);
            stationSwitch?.attach(device);
          });
          continue;
        }
        this.log.error(
          `[${cfg.name}] Matter n'est pas activé pour ce plugin : l'aspirateur n'est pas publié. ` +
            'Ouvre les réglages du plugin dans Homebridge UI et clique sur « Enregistrer » : le plugin se met alors dans son propre bridge ' +
            "avec Matter activé (aspirateur seul, sans HomeKit classique). Redémarre ensuite Homebridge. " +
            'Pour l\'ancien affichage ventilateur + interrupteurs, choisis plutôt « Classique » dans les réglages.',
        );
        continue;
      }

      if (typeof this.api.isHapEnabled === 'function' && !this.api.isHapEnabled()) {
        this.log.error(
          `[${cfg.name}] Mode classique choisi, mais HomeKit (HAP) est désactivé pour ce bridge : réenregistre les réglages du plugin dans Homebridge UI pour le réactiver.`,
        );
        continue;
      }
      const uuid = this.api.hap.uuid.generate(`${PLUGIN_NAME}:${key}`);
      usedHap.add(uuid);
      let accessory = this.cached.get(uuid);
      if (!accessory) {
        accessory = new this.api.platformAccessory(cfg.name, uuid);
        this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory]);
      }
      const hapAccessory = accessory;
      void this.startDevice(cfg, (device) => new DreameVacuumAccessory(this, hapAccessory, device, cfg));
    }

    // Remove accessories that are no longer configured (or moved from classic to Matter)
    const staleHap = [...this.cached.values()].filter((a) => !usedHap.has(a.UUID));
    if (staleHap.length) {
      this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, staleHap);
    }
    const staleMatter = [...this.cachedMatter.values()].filter((a) => !usedMatter.has(a.UUID));
    if (staleMatter.length && this.api.matter) {
      try {
        await this.api.matter.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, staleMatter);
      } catch (err) {
        this.log.debug('Nettoyage Matter :', (err as Error).message);
      }
    }
  }

  private async startDevice(cfg: DeviceConfig, bind: (device: DreameVacuumDevice) => void, attempt = 0): Promise<void> {
    try {
      const { transport, model } = await createTransport(this.log, cfg);
      const interval = Math.max(5, cfg.pollInterval ?? 20) * 1000;
      const device = new DreameVacuumDevice(this.log, cfg.name, transport, interval);
      if (model) {
        device.info.model = model;
      }
      this.devices.push(device);
      bind(device);
      await device.start();
    } catch (err) {
      const delay = Math.min(30 * 2 ** attempt, 600);
      this.log.error(`[${cfg.name}] Initialisation impossible : ${(err as Error).message} — nouvel essai dans ${delay}s`);
      setTimeout(() => void this.startDevice(cfg, bind, attempt + 1), delay * 1000);
    }
  }
}
