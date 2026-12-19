import { describe, expect, it } from 'vitest';
import { buildSampleBankZip } from '../scripts/generate-sample-zip.js';
import { MEDIA_FILENAME_CANONICAL_REGEX, SCHEMA_VERSION } from '../src/shared/constants.js';
import { importBankFromZip } from '../src/shared/zip-import.js';

describe('Sample bank ZIP with image & audio', () => {
  it('conforms 100% to Responder schema_version:1 contract', async () => {
    const { exported } = await buildSampleBankZip();
    const { manifest, questions, media, warnings } = await importBankFromZip(exported.blob);

    expect(warnings).toHaveLength(0);
    expect(manifest.schema_version).toBe(SCHEMA_VERSION);
    expect(manifest.exporter).toBe('Alice');
    expect(manifest.media).toHaveLength(4);
    expect(questions).toHaveLength(3);
    expect(media).toHaveLength(4);

    for (const m of manifest.media) {
      expect(MEDIA_FILENAME_CANONICAL_REGEX.test(m.filename)).toBe(true);
      expect(m.filename).toBe(`${m.sha256}.${m.ext}`);
      expect(m.size).toBeGreaterThan(0);
    }

    for (const q of manifest.questions) {
      expect('used' in q).toBe(false);
      if (q.image) expect(MEDIA_FILENAME_CANONICAL_REGEX.test(q.image)).toBe(true);
      if (q.audio) expect(MEDIA_FILENAME_CANONICAL_REGEX.test(q.audio)).toBe(true);
      if (q.audio_end > 0) expect(q.audio_end).toBeGreaterThan(q.audio_start);
    }

    // 校验选择题纯图选项槽位、填空纯音题干、信息题 4 条线索
    expect(manifest.questions[0].type).toBe(0);
    expect(manifest.questions[0].options?.[0]).toBe('');
    expect(manifest.questions[0].option_images?.[0]).toMatch(/\.jpg$/);

    expect(manifest.questions[1].type).toBe(1);
    expect(manifest.questions[1].content).toBe('');
    expect(manifest.questions[1].audio).toMatch(/\.wav$/);
    expect(manifest.questions[1].audio_start).toBe(0.2);
    expect(manifest.questions[1].audio_end).toBe(0.8);

    expect(manifest.questions[2].type).toBe(2);
    expect(manifest.questions[2].info).toHaveLength(4);
    expect(manifest.questions[2].audio).toMatch(/\.mp3$/);
  });
});
