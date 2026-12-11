import { EventEmitter } from 'node:events';
import { ACTION, ActionName, ChargingStatus, CleaningMode, TASK_STATION_CLEANING, DOCKING_PAUSED_TASK_STATUSES, PAUSED_TASK_STATUSES, PROP, PropName, Status } from './constants';
import type { DreameTransport, Logger, MiotActionResult, MiotProperty } from './protocol/types';
import { DreameError } from './protocol/types';

export type VacuumState = Partial<Record<PropName, number>>;

export interface DeviceInfo {
  model?: string;
  firmware?: string;
  mac?: string;
  serial?: string;
}

/**
 * High level model of a Dreame vacuum: polls MIoT properties and exposes commands.
 * Emits "update" after every successful poll and "unavailable" on failure.
 */
export class DreameVacuumDevice extends EventEmitter {
  state: VacuumState = {};
  info: DeviceInfo = {};
  available = false;
  /** Segment id of the room currently being cleaned from HomeKit (if any). */
  activeSegments: number[] = [];
  private unsupported = new Set<PropName>();
  private timer?: NodeJS.Timeout;
  private polling = false;
  private failures = 0;

  constructor(
    private readonly log: Logger,
    readonly name: string,
    private transport: DreameTransport,
    private readonly pollIntervalMs: number,
  ) {
    super();
  }

  async start(): Promise<void> {
    await this.readInfo();
    await this.poll();
    this.timer = setInterval(() => void this.poll(), this.pollIntervalMs);
  }

  /** Reads model / firmware with miIO.info (not always relayed by the clouds). */
  async readInfo(): Promise<void> {
    try {
      const info = (await this.transport.send('miIO.info', [], 5000)) as Record<string, unknown> | undefined;
      if (info && typeof info === 'object') {
        this.info = {
          model: (info.model as string | undefined) ?? this.info.model,
          firmware: info.fw_ver as string | undefined,
          mac: info.mac as string | undefined,
        };
      }
    } catch (err) {
      this.log.debug(`[${this.name}] miIO.info indisponible :`, (err as Error).message);
    }
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
    }
    this.transport.close();
  }

  /** Refresh soon after a command so HomeKit reflects the new state quickly. */
  private refreshSoon(): void {
    setTimeout(() => void this.poll(), 2000);
    setTimeout(() => void this.poll(), 6000);
  }

  /** Reads every known property once; throws on failure. */
  async fetchState(): Promise<VacuumState> {
    const names = (Object.keys(PROP) as PropName[]).filter((n) => n !== 'CLEANING_PROPERTIES' && !this.unsupported.has(n));
    const results: MiotProperty[] = [];
    for (let i = 0; i < names.length; i += 15) {
      const batch = names.slice(i, i + 15).map((n) => ({ did: n, ...PROP[n] }));
      const res = (await this.transport.send('get_properties', batch)) as MiotProperty[] | null;
      if (!Array.isArray(res)) {
        throw new DreameError('Réponse get_properties invalide');
      }
      results.push(...res);
    }
    const next: VacuumState = {};
    for (const item of results) {
      const name = (Object.keys(PROP) as PropName[]).find((n) => PROP[n].siid === item.siid && PROP[n].piid === item.piid);
      if (!name) {
        continue;
      }
      if (item.code === 0 && item.value !== undefined && item.value !== null && item.value !== '') {
        const value = Number(item.value);
        if (!Number.isNaN(value)) {
          next[name] = value;
        }
      } else if (item.code === -4001 || item.code === -4003 || item.code === -704040002) {
        // property does not exist on this model
        this.unsupported.add(name);
      }
    }
    this.state = next;
    return next;
  }

  async poll(): Promise<void> {
    if (this.polling) {
      return;
    }
    this.polling = true;
    try {
      await this.fetchState();
      if (!this.isCleaning && this.status !== Status.SEGMENT_CLEANING) {
        this.activeSegments = [];
      }
      if (!this.available) {
        this.log.info(`[${this.name}] Connecté (${this.transport.name})`);
      }
      this.available = true;
      this.failures = 0;
      this.emit('update');
    } catch (err) {
      this.failures++;
      if (this.failures === 3 || (this.failures > 3 && this.failures % 60 === 0)) {
        this.log.warn(`[${this.name}] Aspirateur injoignable : ${(err as Error).message}`);
      } else {
        this.log.debug(`[${this.name}] Échec de l'actualisation : ${(err as Error).message}`);
      }
      if (this.failures >= 3 && this.available) {
        this.available = false;
        this.emit('unavailable');
      }
    } finally {
      this.polling = false;
    }
  }

  // ---------- derived state ----------

  get battery(): number | undefined {
    return this.state.BATTERY_LEVEL;
  }

  get chargingStatus(): number | undefined {
    return this.state.CHARGING_STATUS;
  }

  get status(): number | undefined {
    return this.state.STATUS;
  }

  get taskStatus(): number | undefined {
    return this.state.TASK_STATUS;
  }

  get error(): number {
    return this.state.ERROR ?? 0;
  }

  get suctionLevel(): number | undefined {
    return this.state.SUCTION_LEVEL;
  }

  // ---------- cleaning mode (vacuum / mop) ----------
  // Port of _cleaning_mode_changed / _update_cleaning_mode from the HA integration, with the
  // capabilities inferred from the properties the robot reports.

  /** Robot with a self-wash station. */
  get hasSelfWashBase(): boolean {
    return this.state.SELF_WASH_BASE_STATUS !== undefined;
  }

  /** Robot with an auto-empty station. */
  get hasAutoEmptyBase(): boolean {
    return this.state.AUTO_EMPTY_STATUS !== undefined || this.state.DUST_COLLECTION !== undefined;
  }

  /** The mop can be lifted, so the robot can vacuum only with the mop attached. */
  get mopPadLifting(): boolean {
    return this.hasSelfWashBase && this.hasAutoEmptyBase;
  }

  /** The cleaning mode property packs several settings (mode in the low bits). */
  private get packedCleaningMode(): boolean {
    const raw = this.state.CLEANING_MODE;
    return this.hasSelfWashBase || (raw !== undefined && raw > 3);
  }

  private get cleaningModeMask(): number {
    return this.mopPadLifting ? 0x03 : 0x01;
  }

  /** Cleaning modes this robot accepts (empty when it has no mopping at all). */
  get supportedCleaningModes(): CleaningMode[] {
    if (this.state.CLEANING_MODE === undefined) {
      return [];
    }
    if (this.mopPadLifting) {
      return [CleaningMode.SWEEPING, CleaningMode.MOPPING, CleaningMode.SWEEPING_AND_MOPPING, CleaningMode.MOPPING_AFTER_SWEEPING];
    }
    if (this.packedCleaningMode) {
      // Self-wash station without mop lifting: vacuum-only means removing the mop
      return [CleaningMode.MOPPING, CleaningMode.SWEEPING_AND_MOPPING];
    }
    return [CleaningMode.SWEEPING, CleaningMode.MOPPING, CleaningMode.SWEEPING_AND_MOPPING];
  }

  get cleaningMode(): CleaningMode | undefined {
    const raw = this.state.CLEANING_MODE;
    if (raw === undefined) {
      return undefined;
    }
    const code = this.packedCleaningMode ? raw & this.cleaningModeMask : raw;
    if (this.mopPadLifting) {
      return ({ 0: CleaningMode.SWEEPING_AND_MOPPING, 1: CleaningMode.MOPPING, 2: CleaningMode.SWEEPING, 3: CleaningMode.MOPPING_AFTER_SWEEPING } as Record<number, CleaningMode>)[code];
    }
    if (this.packedCleaningMode) {
      return code === 1 ? CleaningMode.MOPPING : CleaningMode.SWEEPING_AND_MOPPING;
    }
    return code in CleaningMode ? (code as CleaningMode) : undefined;
  }

  async setCleaningMode(mode: CleaningMode): Promise<void> {
    const raw = this.state.CLEANING_MODE;
    if (raw === undefined) {
      throw new DreameError("Cet aspirateur n'a pas de mode serpillière");
    }
    if (!this.supportedCleaningModes.includes(mode)) {
      throw new DreameError('Mode non disponible sur cet aspirateur');
    }
    let code: number = mode;
    if (this.mopPadLifting) {
      code = ({ [CleaningMode.SWEEPING]: 2, [CleaningMode.MOPPING]: 1, [CleaningMode.SWEEPING_AND_MOPPING]: 0, [CleaningMode.MOPPING_AFTER_SWEEPING]: 3 } as Record<number, number>)[mode];
    } else if (this.packedCleaningMode) {
      code = mode === CleaningMode.MOPPING ? 1 : 0;
    }
    // Keep the other packed settings (self-clean area, humidity...) untouched
    const value = this.packedCleaningMode ? (raw & ~this.cleaningModeMask) | code : code;
    if (value === raw) {
      return;
    }
    await this.setProperty('CLEANING_MODE', value);
  }

  // ---------- mopping settings ----------

  /** Mop humidity 1..32 (32 = wettest), when the robot has this setting. */
  get wetnessLevel(): number | undefined {
    return this.state.ONBOARD_WETNESS_LEVEL ?? this.state.WETNESS_LEVEL;
  }

  async setWetnessLevel(level: number): Promise<void> {
    if (this.wetnessLevel === undefined) {
      throw new DreameError("Cet aspirateur n'a pas de réglage d'humidité de la serpillière");
    }
    const value = Math.max(1, Math.min(32, Math.round(level)));
    // Same rule as the Dreame app: a very wet mop must be washed at least every 20 m²
    const area = this.selfCleanArea;
    if (value > 26 && area !== undefined && area > 20) {
      await this.setSelfCleanArea(20);
    }
    await this.setProperty(this.state.ONBOARD_WETNESS_LEVEL !== undefined ? 'ONBOARD_WETNESS_LEVEL' : 'WETNESS_LEVEL', value);
  }

  /** Mop washing frequency in m² (self-wash stations: second byte of the cleaning mode property). */
  get selfCleanArea(): number | undefined {
    const raw = this.state.CLEANING_MODE;
    if (!this.hasSelfWashBase || raw === undefined) {
      return undefined;
    }
    const area = (raw >> 8) & 0xff;
    return area > 0 ? area : undefined;
  }

  async setSelfCleanArea(area: number): Promise<void> {
    const raw = this.state.CLEANING_MODE;
    if (!this.hasSelfWashBase || raw === undefined) {
      throw new DreameError("Cet aspirateur n'a pas de station de lavage de la serpillière");
    }
    let value = Math.max(5, Math.min(35, Math.round(area)));
    if ((this.wetnessLevel ?? 0) > 26 && value > 20) {
      value = 20;
    }
    const next = (raw & ~0xff00) | (value << 8);
    if (next !== raw) {
      await this.setProperty('CLEANING_MODE', next);
    }
  }

  get isCharging(): boolean {
    return this.chargingStatus === ChargingStatus.CHARGING;
  }

  get isReturning(): boolean {
    return (this.status === Status.BACK_HOME || this.chargingStatus === ChargingStatus.RETURN_TO_CHARGE) && !this.isDocked;
  }

  get isDocked(): boolean {
    const c = this.chargingStatus;
    return (c === ChargingStatus.CHARGING || c === ChargingStatus.CHARGING_COMPLETED) && this.status !== Status.BACK_HOME;
  }

  get isPaused(): boolean {
    const t = this.taskStatus;
    return this.status === Status.PAUSED || (t !== undefined && PAUSED_TASK_STATUSES.has(t));
  }

  /** A task exists (running or paused), excluding a paused return to the dock. */
  get hasTask(): boolean {
    const t = this.taskStatus;
    if (this.stationCleaning) {
      // The station cleans itself while the robot stays docked: not a cleaning task
      return false;
    }
    return (t !== undefined && t !== 0 && !DOCKING_PAUSED_TASK_STATUSES.has(t)) ||
      this.status === Status.CLEANING || this.status === Status.SEGMENT_CLEANING;
  }

  /** The base station is cleaning itself (wash board / base). */
  get stationCleaning(): boolean {
    return this.taskStatus === TASK_STATION_CLEANING || this.state.WASHBOARD_CLEANING_STATUS === 1;
  }

  /** Starts the cleaning of the station base and wash board (robot docked, self-wash station). */
  async startStationCleaning(): Promise<void> {
    if (!this.hasSelfWashBase) {
      throw new DreameError("Cet aspirateur n'a pas de station de lavage");
    }
    if (this.stationCleaning) {
      return;
    }
    if (!this.isDocked) {
      throw new DreameError("Le robot doit être sur la station pour nettoyer la base");
    }
    await this.action('START_WASHING', [{ piid: PROP.CLEANING_PROPERTIES.piid, value: '5,1' }]);
  }

  /** Stops the station cleaning (same as the Dreame app: a go-home order ends it). */
  async stopStationCleaning(): Promise<void> {
    if (!this.stationCleaning) {
      return;
    }
    await this.action(this.state.WASHBOARD_CLEANING_STATUS === 1 ? 'CHARGE' : 'STOP');
  }

  /** Actively cleaning right now (not paused, not returning). */
  get isCleaning(): boolean {
    return this.hasTask && !this.isPaused && !this.isReturning;
  }

  /** Short human readable status (French). */
  get statusLabel(): string {
    if (this.error) {
      return 'En erreur';
    }
    if (this.stationCleaning) {
      return 'Nettoyage de la station';
    }
    if (this.mopWashing) {
      return 'Lavage des serpillières';
    }
    if (this.autoEmptying) {
      return 'Vidage du bac';
    }
    if (this.isReturning) {
      return 'Retour à la base';
    }
    if (this.isCleaning) {
      return 'Nettoyage en cours';
    }
    if (this.hasTask && this.isPaused) {
      return 'En pause';
    }
    if (this.isCharging) {
      return 'En charge sur la base';
    }
    if (this.isDocked) {
      return 'Sur la base';
    }
    return 'Inactif';
  }

  // ---------- commands ----------

  private async action(name: ActionName, params: unknown[] = []): Promise<MiotActionResult> {
    const { siid, aiid } = ACTION[name];
    const res = (await this.transport.send('action', {
      did: this.transport.commandDid(siid, aiid),
      siid,
      aiid,
      in: params,
    })) as MiotActionResult | null;
    if (res && typeof res === 'object' && 'code' in res && res.code !== 0) {
      throw new DreameError(`Action ${name} refusée (code ${res.code})`);
    }
    this.refreshSoon();
    return res ?? {};
  }

  private async setProperty(name: PropName, value: unknown): Promise<void> {
    const { siid, piid } = PROP[name];
    const res = (await this.transport.send('set_properties', [{ did: this.transport.commandDid(siid, piid), siid, piid, value }])) as
      | MiotProperty[]
      | null;
    if (Array.isArray(res) && res[0]?.code !== undefined && res[0].code !== 0) {
      throw new DreameError(`Modification de ${name} refusée (code ${res[0].code})`);
    }
    (this.state as Record<string, unknown>)[name] = value;
    this.refreshSoon();
  }

  async startOrResume(): Promise<void> {
    if (this.isPaused && DOCKING_PAUSED_TASK_STATUSES.has(this.taskStatus ?? -1)) {
      await this.returnToBase();
      return;
    }
    await this.action('START');
  }

  pause(): Promise<MiotActionResult> {
    return this.action('PAUSE');
  }

  stopCleaning(): Promise<MiotActionResult> {
    return this.action('STOP');
  }

  async returnToBase(): Promise<void> {
    this.activeSegments = [];
    await this.action('CHARGE');
  }

  locate(): Promise<MiotActionResult> {
    return this.action('LOCATE');
  }

  /** Station empties the robot dust bin (the robot goes back to the station first if needed). */
  async startAutoEmpty(): Promise<void> {
    if (!this.hasAutoEmptyBase) {
      throw new DreameError("Cet aspirateur n'a pas de station de vidage");
    }
    if (this.autoEmptying) {
      return;
    }
    await this.action('START_AUTO_EMPTY');
  }

  /** The station is emptying the dust bin. */
  get autoEmptying(): boolean {
    return this.state.AUTO_EMPTY_STATUS === 1;
  }

  /** The station is washing the mop pads (or the robot is going back to wash them). */
  get mopWashing(): boolean {
    const status = this.state.SELF_WASH_BASE_STATUS;
    return status === 1 || status === 3 || status === 5;
  }

  /** Washes the mop pads in the station (the robot goes back first if needed), or resumes a paused wash. */
  async startMopWashing(): Promise<void> {
    if (!this.hasSelfWashBase) {
      throw new DreameError("Cet aspirateur n'a pas de station de lavage");
    }
    if (this.mopWashing) {
      return;
    }
    const paused = this.state.SELF_WASH_BASE_STATUS === 4;
    await this.action('START_WASHING', [{ piid: PROP.CLEANING_PROPERTIES.piid, value: paused ? '1,1' : '2,1' }]);
  }

  resetConsumable(kind: 'mainBrush' | 'sideBrush' | 'filter' | 'mopPad'): Promise<MiotActionResult> {
    const map = { mainBrush: 'RESET_MAIN_BRUSH', sideBrush: 'RESET_SIDE_BRUSH', filter: 'RESET_FILTER', mopPad: 'RESET_MOP_PAD' } as const;
    return this.action(map[kind]);
  }

  async setSuctionLevel(level: number): Promise<void> {
    await this.setProperty('SUCTION_LEVEL', Math.max(0, Math.min(3, Math.round(level))));
  }

  /** Clean one or more rooms (map segments) using the current suction / water settings. */
  async cleanSegments(segments: number[], repeats = 1): Promise<void> {
    const fan = this.suctionLevel ?? 1;
    const water = this.state.WATER_VOLUME ?? 2;
    const selects = segments.map((id) => [id, Math.max(1, repeats), fan, water, 1]);
    this.activeSegments = [...segments];
    await this.action('START_CUSTOM', [
      { piid: PROP.STATUS.piid, value: Status.SEGMENT_CLEANING },
      { piid: PROP.CLEANING_PROPERTIES.piid, value: JSON.stringify({ selects }) },
    ]);
  }
}
