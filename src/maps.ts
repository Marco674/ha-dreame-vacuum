import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { DreameError } from './protocol/types';

/**
 * Saved maps and rooms of a Dreame robot.
 * Port of the parts of DreameVacuumMapDecoder / request_map_list (Tasshack/dreame-vacuum) that
 * read the saved map list, the map ids, the room ids and the room names. The map image itself
 * is not decoded.
 */

export interface MapRoom {
  /** Segment id on the map (the number used to start a room cleaning). */
  id: number;
  name: string;
}

export interface SavedMap {
  id: number;
  name: string;
  rooms: MapRoom[];
  /** True for the map the robot is currently using. */
  current: boolean;
}

/** Downloads device files from the cloud the robot is bound to. */
export interface MapFileSource {
  /** Text of a device file, by object name. */
  readFile(objectName: string): Promise<string>;
}

const HEADER_SIZE = 27;

/** Default room names by room type (DreameVacuum SEGMENT_TYPE_CODE_TO_NAME, French wording of the integration). */
const ROOM_TYPE_NAMES: Record<number, string> = {
  1: 'Séjour',
  2: 'Chambre principale',
  3: 'Bureau',
  4: 'Cuisine',
  5: 'Salle à manger',
  6: 'Salle de bain',
  7: 'Balcon',
  8: 'Couloir',
  9: 'Buanderie',
  10: 'Placard',
  11: 'Salle de réunion',
  12: 'Bureau',
  13: 'Espace fitness',
  14: 'Espace loisirs',
  15: 'Chambre',
};

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Decodes one map blob: base64 (url-safe) [+ ",key" -> AES-CBC] + zlib, then header + pixels + JSON. */
function decodeMapBlob(blob: string, iv: string | undefined): { mapId: number; json: Json } {
  let raw = blob.trim().replace(/_/g, '/').replace(/-/g, '+');
  let key: string | undefined;
  const comma = raw.indexOf(',');
  if (comma >= 0) {
    key = raw.slice(comma + 1);
    raw = raw.slice(0, comma);
  }
  let data = Buffer.from(raw, 'base64');
  if (key) {
    if (!iv) {
      throw new DreameError("Carte chiffrée : ce modèle de robot n'est pas connu du plugin");
    }
    const aesKey = Buffer.from(crypto.createHash('sha256').update(key, 'utf8').digest('hex').slice(0, 32), 'utf8');
    const decipher = crypto.createDecipheriv('aes-256-cbc', aesKey, Buffer.from(iv, 'utf8'));
    decipher.setAutoPadding(false);
    data = Buffer.concat([decipher.update(data), decipher.final()]);
  }
  let map: Buffer;
  try {
    map = zlib.inflateSync(data, { finishFlush: zlib.constants.Z_SYNC_FLUSH, maxOutputLength: 32 * 1024 * 1024 });
  } catch (err) {
    throw new DreameError(`Carte illisible (${(err as Error).message})`);
  }
  if (map.length < HEADER_SIZE) {
    throw new DreameError('Carte illisible (en-tête trop court)');
  }
  const mapId = map.readInt16LE(0);
  const width = map.readInt16LE(19);
  const height = map.readInt16LE(21);
  const imageEnd = HEADER_SIZE + width * height;
  let json: Json = {};
  if (map.length > imageEnd) {
    try {
      json = JSON.parse(map.subarray(imageEnd).toString('utf8')) as Json;
    } catch {
      json = {};
    }
  }
  return { mapId, json };
}

/** Rooms listed in a decoded map JSON (hidden rooms excluded), with the names the app shows. */
function roomsFromMapJson(json: Json): MapRoom[] {
  const segInfo = (json.seg_inf ?? {}) as Record<string, Json>;
  const hidden = new Set<number>(Array.isArray(json.delsr) ? json.delsr.map(Number) : []);
  const rooms: MapRoom[] = [];
  for (const [key, info] of Object.entries(segInfo)) {
    const id = Number(key);
    if (!Number.isInteger(id) || id <= 0 || hidden.has(id)) {
      continue;
    }
    let name: string | undefined;
    if (info?.name) {
      try {
        name = Buffer.from(String(info.name), 'base64').toString('utf8').trim() || undefined;
      } catch {
        name = undefined;
      }
    }
    if (!name) {
      const type = Number(info?.type ?? 0);
      const index = Number(info?.index ?? 0);
      name = ROOM_TYPE_NAMES[type] ? `${ROOM_TYPE_NAMES[type]}${index > 0 ? ` ${index + 1}` : ''}` : `Pièce ${id}`;
    }
    rooms.push({ id, name });
  }
  return rooms.sort((a, b) => a.id - b.id);
}

/**
 * Reads every saved map (floor) of the robot.
 * @param mapListProperty value of property 6.8 (MAP_LIST): JSON with the object name of the map list file
 * @param iv map decryption IV of the robot model
 */
export async function readSavedMaps(mapListProperty: unknown, source: MapFileSource, iv: string | undefined): Promise<SavedMap[]> {
  let objectName: string | undefined;
  try {
    const prop = typeof mapListProperty === 'string' ? (JSON.parse(mapListProperty) as Json) : (mapListProperty as Json);
    objectName = prop?.object_name ?? prop?.obj_name;
  } catch {
    objectName = undefined;
  }
  if (!objectName) {
    throw new DreameError("Le robot n'a pas encore de carte enregistrée");
  }

  const list = JSON.parse(await source.readFile(objectName)) as Json;
  const saved: Json[] = Array.isArray(list.mapstr) ? list.mapstr : [];
  const currentId = list.curr_id !== undefined ? Number(list.curr_id) : undefined;
  const maps: SavedMap[] = [];
  for (const entry of saved) {
    let blob: string | undefined = entry.map;
    if (!blob && list.server === 1 && entry.rismobj) {
      blob = await source.readFile(String(entry.rismobj));
    }
    if (!blob) {
      continue;
    }
    const { mapId, json } = decodeMapBlob(blob, iv);
    maps.push({ id: mapId, name: entry.name ? String(entry.name) : '', rooms: roomsFromMapJson(json), current: mapId === currentId });
  }
  maps.sort((a, b) => a.id - b.id);
  maps.forEach((m, i) => {
    if (!m.name) {
      m.name = maps.length > 1 ? `Étage ${i + 1}` : 'Carte';
    }
  });
  return maps;
}
