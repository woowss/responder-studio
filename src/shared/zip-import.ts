import { Inflate } from 'fflate';
import {
  AUDIO_EXT_SET,
  EXT_TO_MIME,
  IMAGE_EXT_SET,
  MAX_AUDIO_BYTES,
  MAX_IMAGE_BYTES,
  MAX_MANIFEST_BYTES,
  MAX_NON_MEDIA_RATIO,
  MAX_TOTAL_UNCOMPRESSED_BYTES,
  MAX_ZIP_BYTES,
  MAX_ZIP_ENTRIES,
  MEDIA_FILENAME_IMPORT_REGEX,
  type CanonicalMediaExt,
} from './constants.js';
import {
  extractExtFromFilename,
  normalizeMediaFilename,
  validateMediaMagicAndExt,
} from './magic.js';
import { Sha256 } from './sha256.js';
import type { QuestionRecord, ResponderManifest, StoredMediaRecord } from './types.js';
import { parseAndValidateManifestJson } from './validate.js';

// CRC-32 标准查表（用于校验 ZIP 条目完整性）
const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let j = 0; j < 8; j++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC32_TABLE[i] = c >>> 0;
}

class Crc32 {
  private crc = 0xffffffff;
  update(bytes: Uint8Array): void {
    let c = this.crc;
    for (let i = 0; i < bytes.length; i++) {
      c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    }
    this.crc = c;
  }
  digest(): number {
    return (this.crc ^ 0xffffffff) >>> 0;
  }
}

interface ZipCentralEntry {
  name: string;
  versionMadeBy: number;
  flags: number;
  compressionMethod: number;
  crc32: number;
  compressedSize: number;
  uncompressedSize: number;
  externalFileAttributes: number;
  localHeaderOffset: number;
}

const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;

const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

function decodeUtf8Strict(bytes: Uint8Array, label: string): string {
  try {
    return utf8Decoder.decode(bytes);
  } catch {
    throw new Error(`${label} 包含非法 UTF-8 字节序列。`);
  }
}

function validateZipEntryPath(rawName: string): 'manifest' | 'media_dir' | { mediaCanonical: string; rawExt: string; expectedSha: string } {
  if (!rawName || rawName.includes('\0')) {
    throw new Error('ZIP 包含空路径或非法空字符条目。');
  }
  if (rawName.includes('\\')) {
    throw new Error(`ZIP 条目路径严禁包含反斜杠：${rawName}`);
  }
  if (rawName.startsWith('/')) {
    throw new Error(`ZIP 条目路径严禁使用绝对路径：${rawName}`);
  }
  if (/^[A-Za-z]:/.test(rawName)) {
    throw new Error(`ZIP 条目路径严禁包含盘符：${rawName}`);
  }

  const segments = rawName.split('/');
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (seg === '.' || seg === '..') {
      throw new Error(`ZIP 条目路径严禁包含 "." 或 ".."：${rawName}`);
    }
    if (seg === '' && !(i === segments.length - 1 && rawName === 'media/')) {
      throw new Error(`ZIP 条目路径包含非法空段：${rawName}`);
    }
  }

  if (rawName === 'manifest.json') return 'manifest';
  if (rawName === 'media/') return 'media_dir';

  if (rawName.startsWith('media/')) {
    const rest = rawName.slice('media/'.length);
    if (!MEDIA_FILENAME_IMPORT_REGEX.test(rest)) {
      throw new Error(`media/ 下存在非法文件名：${rawName}`);
    }
    const rawExt = extractExtFromFilename(rest);
    const expectedSha = rest.slice(0, 64);
    const mediaCanonical = normalizeMediaFilename(rest);
    return { mediaCanonical, rawExt, expectedSha };
  }

  throw new Error(`ZIP 包含未授权的根目录文件或子目录：${rawName}`);
}

function isSymlinkEntry(entry: ZipCentralEntry): boolean {
  const hostOs = (entry.versionMadeBy >>> 8) & 0xff;
  const unixMode = (entry.externalFileAttributes >>> 16) & 0o170000;
  // Unix (3) 或 macOS Darwin (19) 符号链接
  if ((hostOs === 3 || hostOs === 19) && unixMode === 0o120000) {
    return true;
  }
  // 即使制作方未正确标注 hostOs，若高 16 位明确带有 symlink 类型位仍拦截
  if (unixMode === 0o120000) {
    return true;
  }
  return false;
}

async function readSlice(blob: Blob, start: number, end: number): Promise<Uint8Array> {
  if (start < 0 || end > blob.size || start > end) {
    throw new Error('ZIP 文件结构损坏（读取越界）。');
  }
  return new Uint8Array(await blob.slice(start, end).arrayBuffer());
}

async function parseCentralDirectory(blob: Blob): Promise<ZipCentralEntry[]> {
  if (blob.size < 22) {
    throw new Error('文件过小，不是合法的 .zip 归档。');
  }
  if (blob.size > MAX_ZIP_BYTES) {
    throw new Error('.zip 题库包超过 1 GB 导入上限。');
  }

  const tailLen = Math.min(blob.size, 65535 + 22);
  const tailStart = blob.size - tailLen;
  const tail = await readSlice(blob, tailStart, blob.size);
  const tailView = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);

  let eocdOffsetInTail = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tailView.getUint32(i, true) === EOCD_SIG) {
      const commentLen = tailView.getUint16(i + 20, true);
      if (i + 22 + commentLen === tail.length) {
        eocdOffsetInTail = i;
        break;
      }
    }
  }

  if (eocdOffsetInTail < 0) {
    throw new Error('未找到 ZIP 中央目录结束标记（EOCD），文件可能已损坏。');
  }

  const diskNum = tailView.getUint16(eocdOffsetInTail + 4, true);
  const cdDisk = tailView.getUint16(eocdOffsetInTail + 6, true);
  if (diskNum !== 0 || cdDisk !== 0) {
    throw new Error('不支持分卷 ZIP 归档。');
  }

  const entryCount = tailView.getUint16(eocdOffsetInTail + 10, true);
  const cdSize = tailView.getUint32(eocdOffsetInTail + 12, true);
  const cdOffset = tailView.getUint32(eocdOffsetInTail + 16, true);

  if (entryCount === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new Error('暂不支持 ZIP64 格式（单个题库包上限为 1 GB）。');
  }
  if (entryCount > MAX_ZIP_ENTRIES) {
    throw new Error(`ZIP 条目数过多（上限 ${MAX_ZIP_ENTRIES}）。`);
  }
  if (cdOffset + cdSize > tailStart + eocdOffsetInTail) {
    throw new Error('ZIP 中央目录偏移非法，文件可能已损坏。');
  }

  const cdBytes = await readSlice(blob, cdOffset, cdOffset + cdSize);
  const cdView = new DataView(cdBytes.buffer, cdBytes.byteOffset, cdBytes.byteLength);

  const entries: ZipCentralEntry[] = [];
  let pos = 0;

  for (let i = 0; i < entryCount; i++) {
    if (pos + 46 > cdBytes.length || cdView.getUint32(pos, true) !== CD_SIG) {
      throw new Error('ZIP 中央目录条目损坏。');
    }

    const versionMadeBy = cdView.getUint16(pos + 4, true);
    const flags = cdView.getUint16(pos + 8, true);
    const compressionMethod = cdView.getUint16(pos + 10, true);
    const crc32 = cdView.getUint32(pos + 16, true);
    const compressedSize = cdView.getUint32(pos + 20, true);
    const uncompressedSize = cdView.getUint32(pos + 24, true);
    const nameLen = cdView.getUint16(pos + 28, true);
    const extraLen = cdView.getUint16(pos + 30, true);
    const commentLen = cdView.getUint16(pos + 32, true);
    const externalFileAttributes = cdView.getUint32(pos + 38, true);
    const localHeaderOffset = cdView.getUint32(pos + 42, true);

    if (pos + 46 + nameLen + extraLen + commentLen > cdBytes.length) {
      throw new Error('ZIP 中央目录条目越界。');
    }

    const nameBytes = cdBytes.subarray(pos + 46, pos + 46 + nameLen);
    const name = decodeUtf8Strict(nameBytes, 'ZIP 条目名');

    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localHeaderOffset === 0xffffffff) {
      throw new Error(`条目 ${name} 使用了不支持的 ZIP64 扩展头。`);
    }

    // 禁止加密条目
    if ((flags & 0x0001) !== 0) {
      throw new Error(`不支持加密 ZIP 条目：${name}`);
    }

    entries.push({
      name,
      versionMadeBy,
      flags,
      compressionMethod,
      crc32,
      compressedSize,
      uncompressedSize,
      externalFileAttributes,
      localHeaderOffset,
    });

    pos += 46 + nameLen + extraLen + commentLen;
  }

  return entries;
}

const STREAM_SLICE_BYTES = 256 * 1024; // 256 KB

async function readEntryStreamed(
  blob: Blob,
  entry: ZipCentralEntry,
  options: {
    maxBytes: number;
    enforceRatio: boolean;
    onHeader?: (bytes: Uint8Array) => void;
    onChunk: (chunk: Uint8Array) => void;
  },
): Promise<{ uncompressedBytes: number; crc32: number }> {
  const lfh = await readSlice(blob, entry.localHeaderOffset, entry.localHeaderOffset + 30);
  const lfhView = new DataView(lfh.buffer, lfh.byteOffset, lfh.byteLength);
  if (lfhView.getUint32(0, true) !== LFH_SIG) {
    throw new Error(`条目 ${entry.name} 本地文件头损坏。`);
  }
  const lfhNameLen = lfhView.getUint16(26, true);
  const lfhExtraLen = lfhView.getUint16(28, true);
  const dataStart = entry.localHeaderOffset + 30 + lfhNameLen + lfhExtraLen;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > blob.size) {
    throw new Error(`条目 ${entry.name} 数据越界。`);
  }

  if (options.enforceRatio) {
    const compDenom = Math.max(1, entry.compressedSize);
    if (entry.uncompressedSize / compDenom > MAX_NON_MEDIA_RATIO) {
      throw new Error(`非媒体条目 ${entry.name} 压缩比异常（超过 ${MAX_NON_MEDIA_RATIO}:1），已拦截。`);
    }
  }
  if (entry.uncompressedSize > options.maxBytes) {
    throw new Error(`条目 ${entry.name} 声明体积超过上限 (${options.maxBytes} 字节)。`);
  }

  const crc = new Crc32();
  let totalOut = 0;
  let headerChecked = false;
  const headerBuf: number[] = [];

  const handleOutput = (chunk: Uint8Array) => {
    if (chunk.length === 0) return;
    totalOut += chunk.length;
    if (totalOut > options.maxBytes) {
      throw new Error(`条目 ${entry.name} 解压后体积超过上限 (${options.maxBytes} 字节)。`);
    }
    if (options.enforceRatio) {
      const compDenom = Math.max(1, entry.compressedSize);
      if (totalOut / compDenom > MAX_NON_MEDIA_RATIO) {
        throw new Error(`非媒体条目 ${entry.name} 实际压缩比超过 ${MAX_NON_MEDIA_RATIO}:1，已拦截。`);
      }
    }
    if (!headerChecked && options.onHeader) {
      const need = Math.min(chunk.length, 4096 - headerBuf.length);
      for (let i = 0; i < need; i++) headerBuf.push(chunk[i]);
      if (headerBuf.length >= 4096) {
        headerChecked = true;
        options.onHeader(new Uint8Array(headerBuf));
      }
    }
    crc.update(chunk);
    options.onChunk(chunk);
  };

  if (entry.compressionMethod === 0) {
    // STORE
    if (entry.compressedSize !== entry.uncompressedSize) {
      throw new Error(`STORE 条目 ${entry.name} 大小字段不一致。`);
    }
    for (let offset = dataStart; offset < dataEnd; offset += STREAM_SLICE_BYTES) {
      const end = Math.min(offset + STREAM_SLICE_BYTES, dataEnd);
      const part = await readSlice(blob, offset, end);
      handleOutput(part);
    }
  } else if (entry.compressionMethod === 8) {
    // DEFLATE（流式解压，逐块校验长度与压缩比）
    let inflateErr: Error | null = null;
    const inflater = new Inflate((chunk) => {
      if (inflateErr) return;
      try {
        handleOutput(chunk);
      } catch (e) {
        inflateErr = e instanceof Error ? e : new Error(String(e));
      }
    });

    for (let offset = dataStart; offset < dataEnd; offset += STREAM_SLICE_BYTES) {
      const end = Math.min(offset + STREAM_SLICE_BYTES, dataEnd);
      const part = await readSlice(blob, offset, end);
      inflater.push(part, end >= dataEnd);
      if (inflateErr) throw inflateErr;
    }
    if (entry.compressedSize === 0) {
      inflater.push(new Uint8Array(0), true);
      if (inflateErr) throw inflateErr;
    }
  } else {
    throw new Error(`条目 ${entry.name} 使用了不支持的压缩方法：${entry.compressionMethod}`);
  }

  if (!headerChecked && options.onHeader) {
    options.onHeader(new Uint8Array(headerBuf));
  }

  const actualCrc = crc.digest();
  if (actualCrc !== entry.crc32) {
    throw new Error(`条目 ${entry.name} CRC-32 校验失败，文件可能已损坏。`);
  }

  return { uncompressedBytes: totalOut, crc32: actualCrc };
}

export interface ImportZipResult {
  manifest: ResponderManifest;
  questions: QuestionRecord[];
  media: StoredMediaRecord[];
  warnings: string[];
}

export async function importBankFromZip(
  file: Blob,
  options?: {
    onProgress?: (current: number, total: number, stage: string) => void;
  },
): Promise<ImportZipResult> {
  const onProgress = options?.onProgress;
  onProgress?.(0, 1, '正在检查 ZIP 目录结构…');

  const entries = await parseCentralDirectory(file);
  const seenNames = new Set<string>();
  const seenCanonicalMedia = new Set<string>();

  let manifestEntry: ZipCentralEntry | null = null;
  const mediaEntries: Array<{
    entry: ZipCentralEntry;
    mediaCanonical: string;
    rawExt: string;
    expectedSha: string;
  }> = [];

  for (const entry of entries) {
    if (isSymlinkEntry(entry)) {
      throw new Error(`ZIP 严禁包含符号链接条目：${entry.name}`);
    }
    if (seenNames.has(entry.name)) {
      throw new Error(`ZIP 包含重复条目：${entry.name}`);
    }
    seenNames.add(entry.name);

    const kind = validateZipEntryPath(entry.name);
    if (kind === 'manifest') {
      manifestEntry = entry;
    } else if (kind === 'media_dir') {
      if (entry.uncompressedSize !== 0 || entry.compressedSize !== 0) {
        throw new Error('media/ 目录条目大小必须为 0。');
      }
    } else {
      // 同时防止同一个 SHA 同时以 .jpg 和 .jpeg 重复出现
      if (seenCanonicalMedia.has(kind.mediaCanonical)) {
        throw new Error(`ZIP 包含归一化后冲突的重复媒体文件：${entry.name}`);
      }
      seenCanonicalMedia.add(kind.mediaCanonical);
      mediaEntries.push({ entry, ...kind });
    }
  }

  if (!manifestEntry) {
    throw new Error('ZIP 根目录缺少必需的 manifest.json。');
  }

  let totalUncompressed = 0;
  const totalSteps = mediaEntries.length + 1;

  onProgress?.(0, totalSteps, '正在校验并读取 manifest.json…');
  const manifestChunks: Uint8Array[] = [];
  const manifestRes = await readEntryStreamed(file, manifestEntry, {
    maxBytes: MAX_MANIFEST_BYTES,
    enforceRatio: true,
    onChunk: (chunk) => {
      const copy = new Uint8Array(chunk.byteLength);
      copy.set(chunk);
      manifestChunks.push(copy);
    },
  });
  totalUncompressed += manifestRes.uncompressedBytes;

  const manifestRaw = new Uint8Array(manifestRes.uncompressedBytes);
  let mOff = 0;
  for (const c of manifestChunks) {
    manifestRaw.set(c, mOff);
    mOff += c.byteLength;
  }
  const manifestText = decodeUtf8Strict(manifestRaw, 'manifest.json');

  const now = new Date().toISOString();
  const importedMedia: StoredMediaRecord[] = [];
  const mediaMetaLookup = new Map<string, { sha256: string; size: number; ext: CanonicalMediaExt }>();

  for (let i = 0; i < mediaEntries.length; i++) {
    const item = mediaEntries[i];
    const normExt = (item.rawExt === 'jpeg' ? 'jpg' : item.rawExt) as CanonicalMediaExt;
    const isImage = IMAGE_EXT_SET.has(normExt);
    const isAudio = AUDIO_EXT_SET.has(normExt);
    if (!isImage && !isAudio) {
      throw new Error(`不支持的媒体格式：${item.entry.name}`);
    }
    const maxBytes = isImage ? MAX_IMAGE_BYTES : MAX_AUDIO_BYTES;

    onProgress?.(i + 1, totalSteps, `正在校验媒体 ${item.mediaCanonical}…`);

    const hasher = new Sha256();
    const parts: Uint8Array<ArrayBuffer>[] = [];
    const res = await readEntryStreamed(file, item.entry, {
      maxBytes,
      // 对 media/* 不做易误判静音 WAV 的压缩比硬拦截
      enforceRatio: false,
      onHeader: (head) => {
        const check = validateMediaMagicAndExt(head, item.rawExt);
        if (!check.ok) {
          throw new Error(`媒体 ${item.entry.name} 魔数校验失败：${check.error}`);
        }
      },
      onChunk: (chunk) => {
        hasher.update(chunk);
        const copy = new Uint8Array(chunk.byteLength);
        copy.set(chunk);
        parts.push(copy);
      },
    });

    totalUncompressed += res.uncompressedBytes;
    if (totalUncompressed > MAX_TOTAL_UNCOMPRESSED_BYTES) {
      throw new Error('ZIP 解压总体积超过安全上限。');
    }

    const actualSha = hasher.digestHex();
    if (actualSha !== item.expectedSha) {
      throw new Error(
        `媒体 ${item.entry.name} SHA-256 校验不匹配（期望 ${item.expectedSha}，实际 ${actualSha}）。`,
      );
    }

    const mimeType = EXT_TO_MIME[normExt];
    const mediaBlob = new Blob(parts, { type: mimeType });
    importedMedia.push({
      filename: item.mediaCanonical,
      sha256: actualSha,
      size: mediaBlob.size,
      ext: normExt,
      mimeType,
      kind: isImage ? 'image' : 'audio',
      blob: mediaBlob,
      createdAt: now,
    });
    mediaMetaLookup.set(item.mediaCanonical, {
      sha256: actualSha,
      size: mediaBlob.size,
      ext: normExt,
    });
  }

  const { manifest, questions, warnings } = parseAndValidateManifestJson(
    manifestText,
    mediaMetaLookup,
  );

  if (mediaEntries.some((m) => m.rawExt === 'jpeg')) {
    warnings.push('检测到 .jpeg 后缀媒体文件，已统一归一化为 .jpg 存储。');
  }

  onProgress?.(totalSteps, totalSteps, '导入校验完成');

  return {
    manifest,
    questions,
    media: importedMedia,
    warnings,
  };
}
