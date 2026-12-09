import { MiioTransport } from './protocol/miio';
import { MiCloud, MiCloudTransport } from './protocol/miCloud';
import { DreameAccountType, DreameCloud, DreameCloudTransport } from './protocol/dreameCloud';
import type { DreameTransport, Logger } from './protocol/types';
import { mapKeyFor } from './mapKeys';
import { readSavedMaps, SavedMap } from './maps';

export type ConnectionType = 'local' | 'xiaomi' | 'dreame' | 'mova' | 'trouver';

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
  connection?: ConnectionType;
  ip?: string;
  token?: string;
  username?: string;
  password?: string;
  country?: string;
  deviceId?: string;
  useCloudForCommands?: boolean;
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
  localip?: string;
  online?: boolean;
  hasToken?: boolean;
  isVacuum: boolean;
}

export const VACUUM_MODEL = /\.vacuum\./;

export function connectionOf(cfg: DeviceConfig): ConnectionType {
  return cfg.connection ?? (cfg.token ? 'local' : 'dreame');
}

function requireCredentials(cfg: Pick<DeviceConfig, 'username' | 'password'>): { username: string; password: string } {
  if (!cfg.username || !cfg.password) {
    throw new Error('Connexion cloud : identifiant et mot de passe requis');
  }
  return { username: cfg.username, password: cfg.password };
}

/** Lists every device of a cloud account (vacuums first). */
export async function discoverDevices(
  log: Logger,
  cfg: Pick<DeviceConfig, 'connection' | 'username' | 'password' | 'country'>,
): Promise<DiscoveredDevice[]> {
  const { username, password } = requireCredentials(cfg);
  const country = (cfg.country ?? 'eu').toLowerCase();
  let list: DiscoveredDevice[];
  if (cfg.connection === 'xiaomi') {
    const cloud = new MiCloud(log, username, password, country);
    list = (await cloud.getDevices()).map((d) => ({
      did: d.did, name: d.name, model: d.model, mac: d.mac, localip: d.localip, online: d.isOnline,
      hasToken: Boolean(d.token && !/^0+$/.test(d.token)), isVacuum: VACUUM_MODEL.test(d.model),
    }));
  } else if (cfg.connection === 'dreame' || cfg.connection === 'mova' || cfg.connection === 'trouver') {
    const cloud = new DreameCloud(log, username, password, country, cfg.connection as DreameAccountType);
    list = (await cloud.getDevices()).map((d) => ({
      did: d.did, name: d.name, model: d.model, mac: d.mac, isVacuum: VACUUM_MODEL.test(d.model),
    }));
  } else {
    throw new Error('La découverte nécessite une connexion cloud');
  }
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

/** Builds the transport described by a device configuration. */
export async function createTransport(log: Logger, cfg: DeviceConfig): Promise<{ transport: DreameTransport; model?: string }> {
  const connection = connectionOf(cfg);
  const country = (cfg.country ?? 'eu').toLowerCase();
  const label = cfg.name ?? 'Aspirateur';

  if (connection === 'local') {
    if (!cfg.ip || !cfg.token) {
      throw new Error('Connexion locale : adresse IP et token requis');
    }
    return { transport: new MiioTransport(cfg.ip, cfg.token) };
  }

  const { username, password } = requireCredentials(cfg);

  const pick = <T extends { did: string; name: string; model: string; mac?: string }>(list: T[]): T => pickDevice(log, cfg, list);

  if (connection === 'xiaomi') {
    const cloud = new MiCloud(log, username, password, country);
    const device = pick(await cloud.getDevices());
    if (!cfg.useCloudForCommands && device.token && (cfg.ip || device.localip)) {
      const ip = cfg.ip || device.localip!;
      log.info(`[${label}] Token récupéré depuis le cloud Xiaomi, connexion locale à ${ip}`);
      return { transport: new MiioTransport(ip, device.token), model: device.model };
    }
    return { transport: new MiCloudTransport(cloud, device.did), model: device.model };
  }

  const cloud = new DreameCloud(log, username, password, country, connection as DreameAccountType);
  const device = pick(await cloud.getDevices());
  return { transport: new DreameCloudTransport(cloud, device.did, device.bindDomain), model: device.model };
}

/**
 * Reads the saved maps (floors) and rooms of the robot from its cloud account.
 * Needs a cloud connection: the map files are only available through the cloud.
 */
export async function fetchMaps(log: Logger, cfg: DeviceConfig): Promise<SavedMap[]> {
  const connection = connectionOf(cfg);
  if (connection === 'local') {
    throw new Error("L'import des pièces passe par le cloud : choisis une connexion Dreamehome, MOVAhome, Trouver ou Mi Home");
  }
  const { username, password } = requireCredentials(cfg);
  const country = (cfg.country ?? 'eu').toLowerCase();
  const mapListRequest = [{ did: 'map_list', siid: 6, piid: 8 }];
  const readMapList = async (transport: DreameTransport): Promise<unknown> => {
    const res = (await transport.send('get_properties', mapListRequest)) as { code?: number; value?: unknown }[] | null;
    const item = Array.isArray(res) ? res[0] : undefined;
    if (!item || item.code !== 0) {
      throw new Error("Le robot n'a pas renvoyé sa liste de cartes");
    }
    return item.value;
  };

  if (connection === 'xiaomi') {
    const cloud = new MiCloud(log, username, password, country);
    const device = pickDevice(log, cfg, await cloud.getDevices(), true);
    const mapList = await readMapList(new MiCloudTransport(cloud, device.did));
    return readSavedMaps(
      mapList,
      { readFile: async (name) => (await cloud.download(await cloud.getInterimFileUrl(name, device.model))).toString('utf8') },
      mapKeyFor(device.model),
    );
  }

  const cloud = new DreameCloud(log, username, password, country, connection as DreameAccountType);
  const device = pickDevice(log, cfg, await cloud.getDevices(), true);
  const mapList = await readMapList(new DreameCloudTransport(cloud, device.did, device.bindDomain));
  return readSavedMaps(
    mapList,
    { readFile: async (name) => (await cloud.download(await cloud.getInterimFileUrl(device.did, device.model, name))).toString('utf8') },
    mapKeyFor(device.model),
  );
}
