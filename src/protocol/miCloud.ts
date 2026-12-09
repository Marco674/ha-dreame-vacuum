import crypto from 'node:crypto';
import { rc4Drop1024 } from './rc4';
import type { DreameTransport, Logger } from './types';
import { DreameError } from './types';

export interface MiCloudDevice {
  did: string;
  name: string;
  model: string;
  mac?: string;
  token?: string;
  localip?: string;
  isOnline?: boolean;
  parent_id?: string;
}

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const sha256 = (b: Buffer) => crypto.createHash('sha256').update(b).digest();
const sha1b64 = (s: string) => crypto.createHash('sha1').update(s, 'utf8').digest('base64');

/** Very small cookie jar (name -> value), good enough for the Xiaomi login flow. */
class CookieJar {
  readonly cookies = new Map<string, string>();

  store(res: Response): void {
    for (const raw of res.headers.getSetCookie()) {
      const [pair] = raw.split(';');
      const idx = pair.indexOf('=');
      if (idx > 0) {
        const name = pair.slice(0, idx).trim();
        const value = pair.slice(idx + 1).trim();
        if (value && value !== 'EXPIRED') {
          this.cookies.set(name, value);
        }
      }
    }
  }

  header(extra: Record<string, string> = {}): string {
    const all = new Map([...this.cookies, ...Object.entries(extra)]);
    return [...all].map(([k, v]) => `${k}=${v}`).join('; ');
  }
}

/** Xiaomi Mi Home cloud: login, device list (with local tokens) and RPC relay. */
export class MiCloud {
  private readonly clientId = Array.from({ length: 16 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join('');
  private readonly userAgent = `Android-7.1.1-1.0.0-ONEPLUS A3010-136-${this.clientId} APP/xiaomi.smarthome APPV/62830`;
  private jar = new CookieJar();
  private ssecurity?: string;
  private userId?: string;
  private serviceToken?: string;
  private loginPromise?: Promise<void>;

  constructor(
    private readonly log: Logger,
    private readonly username: string,
    private readonly password: string,
    private readonly country: string,
  ) {}

  get loggedIn(): boolean {
    return Boolean(this.serviceToken && this.ssecurity);
  }

  private get apiUrl(): string {
    return `https://${this.country === 'cn' ? '' : `${this.country}.`}api.io.mi.com/app`;
  }

  private static parse(text: string): Json {
    return JSON.parse(text.replace('&&&START&&&', ''));
  }

  login(): Promise<void> {
    if (!this.loginPromise) {
      this.loginPromise = this.doLogin().finally(() => {
        this.loginPromise = undefined;
      });
    }
    return this.loginPromise;
  }

  private async doLogin(): Promise<void> {
    this.jar = new CookieJar();
    this.jar.cookies.set('sdkVersion', '3.8.6');
    this.jar.cookies.set('deviceId', this.clientId);
    this.serviceToken = undefined;
    const headers = { 'User-Agent': this.userAgent, 'Content-Type': 'application/x-www-form-urlencoded' };

    // Step 1: obtain _sign
    let res = await fetch('https://account.xiaomi.com/pass/serviceLogin?sid=xiaomiio&_json=true', {
      headers: { ...headers, Cookie: this.jar.header() },
    });
    this.jar.store(res);
    const step1 = MiCloud.parse(await res.text());

    // Step 2: authenticate
    const form = new URLSearchParams({
      user: this.username,
      hash: crypto.createHash('md5').update(this.password).digest('hex').toUpperCase(),
      callback: 'https://sts.api.io.mi.com/sts',
      sid: 'xiaomiio',
      qs: '%3Fsid%3Dxiaomiio%26_json%3Dtrue',
      _sign: step1._sign ?? '',
    });
    res = await fetch('https://account.xiaomi.com/pass/serviceLoginAuth2?_json=true', {
      method: 'POST',
      headers: { ...headers, Cookie: this.jar.header() },
      body: form.toString(),
    });
    this.jar.store(res);
    const step2 = MiCloud.parse(await res.text());
    if (!step2.location) {
      if (step2.notificationUrl) {
        const url = String(step2.notificationUrl).startsWith('http')
          ? step2.notificationUrl
          : `https://account.xiaomi.com${step2.notificationUrl}`;
        throw new DreameError(
          'Le compte Xiaomi demande une vérification (2FA). Ouvre cette URL dans un navigateur, valide, puis redémarre Homebridge : ' +
            url,
        );
      }
      if (step2.captchaUrl) {
        throw new DreameError('Le compte Xiaomi demande un captcha. Connecte-toi une fois dans l\'app Mi Home puis réessaie.');
      }
      throw new DreameError(`Connexion Xiaomi refusée (${step2.desc ?? step2.description ?? 'identifiants invalides ?'})`);
    }
    this.ssecurity = step2.ssecurity;
    this.userId = String(step2.userId);

    // Step 3: follow the STS location manually to capture the serviceToken cookie
    let url: string | null = step2.location;
    for (let i = 0; i < 6 && url; i++) {
      res = await fetch(url, { headers: { ...headers, Cookie: this.jar.header() }, redirect: 'manual' });
      this.jar.store(res);
      url = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
    }
    this.serviceToken = this.jar.cookies.get('serviceToken');
    if (!this.serviceToken) {
      throw new DreameError('Connexion Xiaomi : serviceToken introuvable');
    }
    this.log.info('Connecté au cloud Xiaomi');
  }

  private static nonce(): string {
    const minutes = Math.floor(Date.now() / 60000);
    const part2 = Buffer.alloc(4);
    part2.writeUInt32BE(minutes);
    return Buffer.concat([crypto.randomBytes(8), part2]).toString('base64');
  }

  private signedNonce(nonce: string): string {
    return sha256(Buffer.concat([Buffer.from(this.ssecurity!, 'base64'), Buffer.from(nonce, 'base64')])).toString('base64');
  }

  private static encSignature(url: string, signedNonce: string, params: Record<string, string>): string {
    const path = url.split('com')[1].replace('/app/', '/');
    const parts = ['POST', path, ...Object.entries(params).map(([k, v]) => `${k}=${v}`), signedNonce];
    return sha1b64(parts.join('&'));
  }

  async call(path: string, data: unknown, timeoutMs = 10000, retried = false): Promise<Json> {
    if (!this.loggedIn) {
      await this.login();
    }
    const url = `${this.apiUrl}/${path}`;
    const nonce = MiCloud.nonce();
    const signedNonce = this.signedNonce(nonce);
    const key = Buffer.from(signedNonce, 'base64');
    const params: Record<string, string> = { data: JSON.stringify(data) };
    params.rc4_hash__ = MiCloud.encSignature(url, signedNonce, params);
    for (const k of Object.keys(params)) {
      params[k] = rc4Drop1024(key, Buffer.from(params[k], 'utf8')).toString('base64');
    }
    params.signature = MiCloud.encSignature(url, signedNonce, params);
    params.ssecurity = this.ssecurity!;
    params._nonce = nonce;

    const tzMinutes = -new Date().getTimezoneOffset();
    const tz = `GMT${tzMinutes >= 0 ? '+' : '-'}${String(Math.floor(Math.abs(tzMinutes) / 60)).padStart(2, '0')}:${String(
      Math.abs(tzMinutes) % 60,
    ).padStart(2, '0')}`;
    const res = await fetch(url, {
      method: 'POST',
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        'User-Agent': this.userAgent,
        'Accept-Encoding': 'identity',
        'x-xiaomi-protocal-flag-cli': 'PROTOCAL-HTTP2',
        'Content-Type': 'application/x-www-form-urlencoded',
        'MIOT-ENCRYPT-ALGORITHM': 'ENCRYPT-RC4',
        Cookie: [
          `userId=${this.userId}`,
          `yetAnotherServiceToken=${this.serviceToken}`,
          `serviceToken=${this.serviceToken}`,
          'locale=en_US',
          `timezone=${tz}`,
          'is_daylight=0',
          'dst_offset=0',
          'channel=MI_APP_STORE',
        ].join('; '),
      },
      body: new URLSearchParams(params).toString(),
    });
    const text = await res.text();
    if (res.status === 401 || res.status === 403) {
      if (retried) {
        throw new DreameError(`Cloud Xiaomi : accès refusé (${res.status})`);
      }
      this.serviceToken = undefined;
      return this.call(path, data, timeoutMs, true);
    }
    if (res.status !== 200) {
      throw new DreameError(`Cloud Xiaomi : HTTP ${res.status} ${text.slice(0, 200)}`);
    }
    const json = JSON.parse(rc4Drop1024(key, Buffer.from(text, 'base64')).toString('utf8')) as Json;
    const message = String(json.message ?? '');
    if (!retried && (json.code === 2 || json.code === 3 || /auth err|invalid signature|SERVICETOKEN_EXPIRED/.test(message))) {
      this.serviceToken = undefined;
      return this.call(path, data, timeoutMs, true);
    }
    return json;
  }

  /** Temporary download URL of a device file (map files, map list...). */
  async getInterimFileUrl(objectName: string, model?: string): Promise<string> {
    const pro = Boolean(model?.includes('xiaomi.vacuum.'));
    let res = await this.call(`v2/home/get_interim_file_url${pro ? '_pro' : ''}`, { obj_name: objectName });
    if (!res.result?.url && pro && res.code === -8) {
      res = await this.call('v2/home/get_interim_file_url', { obj_name: objectName });
    }
    if (!res.result?.url) {
      throw new DreameError(`Fichier introuvable dans le cloud Xiaomi (${JSON.stringify(res).slice(0, 150)})`);
    }
    return res.result.url as string;
  }

  async download(url: string): Promise<Buffer> {
    const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
    if (!res.ok) {
      throw new DreameError(`Téléchargement impossible (HTTP ${res.status})`);
    }
    return Buffer.from(await res.arrayBuffer());
  }

  async getDevices(): Promise<MiCloudDevice[]> {
    const devices = new Map<string, MiCloudDevice>();
    const add = (list: MiCloudDevice[] | undefined) => {
      for (const d of list ?? []) {
        if (!d.parent_id && !devices.has(String(d.did))) {
          devices.set(String(d.did), { ...d, did: String(d.did) });
        }
      }
    };
    try {
      const homes = await this.call('v2/homeroom/gethome', {
        fg: true, fetch_share: true, fetch_share_dev: true, limit: 100, app_ver: 7,
      });
      for (const home of homes.result?.homelist ?? []) {
        const list = await this.call('v2/home/home_device_list', {
          home_id: Number(home.id), home_owner: Number(this.userId), limit: 100, get_split_device: true, support_smart_home: true,
        });
        add(list.result?.device_info);
      }
    } catch (err) {
      this.log.debug('Liste des maisons Xiaomi indisponible :', (err as Error).message);
    }
    const legacy = await this.call('home/device_list', { getVirtualModel: false, getHuamiDevices: 0 });
    add(legacy.result?.list);
    return [...devices.values()];
  }
}

/** Sends RPC commands through the Xiaomi cloud (when the vacuum is not reachable locally). */
export class MiCloudTransport implements DreameTransport {
  readonly name = 'xiaomi-cloud';

  constructor(private readonly cloud: MiCloud, private readonly did: string) {}

  commandDid(siid: number, id: number): string {
    return `${siid}.${id}`;
  }

  async send(method: string, params: unknown = [], timeoutMs = 10000): Promise<unknown> {
    const res = await this.cloud.call(`v2/home/rpc/${this.did}`, { method, params }, timeoutMs);
    if (!('result' in res)) {
      throw new DreameError(`Cloud Xiaomi : réponse invalide ${JSON.stringify(res).slice(0, 200)}`);
    }
    return res.result;
  }

  close(): void {
    // nothing
  }
}
