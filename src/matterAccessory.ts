import type { API, Logging, MatterAccessory } from 'homebridge';
import { CLEANING_MODE_NAMES, CleaningMode, ERROR_NAMES, SUCTION_LEVELS } from './constants';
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
  MOP: 16386,
  VACUUM_THEN_MOP: 16387,
} as const;

/** Clean mode ids 1..4 = vacuum at suction level 0..3; mop modes have fixed ids. */
const SUCTION_TAGS = [TAG.QUIET, TAG.AUTO, TAG.DEEP_CLEAN, TAG.MAX];
const MOP_MODE_ID: Partial<Record<CleaningMode, number>> = {
  [CleaningMode.MOPPING]: 10,
  [CleaningMode.SWEEPING_AND_MOPPING]: 11,
  [CleaningMode.MOPPING_AFTER_SWEEPING]: 12,
};
const MOP_MODE_TAGS: Partial<Record<CleaningMode, number[]>> = {
  [CleaningMode.MOPPING]: [TAG.MOP],
  [CleaningMode.SWEEPING_AND_MOPPING]: [TAG.VACUUM, TAG.MOP],
  // Apple Home does not know the VacuumThenMop tag: DeepClean + Vacuum + Mop is shown as « Deep Clean »
  [CleaningMode.MOPPING_AFTER_SWEEPING]: [TAG.DEEP_CLEAN, TAG.VACUUM, TAG.MOP],
};

/** Mop intensities shown under « Laver » in the Home app (mode id, label, intensity tag, preset index). */
const MOP_INTENSITIES = [
  { mode: 13, label: 'Serpillière – Faible', tag: TAG.QUIET, preset: 0 },
  { mode: 10, label: 'Serpillière – Moyenne', tag: TAG.AUTO, preset: 1 },
  { mode: 14, label: 'Serpillière – Forte', tag: TAG.MAX, preset: 2 },
];

/** Default mop humidity (1..32) for the three Home app mop intensities. */
export const DEFAULT_MOP_HUMIDITY = [6, 16, 26];

/** Capabilities remembered between restarts, they shape the Matter mode list. */
export interface CleanModeCapabilities {
  cleaningModes: CleaningMode[];
  /** The robot has the 1..32 mop humidity setting. */
  mopHumidity: boolean;
}

/** Matter clean modes for the cleaning modes a robot supports (empty list = vacuum only). */
function cleanModesFor({ cleaningModes, mopHumidity }: CleanModeCapabilities) {
  const vacuumLabel = (i: number) => (cleaningModes.length ? `Aspiration – ${SUCTION_LEVELS[i]}` : SUCTION_LEVELS[i]);
  const modes: { label: string; mode: number; modeTags: { value: number }[] }[] = SUCTION_LEVELS.map((_, i) => ({
    label: vacuumLabel(i),
    mode: i + 1,
    modeTags: [{ value: TAG.VACUUM }, { value: SUCTION_TAGS[i] }],
  }));
  for (const m of cleaningModes) {
    const id = MOP_MODE_ID[m];
    if (m === CleaningMode.MOPPING && mopHumidity) {
      // One mode per mop intensity: Home shows them as Quiet / Automatic / Max under « Laver »
      for (const i of MOP_INTENSITIES) {
        modes.push({ label: i.label, mode: i.mode, modeTags: [{ value: TAG.MOP }, { value: i.tag }] });
      }
      continue;
    }
    if (id) {
      modes.push({ label: CLEANING_MODE_NAMES[m], mode: id, modeTags: MOP_MODE_TAGS[m]!.map((value) => ({ value })) });
    }
  }
  return modes;
}

/** What is remembered between restarts (Matter accessory context). */
export interface MatterVacuumContext {
  cleaningModes?: CleaningMode[];
  mopHumidity?: boolean;
}

/** Matter RVC operational states. */
const OP = { STOPPED: 0, RUNNING: 1, PAUSED: 2, ERROR: 3, SEEKING_CHARGER: 64, CHARGING: 65, DOCKED: 66 } as const;

/** Matter RVC error states (RvcOperationalState.ErrorState, Matter 1.4). */
const ERR = {
  NONE: 0,
  UNABLE_TO_START: 1,
  UNABLE_TO_COMPLETE: 2,
  FAILED_TO_FIND_DOCK: 64,
  STUCK: 65,
  DUST_BIN_MISSING: 66,
  DUST_BIN_FULL: 67,
  WATER_TANK_EMPTY: 68,
  WATER_TANK_MISSING: 69,
  WATER_TANK_LID_OPEN: 70,
  MOP_PAD_MISSING: 71,
  LOW_BATTERY: 72,
  CANNOT_REACH_AREA: 73,
  DIRTY_WATER_TANK_FULL: 74,
  DIRTY_WATER_TANK_MISSING: 75,
  WHEELS_JAMMED: 76,
  BRUSH_JAMMED: 77,
  NAVIGATION_SENSOR_OBSCURED: 78,
} as const;

/** Dreame error codes (DreameVacuumErrorCode) grouped by the Matter error they correspond to. */
const DREAME_TO_MATTER_ERROR: [number, number[]][] = [
  // Robot stuck: wheels suspended / cliff / bumper / suffocation / blocked / stuck variants
  [ERR.STUCK, [1, 2, 3, 5, 6, 17, 18, 25, 47, 63, 64, 80, 81, 82, 88, 90, 91, 92, 93, 94, 95, 96, 97, 98, 99, 200, 226]],
  // Dust bin / dust bag of the auto-empty station missing or open
  [ERR.DUST_BIN_MISSING, [8, 102, 103]],
  // Dust bin / dust bag full (or clogged)
  [ERR.DUST_BIN_FULL, [11, 101, 104, 121]],
  // Clean water tank empty (robot or station)
  [ERR.WATER_TANK_EMPTY, [10, 107, 116, 213]],
  // Clean water tank missing (robot or station)
  [ERR.WATER_TANK_MISSING, [9, 105]],
  // Mop pads missing / detached / not installed
  [ERR.MOP_PAD_MISSING, [69, 70, 74, 85, 111, 120, 126, 202, 215]],
  [ERR.LOW_BATTERY, [20, 75]],
  // No-go zone, virtual wall, unreachable or restricted area
  [ERR.CANNOT_REACH_AREA, [59, 61, 62, 65, 66, 67, 78]],
  // Dirty water tank full (robot or station)
  [ERR.DIRTY_WATER_TANK_FULL, [86, 118, 214]],
  // Dirty water tank missing (robot or station)
  [ERR.DIRTY_WATER_TANK_MISSING, [76, 106, 108]],
  [ERR.WHEELS_JAMMED, [15, 16, 31, 32, 228]],
  [ERR.BRUSH_JAMMED, [12, 13]],
  // Optical flow, camera, infrared, LiDAR (LDS) blocked or faulty
  [ERR.NAVIGATION_SENSOR_OBSCURED, [7, 24, 26, 27, 48, 49, 56, 79, 217]],
  [ERR.FAILED_TO_FIND_DOCK, [19, 1000]],
];

const MATTER_ERROR_BY_DREAME_CODE = new Map<number, number>(
  DREAME_TO_MATTER_ERROR.flatMap(([matter, codes]) => codes.map((code) => [code, matter] as [number, number])),
);

/** Cuts a string to at most `max` UTF-8 bytes (Matter string limits count bytes, accents use two). */
function truncateUtf8(text: string, max: number): string {
  let out = text;
  while (Buffer.byteLength(out, 'utf8') > max) {
    out = out.slice(0, -1);
  }
  return out.trim();
}

/** Manufacturer specific error state used for Dreame errors without a Matter equivalent (128..191). */
const ERR_MANUFACTURER = 128;

/** Dreame error code -> Matter error state (a manufacturer specific one when Matter has no equivalent). */
export function matterError(code: number): number {
  return MATTER_ERROR_BY_DREAME_CODE.get(code) ?? ERR_MANUFACTURER;
}

/**
 * Matter OperationalError struct for a Dreame error.
 * Matter only accepts a label on manufacturer specific errors (128..191): standard errors carry the
 * Dreame text in the optional details instead.
 */
export function matterOperationalError(code: number, text: string): { errorStateId: number; errorStateLabel?: string; errorStateDetails?: string } {
  const errorStateId = matterError(code);
  const label = truncateUtf8(text, 64);
  return errorStateId >= 128 && errorStateId <= 191 ? { errorStateId, errorStateLabel: label, errorStateDetails: label } : { errorStateId, errorStateDetails: label };
}

/**
 * Exposes a Dreame vacuum as a native Matter "Robotic Vacuum Cleaner" (shown as a vacuum in the Home app):
 * start / pause / resume / go home, rooms (Service Area), suction (Clean Mode) and battery (Power Source).
 */
export class MatterVacuum {
  readonly uuid: string;
  private device?: DreameVacuumDevice;
  /** Rooms; `areaId` is the Matter id (segment id, or mapId * 1000 + segment id with several floors). */
  private readonly rooms: { areaId: number; segmentId: number; mapId: number | null; name: string; repeats: number }[];
  private readonly maps: { id: number; name: string }[];
  private selectedAreas: number[] = [];
  private lastPushed = new Map<string, string>();
  private hadTask = false;
  private lastError = 0;
  /** Cleaning modes the accessory was registered with (from the cache, refined once the robot answers). */
  private caps: CleanModeCapabilities;
  private readonly mopHumidityPresets: number[];

  constructor(
    private readonly api: API,
    private readonly log: Logging,
    private readonly cfg: DeviceConfig,
    uuid: string,
    cached?: MatterVacuumContext,
  ) {
    this.uuid = uuid;
    this.caps = {
      cleaningModes: Array.isArray(cached?.cleaningModes) ? cached!.cleaningModes : [],
      mopHumidity: Boolean(cached?.mopHumidity),
    };
    const presets = [cfg.mopHumidityLow, cfg.mopHumidityMedium, cfg.mopHumidityHigh];
    this.mopHumidityPresets = DEFAULT_MOP_HUMIDITY.map((d, i) => {
      const v = Number(presets[i]);
      return Number.isFinite(v) && v >= 1 && v <= 32 ? Math.round(v) : d;
    });
    // Several floors only when the import found more than one map and rooms carry their map
    const configuredMaps = (cfg.maps ?? []).filter((m) => Number.isInteger(Number(m?.id)));
    const multiFloor = configuredMaps.length > 1;
    this.maps = multiFloor ? configuredMaps.map((m, i) => ({ id: Number(m.id), name: String(m.name || `Étage ${i + 1}`).slice(0, 64) })) : [];
    const seen = new Set<number>();
    this.rooms = (cfg.rooms ?? [])
      .filter((r) => r?.name && Number(r.segmentId) > 0)
      .map((r) => {
        const mapId = multiFloor && this.maps.some((m) => m.id === Number(r.mapId)) ? Number(r.mapId) : null;
        const segmentId = Number(r.segmentId);
        return { areaId: mapId !== null ? mapId * 1000 + segmentId : segmentId, segmentId, mapId, name: String(r.name), repeats: r.repeats ?? 1 };
      })
      .filter((r) => (!multiFloor || r.mapId !== null) && !seen.has(r.areaId) && seen.add(r.areaId));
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
      rvcCleanMode: { supportedModes: cleanModesFor(this.caps), currentMode: 2 },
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
        ...(this.maps.length ? { supportedMaps: this.maps.map((m) => ({ mapId: m.id, name: m.name })) } : {}),
        supportedAreas: this.rooms.map((r) => ({
          areaId: r.areaId,
          mapId: r.mapId,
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
      context: { cleaningModes: this.caps.cleaningModes, mopHumidity: this.caps.mopHumidity } satisfies MatterVacuumContext,
      clusters,
      handlers: {
        rvcRunMode: {
          changeToMode: async (req) => {
            await this.changeRunMode(req.newMode);
          },
        },
        rvcCleanMode: {
          changeToMode: async (req) => {
            await this.changeCleanMode(req.newMode);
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
            const areas = [...(req.newAreas ?? [])];
            const floors = new Set(areas.map((id) => this.rooms.find((r) => r.areaId === id)?.mapId ?? null));
            if (floors.size > 1) {
              // The robot cleans one map at a time: SelectAreasStatus.InvalidSet
              this.log.warn(`[${this.cfg.name}] Les pièces choisies sont sur plusieurs étages : choisis les pièces d'un seul étage.`);
              return { status: 3, statusText: 'Pièces sur plusieurs étages' };
            }
            this.selectedAreas = areas;
            const names = areas.map((id) => this.rooms.find((r) => r.areaId === id)?.name ?? id);
            this.log.info(`[${this.cfg.name}] Pièces sélectionnées : ${names.join(', ') || 'toutes'}`);
            return undefined;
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
        operationalError: { errorStateId: ERR.UNABLE_TO_COMPLETE, errorStateDetails: 'Aspirateur injoignable' },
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

  private async changeCleanMode(mode: number): Promise<void> {
    const device = this.ready();
    if (mode >= 1 && mode <= 4) {
      const level = mode - 1;
      this.log.info(`[${this.cfg.name}] Aspiration, puissance ${SUCTION_LEVELS[level]}`);
      if (device.supportedCleaningModes.includes(CleaningMode.SWEEPING)) {
        await device.setCleaningMode(CleaningMode.SWEEPING);
      }
      await device.setSuctionLevel(level);
      return;
    }
    const intensity = MOP_INTENSITIES.find((i) => i.mode === mode);
    if (intensity && this.caps.mopHumidity) {
      const humidity = this.mopHumidityPresets[intensity.preset];
      this.log.info(`[${this.cfg.name}] Mode : Serpillière, humidité ${humidity}/32`);
      await device.setCleaningMode(CleaningMode.MOPPING);
      await device.setWetnessLevel(humidity);
      return;
    }
    const cleaningMode = (Object.keys(MOP_MODE_ID).map(Number) as CleaningMode[]).find((m) => MOP_MODE_ID[m] === mode);
    if (cleaningMode === undefined) {
      throw new this.api.matter!.status.ConstraintError(`Mode inconnu : ${mode}`);
    }
    this.log.info(`[${this.cfg.name}] Mode : ${CLEANING_MODE_NAMES[cleaningMode]}`);
    await device.setCleaningMode(cleaningMode);
  }

  /** Current Matter clean mode id from the robot state. */
  private currentCleanMode(d: DreameVacuumDevice): number | undefined {
    const m = d.cleaningMode;
    if (m === CleaningMode.MOPPING && this.caps.mopHumidity && this.caps.cleaningModes.includes(m)) {
      // Nearest preset to the current humidity
      const w = d.wetnessLevel ?? this.mopHumidityPresets[1];
      let best = MOP_INTENSITIES[1];
      for (const i of MOP_INTENSITIES) {
        if (Math.abs(this.mopHumidityPresets[i.preset] - w) < Math.abs(this.mopHumidityPresets[best.preset] - w)) {
          best = i;
        }
      }
      return best.mode;
    }
    if (m !== undefined && m !== CleaningMode.SWEEPING && MOP_MODE_ID[m] && this.caps.cleaningModes.includes(m)) {
      return MOP_MODE_ID[m];
    }
    if (d.suctionLevel !== undefined && d.suctionLevel >= 0 && d.suctionLevel <= 3) {
      return d.suctionLevel + 1;
    }
    return undefined;
  }

  /** Once the robot answered, publish the cleaning modes it really supports. */
  private async syncCleaningModes(d: DreameVacuumDevice): Promise<void> {
    const detected: CleanModeCapabilities = {
      cleaningModes: d.supportedCleaningModes,
      mopHumidity: d.wetnessLevel !== undefined && d.supportedCleaningModes.includes(CleaningMode.MOPPING),
    };
    if (JSON.stringify(detected) === JSON.stringify(this.caps)) {
      return;
    }
    const previous = this.caps;
    this.caps = detected;
    const names = (detected.cleaningModes.map((m) => CLEANING_MODE_NAMES[m]).join(', ') || 'aspiration seule') +
      (detected.mopHumidity ? ' (3 intensités de serpillière)' : '');
    try {
      await this.api.matter!.updateAccessoryState(this.uuid, 'rvcCleanMode', { supportedModes: cleanModesFor(detected) });
      this.log.info(`[${this.cfg.name}] Modes de nettoyage disponibles : ${names}`);
    } catch (err) {
      this.log.info(`[${this.cfg.name}] Modes de nettoyage détectés (${names}) : ils apparaîtront dans Maison après un redémarrage de Homebridge.`);
      this.log.debug(`[${this.cfg.name}] Mise à jour des modes refusée :`, (err as Error).message);
      this.caps = previous;
    }
    // Remember them for the next start
    try {
      await this.api.matter!.updatePlatformAccessories([{ ...this.build(), context: { ...detected } }]);
    } catch (err) {
      this.log.debug(`[${this.cfg.name}] Sauvegarde des modes impossible :`, (err as Error).message);
    }
  }

  private async changeRunMode(mode: number): Promise<void> {
    const device = this.ready();
    if (mode === RUN_MODE.CLEANING) {
      const rooms = this.selectedAreas.map((id) => this.rooms.find((r) => r.areaId === id)).filter((r) => r !== undefined);
      if (rooms.length) {
        const repeats = Math.max(...rooms.map((r) => r.repeats));
        const floor = rooms[0].mapId !== null ? this.maps.find((m) => m.id === rooms[0].mapId)?.name : undefined;
        this.log.info(`[${this.cfg.name}] Nettoyage des pièces : ${rooms.map((r) => r.name).join(', ')}${floor ? ` (${floor})` : ''}`);
        await device.cleanSegments(rooms.map((r) => r.segmentId), repeats);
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
      this.log.warn(`[${this.cfg.name}] Mise à jour Matter ${cluster} refusée : ${(err as Error).message.split('\n')[0].slice(0, 200)}`);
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
        ? matterOperationalError(d.error, ERROR_NAMES[d.error] ?? `Erreur ${d.error}`)
        : { errorStateId: ERR.NONE },
    });
    await this.push('rvcRunMode', { currentMode: d.hasTask || d.isCleaning ? RUN_MODE.CLEANING : RUN_MODE.IDLE });
    await this.syncCleaningModes(d);
    const cleanMode = this.currentCleanMode(d);
    if (cleanMode !== undefined) {
      await this.push('rvcCleanMode', { currentMode: cleanMode });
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
      // Current room: only known when a single room was started from the Home app
      const selected = this.selectedAreas.map((id) => this.rooms.find((r) => r.areaId === id)).filter((r) => r !== undefined);
      const current = d.activeSegments.length === 1 && d.isCleaning ? selected.find((r) => r.segmentId === d.activeSegments[0]) : undefined;
      await this.push('serviceArea', { currentArea: current ? current.areaId : null });
    }
    this.hadTask = d.hasTask;
    if (d.error && d.error !== this.lastError) {
      this.log.warn(`[${this.cfg.name}] Erreur ${d.error} : ${ERROR_NAMES[d.error] ?? 'inconnue'}`);
    }
    this.lastError = d.error;
  }
}
