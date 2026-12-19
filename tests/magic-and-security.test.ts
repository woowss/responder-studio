import { describe, expect, it } from 'vitest';
import {
  makeSampleMp3,
  makeSampleWav,
  makeTinyJpeg,
  makeTinyPng,
} from '../scripts/generate-sample-zip.js';
import { detectMediaByMagic, validateMediaMagicAndExt } from '../src/shared/magic.js';
import { sha256HexSync } from '../src/shared/sha256.js';
import { importBankFromZip } from '../src/shared/zip-import.js';
import { buildRawZip } from './contract-and-zip.test.js';

describe('Magic-byte sniffing & spoofing defense', () => {
  it('accepts valid image and audio formats', () => {
    expect(validateMediaMagicAndExt(makeTinyPng(1, 2, 3), 'png').ok).toBe(true);
    expect(validateMediaMagicAndExt(makeTinyJpeg(), 'jpeg')).toMatchObject({
      ok: true,
      media: { ext: 'jpg', mimeType: 'image/jpeg', kind: 'image' },
    });
    expect(validateMediaMagicAndExt(makeSampleWav(0.2, 8000), 'wav').ok).toBe(true);
    expect(validateMediaMagicAndExt(makeSampleMp3(), 'mp3').ok).toBe(true);
    expect(detectMediaByMagic(new TextEncoder().encode('GIF89a\x01\x00\x01\x00')).ok).toBe(true);
    expect(detectMediaByMagic(new TextEncoder().encode('OggS\x00\x02\x00\x00')).ok).toBe(true);

    const webp = new Uint8Array(16);
    webp.set(new TextEncoder().encode('RIFF'), 0);
    webp.set(new TextEncoder().encode('WEBP'), 8);
    expect(validateMediaMagicAndExt(webp, 'webp').ok).toBe(true);

    const m4a = new Uint8Array(20);
    new DataView(m4a.buffer).setUint32(0, 20, false);
    m4a.set(new TextEncoder().encode('ftypM4A '), 4);
    expect(validateMediaMagicAndExt(m4a, 'm4a').ok).toBe(true);
  });

  it('rejects SVG, HTML, XML, BOM-wrapped markup, and spoofed extensions', () => {
    const samples = [
      '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
      '<?xml version="1.0"?><svg></svg>',
      '  \n<!DOCTYPE html><html></html>',
      '<html><body>hi</body></html>',
      '\uFEFF<svg></svg>',
      '<script>alert(1)</script>',
    ];
    for (const s of samples) {
      const res = validateMediaMagicAndExt(new TextEncoder().encode(s), 'png');
      expect(res.ok).toBe(false);
    }

    // PNG 文件伪装成 .jpg 后缀
    const spoofed = validateMediaMagicAndExt(makeTinyPng(0, 0, 0), 'jpg');
    expect(spoofed.ok).toBe(false);

    // 垃圾字节伪装成 .mp3
    const fakeMp3 = validateMediaMagicAndExt(new Uint8Array(64).fill(0x42), 'mp3');
    expect(fakeMp3.ok).toBe(false);
  });
});

describe('ZIP import security guards', () => {
  const minimalManifest = new TextEncoder().encode(
    JSON.stringify({ schema_version: 1, exported_at: '2026-12-20T00:00:00Z', exporter: 'T', media: [], questions: [] }),
  );

  it('rejects zip slip, absolute path, drive letter, backslash, dot segments, symlink, and duplicates', async () => {
    const badNames = [
      '../evil.json',
      'media/../../evil.png',
      '/manifest.json',
      'C:manifest.json',
      `media\\${'a'.repeat(64)}.png`,
      './manifest.json',
      'random.txt',
      `media/sub/${'a'.repeat(64)}.png`,
    ];

    for (const name of badNames) {
      const raw = buildRawZip([
        { name: 'manifest.json', data: minimalManifest },
        { name, data: new Uint8Array([1, 2, 3]) },
      ]);
      await expect(importBankFromZip(new Blob([new Uint8Array(raw)]))).rejects.toThrow();
    }

    // Unix symlink
    const symlinkRaw = buildRawZip([
      { name: 'manifest.json', data: minimalManifest },
      {
        name: `media/${'a'.repeat(64)}.png`,
        data: makeTinyPng(0, 0, 0),
        versionMadeBy: (3 << 8) | 20,
        externalAttrs: (0o120777 << 16) >>> 0,
      },
    ]);
    await expect(importBankFromZip(new Blob([new Uint8Array(symlinkRaw)]))).rejects.toThrow(/符号链接/);

    // Duplicate entry
    const dupRaw = buildRawZip([
      { name: 'manifest.json', data: minimalManifest },
      { name: 'manifest.json', data: minimalManifest },
    ]);
    await expect(importBankFromZip(new Blob([new Uint8Array(dupRaw)]))).rejects.toThrow(/重复条目/);

    // Duplicate after .jpeg -> .jpg normalization
    const jpg = makeTinyJpeg();
    const sha = sha256HexSync(jpg);
    const dupExtRaw = buildRawZip([
      { name: 'manifest.json', data: minimalManifest },
      { name: `media/${sha}.jpg`, data: jpg },
      { name: `media/${sha}.jpeg`, data: jpg },
    ]);
    await expect(importBankFromZip(new Blob([new Uint8Array(dupExtRaw)]))).rejects.toThrow(/重复媒体/);
  });

  it('blocks >100:1 compression ratio on manifest.json while allowing silent WAV in media/', async () => {
    // 1. manifest.json 高压缩比轰炸（空白填充极易超过 100:1）
    const bombManifest = new TextEncoder().encode(
      `{"schema_version":1,"questions":[],"media":[],"exported_at":"2026-12-20T00:00:00Z","exporter":"x"}${' '.repeat(250_000)}`,
    );
    const bombZip = buildRawZip([{ name: 'manifest.json', data: bombManifest, method: 8 }]);
    await expect(importBankFromZip(new Blob([new Uint8Array(bombZip)]))).rejects.toThrow(/压缩比/);

    // 2. 静音 WAV 压缩比 > 100:1 不应被误拦截
    const silentSamples = 300_000;
    const wav = new Uint8Array(44 + silentSamples);
    const v = new DataView(wav.buffer);
    const asc = (o: number, s: string) => [...s].forEach((ch, i) => (wav[o + i] = ch.charCodeAt(0)));
    asc(0, 'RIFF');
    v.setUint32(4, 36 + silentSamples, true);
    asc(8, 'WAVE');
    asc(12, 'fmt ');
    v.setUint32(16, 16, true);
    v.setUint16(20, 1, true);
    v.setUint16(22, 1, true);
    v.setUint32(24, 8000, true);
    v.setUint32(28, 8000, true);
    v.setUint16(32, 1, true);
    v.setUint16(34, 8, true);
    asc(36, 'data');
    v.setUint32(40, silentSamples, true);
    const wavSha = sha256HexSync(wav);

    const silentZip = buildRawZip([
      { name: 'manifest.json', data: minimalManifest, method: 8 },
      { name: `media/${wavSha}.wav`, data: wav, method: 8 },
    ]);
    const imported = await importBankFromZip(new Blob([new Uint8Array(silentZip)]));
    expect(imported.media).toHaveLength(1);
    expect(imported.media[0].filename).toBe(`${wavSha}.wav`);
  });

  it('rejects SHA-256 mismatch and CRC-32 corruption', async () => {
    const png = makeTinyPng(255, 0, 0);
    const wrongSha = '0'.repeat(64);
    const badShaZip = buildRawZip([
      { name: 'manifest.json', data: minimalManifest },
      { name: `media/${wrongSha}.png`, data: png },
    ]);
    await expect(importBankFromZip(new Blob([new Uint8Array(badShaZip)]))).rejects.toThrow(/SHA-256/);

    const realSha = sha256HexSync(png);
    const badCrcZip = buildRawZip([
      { name: 'manifest.json', data: minimalManifest },
      { name: `media/${realSha}.png`, data: png, overrideCrc: 0xdeadbeef },
    ]);
    await expect(importBankFromZip(new Blob([new Uint8Array(badCrcZip)]))).rejects.toThrow(/CRC-32/);
  });
});
