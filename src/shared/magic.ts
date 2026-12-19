import {
  AUDIO_EXT_SET,
  EXT_TO_MIME,
  IMAGE_EXT_SET,
  type CanonicalMediaExt,
  type MediaKind,
} from './constants.js';

export interface DetectedMedia {
  ext: CanonicalMediaExt;
  mimeType: string;
  kind: MediaKind;
}

export type MagicCheckResult =
  | { ok: true; media: DetectedMedia }
  | { ok: false; error: string };

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

// 允许的 M4A / MP4 音频容器品牌（排除视频专用 qt 等）
const M4A_BRANDS = new Set([
  'M4A ',
  'M4B ',
  'M4P ',
  'isom',
  'iso2',
  'mp41',
  'mp42',
  'dash',
]);

// MPEG 比特率与采样率查表（用于严格校验无 ID3 的裸 MP3 帧头）
const MPEG1_L3_BITRATES = [
  0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0,
];
const MPEG2_L3_BITRATES = [
  0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0,
];
const MPEG1_SAMPLERATES = [44100, 48000, 32000, 0];
const MPEG2_SAMPLERATES = [22050, 24000, 16000, 0];
const MPEG25_SAMPLERATES = [11025, 12000, 8000, 0];

export function normalizeMediaExt(rawExt: string): string {
  const lower = rawExt.trim().toLowerCase().replace(/^\./, '');
  return lower === 'jpeg' ? 'jpg' : lower;
}

export function normalizeMediaFilename(filename: string): string {
  return filename.trim().toLowerCase().replace(/\.jpeg$/, '.jpg');
}

function asciiAt(bytes: Uint8Array, start: number, len: number): string {
  if (bytes.length < start + len) return '';
  let out = '';
  for (let i = 0; i < len; i++) {
    out += String.fromCharCode(bytes[start + i]);
  }
  return out;
}

function hasTextMarkupPrefix(bytes: Uint8Array): boolean {
  let offset = 0;
  // 跳过 UTF-8 BOM
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    offset = 3;
  } else if (
    bytes.length >= 2 &&
    ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff))
  ) {
    // 检出 UTF-16 BOM 时解码前 256 字节检查 SVG/HTML/XML
    const sample = bytes.subarray(2, Math.min(bytes.length, 258));
    let ascii = '';
    for (let i = 0; i + 1 < sample.length; i += 2) {
      const ch = bytes[0] === 0xff ? sample[i] : sample[i + 1];
      if (ch !== 0) ascii += String.fromCharCode(ch);
    }
    const lower = ascii.trimStart().toLowerCase();
    return (
      lower.startsWith('<svg') ||
      lower.startsWith('<?xml') ||
      lower.startsWith('<!doctype') ||
      lower.startsWith('<html') ||
      lower.startsWith('<script')
    );
  }

  while (
    offset < bytes.length &&
    offset < 64 &&
    (bytes[offset] === 0x20 ||
      bytes[offset] === 0x09 ||
      bytes[offset] === 0x0a ||
      bytes[offset] === 0x0d)
  ) {
    offset++;
  }

  if (offset >= bytes.length || bytes[offset] !== 0x3c /* '<' */) {
    return false;
  }

  const head = asciiAt(bytes, offset, Math.min(64, bytes.length - offset)).toLowerCase();
  return (
    head.startsWith('<svg') ||
    head.startsWith('<?xml') ||
    head.startsWith('<!doctype') ||
    head.startsWith('<html') ||
    head.startsWith('<script') ||
    head.startsWith('<head') ||
    head.startsWith('<body') ||
    head.startsWith('<!--')
  );
}

function isPng(bytes: Uint8Array): boolean {
  if (bytes.length < 8) return false;
  for (let i = 0; i < PNG_MAGIC.length; i++) {
    if (bytes[i] !== PNG_MAGIC[i]) return false;
  }
  return true;
}

function isJpeg(bytes: Uint8Array): boolean {
  return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

function isGif(bytes: Uint8Array): boolean {
  const sig = asciiAt(bytes, 0, 6);
  return sig === 'GIF87a' || sig === 'GIF89a';
}

function isWebp(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 12 &&
    asciiAt(bytes, 0, 4) === 'RIFF' &&
    asciiAt(bytes, 8, 4) === 'WEBP'
  );
}

function isWav(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 12 &&
    asciiAt(bytes, 0, 4) === 'RIFF' &&
    asciiAt(bytes, 8, 4) === 'WAVE'
  );
}

function isOgg(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && asciiAt(bytes, 0, 4) === 'OggS';
}

function isM4a(bytes: Uint8Array): boolean {
  if (bytes.length < 16) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const boxSize = view.getUint32(0, false);
  if (boxSize < 16 || asciiAt(bytes, 4, 4) !== 'ftyp') return false;
  const majorBrand = asciiAt(bytes, 8, 4);
  if (M4A_BRANDS.has(majorBrand)) return true;
  const end = Math.min(boxSize, bytes.length);
  for (let offset = 16; offset + 4 <= end; offset += 4) {
    if (M4A_BRANDS.has(asciiAt(bytes, offset, 4))) return true;
  }
  return false;
}

function parseMpegFrameLength(bytes: Uint8Array, offset: number): number | null {
  if (offset + 4 > bytes.length) return null;
  const b0 = bytes[offset];
  const b1 = bytes[offset + 1];
  const b2 = bytes[offset + 2];
  if (b0 !== 0xff || (b1 & 0xe0) !== 0xe0) return null;

  const versionBits = (b1 >> 3) & 0x03; // 3=MPEG1, 2=MPEG2, 0=MPEG2.5, 1=reserved
  const layerBits = (b1 >> 1) & 0x03; // 1=Layer III, 2=Layer II, 3=Layer I, 0=reserved
  const bitrateIdx = (b2 >> 4) & 0x0f;
  const sampleRateIdx = (b2 >> 2) & 0x03;
  const padding = (b2 >> 1) & 0x01;

  if (versionBits === 1 || layerBits === 0) return null;
  if (bitrateIdx === 0 || bitrateIdx === 15 || sampleRateIdx === 3) return null;

  const sampleRate =
    versionBits === 3
      ? MPEG1_SAMPLERATES[sampleRateIdx]
      : versionBits === 2
        ? MPEG2_SAMPLERATES[sampleRateIdx]
        : MPEG25_SAMPLERATES[sampleRateIdx];
  if (!sampleRate) return null;

  // 仅针对 Layer III 精确算帧长，Layer I/II 做合理正值检查
  if (layerBits === 1) {
    const kbps =
      versionBits === 3
        ? MPEG1_L3_BITRATES[bitrateIdx]
        : MPEG2_L3_BITRATES[bitrateIdx];
    if (!kbps) return null;
    const coeff = versionBits === 3 ? 144000 : 72000;
    return Math.floor((coeff * kbps) / sampleRate) + padding;
  }
  return -1; // valid Layer I/II sync
}

function isMp3(bytes: Uint8Array): boolean {
  if (bytes.length < 10) return false;

  // ID3v2 标签
  if (asciiAt(bytes, 0, 3) === 'ID3') {
    const major = bytes[3];
    const minor = bytes[4];
    if (major === 0xff || minor === 0xff) return false;
    // syncsafe size 最高位必须为 0
    if (
      (bytes[6] & 0x80) !== 0 ||
      (bytes[7] & 0x80) !== 0 ||
      (bytes[8] & 0x80) !== 0 ||
      (bytes[9] & 0x80) !== 0
    ) {
      return false;
    }
    return true;
  }

  // 裸 MPEG 音频帧
  const frameLen = parseMpegFrameLength(bytes, 0);
  if (frameLen === null) return false;
  if (frameLen > 0 && frameLen + 4 <= bytes.length) {
    // 若数据足够长，验证第二帧头以降低误判概率
    return parseMpegFrameLength(bytes, frameLen) !== null;
  }
  return true;
}

export function detectMediaByMagic(bytes: Uint8Array): MagicCheckResult {
  if (bytes.length === 0) {
    return { ok: false, error: '媒体文件为空。' };
  }
  if (hasTextMarkupPrefix(bytes)) {
    return { ok: false, error: '出于安全限制，严禁导入 SVG、HTML 或 XML 文本文件。' };
  }

  let ext: CanonicalMediaExt | null = null;
  if (isPng(bytes)) ext = 'png';
  else if (isJpeg(bytes)) ext = 'jpg';
  else if (isGif(bytes)) ext = 'gif';
  else if (isWebp(bytes)) ext = 'webp';
  else if (isWav(bytes)) ext = 'wav';
  else if (isOgg(bytes)) ext = 'ogg';
  else if (isM4a(bytes)) ext = 'm4a';
  else if (isMp3(bytes)) ext = 'mp3';

  if (!ext) {
    return {
      ok: false,
      error: '无法识别的文件格式或文件魔数不受支持（仅允许 PNG/JPG/WebP/GIF 图片与 MP3/WAV/OGG/M4A 音频）。',
    };
  }

  const kind: MediaKind = IMAGE_EXT_SET.has(ext)
    ? 'image'
    : AUDIO_EXT_SET.has(ext)
      ? 'audio'
      : 'image';

  return {
    ok: true,
    media: {
      ext,
      mimeType: EXT_TO_MIME[ext],
      kind,
    },
  };
}

export function validateMediaMagicAndExt(
  headerBytes: Uint8Array,
  claimedExt?: string,
): MagicCheckResult {
  const detected = detectMediaByMagic(headerBytes);
  if (!detected.ok) return detected;

  if (claimedExt) {
    const normalizedClaim = normalizeMediaExt(claimedExt);
    if (normalizedClaim !== detected.media.ext) {
      return {
        ok: false,
        error: `文件后缀 (.${claimedExt.replace(/^\./, '')}) 与真实文件魔数 (.${detected.media.ext}) 不一致，疑似伪造后缀。`,
      };
    }
  }

  return detected;
}

export function extractExtFromFilename(filename: string): string {
  const idx = filename.lastIndexOf('.');
  return idx >= 0 ? filename.slice(idx + 1).toLowerCase() : '';
}
