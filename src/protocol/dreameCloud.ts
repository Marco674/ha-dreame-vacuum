import crypto from 'node:crypto';
import https from 'node:https';
import zlib from 'node:zlib';
import type { DreameTransport, Logger } from './types';
import { DreameError } from './types';

// Same string table as the upstream Home Assistant integration (gzip + base64).
const DREAME_STRINGS =
  'H4sIAAAAAAAC/41U23LiOBD9FSpVQ81uLcYy4eJN8UDCMDCzCRtuAbamKCEJW4ksOZaAwNevWjYJzFN4MH36pu6jbv135XFlPJoxnDDPMBJf/XWFakGjaf9HnYNY3H3ZJOOfafPL5NWqus5xNU5wZmKVsGrgIS8sfeX/xkqymxIfjkuo5V176KY0Jliwas3z/T9s5C3WnJSW/R9i8YTEPOjtSX/xNnzpPc6TUfDYTztT1FvOZDwcdqO2DfDdzwraYLPVVkiwNiybcmrlNZe0qxLMpQVpplKWmYMVbTcDsJdTrPVeZRRSVfP+Knhr4qpyX6NeGIRiQpjWqxPM2CZjOn7H7C3lVrHiuTHiCgTDJJZm5QopUm81yyr28LwEQFBhjt4bKCwUGwyRbMcJs4Lg2swCsMuNyg3Dyd0gB8qQQkpxhhNd+DscQXSiKBOuOmLb1R8l2dMqRCXAIJP0TiUJPlW04QJC4U9a14JCiDWHFGBsj1AZEBox03WFdvOq9W/4jFqLpkBDJ2ISCgSdyvgRm3PaKo42oqSFplKch9NUcOIcq8/aeaer4nS1l0JhOs1Erhhqjeil1g1xona4AiPs5V3fW3w2qcgLvOvPTKpLZjK13dlezvJNctVFSv9zw18FpivrjNOIVWEEqo5WDjz28rv49m3yrI/bP+eD+lH29QB65dGbSF73y19N9bSc9qCne+oHz4fR63G7QY+3448LSJi7DrJr49WHNhPkA6QamJdsD9fII3clPGF2PJMU1t4P/IZfczuHrFSv13LRquo1mE/1EhuTVm2DgQemriXC9oj80ldqxb+5gmbXT2GwmIUx6Xcas2f6z9p/UJMeuaYv8e1jrddfRG1YyhuC5Q7rPtaxg3u2jsQ72nHN7QQO6EkTZbByMC7t02qXNbF738ZClFOBzUZlSbvz0B0NB92yc7TLrbbSlIFxmHPIU3aq7OBkgWX0W/KLF+DTJ1xEQUba/7Gj86UgIifiYX7r33+fNai/R5PjqH//PWzgvSOiYDG8ILFQNi6U9dOTiNw3Vu4dOK2S3eXILaGx3eiNHV4miaJcRmdOlyrJSLGb8A6ml+ZNgDBtXrN6iBsIoTVDtEX8ALFGfd0KEQlwYNWNJl6vW6TO/GbI/JAFpIVbtVoIc5e8GnP163+JjsKlZAYAAA==';

export interface DreameCloudDevice {
  did: string;
  name: string;
  model: string;
  mac?: string;
  bindDomain?: string;
}

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Size limits for cloud data (answers, decompressed answers, downloaded files). */
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const MAX_DECOMPRESSED_BYTES = 32 * 1024 * 1024;
const MAX_DOWNLOAD_BYTES = 16 * 1024 * 1024;

/** Region codes the Dreamehome servers use (they become part of the server host name). */
const REGION = /^[a-z]{2}$/;

const md5 = (s: string) => crypto.createHash('md5').update(s, 'utf8').digest('hex');

const agent = new https.Agent({
  keepAlive: true,
  maxSockets: 2,
  // Cipher / curve preferences close to the official mobile app
  ciphers: [
    'TLS_AES_256_GCM_SHA384', 'TLS_AES_128_GCM_SHA256', 'TLS_CHACHA20_POLY1305_SHA256',
    'ECDHE-ECDSA-CHACHA20-POLY1305', 'ECDHE-RSA-CHACHA20-POLY1305', 'ECDHE-ECDSA-AES128-GCM-SHA256',
    'ECDHE-RSA-AES128-GCM-SHA256', 'ECDHE-ECDSA-AES256-GCM-SHA384', 'ECDHE-RSA-AES256-GCM-SHA384',
  ].join(':'),
  ecdhCurve: 'X25519:P-256:P-384',
});

/** Python-compatible "spliced" representation used by the request signature. */
function spliced(obj: Json, top: boolean): string {
  const parts: string[] = [];
  for (const k of Object.keys(obj).sort()) {
    const v = obj[k];
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
      const inner = spliced(v, false);
      parts.push(inner ? `${k}=[${inner}]` : `${k}=]`);
    } else if (Array.isArray(v)) {
      if (top) {
        parts.push(`${k}=${sortedJson(v)}`);
      }
    } else if (typeof v === 'boolean') {
      parts.push(`${k}=${v ? 'true' : 'false'}`);
    } else if (v === null || v === undefined) {
      parts.push(`${k}=null`);
    } else if (top) {
      parts.push(`${k}=${v}`);
    } else {
      parts.push(`${k}=${JSON.stringify(v)}`);
    }
  }
  return parts.join('&');
}

function sortedJson(v: unknown): string {
  if (Array.isArray(v)) {
    return `[${v.map(sortedJson).join(',')}]`;
  }
  if (v !== null && typeof v === 'object') {
    return `{${Object.keys(v as Json).sort().map((k) => `${JSON.stringify(k)}:${sortedJson((v as Json)[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}

/** Dreamehome cloud client. */
export class DreameCloud {
  private readonly s: string[];
  private readonly cid: Buffer;
  private readonly vid: string;
  private readonly au: string;
  private readonly ua: string;
  private readonly mt: boolean;
  private readonly vs = crypto.randomBytes(16).toString('hex');
  private key?: string;
  private refreshToken?: string;
  private keyExpire = 0;
  private ti?: string;
  private region?: string;
  private lang?: string;
  private ccode?: string;
  private loginPromise?: Promise<void>;

  constructor(
    private readonly log: Logger,
    private readonly username: string,
    private readonly password: string,
    private readonly country: string,
  ) {
    if (!REGION.test(country)) {
      throw new DreameError(`Région de serveur invalide : « ${country} » (attendu : eu, us, cn…)`);
    }
    const s: string[] = JSON.parse(zlib.gunzipSync(Buffer.from(DREAME_STRINGS, 'base64')).toString('utf8'));
    this.cid = Buffer.from(s[55]);
    this.vid = s[65];
    this.au = s[4].split(' ').pop()!;
    this.ua = s[79];
    this.mt = true;
    this.s = s;
  }

  get apiUrl(): string {
    return `https://${this.country}${this.s[0]}:${this.s[1]}`;
  }

  private baseHeaders(contentType: string): Record<string, string> {
    const s = this.s;
    let meta = `${s[59]}${this.vid}`;
    if (this.mt) {
      meta += `${s[71]}${md5(this.username + 'c').slice(0, 8)}${s[72]}${md5(this.username + 'w').slice(0, 8)}${s[73]}${this.vs}`;
    }
    const headers: Record<string, string> = {
      'user-agent': this.ua,
      [s[58]]: meta,
      [s[88]]: 'gzip',
    };
    if (this.region && this.lang && this.ccode) {
      const c = crypto.createCipheriv('aes-128-ecb', this.cid, null);
      const enc = Buffer.concat([c.update(`${this.region}|${this.lang}|${this.ccode}`, 'utf8'), c.final()]);
      headers[s[60]] = enc.toString('base64');
    }
    headers[s[44]] = this.ti ?? s[5];
    headers[s[43]] = `Basic ${this.au}`;
    headers[s[45]] = contentType;
    return headers;
  }

  private http(method: string, url: string, headers: Record<string, string>, body: string | undefined, timeoutMs: number) {
    return new Promise<{ status: number; body: string }>((resolve, reject) => {
      const data = body === undefined ? Buffer.alloc(0) : Buffer.from(body, 'utf8');
      const req = https.request(
        url,
        { method, agent, headers: { ...headers, 'content-length': String(data.length) }, timeout: timeoutMs },
        (res) => {
          const chunks: Buffer[] = [];
          let size = 0;
          res.on('data', (c: Buffer) => {
            size += c.length;
            if (size > MAX_RESPONSE_BYTES) {
              req.destroy(new DreameError('Réponse du cloud trop volumineuse'));
              return;
            }
            chunks.push(c);
          });
          res.on('end', () => {
            let buf = Buffer.concat(chunks);
            const enc = String(res.headers['content-encoding'] ?? '').toLowerCase();
            try {
              if (enc.includes('gzip')) {
                buf = zlib.gunzipSync(buf, { maxOutputLength: MAX_DECOMPRESSED_BYTES });
              } else if (enc.includes('deflate')) {
                buf = zlib.inflateSync(buf, { maxOutputLength: MAX_DECOMPRESSED_BYTES });
              }
            } catch (err) {
              reject(err);
              return;
            }
            resolve({ status: res.statusCode ?? 0, body: buf.toString('utf8') });
          });
          res.on('error', reject);
        },
      );
      req.on('timeout', () => req.destroy(new DreameError(`Délai dépassé (${url})`)));
      req.on('error', reject);
      req.end(data);
    });
  }

  login(): Promise<void> {
    if (!this.loginPromise) {
      this.loginPromise = this.doLogin().finally(() => {
        this.loginPromise = undefined;
      });
    }
    return this.loginPromise;
  }

  private async doLogin(useRefresh = true): Promise<void> {
    const s = this.s;
    let body: string;
    const refreshing = useRefresh && Boolean(this.refreshToken);
    if (refreshing) {
      body = `${s[77]}${this.refreshToken}`;
    } else {
      const pw = md5(this.password + s[2]);
      body = `${s[74]}${encodeURIComponent(this.username)}${s[11]}${pw}`;
      if (this.ccode && this.lang) {
        body += `${s[75]}${this.ccode}${s[76]}${this.lang}`;
      }
    }
    const res = await this.http('POST', this.apiUrl + s[12], this.baseHeaders('application/x-www-form-urlencoded'), body, 10000);
    if (res.status === 200) {
      const data = JSON.parse(res.body) as Json;
      if (data[s[13]]) {
        this.key = data[s[13]];
        this.refreshToken = data[s[14]];
        this.keyExpire = Date.now() + Number(data[s[15]]) * 1000;
        this.region = data.region ?? this.region;
        this.lang = data.lang ?? this.lang;
        this.ccode = data.country ?? this.ccode;
        this.ti = data[s[17]] ?? this.ti;
        if (!refreshing) {
          this.log.info('Connecté au cloud Dreamehome');
        }
        return;
      }
    }
    if (refreshing) {
      this.refreshToken = undefined;
      return this.doLogin(false);
    }
    let detail = res.body.slice(0, 200);
    try {
      const err = JSON.parse(res.body) as Json;
      if (err.error === 'invalid_user' || /password/i.test(String(err.error_description))) {
        detail = 'identifiant ou mot de passe incorrect (vérifie aussi la région)';
      } else if (err.error_description) {
        detail = String(err.error_description);
      }
    } catch {
      // keep raw body
    }
    throw new DreameError(`Connexion au cloud Dreamehome refusée : ${detail}`);
  }

  private signed(params: Json): Json {
    const ms = Date.now();
    const sign = md5(spliced(params, true) + String(ms) + this.cid.toString('utf8'));
    return { ...params, [this.s[63]]: sign, [this.s[64]]: ms };
  }

  async call(path: string, params?: Json, timeoutMs = 10000, retried = false): Promise<Json> {
    if (!this.key || (this.keyExpire && this.keyExpire - Date.now() < 600_000)) {
      await this.login();
    }
    const headers = this.baseHeaders(this.s[46]);
    headers[this.s[41]] = this.key!;
    const body = params ? JSON.stringify(this.signed(params)) : undefined;
    let res;
    for (let attempt = 0; ; attempt++) {
      res = await this.http('POST', `${this.apiUrl}/${path}`, headers, body, timeoutMs);
      if ([429, 502, 503, 504].includes(res.status) && attempt < 2) {
        await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
        continue;
      }
      break;
    }
    if (res.status === 401 && !retried) {
      this.key = undefined;
      return this.call(path, params, timeoutMs, true);
    }
    if (res.status !== 200) {
      throw new DreameError(`Cloud Dreamehome : HTTP ${res.status} ${res.body.slice(0, 200)}`);
    }
    return JSON.parse(res.body) as Json;
  }

  async getDevices(): Promise<DreameCloudDevice[]> {
    const s = this.s;
    const res = await this.call(`${s[18]}/${s[19]}/${s[22]}/${s[23]}`);
    if (res.code !== 0 || !res.data) {
      throw new DreameError(`Liste des appareils indisponible: ${JSON.stringify(res).slice(0, 200)}`);
    }
    return (res.data[s[29]]?.[s[31]] ?? []).map((d: Json) => ({
      did: String(d.did),
      name: d.customName || d.deviceInfo?.displayName || d.model,
      model: d.model,
      mac: d.mac,
      bindDomain: d[s[8]],
    }));
  }

  async getBindDomain(did: string): Promise<string | undefined> {
    const s = this.s;
    const res = await this.call(`${s[18]}/${s[19]}/${s[22]}/${s[24]}`, { did });
    if (res.code === 0 && res.data) {
      return res.data[s[8]];
    }
    return undefined;
  }

  /** Temporary download URL of a device file (map files, map list...). */
  async getInterimFileUrl(did: string, model: string, objectName: string): Promise<string> {
    const s = this.s;
    const res = await this.call(`${s[18]}/${s[34]}/${s[48]}`, {
      did,
      [s[30]]: model,
      [s[35]]: objectName,
      [s[16]]: this.country,
    });
    if (typeof res?.data !== 'string' || !res.data) {
      throw new DreameError(`Fichier introuvable dans le cloud (${JSON.stringify(res).slice(0, 150)})`);
    }
    return res.data;
  }

  async download(url: string): Promise<Buffer> {
    if (!url.startsWith('https://')) {
      throw new DreameError('Adresse de téléchargement refusée (https attendu)');
    }
    const res = await fetch(url, { headers: { 'User-Agent': this.s[68] }, signal: AbortSignal.timeout(20000) });
    if (!res.ok || !res.url.startsWith('https://')) {
      throw new DreameError(`Téléchargement impossible (HTTP ${res.status})`);
    }
    if (Number(res.headers.get('content-length') ?? 0) > MAX_DOWNLOAD_BYTES) {
      throw new DreameError('Fichier du cloud trop volumineux');
    }
    // Read the body chunk by chunk so a missing or false length can not exceed the limit
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of res.body ?? []) {
      size += (chunk as Uint8Array).length;
      if (size > MAX_DOWNLOAD_BYTES) {
        throw new DreameError('Fichier du cloud trop volumineux');
      }
      chunks.push(Buffer.from(chunk as Uint8Array));
    }
    return Buffer.concat(chunks);
  }

  sendCommandPath(bindDomain: string | undefined): string {
    const host = bindDomain ? `-${bindDomain.split('.')[0]}` : '';
    return `${this.s[32]}${host}/${this.s[22]}/${this.s[33]}`;
  }
}

/** Sends RPC commands through the Dreamehome cloud. */
export class DreameCloudTransport implements DreameTransport {
  readonly name: string;
  private id = Math.floor(Math.random() * 100) + 1;

  constructor(private readonly cloud: DreameCloud, private readonly did: string, private bindDomain?: string) {
    this.name = 'dreame-cloud';
  }

  commandDid(): string {
    return this.did;
  }

  async send(method: string, params: unknown = [], timeoutMs = 10000): Promise<unknown> {
    if (!this.bindDomain) {
      this.bindDomain = await this.cloud.getBindDomain(this.did);
    }
    const id = ++this.id;
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await this.cloud.call(
        this.cloud.sendCommandPath(this.bindDomain),
        { did: this.did, id, data: { did: this.did, id, method, params } },
        timeoutMs,
      );
      if (res?.data && 'result' in res.data) {
        return res.data.result;
      }
      if (res?.success !== true) {
        throw new DreameError(`Commande cloud échouée: ${JSON.stringify(res).slice(0, 200)}`);
      }
    }
    throw new DreameError('Commande cloud : pas de résultat (appareil hors ligne ?)');
  }

  close(): void {
    // nothing
  }
}
