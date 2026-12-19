import {
  IMAGE_COMPRESS_SUGGEST_BYTES,
  IMAGE_COMPRESS_SUGGEST_DIMENSION,
  MAX_AUDIO_BYTES,
  MAX_IMAGE_BYTES,
} from '../../shared/constants.js';
import { extractExtFromFilename, validateMediaMagicAndExt } from '../../shared/magic.js';
import { sha256HexBlob } from '../../shared/sha256.js';
import type { MediaKind } from '../../shared/constants.js';
import type { StoredMediaRecord } from '../../shared/types.js';

export interface IngestedMediaOutcome {
  record: StoredMediaRecord;
  needsCompressPrompt?: {
    width?: number;
    height?: number;
    originalSize: number;
    reason: string;
  };
  audioWarning?: string;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatSeconds(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00.0';
  const mins = Math.floor(sec / 60);
  const rem = sec - mins * 60;
  return `${mins}:${rem < 10 ? '0' : ''}${rem.toFixed(1)}`;
}

async function readImageDimensions(blob: Blob): Promise<{ width: number; height: number } | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve({ width: img.naturalWidth, height: img.naturalHeight });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(null);
    };
    img.src = url;
  });
}

async function readAudioDuration(blob: Blob): Promise<number | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const audio = document.createElement('audio');
    audio.preload = 'metadata';
    const cleanup = () => {
      audio.src = '';
      URL.revokeObjectURL(url);
    };
    audio.onloadedmetadata = () => {
      const dur = Number.isFinite(audio.duration) ? audio.duration : null;
      cleanup();
      resolve(dur);
    };
    audio.onerror = () => {
      cleanup();
      resolve(null);
    };
    audio.src = url;
  });
}

export async function ingestMediaFile(
  file: Blob,
  expectedKind: MediaKind,
  originalName?: string,
): Promise<IngestedMediaOutcome> {
  if (file.size === 0) {
    throw new Error('所选文件为空，请重新选择。');
  }

  const head = new Uint8Array(await file.slice(0, Math.min(4096, file.size)).arrayBuffer());
  const claimedExt = originalName ? extractExtFromFilename(originalName) : undefined;
  const check = validateMediaMagicAndExt(head, claimedExt || undefined);
  if (!check.ok) {
    throw new Error(check.error);
  }

  const { ext, mimeType, kind } = check.media;
  if (kind !== expectedKind) {
    throw new Error(
      expectedKind === 'image'
        ? `当前槽位仅支持图片文件（PNG/JPG/WebP/GIF），检测到 .${ext}。`
        : `当前槽位仅支持音频文件（MP3/WAV/OGG/M4A），检测到 .${ext}。`,
    );
  }

  if (kind === 'image' && file.size > MAX_IMAGE_BYTES) {
    throw new Error(
      `图片体积为 ${formatBytes(file.size)}，超过 10 MB 上限。请先缩小尺寸或转为 WebP/JPEG 后再上传。`,
    );
  }
  if (kind === 'audio' && file.size > MAX_AUDIO_BYTES) {
    throw new Error(
      `音频体积为 ${formatBytes(file.size)}，超过 50 MB 上限。请先截取片段或转码为 MP3/M4A 后再上传。`,
    );
  }

  const sha256 = await sha256HexBlob(file);
  const filename = `${sha256}.${ext}`;
  const typedBlob = new Blob([file], { type: mimeType });

  let width: number | undefined;
  let height: number | undefined;
  let duration: number | undefined;
  let needsCompressPrompt: IngestedMediaOutcome['needsCompressPrompt'];
  let audioWarning: string | undefined;

  if (kind === 'image') {
    const dims = await readImageDimensions(typedBlob);
    if (dims) {
      width = dims.width;
      height = dims.height;
    }
    const oversizedDim =
      (width ?? 0) > IMAGE_COMPRESS_SUGGEST_DIMENSION ||
      (height ?? 0) > IMAGE_COMPRESS_SUGGEST_DIMENSION;
    const oversizedSize = file.size > IMAGE_COMPRESS_SUGGEST_BYTES;
    if (oversizedDim || oversizedSize) {
      const reasons: string[] = [];
      if (oversizedSize) reasons.push(`体积较大 (${formatBytes(file.size)})`);
      if (oversizedDim) reasons.push(`分辨率较高 (${width}×${height})`);
      needsCompressPrompt = {
        width,
        height,
        originalSize: file.size,
        reason: reasons.join('，'),
      };
    }
  } else {
    const dur = await readAudioDuration(typedBlob);
    if (dur !== null) duration = Math.round(dur * 100) / 100;
    if (ext === 'wav' && file.size > 8 * 1024 * 1024) {
      audioWarning = `当前 WAV 文件体积较大（${formatBytes(file.size)}），建议转码为 MP3/M4A 或仅截取题目所需片段以加快打包和现场加载。`;
    }
  }

  return {
    record: {
      filename,
      sha256,
      size: typedBlob.size,
      ext,
      mimeType,
      kind,
      width,
      height,
      duration,
      blob: typedBlob,
      createdAt: new Date().toISOString(),
    },
    needsCompressPrompt,
    audioWarning,
  };
}

export async function compressImageToFormat(
  source: Blob,
  format: 'image/webp' | 'image/jpeg',
  maxEdge = 1920,
  quality = 0.84,
): Promise<StoredMediaRecord> {
  const url = URL.createObjectURL(source);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('无法解码图片进行压缩。'));
      el.src = url;
    });

    const scale = Math.min(1, maxEdge / Math.max(img.naturalWidth, img.naturalHeight));
    const targetW = Math.max(1, Math.round(img.naturalWidth * scale));
    const targetH = Math.max(1, Math.round(img.naturalHeight * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('浏览器不支持 Canvas 2D 压缩。');
    if (format === 'image/jpeg') {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, targetW, targetH);
    }
    ctx.drawImage(img, 0, 0, targetW, targetH);

    const outBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => {
          if (b) resolve(b);
          else reject(new Error('图片压缩失败。'));
        },
        format,
        quality,
      );
    });

    const ext = format === 'image/webp' ? 'webp' : 'jpg';
    const res = await ingestMediaFile(outBlob, 'image', `compressed.${ext}`);
    return res.record;
  } finally {
    URL.revokeObjectURL(url);
  }
}
