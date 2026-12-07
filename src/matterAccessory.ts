import type { API, Logging, MatterAccessory } from 'homebridge';
import { ERROR_NAMES, SUCTION_LEVELS } from './constants';
import type { DeviceConfig } from './connect';
import type { DreameVacuumDevice } from './device';

/** Matter RVC Run Mode: one Idle mode and one Cleaning mode (mode tags from the Matter spec). */
const RUN_MODE = { IDLE: 1, CLEANING: 2 } as const;
const TAG = {
  // ModeBase common tags
  AUTO: 0,
  QUIET: 2,
  MAX: 7,
  // RvcRunMode tags
  IDLE: 16384,
  CLEANING: 16385,
  // RvcCleanMode tags
  DEEP_CLEAN: 16384,
  VACUUM: 16385,
} as const;

/** Clean modes = Dreame suction levels 0..3 (mode = level + 1). */
const CLEAN_MODES = [
  { label: SUCTION_LEVELS[0], mode: 1, modeTags: [{ value: TAG.VACUUM }, { value: TAG.QUIET }] },
  { label: SUCTION_LEVELS[1], mode: 2, modeTags: [{ value: TAG.VACUUM }, { value: TAG.AUTO }] },
  { label: SUCTION_LEVELS[2], mode: 3, modeTags: [{ value: TAG.VACUUM }, { value: TAG.DEEP_CLEAN }] },
  { label: SUCTION_LEVELS[3], mode: 4, modeTags: [{ value: TAG.VACUUM }, { value: TAG.MAX }] },
];

/** Matter RVC operational states. */
const OP = { STOPPED: 0, RUNNING: 1, PAUSED: 2, ERROR: 3, SEEKING_CHARGER: 64, CHARGING: 65, DOCKED: 66 } as const;

/** Matter RVC error states. */
const ERR = {
  NONE: 0,
  UNABLE_TO_START: 1,
  UNABLE_TO_COMPLETE: 2,
  STUCK: 65,
  DUST_BIN_MISSING: 66,
  DUST_BIN_FULL: 67,
  WATER_TANK_EMPTY: 68,
  WATER_TANK_MISSING: 69,
} as const;

/** Dreame error code -> Matter error state. */
function matterError(code: number): number {
  if ([1, 2, 3, 5, 6, 15, 20, 25, 30].includes(code)) {
    return ERR.STUCK;
  }
  const map: Record<number, number> = { 8: ERR.DUST_BIN_MISSING, 10: ERR.DUST_BIN_FULL, 101: ERR.DUST_BIN_FULL, 9: ERR.WATER_TANK_MISSING, 47: ERR.WATER_TANK_EMPTY };
  return map[code] ?? ERR.UNABLE_TO_COMPLETE;
}

/**
 * Exposes a Dreame vacuum as a native Matter "Robotic Vacuum Cleaner" (shown as a vacuum in the Home app):
 * start / pause / resume / go home, rooms (Service Area), suction (Clean Mode) and battery (Power Source).
 */
export class MatterVacuum {
  readonly uuid: string;
  private device?: DreameVacuumDevice;
  private readonly rooms: { id: number; name: string; repeats: number }[];
  private selectedAreas: number[] = [];
  private lastPushed = new Map<string, string>();
  private hadTask = false;
  private lastError = 0;

  constructor(
    private readonly api: API,
    private readonly log: Logging,
    private readonly cfg: DeviceConfig,
    uuid: string,
  ) {
    this.uuid = uuid;
    const seen = new Set<number>();
    this.rooms = (cfg.rooms ?? [])
      .filter((r) => r?.name && Number(r.segmentId) > 0)
      .map((r) => ({ id: Number(r.segmentId), name: String(r.name), repeats: r.repeats ?? 1 }))
      .filter((r) => !seen.has(r.id) && seen.add(r.id));
  }

  /** The accessory description handed to Homebridge (registered again at every start). */
  build(): MatterAccessory {
    const matter = this.api.matter!;
    const clusters: MatterAccessory['clusters'] = {
      rvcRunMode: {
        supportedModes: [
          { label: 'Inactif', mode: RUN_MODE.IDLE, modeTags: [{ value: TAG.IDLE }] },
          { label: 'Nettoyage', mode: RUN_MODE.CLEANING, modeTags: [{ value: TAG.CLEANING }] },
        ],
        currentMode: RUN_MODE.IDLE,
      },
      rvcCleanMode: { supportedModes: CLEAN_MODES, currentMode: 2 },
      rvcOperationalState: {
        operationalStateList: [
          { operationalStateId: OP.STOPPED },
          { operationalStateId: OP.RUNNING },
          { operationalStateId: OP.PAUSED },
          { operationalStateId: OP.ERROR },
          { operationalStateId: OP.SEEKING_CHARGER },
          { operationalStateId: OP.CHARGING },
          { operationalStateId: OP.DOCKED },
        ],
        operationalState: OP.DOCKED,
        operationalError: { errorStateId: ERR.NONE },
      },
      powerSource: {
        status: 1, // Active
        order: 0,
        description: 'Batterie',
        batPercentRemaining: null,
        batChargeLevel: 0,
        batPresent: true,
        batReplaceability: 1, // not user replaceable
        batChargeState: 0,
        batFunctionalWhileCharging: true,
      },
    };
    if (this.rooms.length) {
      clusters.serviceArea = {
        supportedAreas: this.rooms.map((r) => ({
          areaId: r.id,
          mapId: null,
          areaInfo: { locationInfo: { locationName: r.name.slice(0, 128), floorNumber: null, areaType: null }, landmarkInfo: null },
        })),
        selectedAreas: [],
        currentArea: null,
      };
    }

    return {
      UUID: this.uuid,
      displayName: this.cfg.name,
      deviceType: matter.deviceTypes.RoboticVacuumCleaner,
      features: { rvcCleanMode: { directModeChange: true } },
      serialNumber: String(this.cfg.deviceId ?? this.cfg.ip ?? this.uuid.slice(0, 8)).slice(0, 32),
      manufacturer: 'Dreame',
      model: 'Robot Vacuum',
      context: {},
      clusters,
      handlers: {
        rvcRunMode: {
          changeToMode: async (req) => {
            await this.changeRunMode(req.newMode);
          },
        },
        rvcCleanMode: {
          changeToMode: async (req) => {
            const level = req.newMode - 1;
            this.log.info(`[${this.cfg.name}] Puissance d'aspiration : ${SUCTION_LEVELS[level] ?? level}`);
            await this.ready().setSuctionLevel(level);
          },
        },
        rvcOperationalState: {
          pause: async () => {
            this.log.info(`[${this.cfg.name}] Pause`);
            await this.ready().pause();
            await this.push('rvcOperationalState', { operationalState: OP.PAUSED });
          },
          resume: async () => {
            this.log.info(`[${this.cfg.name}] Reprise`);
            await this.ready().startOrResume();
            await this.push('rvcOperationalState', { operationalState: OP.RUNNING });
          },
          goHome: async () => {
            this.log.info(`[${this.cfg.name}] Retour à la base`);
            await this.ready().returnToBase();
            await this.push('rvcOperationalState', { operationalState: OP.SEEKING_CHARGER });
          },
        },
        serviceArea: {
          selectAreas: (req) => {
            this.selectedAreas = [...(req.newAreas ?? [])];
            const names = this.selectedAreas.map((id) => this.rooms.find((r) => r.id === id)?.name ?? id);
            this.log.info(`[${this.cfg.name}] Pièces sélectionnées : ${names.join(', ') || 'toutes'}`);
          },
        },
        identify: {
          identify: async () => {
            await this.ready().locate();
          },
        },
      },
    };
  }

  /** Connects the Matter accessory to the device once it is reachable. */
  attach(device: DreameVacuumDevice): void {
    this.device = device;
    device.on('update', () => void this.refresh());
    device.on('unavailable', () =>
      void this.push('rvcOperationalState', {
        operationalState: OP.ERROR,
        operationalError: { errorStateId: ERR.UNABLE_TO_COMPLETE, errorStateLabel: 'Injoignable' },
      }),
    );
    if (device.available) {
      void this.refresh();
    }
  }

  private ready(): DreameVacuumDevice {
    if (!this.device?.available) {
      throw new this.api.matter!.status.Busy('Aspirateur pas encore connecté');
    }
    return this.device;
  }

  private async changeRunMode(mode: number): Promise<void> {
    const device = this.ready();
    if (mode === RUN_MODE.CLEANING) {
      const rooms = this.selectedAreas.filter((id) => this.rooms.some((r) => r.id === id));
      if (rooms.length) {
        const repeats = Math.max(...rooms.map((id) => this.rooms.find((r) => r.id === id)!.repeats));
        this.log.info(`[${this.cfg.name}] Nettoyage des pièces : ${rooms.map((id) => this.rooms.find((r) => r.id === id)!.name).join(', ')}`);
        await device.cleanSegments(rooms, repeats);
      } else {
        this.log.info(`[${this.cfg.name}] Nettoyage complet`);
        await device.startOrResume();
      }
      await this.push('rvcOperationalState', { operationalState: OP.RUNNING });
      return;
    }
    // Idle requested
    if (!device.hasTask && !device.isReturning) {
      return;
    }
    switch (this.cfg.offAction ?? 'dock') {
      case 'pause':
        await device.pause();
        break;
      case 'stop':
        await device.stopCleaning();
        break;
      default:
        await device.returnToBase();
    }
  }

  /** Pushes a cluster update only when it changed. */
  private async push(cluster: string, attributes: Record<string, unknown>): Promise<void> {
    const key = JSON.stringify(attributes);
    if (this.lastPushed.get(cluster) === key) {
      return;
    }
    try {
      await this.api.matter!.updateAccessoryState(this.uuid, cluster as 'rvcRunMode', attributes);
      this.lastPushed.set(cluster, key);
    } catch (err) {
      this.log.debug(`[${this.cfg.name}] Mise à jour Matter ${cluster} refusée :`, (err as Error).message);
    }
  }

  private operationalState(d: DreameVacuumDevice): number {
    if (d.error) {
      return OP.ERROR;
    }
    if (d.isReturning) {
      return OP.SEEKING_CHARGER;
    }
    if (d.isCleaning) {
      return OP.RUNNING;
    }
    if (d.hasTask && d.isPaused) {
      return OP.PAUSED;
    }
    if (d.isCharging) {
      return OP.CHARGING;
    }
    if (d.isDocked) {
      return OP.DOCKED;
    }
    return OP.STOPPED;
  }

  private async refresh(): Promise<void> {
    const d = this.device;
    if (!d) {
      return;
    }
    const op = this.operationalState(d);
    await this.push('rvcOperationalState', {
      operationalState: op,
      operationalError: d.error
        ? { errorStateId: matterError(d.error), errorStateLabel: (ERROR_NAMES[d.error] ?? `Erreur ${d.error}`).slice(0, 64) }
        : { errorStateId: ERR.NONE },
    });
    await this.push('rvcRunMode', { currentMode: d.hasTask || d.isCleaning ? RUN_MODE.CLEANING : RUN_MODE.IDLE });
    if (d.suctionLevel !== undefined && d.suctionLevel >= 0 && d.suctionLevel <= 3) {
      await this.push('rvcCleanMode', { currentMode: d.suctionLevel + 1 });
    }
    if (d.battery !== undefined) {
      const level = Math.max(0, Math.min(100, d.battery));
      await this.push('powerSource', {
        batPercentRemaining: level * 2,
        batChargeLevel: level <= 10 ? 2 : level <= 20 ? 1 : 0,
        batChargeState: d.isCharging ? 1 : d.isDocked ? 2 : 3,
      });
    }
    if (this.rooms.length) {
      // Forget the room selection once a task is over, so the next start is a full clean again
      if (this.hadTask && !d.hasTask) {
        this.selectedAreas = [];
        await this.push('serviceArea', { selectedAreas: [] });
      }
      const current = d.activeSegments.length === 1 && d.isCleaning ? d.activeSegments[0] : null;
      await this.push('serviceArea', { currentArea: this.rooms.some((r) => r.id === current) ? current : null });
    }
    this.hadTask = d.hasTask;
    if (d.error && d.error !== this.lastError) {
      this.log.warn(`[${this.cfg.name}] Erreur ${d.error} : ${ERROR_NAMES[d.error] ?? 'inconnue'}`);
    }
    this.lastError = d.error;
  }
}
