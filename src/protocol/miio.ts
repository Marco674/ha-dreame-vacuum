import crypto from 'node:crypto';
import dgram from 'node:dgram';
import type { DreameTransport } from './types';
import { DreameError } from './types';

const PORT = 54321;
const HELLO = Buffer.from('21310020' + 'ff'.repeat(28), 'hex');

const md5 = (data: Buffer): Buffer => crypto.createHash('md5').update(data).digest();

/** Local miIO (UDP 54321) protocol, encrypted with the device token. */
export class MiioTransport implements DreameTransport {
  readonly name = 'local';
  private readonly token: Buffer;
  private readonly key: Buffer;
  private readonly iv: Buffer;
  private deviceId = 0;
  private stampOffset = 0;
  private handshakeAt = 0;
  private id = Math.floor(Math.random() * 1000) + 1;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly ip: string, token: string) {
    if (!/^[0-9a-fA-F]{32}$/.test(token)) {
      throw new DreameError('Le token doit contenir 32 caractères hexadécimaux');
    }
    this.token = Buffer.from(token, 'hex');
    this.key = md5(this.token);
    this.iv = md5(Buffer.concat([this.key, this.token]));
  }

  commandDid(siid: number, id: number): string {
    return `${siid}.${id}`;
  }

  close(): void {
    // stateless UDP: nothing to close
  }

  send(method: string, params: unknown = [], timeoutMs = 5000): Promise<unknown> {
    // serialize requests: the device handles one request at a time
    const run = this.queue.then(() => this.sendWithRetry(method, params, timeoutMs));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async sendWithRetry(method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        if (!this.deviceId || Date.now() - this.handshakeAt > 60_000 || attempt > 0) {
          await this.handshake();
        }
        return await this.request(method, params, timeoutMs);
      } catch (err) {
        lastError = err;
        this.id += 100;
      }
    }
    throw lastError instanceof Error ? lastError : new DreameError(String(lastError));
  }

  private exchange(packet: Buffer, timeoutMs: number, accept: (msg: Buffer) => boolean): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const socket = dgram.createSocket('udp4');
      const timer = setTimeout(() => {
        socket.close();
        reject(new DreameError(`Pas de réponse de l'appareil ${this.ip} (timeout)`));
      }, timeoutMs);
      socket.on('message', (msg) => {
        if (!accept(msg)) {
          return;
        }
        clearTimeout(timer);
        socket.close();
        resolve(msg);
      });
      socket.on('error', (err) => {
        clearTimeout(timer);
        socket.close();
        reject(err);
      });
      socket.send(packet, PORT, this.ip);
    });
  }

  private async handshake(): Promise<void> {
    const msg = await this.exchange(HELLO, 3000, (m) => m.length >= 32 && m.readUInt16BE(0) === 0x2131);
    this.deviceId = msg.readUInt32BE(8);
    this.stampOffset = msg.readUInt32BE(12) - Math.floor(Date.now() / 1000);
    this.handshakeAt = Date.now();
  }

  private encrypt(data: Buffer): Buffer {
    const c = crypto.createCipheriv('aes-128-cbc', this.key, this.iv);
    return Buffer.concat([c.update(data), c.final()]);
  }

  private decrypt(data: Buffer): Buffer {
    const d = crypto.createDecipheriv('aes-128-cbc', this.key, this.iv);
    return Buffer.concat([d.update(data), d.final()]);
  }

  private async request(method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    const id = ++this.id;
    if (this.id > 9999) {
      this.id = 1;
    }
    const payload = this.encrypt(Buffer.from(JSON.stringify({ id, method, params }), 'utf8'));
    const header = Buffer.alloc(32);
    header.writeUInt16BE(0x2131, 0);
    header.writeUInt16BE(32 + payload.length, 2);
    header.writeUInt32BE(0, 4);
    header.writeUInt32BE(this.deviceId, 8);
    header.writeUInt32BE((Math.floor(Date.now() / 1000) + this.stampOffset) >>> 0, 12);
    md5(Buffer.concat([header.subarray(0, 16), this.token, payload])).copy(header, 16);

    const msg = await this.exchange(Buffer.concat([header, payload]), timeoutMs, (m) => m.length > 32);
    const text = this.decrypt(msg.subarray(32)).toString('utf8').replace(/\0+$/, '');
    let response: { id?: number; result?: unknown; error?: { code: number; message: string } };
    try {
      response = JSON.parse(text);
    } catch {
      // Some firmwares append garbage after the JSON object
      response = JSON.parse(text.slice(0, text.lastIndexOf('}') + 1));
    }
    if (response.error) {
      throw new DreameError(`Erreur appareil ${response.error.code}: ${response.error.message}`);
    }
    return response.result;
  }
}
