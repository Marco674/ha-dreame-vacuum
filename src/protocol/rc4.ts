/** Minimal RC4 implementation (Node/OpenSSL 3 no longer ships RC4 by default). */
export class RC4 {
  private s = new Uint8Array(256);
  private i = 0;
  private j = 0;

  constructor(key: Buffer) {
    for (let i = 0; i < 256; i++) {
      this.s[i] = i;
    }
    let j = 0;
    for (let i = 0; i < 256; i++) {
      j = (j + this.s[i] + key[i % key.length]) & 0xff;
      [this.s[i], this.s[j]] = [this.s[j], this.s[i]];
    }
  }

  update(data: Buffer): Buffer {
    const out = Buffer.alloc(data.length);
    for (let k = 0; k < data.length; k++) {
      this.i = (this.i + 1) & 0xff;
      this.j = (this.j + this.s[this.i]) & 0xff;
      [this.s[this.i], this.s[this.j]] = [this.s[this.j], this.s[this.i]];
      out[k] = data[k] ^ this.s[(this.s[this.i] + this.s[this.j]) & 0xff];
    }
    return out;
  }
}

/** RC4 with the first 1024 bytes of keystream dropped, as used by the Xiaomi cloud API. */
export function rc4Drop1024(key: Buffer, data: Buffer): Buffer {
  const r = new RC4(key);
  r.update(Buffer.alloc(1024));
  return r.update(data);
}
