import fs from 'node:fs/promises';
import path from 'node:path';
import { deflateSync } from 'fflate';
import { sha256HexSync } from '../src/shared/sha256.js';
import { exportBankToZip } from '../src/shared/zip-export.js';
import { importBankFromZip } from '../src/shared/zip-import.js';
import type { QuestionRecord, StoredMediaRecord } from '../src/shared/types.js';

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let j = 0; j < 8; j++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  const crc = crc32(out.subarray(4, 8 + data.length));
  view.setUint32(8 + data.length, crc, false);
  return out;
}

/**
 * 构造一个合法的最小 RGB PNG（16×16 纯色方块，可直接被浏览器解码）
 */
export function makeTinyPng(r: number, g: number, b: number, size = 16): Uint8Array {
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, size, false);
  ihdrView.setUint32(4, size, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const raw = new Uint8Array((1 + size * 3) * size);
  for (let y = 0; y < size; y++) {
    const rowStart = y * (1 + size * 3);
    raw[rowStart] = 0;
    for (let x = 0; x < size; x++) {
      const px = rowStart + 1 + x * 3;
      raw[px] = r;
      raw[px + 1] = g;
      raw[px + 2] = b;
    }
  }

  const idat = deflateSync(raw);
  const c1 = pngChunk('IHDR', ihdr);
  const c2 = pngChunk('IDAT', idat);
  const c3 = pngChunk('IEND', new Uint8Array(0));

  const out = new Uint8Array(sig.length + c1.length + c2.length + c3.length);
  let off = 0;
  for (const part of [sig, c1, c2, c3]) {
    out.set(part, off);
    off += part.length;
  }
  return out;
}

/**
 * 构造一个最小合法 JPEG（SOI + APP0 + DQT + SOF0 + DHT + SOS + EOI）
 */
export function makeTinyJpeg(): Uint8Array {
  return new Uint8Array([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
    0x01, 0x01, 0x00, 0x48, 0x00, 0x48, 0x00, 0x00, 0xff, 0xdb, 0x00, 0x43,
    0x00, 0x08, 0x06, 0x06, 0x07, 0x06, 0x05, 0x08, 0x07, 0x07, 0x07, 0x09,
    0x09, 0x08, 0x0a, 0x0c, 0x14, 0x0d, 0x0c, 0x0b, 0x0b, 0x0c, 0x19, 0x12,
    0x13, 0x0f, 0x14, 0x1d, 0x1a, 0x1f, 0x1e, 0x1d, 0x1a, 0x1c, 0x1c, 0x20,
    0x24, 0x2e, 0x27, 0x20, 0x22, 0x2c, 0x23, 0x1c, 0x1c, 0x28, 0x37, 0x29,
    0x2c, 0x30, 0x31, 0x34, 0x34, 0x34, 0x1f, 0x27, 0x39, 0x3d, 0x38, 0x32,
    0x3c, 0x2e, 0x33, 0x34, 0x32, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x01,
    0x00, 0x01, 0x01, 0x01, 0x11, 0x00, 0xff, 0xc4, 0x00, 0x14, 0x00, 0x01,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x09, 0xff, 0xc4, 0x00, 0x14, 0x10, 0x01, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    0x00, 0x00, 0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00,
    0xd2, 0xcf, 0x20, 0xff, 0xd9,
  ]);
}

/**
 * 构造一个可播放的 1 秒 440Hz PCM WAV 文件（单声道 8kHz 8-bit）
 */
export function makeSampleWav(seconds = 1, sampleRate = 8000): Uint8Array {
  const numSamples = Math.floor(seconds * sampleRate);
  const dataSize = numSamples;
  const buf = new Uint8Array(44 + dataSize);
  const view = new DataView(buf.buffer);
  const writeAscii = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) buf[off + i] = s.charCodeAt(i);
  };
  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate, true);
  view.setUint16(32, 1, true);
  view.setUint16(34, 8, true);
  writeAscii(36, 'data');
  view.setUint32(40, dataSize, true);

  for (let i = 0; i < numSamples; i++) {
    buf[44 + i] = Math.round(128 + 60 * Math.sin((2 * Math.PI * 440 * i) / sampleRate));
  }
  return buf;
}

/**
 * 构造一个含两个合法 MPEG-1 Layer III 帧的极简 MP3 文件（128kbps 44.1kHz，每帧 417 字节）
 */
export function makeSampleMp3(): Uint8Array {
  const frameLen = 417;
  const out = new Uint8Array(frameLen * 2);
  for (let f = 0; f < 2; f++) {
    const off = f * frameLen;
    // 0xFF 0xFB 0x90 0x00 => MPEG1, Layer III, no CRC, 128kbps, 44100Hz, no padding
    out[off] = 0xff;
    out[off + 1] = 0xfb;
    out[off + 2] = 0x90;
    out[off + 3] = 0x00;
  }
  return out;
}

function makeMediaRecord(
  bytes: Uint8Array,
  ext: 'png' | 'jpg' | 'wav' | 'mp3',
): StoredMediaRecord {
  const sha = sha256HexSync(bytes);
  const mimeMap = {
    png: 'image/png',
    jpg: 'image/jpeg',
    wav: 'audio/wav',
    mp3: 'audio/mpeg',
  } as const;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy], { type: mimeMap[ext] });
  return {
    filename: `${sha}.${ext}`,
    sha256: sha,
    size: blob.size,
    ext,
    mimeType: mimeMap[ext],
    kind: ext === 'png' || ext === 'jpg' ? 'image' : 'audio',
    blob,
    createdAt: '2026-12-20T00:00:00Z',
  };
}

export async function buildSampleBankZip() {
  const pngA = makeMediaRecord(makeTinyPng(29, 78, 216), 'png');
  const jpgB = makeMediaRecord(makeTinyJpeg(), 'jpg');
  const wavAudio = makeMediaRecord(makeSampleWav(1, 8000), 'wav');
  const mp3Audio = makeMediaRecord(makeSampleMp3(), 'mp3');

  const mediaMap = new Map<string, StoredMediaRecord>([
    [pngA.filename, pngA],
    [jpgB.filename, jpgB],
    [wavAudio.filename, wavAudio],
    [mp3Audio.filename, mp3Audio],
  ]);

  const questions: QuestionRecord[] = [
    {
      uid: '11111111-1111-4111-8111-111111111111',
      type: 0,
      level: 2,
      status: 'ready',
      content: '请识别下图中的色块与纯图选项示例',
      options: ['', '示波器', '万用表', '频谱仪'],
      option_images: [jpgB.filename, '', '', ''],
      answer: 'A',
      tags: ['电子', '示例'],
      author: 'Alice',
      updated_by: 'Alice',
      notes: '内部复核备注：本字段不应在大屏展示',
      image: pngA.filename,
      audio: '',
      audio_start: 0,
      audio_end: 0,
      createdAt: '2026-12-20T00:00:00Z',
      updatedAt: '2026-12-20T00:00:00Z',
    },
    {
      uid: '22222222-2222-4222-8222-222222222222',
      type: 1,
      level: 1,
      status: 'ready',
      content: '',
      answer: '440Hz',
      tags: ['物理', '音频'],
      author: 'Alice',
      updated_by: 'Bob',
      notes: '纯音题干测试，audio_start=0.2, audio_end=0.8',
      image: '',
      audio: wavAudio.filename,
      audio_start: 0.2,
      audio_end: 0.8,
      createdAt: '2026-12-20T00:00:00Z',
      updatedAt: '2026-12-20T00:00:00Z',
    },
    {
      uid: '33333333-3333-4333-8333-333333333333',
      type: 2,
      level: 3,
      status: 'ready',
      content: '请根据以下 4 条由难到易的线索猜出该物理量',
      info: [
        '它的国际单位名称以一位英国物理学家命名',
        '在交流电路中它用于描述周期性变化的快慢',
        '标准音乐会音高 A4 对应的值为 440',
        '单位符号为 Hz',
      ],
      answer: '频率',
      tags: ['物理'],
      author: 'Bob',
      updated_by: 'Bob',
      notes: '含 MP3 STORE 压缩测试',
      image: '',
      audio: mp3Audio.filename,
      audio_start: 0,
      audio_end: 0,
      createdAt: '2026-12-20T00:00:00Z',
      updatedAt: '2026-12-20T00:00:00Z',
    },
  ];

  const exported = await exportBankToZip({
    questions,
    media: {
      getMeta: (fn) => mediaMap.get(fn),
      readBlob: async (fn) => mediaMap.get(fn)?.blob,
    },
    exporter: 'Alice',
    notes: '含图片(PNG/JPG)与音频(WAV/MP3)的 Responder schema_version:1 合规示例包',
  });

  return { exported, mediaMap, questions };
}

async function main() {
  const outDir = path.resolve('samples');
  await fs.mkdir(outDir, { recursive: true });
  const outFile = path.join(outDir, 'sample-responder-bank.zip');
  const { exported } = await buildSampleBankZip();
  const bytes = new Uint8Array(await exported.blob.arrayBuffer());
  await fs.writeFile(outFile, bytes);

  // 回读自检
  const imported = await importBankFromZip(exported.blob);
  console.log(
    `Generated ${outFile} (${bytes.length} bytes): ${imported.questions.length} questions, ${imported.media.length} media files, schema_version=${imported.manifest.schema_version}`,
  );
}

if (process.argv[1] && path.resolve(process.argv[1]).endsWith('generate-sample-zip.ts')) {
  void main();
}
