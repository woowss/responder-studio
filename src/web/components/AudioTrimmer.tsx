import { useEffect, useRef, useState } from 'react';
import type { StoredMediaMeta } from '../../shared/types.js';
import {
  formatBytes,
  formatSeconds,
  ingestMediaFile,
  type IngestedMediaOutcome,
} from '../media/media-utils.js';

interface AudioTrimmerProps {
  filename: string;
  mediaMeta?: StoredMediaMeta;
  mediaUrl?: string;
  audioStart: number;
  audioEnd: number;
  onAttach: (outcome: IngestedMediaOutcome) => Promise<void>;
  onRangeChange: (start: number, end: number) => void;
  onClear: () => void;
  onError: (msg: string) => void;
}

export function AudioTrimmer({
  filename,
  mediaMeta,
  mediaUrl,
  audioStart,
  audioEnd,
  onAttach,
  onRangeChange,
  onClear,
  onError,
}: AudioTrimmerProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [warning, setWarning] = useState<string | null>(null);
  const [duration, setDuration] = useState<number>(mediaMeta?.duration ?? 0);

  useEffect(() => {
    setDuration(mediaMeta?.duration ?? 0);
    setWarning(null);
  }, [filename, mediaMeta?.duration]);

  async function processFile(file: Blob, name?: string) {
    setBusy(true);
    try {
      const outcome = await ingestMediaFile(file, 'audio', name);
      await onAttach(outcome);
      setWarning(outcome.audioWarning ?? null);
    } catch (err) {
      onError(err instanceof Error ? err.message : '音频导入失败。');
    } finally {
      setBusy(false);
    }
  }

  function playSegment() {
    const el = audioRef.current;
    if (!el) return;
    const start = Math.max(0, audioStart);
    el.currentTime = start;
    void el.play().catch(() => {});
  }

  function handleTimeUpdate() {
    const el = audioRef.current;
    if (!el) return;
    if (audioEnd > 0 && el.currentTime >= audioEnd) {
      el.pause();
    }
  }

  const effectiveDur = duration > 0 ? duration : Math.max(audioEnd, audioStart, 1);
  const leftPct = Math.min(100, Math.max(0, (audioStart / effectiveDur) * 100));
  const rightPct =
    audioEnd > 0
      ? Math.min(100, Math.max(leftPct, (audioEnd / effectiveDur) * 100))
      : 100;

  return (
    <div
      className={`dropzone${dragging ? ' dragging' : ''}`}
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        const file = e.dataTransfer.files?.[0];
        if (file) void processFile(file, file.name);
      }}
    >
      <input
        ref={inputRef}
        type="file"
        accept="audio/mpeg,audio/wav,audio/ogg,audio/mp4,.mp3,.wav,.ogg,.m4a"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) void processFile(file, file.name);
        }}
      />

      {filename ? (
        <div className="audio-box" style={{ border: 'none', padding: 0, background: 'transparent' }}>
          <div className="dropzone-preview">
            <div className="dropzone-meta">
              <span className="mono">{filename.slice(0, 12)}…{filename.slice(filename.lastIndexOf('.'))}</span>
              <span>
                {mediaMeta ? formatBytes(mediaMeta.size) : '未找到本地缓存'}
                {duration > 0 ? ` · 总长 ${formatSeconds(duration)}` : ''}
              </span>
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy}
                onClick={() => inputRef.current?.click()}
              >
                替换音频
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

          {mediaUrl && (
            <audio
              ref={audioRef}
              controls
              preload="metadata"
              src={mediaUrl}
              style={{ width: '100%', height: 34 }}
              onLoadedMetadata={(e) => {
                const dur = e.currentTarget.duration;
                if (Number.isFinite(dur) && dur > 0) {
                  setDuration(dur);
                }
              }}
              onTimeUpdate={handleTimeUpdate}
            />
          )}

          <div className="range-track-wrap" aria-hidden="true">
            <div className="range-track-bg">
              <div
                className="range-track-fill"
                style={{ left: `${leftPct}%`, width: `${Math.max(1, rightPct - leftPct)}%` }}
              />
            </div>
          </div>

          <div className="audio-controls-row">
            <label className="audio-range-inputs">
              <span>起点 (秒)</span>
              <input
                className="input"
                type="number"
                min={0}
                step={0.1}
                value={audioStart}
                onChange={(e) => {
                  const val = Math.max(0, Number(e.target.value) || 0);
                  onRangeChange(val, audioEnd);
                }}
              />
            </label>
            <label className="audio-range-inputs">
              <span>终点 (0=至结尾)</span>
              <input
                className="input"
                type="number"
                min={0}
                step={0.1}
                value={audioEnd}
                onChange={(e) => {
                  const val = Math.max(0, Number(e.target.value) || 0);
                  onRangeChange(audioStart, val);
                }}
              />
            </label>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                if (audioRef.current) {
                  onRangeChange(Math.round(audioRef.current.currentTime * 10) / 10, audioEnd);
                }
              }}
            >
              设为当前起点
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                if (audioRef.current) {
                  onRangeChange(audioStart, Math.round(audioRef.current.currentTime * 10) / 10);
                }
              }}
            >
              设为当前终点
            </button>
            <button type="button" className="btn btn-sm btn-primary" onClick={playSegment}>
              试听片段
            </button>
          </div>

          {audioEnd > 0 && audioEnd <= audioStart && (
            <div className="inline-alert err">
              <span>audio_end 必须大于 audio_start（或设为 0 表示播放到结尾）。</span>
            </div>
          )}

          {warning && (
            <div className="inline-alert warn">
              <span>{warning}</span>
            </div>
          )}
        </div>
      ) : (
        <div className="dropzone-empty">
          <span>
            {busy
              ? '正在校验音频魔数与哈希…'
              : '题干音频（可选，≤50 MB）：拖入或选择 MP3 / WAV / OGG / M4A'}
          </span>
          <button
            type="button"
            className="btn btn-sm"
            disabled={busy}
            onClick={() => inputRef.current?.click()}
          >
            选择音频
          </button>
        </div>
      )}
    </div>
  );
}
