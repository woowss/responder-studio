import { deflateSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import {
  makeSampleMp3,
  makeSampleWav,
  makeTinyJpeg,
  makeTinyPng,
} from '../scripts/generate-sample-zip.js';
import { sha256Hex, sha256HexSync } from '../src/shared/sha256.js';
import type { QuestionRecord, StoredMediaRecord } from '../src/shared/types.js';
import { toExportedQuestion, validateQuestionForExport } from '../src/shared/validate.js';
import { exportBankToZip } from '../src/shared/zip-export.js';
import { importBankFromZip } from '../src/shared/zip-import.js';

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c ^= bytes[i];
    for (let j = 0; j < 8; j++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

export function buildRawZip(
  entries: Array<{
    name: string;
    data: Uint8Array;
    method?: 0 | 8;
    versionMadeBy?: number;
    externalAttrs?: number;
    overrideCrc?: number;
  }>,
): Uint8Array {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;

  for (const e of entries) {
    const nameBytes = encoder.encode(e.name);
    const method = e.method ?? 0;
    const compData = method === 8 ? deflateSync(e.data) : e.data;
    const crc = e.overrideCrc ?? crc32(e.data);

    const lfh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lfh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true); // UTF-8
    lv.setUint16(8, method, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, compData.length, true);
    lv.setUint32(22, e.data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lfh.set(nameBytes, 30);

    localParts.push(lfh, compData);

    const cd = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, e.versionMadeBy ?? 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, method, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, compData.length, true);
    cv.setUint32(24, e.data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(38, e.externalAttrs ?? 0, true);
    cv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);
    cdParts.push(cd);

    offset += lfh.length + compData.length;
  }

  const cdSize = cdParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);

  const all = [...localParts, ...cdParts, eocd];
  const total = all.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of all) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

function readZipMethods(bytes: Uint8Array): Map<string, number> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const dec = new TextDecoder();
  let eocd = bytes.length - 22;
  while (eocd >= 0 && view.getUint32(eocd, true) !== 0x06054b50) eocd--;
  const count = view.getUint16(eocd + 10, true);
  let pos = view.getUint32(eocd + 16, true);
  const methods = new Map<string, number>();
  for (let i = 0; i < count; i++) {
    const method = view.getUint16(pos + 10, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const name = dec.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
    methods.set(name, method);
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return methods;
}

describe('SHA-256 fallback', () => {
  it('matches NIST vector and Web Crypto across block boundaries', async () => {
    const empty = new Uint8Array(0);
    expect(sha256HexSync(empty)).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
    const abc = new TextEncoder().encode('abc');
    expect(sha256HexSync(abc)).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );

    for (const len of [55, 56, 63, 64, 65, 119, 120, 128, 1025]) {
      const sample = new Uint8Array(len);
      for (let i = 0; i < len; i++) sample[i] = (i * 31) & 0xff;
      expect(sha256HexSync(sample)).toBe(await sha256Hex(sample));
    }
  });
});

describe('Manifest contract & ZIP round-trip', () => {
  it('exports STORE for compressed media and DEFLATE for manifest/wav, omits used, round-trips accurately', async () => {
    const pngBytes = makeTinyPng(10, 120, 220);
    const jpgBytes = makeTinyJpeg();
    const wavBytes = makeSampleWav(0.5, 8000);
    const mp3Bytes = makeSampleMp3();

    const makeRec = (bytes: Uint8Array, ext: 'png' | 'jpg' | 'wav' | 'mp3'): StoredMediaRecord => {
      const sha = sha256HexSync(bytes);
      const mime =
        ext === 'png'
          ? 'image/png'
          : ext === 'jpg'
            ? 'image/jpeg'
            : ext === 'wav'
              ? 'audio/wav'
              : 'audio/mpeg';
      const copy = new Uint8Array(bytes);
      return {
        filename: `${sha}.${ext}`,
        sha256: sha,
        size: copy.byteLength,
        ext,
        mimeType: mime,
        kind: ext === 'png' || ext === 'jpg' ? 'image' : 'audio',
        blob: new Blob([copy], { type: mime }),
        createdAt: '2026-12-20T00:00:00Z',
      };
    };

    const pngRec = makeRec(pngBytes, 'png');
    const jpgRec = makeRec(jpgBytes, 'jpg');
    const wavRec = makeRec(wavBytes, 'wav');
    const mp3Rec = makeRec(mp3Bytes, 'mp3');
    const mediaMap = new Map([
      [pngRec.filename, pngRec],
      [jpgRec.filename, jpgRec],
      [wavRec.filename, wavRec],
      [mp3Rec.filename, mp3Rec],
    ]);

    const qChoice: QuestionRecord = {
      uid: '11111111-1111-4111-8111-111111111111',
      type: 0,
      level: 2,
      status: 'ready',
      content: '纯图选项与图文混合测试',
      options: ['', '示波器', '万用表', '频谱仪'],
      option_images: [jpgRec.filename, '', '', ''],
      answer: 'A',
      tags: ['电子'],
      author: 'Alice',
      updated_by: 'Alice',
      notes: '仅内部复核',
      image: pngRec.filename,
      audio: '',
      audio_start: 0,
      audio_end: 0,
      createdAt: '2026-12-20T00:00:00Z',
      updatedAt: '2026-12-20T00:00:00Z',
      ...({ used: true } as Record<string, unknown>),
    };

    const qAudio: QuestionRecord = {
      uid: '22222222-2222-4222-8222-222222222222',
      type: 1,
      level: 1,
      status: 'ready',
      content: '', // 纯音频题干允许为空
      answer: '440Hz',
      tags: ['音频'],
      author: 'Bob',
      updated_by: 'Bob',
      notes: '',
      image: '',
      audio: wavRec.filename,
      audio_start: 0.1,
      audio_end: 0.4,
      createdAt: '2026-12-20T00:00:00Z',
      updatedAt: '2026-12-20T00:00:00Z',
    };

    const qInfo: QuestionRecord = {
      uid: '33333333-3333-4333-8333-333333333333',
      type: 2,
      level: 3,
      status: 'draft',
      content: '信息题测试',
      info: ['线索1', '线索2', '线索3', '线索4'],
      answer: '目标',
      tags: ['综合'],
      author: 'Alice',
      updated_by: 'Alice',
      notes: '',
      image: '',
      audio: mp3Rec.filename,
      audio_start: 0,
      audio_end: 0,
      createdAt: '2026-12-20T00:00:00Z',
      updatedAt: '2026-12-20T00:00:00Z',
    };

    const exported = await exportBankToZip({
      questions: [qChoice, qAudio, qInfo],
      media: {
        getMeta: (fn) => mediaMap.get(fn),
        readBlob: async (fn) => mediaMap.get(fn)?.blob,
      },
      exporter: 'Alice',
      notes: 'round-trip test',
    });

    // 校验 manifest 不包含运行期 used 字段
    expect(exported.manifest.schema_version).toBe(1);
    for (const q of exported.manifest.questions) {
      expect('used' in q).toBe(false);
    }

    // 校验压缩方法
    const zipBytes = new Uint8Array(await exported.blob.arrayBuffer());
    const methods = readZipMethods(zipBytes);
    expect(methods.get('manifest.json')).toBe(8); // DEFLATE
    expect(methods.get(`media/${wavRec.filename}`)).toBe(8); // DEFLATE
    expect(methods.get(`media/${pngRec.filename}`)).toBe(0); // STORE
    expect(methods.get(`media/${jpgRec.filename}`)).toBe(0); // STORE
    expect(methods.get(`media/${mp3Rec.filename}`)).toBe(0); // STORE

    // 重新导入并验证 UID 与字段完全保留
    const imported = await importBankFromZip(exported.blob);
    expect(imported.questions.map((q) => q.uid)).toEqual([
      qChoice.uid,
      qAudio.uid,
      qInfo.uid,
    ]);
    expect(imported.questions[0].option_images?.[0]).toBe(jpgRec.filename);
    expect(imported.questions[1].content).toBe('');
    expect(imported.questions[1].audio_start).toBe(0.1);
    expect(imported.questions[1].audio_end).toBe(0.4);
    expect(imported.media).toHaveLength(4);
  });

  it('normalizes .jpeg to .jpg on import and strips incoming used field', async () => {
    const jpgBytes = makeTinyJpeg();
    const sha = sha256HexSync(jpgBytes);
    const manifest = {
      schema_version: 1,
      exported_at: '2026-12-20T00:00:00Z',
      exporter: 'Tester',
      media: [
        {
          filename: `${sha}.jpeg`,
          sha256: sha,
          size: jpgBytes.length,
          ext: 'jpeg',
          mime_type: 'image/jpeg',
        },
      ],
      questions: [
        {
          uid: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          type: 1,
          level: 1,
          content: '',
          answer: '图片题',
          image: `${sha}.jpeg`,
          used: true,
        },
      ],
    };

    const raw = buildRawZip([
      {
        name: 'manifest.json',
        data: new TextEncoder().encode(JSON.stringify(manifest)),
        method: 8,
      },
      {
        name: `media/${sha}.jpeg`,
        data: jpgBytes,
        method: 0,
      },
    ]);

    const imported = await importBankFromZip(new Blob([new Uint8Array(raw)]));
    expect(imported.media[0].filename).toBe(`${sha}.jpg`);
    expect(imported.media[0].ext).toBe('jpg');
    expect(imported.questions[0].image).toBe(`${sha}.jpg`);
    expect(imported.questions[0].status).toBe('ready'); // 缺省视为 ready
    expect(imported.questions[0].uid).toBe('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    expect('used' in imported.questions[0]).toBe(false);
    expect('used' in toExportedQuestion(imported.questions[0])).toBe(false);
  });

  it('enforces UTF-8 byte limits, audio range, and bare media filenames', () => {
    const base: QuestionRecord = {
      uid: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      type: 1,
      level: 2,
      status: 'ready',
      content: '测试题',
      answer: '答',
      tags: ['一二三四五六七八九十一二三四五六七八九十一二'], // 22 中文字 = 66 UTF-8 bytes > 64
      author: 'Alice',
      updated_by: 'Alice',
      notes: '',
      image: 'media/' + 'a'.repeat(64) + '.png',
      audio: 'b'.repeat(64) + '.wav',
      audio_start: 5,
      audio_end: 3,
      createdAt: '',
      updatedAt: '',
    };

    const issues = validateQuestionForExport(toExportedQuestion(base));
    const codes = new Set(issues.map((i) => i.code));
    expect(codes.has('tag_too_large')).toBe(true);
    expect(codes.has('invalid_image_ref')).toBe(true);
    expect(codes.has('invalid_audio_range')).toBe(true);
  });
});
