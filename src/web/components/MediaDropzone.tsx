import { useEffect, useRef, useState } from 'react';
import type { StoredMediaMeta } from '../../shared/types.js';
import {
  compressImageToFormat,
  formatBytes,
  ingestMediaFile,
  type IngestedMediaOutcome,
} from '../media/media-utils.js';

interface MediaDropzoneProps {
  label: string;
  compact?: boolean;
  filename: string;
  mediaMeta?: StoredMediaMeta;
  mediaUrl?: string;
  onAttach: (outcome: IngestedMediaOutcome) => Promise<void>;
  onClear: () => void;
  onError: (msg: string) => void;
}

export function MediaDropzone({
  label,
  compact = false,
  filename,
  mediaMeta,
  mediaUrl,
  onAttach,
  onClear,
  onError,
}: MediaDropzoneProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [compressPrompt, setCompressPrompt] = useState<{
    sourceBlob: Blob;
    reason: string;
  } | null>(null);

  useEffect(() => {
    setCompressPrompt(null);
  }, [filename]);

  async function processFile(file: Blob, name?: string) {
    setBusy(true);
    try {
      const outcome = await ingestMediaFile(file, 'image', name);
      await onAttach(outcome);
      if (outcome.needsCompressPrompt) {
        setCompressPrompt({
          sourceBlob: outcome.record.blob,
          reason: outcome.needsCompressPrompt.reason,
        });
      } else {
        setCompressPrompt(null);
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : '图片导入失败。');
    } finally {
      setBusy(false);
    }
  }

  async function handleCompress(format: 'image/webp' | 'image/jpeg') {
    if (!compressPrompt) return;
    setBusy(true);
    try {
      const compressed = await compressImageToFormat(compressPrompt.sourceBlob, format, 1920, 0.84);
      await onAttach({ record: compressed });
      setCompressPrompt(null);
    } catch (err) {
      onError(err instanceof Error ? err.message : '图片压缩失败。');
    } finally {
      setBusy(false);
    }
  }

  function handlePaste(e: React.ClipboardEvent<HTMLDivElement>) {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) {
          e.preventDefault();
          e.stopPropagation();
          void processFile(file, file.name || undefined);
          return;
        }
      }
    }
  }

  function handleDrop(e: React.DragEvent<HTMLDivElement>) {
    e.preventDefault();
    e.stopPropagation();
    setDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      void processFile(file, file.name);
    }
  }

  return (
    <div
      className={`dropzone${compact ? ' dropzone-compact' : ''}${dragging ? ' dragging' : ''}`}
      tabIndex={0}
      aria-label={label}
      onPaste={handlePaste}
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={handleDrop}
    >
      <input
        ref={inputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) void processFile(file, file.name);
        }}
      />

      {filename ? (
        <div className="dropzone-preview">
          {mediaUrl ? (
            <img src={mediaUrl} alt={label} className="dropzone-thumb" />
          ) : (
            <div className="dropzone-thumb" aria-hidden="true" />
          )}
          <div className="dropzone-meta">
            <span className="mono">{filename.slice(0, 12)}…{filename.slice(filename.lastIndexOf('.'))}</span>
            <span>
              {mediaMeta ? formatBytes(mediaMeta.size) : '未找到本地缓存'}
              {mediaMeta?.width && mediaMeta?.height ? ` · ${mediaMeta.width}×${mediaMeta.height}` : ''}
            </span>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy}
              onClick={() => inputRef.current?.click()}
            >
              替换
            </button>
            <button
              type="button"
              className="btn btn-sm btn-danger"
              disabled={busy}
              onClick={onClear}
            >
              移除
            </button>
          </div>
        </div>
      ) : (
        <div className="dropzone-empty">
          <span>
            {busy ? '正在校验魔数与哈希…' : `${label}：拖入图片、点击选择，或聚焦此处按 Ctrl+V 粘贴截图`}
          </span>
          <button
            type="button"
            className="btn btn-sm"
            disabled={busy}
            onClick={() => inputRef.current?.click()}
          >
            选择图片
          </button>
        </div>
      )}

      {compressPrompt && (
        <div className="inline-alert warn">
          <span>检测到{compressPrompt.reason}，默认保留原图。可一键缩放至 ≤1920px 并转码压缩：</span>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy}
              onClick={() => void handleCompress('image/webp')}
            >
              转为 WebP
            </button>
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy}
              onClick={() => void handleCompress('image/jpeg')}
            >
              转为 JPEG
            </button>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={() => setCompressPrompt(null)}
            >
              保留原图
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
