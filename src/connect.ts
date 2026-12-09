import { DreameCloud, DreameCloudTransport } from './protocol/dreameCloud';
import type { DreameTransport, Logger } from './protocol/types';
import { mapKeyFor } from './mapKeys';
import { readSavedMaps, SavedMap } from './maps';

export interface RoomConfig {
  name: string;
  segmentId: number;
  repeats?: number;
  /** Map (floor) the room belongs to, when the robot has several saved maps. */
  mapId?: number;
}

export interface MapConfig {
  id: number;
  name: string;
}

export interface DeviceConfig {
  name: string;
  /** Only the Dreamehome cloud is supported; any other value is refused with a clear message. */
  connection?: string;
  username?: string;
  password?: string;
  country?: string;
  deviceId?: string;
  pollInterval?: number;
  offAction?: 'dock' | 'pause' | 'stop';
  /** 'matter' (native vacuum in the Home app, default) or 'classic' (HomeKit fan + switches). */
  homekitType?: 'matter' | 'classic';
  /** Plain HomeKit switch « Nettoyer la station » next to the Matter vacuum (enables HAP on the plugin bridge). */
  showStationCleaningSwitch?: boolean;
  /** Mop humidity (1..32) used for the low / medium / high mop intensities of the Home app. */
  mopHumidityLow?: number;
  mopHumidityMedium?: number;
  mopHumidityHigh?: number;
  showDockSwitch?: boolean;
  showPauseSwitch?: boolean;
  showLocateSwitch?: boolean;
  showConsumables?: boolean;
  showErrorSensor?: boolean;
  showDockedSensor?: boolean;
  rooms?: RoomConfig[];
  /** Saved maps (floors), filled by the room import. */
  maps?: MapConfig[];
}

export interface DiscoveredDevice {
  did: string;
  name: string;
  model: string;
  mac?: string;
  isVacuum: boolean;
}

export const VACUUM_MODEL = /\.vacuum\./;

/** Checks the configuration uses the Dreamehome cloud and returns its credentials. */
function requireDreame(cfg: Pick<DeviceConfig, 'connection' | 'username' | 'password'>): { username: string; password: string } {
  const legacy = cfg.connection ?? ((cfg as Record<string, unknown>).token ? 'local' : 'dreame');
  if (legacy !== 'dreame') {
    throw new Error(
      `La connexion « ${legacy} » n'est plus prise en charge : seul le cloud Dreamehome l'est. ` +
        'Supprime cet aspirateur dans les réglages du plugin et ajoute-le à nouveau avec ton compte Dreamehome.',
    );
  }
  if (!cfg.username || !cfg.password) {
    throw new Error('Compte Dreamehome : identifiant et mot de passe requis');
  }
  return { username: cfg.username, password: cfg.password };
}

/** Lists every device of the Dreamehome account (vacuums first). */
export async function discoverDevices(
  log: Logger,
  cfg: Pick<DeviceConfig, 'connection' | 'username' | 'password' | 'country'>,
): Promise<DiscoveredDevice[]> {
  const { username, password } = requireDreame(cfg);
  const cloud = new DreameCloud(log, username, password, (cfg.country ?? 'eu').toLowerCase());
  const list: DiscoveredDevice[] = (await cloud.getDevices()).map((d) => ({
    did: d.did, name: d.name, model: d.model, mac: d.mac, isVacuum: VACUUM_MODEL.test(d.model),
  }));
  return list.sort((a, b) => Number(b.isVacuum) - Number(a.isVacuum));
}

/** Picks the configured vacuum in a cloud device list. */
function pickDevice<T extends { did: string; name: string; model: string; mac?: string }>(log: Logger, cfg: DeviceConfig, list: T[], quiet = false): T {
  const label = cfg.name ?? 'Aspirateur';
  const vacuums = list.filter((d) => VACUUM_MODEL.test(d.model));
  const found = cfg.deviceId
    ? list.find((d) => d.did === String(cfg.deviceId) || d.mac?.toLowerCase() === String(cfg.deviceId).toLowerCase())
    : vacuums.find((d) => d.name === cfg.name) ?? vacuums[0];
  if (!found) {
    throw new Error(
      `Aucun aspirateur trouvé sur le compte. Appareils : ${list.map((d) => `${d.name} [${d.model}] did=${d.did}`).join(', ') || 'aucun'}`,
    );
  }
  if (!quiet && !cfg.deviceId && vacuums.length > 1) {
    log.warn(
      `[${label}] Plusieurs aspirateurs sur le compte, "${found.name}" est utilisé. Choisis-le dans l'interface du plugin ou renseigne "deviceId" parmi : ` +
        vacuums.map((d) => `${d.name}=${d.did}`).join(', '),
    );
  }
  if (!quiet) {
    log.info(`[${label}] Appareil cloud : ${found.name} (${found.model}, did ${found.did})`);
  }
  return found;
}

/** Connects to the configured vacuum through the Dreamehome cloud. */
export async function createTransport(log: Logger, cfg: DeviceConfig): Promise<{ transport: DreameTransport; model?: string }> {
  const { username, password } = requireDreame(cfg);
  const cloud = new DreameCloud(log, username, password, (cfg.country ?? 'eu').toLowerCase());
  const device = pickDevice(log, cfg, await cloud.getDevices());
  return { transport: new DreameCloudTransport(cloud, device.did, device.bindDomain), model: device.model };
}

/** Reads the saved maps (floors) and rooms of the robot from the Dreamehome cloud. */
export async function fetchMaps(log: Logger, cfg: DeviceConfig): Promise<SavedMap[]> {
  const { username, password } = requireDreame(cfg);
  const cloud = new DreameCloud(log, username, password, (cfg.country ?? 'eu').toLowerCase());
  const device = pickDevice(log, cfg, await cloud.getDevices(), true);
  const transport = new DreameCloudTransport(cloud, device.did, device.bindDomain);
  const res = (await transport.send('get_properties', [{ did: 'map_list', siid: 6, piid: 8 }])) as { code?: number; value?: unknown }[] | null;
  const item = Array.isArray(res) ? res[0] : undefined;
  if (!item || item.code !== 0) {
    throw new Error("Le robot n'a pas renvoyé sa liste de cartes");
  }
  return readSavedMaps(
    item.value,
    { readFile: async (name) => (await cloud.download(await cloud.getInterimFileUrl(device.did, device.model, name))).toString('utf8') },
    mapKeyFor(device.model),
  );
}
