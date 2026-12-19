// 纯 JS 分块 SHA-256（FIPS 180-4），用于在非 HTTPS / 受限上下文下回退
const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(value: number, shift: number): number {
  return (value >>> shift) | (value << (32 - shift));
}

export class Sha256 {
  private readonly h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  private readonly block = new Uint8Array(64);
  private readonly w = new Uint32Array(64);
  private blockOffset = 0;
  private totalBytes = 0;

  update(data: Uint8Array): this {
    let offset = 0;
    this.totalBytes += data.length;

    if (this.blockOffset > 0) {
      const needed = 64 - this.blockOffset;
      const take = Math.min(needed, data.length);
      this.block.set(data.subarray(0, take), this.blockOffset);
      this.blockOffset += take;
      offset += take;
      if (this.blockOffset === 64) {
        this.compress(this.block, 0);
        this.blockOffset = 0;
      }
    }

    while (offset + 64 <= data.length) {
      this.compress(data, offset);
      offset += 64;
    }

    if (offset < data.length) {
      this.block.set(data.subarray(offset), 0);
      this.blockOffset = data.length - offset;
    }

    return this;
  }

  private compress(buf: Uint8Array, offset: number): void {
    const w = this.w;
    for (let i = 0; i < 16; i++) {
      const j = offset + i * 4;
      w[i] =
        ((buf[j] << 24) |
          (buf[j + 1] << 16) |
          (buf[j + 2] << 8) |
          buf[j + 3]) >>>
        0;
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = this.h[0];
    let b = this.h[1];
    let c = this.h[2];
    let d = this.h[3];
    let e = this.h[4];
    let f = this.h[5];
    let g = this.h[6];
    let hh = this.h[7];

    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (hh + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      hh = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    this.h[0] = (this.h[0] + a) >>> 0;
    this.h[1] = (this.h[1] + b) >>> 0;
    this.h[2] = (this.h[2] + c) >>> 0;
    this.h[3] = (this.h[3] + d) >>> 0;
    this.h[4] = (this.h[4] + e) >>> 0;
    this.h[5] = (this.h[5] + f) >>> 0;
    this.h[6] = (this.h[6] + g) >>> 0;
    this.h[7] = (this.h[7] + hh) >>> 0;
  }

  digestHex(): string {
    const bitLenHigh = Math.floor((this.totalBytes * 8) / 0x100000000);
    const bitLenLow = (this.totalBytes * 8) >>> 0;

    const padLen = this.blockOffset < 56 ? 56 - this.blockOffset : 120 - this.blockOffset;
    const pad = new Uint8Array(padLen + 8);
    pad[0] = 0x80;

    const view = new DataView(pad.buffer);
    view.setUint32(padLen, bitLenHigh, false);
    view.setUint32(padLen + 4, bitLenLow, false);

    // 避免修改 totalBytes，直接推送补齐块
    let offset = 0;
    const blockOffset = this.blockOffset;
    if (blockOffset > 0) {
      const needed = 64 - blockOffset;
      this.block.set(pad.subarray(0, needed), blockOffset);
      this.compress(this.block, 0);
      offset = needed;
    }
    while (offset + 64 <= pad.length) {
      this.compress(pad, offset);
      offset += 64;
    }

    let hex = '';
    for (let i = 0; i < 8; i++) {
      hex += this.h[i].toString(16).padStart(8, '0');
    }
    return hex;
  }
}

export function sha256HexSync(data: Uint8Array): string {
  return new Sha256().update(data).digestHex();
}

export async function sha256Hex(data: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (subtle && typeof subtle.digest === 'function') {
    const copy = new Uint8Array(data.byteLength);
    copy.set(data);
    const digest = await subtle.digest('SHA-256', copy.buffer);
    const bytes = new Uint8Array(digest);
    let hex = '';
    for (let i = 0; i < bytes.length; i++) {
      hex += bytes[i].toString(16).padStart(2, '0');
    }
    return hex;
  }
  return sha256HexSync(data);
}

const STREAM_CHUNK_BYTES = 2 * 1024 * 1024; // 2 MB

export async function sha256HexBlob(blob: Blob): Promise<string> {
  if (blob.size <= STREAM_CHUNK_BYTES) {
    const buf = new Uint8Array(await blob.arrayBuffer());
    return sha256Hex(buf);
  }
  const hasher = new Sha256();
  for (let offset = 0; offset < blob.size; offset += STREAM_CHUNK_BYTES) {
    const slice = blob.slice(offset, Math.min(offset + STREAM_CHUNK_BYTES, blob.size));
    hasher.update(new Uint8Array(await slice.arrayBuffer()));
  }
  return hasher.digestHex();
}
