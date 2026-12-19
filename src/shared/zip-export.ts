import { Zip, ZipDeflate, ZipPassThrough } from 'fflate';
import {
  DEFLATE_EXTENSIONS,
  MAX_AUDIO_BYTES,
  MAX_IMAGE_BYTES,
  MAX_ZIP_BYTES,
  STORE_EXTENSIONS,
} from './constants.js';
import { extractExtFromFilename, validateMediaMagicAndExt } from './magic.js';
import { sha256HexBlob } from './sha256.js';
import type {
  QuestionRecord,
  ResponderManifest,
  StoredMediaMeta,
  ValidationIssue,
} from './types.js';
import { buildManifest } from './validate.js';

export interface MediaSource {
  getMeta(filename: string): StoredMediaMeta | undefined;
  readBlob(filename: string): Promise<Blob | undefined>;
}

export interface ExportZipOptions {
  questions: readonly QuestionRecord[];
  media: MediaSource;
  exporter: string;
  notes?: string;
  allowDrafts?: boolean;
  onProgress?: (current: number, total: number, stage: string) => void;
}

export interface ExportZipResult {
  blob: Blob;
  manifest: ResponderManifest;
  warnings: ValidationIssue[];
  byteSize: number;
}

const CHUNK_SIZE = 1024 * 1024; // 1 MB

export async function exportBankToZip(options: ExportZipOptions): Promise<ExportZipResult> {
  const { questions, media, exporter, notes, allowDrafts = true, onProgress } = options;

  const filteredQuestions = allowDrafts
    ? [...questions]
    : questions.filter((q) => q.status === 'ready');

  const metaMap = new Map<string, StoredMediaMeta>();
  // 预加载可能被引用的媒体元信息
  for (const q of filteredQuestions) {
    const refs = [q.image, q.audio, ...(q.option_images ?? [])].filter(Boolean);
    for (const ref of refs) {
      const m = media.getMeta(ref);
      if (m) metaMap.set(m.filename, m);
    }
  }

  const { manifest, referencedFilenames, issues } = buildManifest(
    filteredQuestions,
    metaMap,
    exporter,
    notes,
  );

  const blockingErrors = issues.filter((i) => i.severity === 'error');
  if (blockingErrors.length > 0) {
    const preview = blockingErrors
      .slice(0, 5)
      .map((e) => e.message)
      .join('；');
    throw new Error(`导出校验未通过（共 ${blockingErrors.length} 项错误）：${preview}`);
  }

  const warnings = issues.filter((i) => i.severity === 'warning');

  const chunks: Uint8Array[] = [];
  let totalZipBytes = 0;
  let zipError: Error | null = null;

  const zip = new Zip((err, data) => {
    if (err) {
      zipError = err instanceof Error ? err : new Error(String(err));
      return;
    }
    if (data && data.length > 0) {
      totalZipBytes += data.length;
      if (totalZipBytes > MAX_ZIP_BYTES) {
        zipError = new Error('导出的 .zip 题库包超过 1 GB 上限。');
        return;
      }
      chunks.push(data);
    }
  });

  const manifestJson = JSON.stringify(manifest, null, 2);
  const manifestBytes = new TextEncoder().encode(manifestJson);

  onProgress?.(0, referencedFilenames.length + 1, '正在写入 manifest.json…');

  const manifestEntry = new ZipDeflate('manifest.json', { level: 6 });
  zip.add(manifestEntry);
  manifestEntry.push(manifestBytes, true);
  if (zipError) throw zipError;

  // 若存在媒体文件，依次写入 media/<sha256>.<ext>
  for (let i = 0; i < referencedFilenames.length; i++) {
    const filename = referencedFilenames[i];
    const meta = metaMap.get(filename);
    if (!meta) {
      throw new Error(`导出时缺少媒体元信息：${filename}`);
    }
    const blob = await media.readBlob(filename);
    if (!blob) {
      throw new Error(`导出时缺少媒体数据：${filename}`);
    }

    const ext = extractExtFromFilename(filename);
    if (meta.kind === 'image' && blob.size > MAX_IMAGE_BYTES) {
      throw new Error(`图片 ${filename} 超过 10 MB 上限。`);
    }
    if (meta.kind === 'audio' && blob.size > MAX_AUDIO_BYTES) {
      throw new Error(`音频 ${filename} 超过 50 MB 上限。`);
    }

    onProgress?.(i + 1, referencedFilenames.length + 1, `正在校验并打包 ${filename}…`);

    // 校验头部魔数与哈希（防篡改 / 损坏缓存）
    const headBuf = new Uint8Array(await blob.slice(0, Math.min(4096, blob.size)).arrayBuffer());
    const magic = validateMediaMagicAndExt(headBuf, ext);
    if (!magic.ok) {
      throw new Error(`媒体 ${filename} 校验失败：${magic.error}`);
    }
    const actualSha = await sha256HexBlob(blob);
    if (!filename.startsWith(actualSha + '.')) {
      throw new Error(`媒体 ${filename} 的 SHA-256 与文件名不一致，已中止导出。`);
    }

    const entryName = `media/${filename}`;
    const useDeflate = DEFLATE_EXTENSIONS.has(ext) && !STORE_EXTENSIONS.has(ext);
    const entry = useDeflate ? new ZipDeflate(entryName, { level: 6 }) : new ZipPassThrough(entryName);
    zip.add(entry);

    for (let offset = 0; offset < blob.size; offset += CHUNK_SIZE) {
      const end = Math.min(offset + CHUNK_SIZE, blob.size);
      const part = new Uint8Array(await blob.slice(offset, end).arrayBuffer());
      entry.push(part, end >= blob.size);
      if (zipError) throw zipError;
    }
    if (blob.size === 0) {
      entry.push(new Uint8Array(0), true);
    }
  }

  zip.end();
  if (zipError) throw zipError;

  const blob = new Blob(
    chunks.map((c) => {
      const copy = new Uint8Array(c.byteLength);
      copy.set(c);
      return copy;
    }),
    { type: 'application/zip' },
  );

  onProgress?.(referencedFilenames.length + 1, referencedFilenames.length + 1, '导出完成');

  return {
    blob,
    manifest,
    warnings,
    byteSize: blob.size,
  };
}
