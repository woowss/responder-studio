import { useRef, useState } from 'react';
import { parseLegacyTxt, type LegacyTxtError } from '../../shared/legacy-txt.js';
import type { QuestionRecord, StoredMediaRecord } from '../../shared/types.js';
import { generateUuidV4 } from '../../shared/uuid.js';
import { importBankFromZip } from '../../shared/zip-import.js';
import { formatBytes } from '../media/media-utils.js';

export type ConflictStrategy = 'keep_local' | 'overwrite' | 'save_as_new' | 'replace_all';

interface ImportModalProps {
  existingUids: ReadonlySet<string>;
  defaultAuthor: string;
  onApplyImport: (
    questions: QuestionRecord[],
    media: StoredMediaRecord[],
    strategy: ConflictStrategy,
    summaryLabel: string,
  ) => Promise<void>;
  onClose: () => void;
  inline?: boolean;
  onError: (msg: string) => void;
}

export function ImportModal({
  existingUids,
  defaultAuthor,
  onApplyImport,
  onClose,
  inline = false,
  onError,
}: ImportModalProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');

  const [parsedZip, setParsedZip] = useState<{
    filename: string;
    questions: QuestionRecord[];
    media: StoredMediaRecord[];
    warnings: string[];
    conflictCount: number;
  } | null>(null);

  const [parsedTxt, setParsedTxt] = useState<{
    filename: string;
    questions: QuestionRecord[];
    errors: LegacyTxtError[];
  } | null>(null);

  const [strategy, setStrategy] = useState<ConflictStrategy>('overwrite');

  const [confirmReplace, setConfirmReplace] = useState(false);

  async function handleFile(file: File) {
    setConfirmReplace(false);
    setBusy(true);
    setParsedZip(null);
    setParsedTxt(null);
    setProgress('正在识别文件类型…');

    try {
      const lower = file.name.toLowerCase();
      if (lower.endsWith('.zip')) {
        const res = await importBankFromZip(file, {
          onProgress: (_cur, _tot, stage) => setProgress(stage),
        });
        const conflictCount = res.questions.filter((q) => existingUids.has(q.uid)).length;
        setParsedZip({
          filename: file.name,
          questions: res.questions,
          media: res.media,
          warnings: res.warnings,
          conflictCount,
        });
        setStrategy(conflictCount > 0 ? 'keep_local' : 'overwrite');
      } else if (lower.endsWith('.txt')) {
        const text = await file.text();
        const res = parseLegacyTxt(text, defaultAuthor);
        setParsedTxt({
          filename: file.name,
          questions: res.questions,
          errors: res.errors,
        });
      } else {
        throw new Error('仅支持导入 Responder .zip 题库包或旧版纯文本 .txt 题库。');
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : '导入解析失败。');
    } finally {
      setBusy(false);
      setProgress('');
    }
  }

  async function confirmZipImport() {
    if (!parsedZip || (strategy === 'replace_all' && !confirmReplace)) return;
    setBusy(true);
    try {
      let finalQuestions = parsedZip.questions;
      if (strategy === 'save_as_new') {
        const now = new Date().toISOString();
        finalQuestions = parsedZip.questions.map((q) =>
          existingUids.has(q.uid)
            ? { ...q, uid: generateUuidV4(), updatedAt: now, createdAt: now }
            : q,
        );
      } else if (strategy === 'keep_local') {
        finalQuestions = parsedZip.questions.filter((q) => !existingUids.has(q.uid));
      }

      await onApplyImport(
        finalQuestions,
        parsedZip.media,
        strategy,
        `已导入 ${parsedZip.filename}（${finalQuestions.length} 题，${parsedZip.media.length} 个媒体）`,
      );
      onClose();
    } catch (err) {
      onError(err instanceof Error ? err.message : '写入本地题库失败。');
    } finally {
      setBusy(false);
    }
  }

  async function confirmTxtImport() {
    if (!parsedTxt || parsedTxt.questions.length === 0) return;
    setBusy(true);
    try {
      await onApplyImport(
        parsedTxt.questions,
        [],
        'overwrite',
        `已从旧版文本 ${parsedTxt.filename} 导入 ${parsedTxt.questions.length} 题`,
      );
      onClose();
    } catch (err) {
      onError(err instanceof Error ? err.message : '写入本地题库失败。');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={inline ? "bank-file-slot" : "modal-backdrop"} role={inline ? "region" : "dialog"} aria-modal={inline ? undefined : true} aria-label="文件导入" onClick={inline ? undefined : onClose}>
      <div className={inline ? "ai-surface bank-file-card" : "modal-card wide"} onClick={(e) => e.stopPropagation()}>
        {!inline && <div className="modal-header">
          <h2>导入 / 重新打开题库（.zip 或旧版 .txt）</h2>
          <button type="button" className="btn btn-sm btn-ghost" onClick={onClose}>
            关闭
          </button>
        </div>}

        <div className={inline ? "ai-surface-body" : "modal-body"}>
          <div
            className={`dropzone${dragging ? ' dragging' : ''}`}
            style={{ padding: 24, textAlign: 'center', alignItems: 'center' }}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              const f = e.dataTransfer.files?.[0];
              if (f) void handleFile(f);
            }}
          >
            <input
              ref={inputRef}
              type="file"
              accept=".zip,.txt"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) void handleFile(f);
              }}
            />
            <div style={{ fontWeight: 600 }}>将 Responder .zip 题库包或旧版 .txt 文件拖到此处</div>
            <div className="field-hint">
              重新打开 .zip 会保留原 UID 以便汇总端识别修订冲突；导入前自动执行 zip slip、符号链接、魔数、SHA-256 与 CRC-32 校验。
            </div>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={() => inputRef.current?.click()}
            >
              选择文件
            </button>
          </div>

          {progress && (
            <div className="inline-alert info">
              <span>{progress}</span>
            </div>
          )}

          {parsedZip && (
            <>
              <div className="stat-grid">
                <div className="stat-tile">
                  <div className="stat-val">{parsedZip.questions.length}</div>
                  <div className="stat-label">解析出题目</div>
                </div>
                <div className="stat-tile">
                  <div className="stat-val">{parsedZip.media.length}</div>
                  <div className="stat-label">
                    媒体文件（{formatBytes(parsedZip.media.reduce((s, m) => s + m.size, 0))}）
                  </div>
                </div>
                <div className="stat-tile">
                  <div className="stat-val" style={{ color: parsedZip.conflictCount > 0 ? 'var(--draft)' : 'inherit' }}>
                    {parsedZip.conflictCount}
                  </div>
                  <div className="stat-label">UID 冲突数</div>
                </div>
              </div>

              {parsedZip.warnings.length > 0 && (
                <div className="inline-alert warn" style={{ flexDirection: 'column', alignItems: 'flex-start' }}>
                  <strong>导入提示：</strong>
                  <ul style={{ margin: 0, paddingLeft: 18 }}>
                    {parsedZip.warnings.slice(0, 6).map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="field">
                <span className="field-label">
                  {parsedZip.conflictCount > 0
                    ? `检测到 ${parsedZip.conflictCount} 道题与本地 IndexedDB 存在 UID 冲突，请选择处理方式：`
                    : '选择导入方式：'}
                </span>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                  {(
                    [
                      ['keep_local', '保留本地', '跳过冲突 UID，仅新增不重复题目'],
                      ['overwrite', '用导入覆盖', '保留原 UID，用包内版本覆盖本地同 UID 题目'],
                      ['save_as_new', '另存为新题', '为冲突题目生成新 UUIDv4，两份同时保留'],
                      ['replace_all', '清空工作区后打开', '清除当前本地题库与媒体，完整载入此题库包'],
                    ] as const
                  ).map(([val, title, desc]) => (
                    <label
                      key={val}
                      style={{
                        border: `1px solid ${strategy === val ? 'var(--accent)' : 'var(--border)'}`,
                        background: strategy === val ? 'var(--accent-soft)' : '#fff',
                        borderRadius: 6,
                        padding: '8px 10px',
                        cursor: 'pointer',
                        display: 'flex',
                        gap: 8,
                        alignItems: 'flex-start',
                      }}
                    >
                      <input
                        type="radio"
                        name="conflict-strategy"
                        checked={strategy === val}
                        onChange={() => { setStrategy(val); setConfirmReplace(false); }}
                        style={{ marginTop: 3 }}
                      />
                      <div>
                        <div style={{ fontWeight: 600, fontSize: 13 }}>{title}</div>
                        <div className="field-hint">{desc}</div>
                      </div>
                    </label>
                  ))}
                </div>
              </div>
            </>
          )}

          {parsedTxt && (
            <>
              <div className="inline-alert info">
                <span>
                  旧版文本 {parsedTxt.filename}：成功解析 {parsedTxt.questions.length} 题
                  {parsedTxt.errors.length > 0 ? `，另有 ${parsedTxt.errors.length} 个格式错误块已跳过` : ''}。
                </span>
              </div>
              {parsedTxt.errors.length > 0 && (
                <div className="inline-alert warn" style={{ flexDirection: 'column', alignItems: 'flex-start' }}>
                  <strong>格式错误明细：</strong>
                  <ul style={{ margin: 0, paddingLeft: 18 }}>
                    {parsedTxt.errors.slice(0, 8).map((err, i) => (
                      <li key={i}>
                        第 {err.startLine} 行（块 #{err.blockIndex + 1}）：{err.message}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          )}
        </div>

        {parsedZip && strategy === 'replace_all' && <label className="bank-import-danger">
          <input type="checkbox" checked={confirmReplace} onChange={(e)=>setConfirmReplace(e.target.checked)} />
          我确认清空当前题库及媒体，再加载此题库包。
        </label>}
        <div className="modal-footer">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            取消
          </button>
          {parsedZip && (
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || (strategy === 'replace_all' && !confirmReplace)}
              onClick={() => void confirmZipImport()}
            >
              确认导入 .zip
            </button>
          )}
          {parsedTxt && (
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || parsedTxt.questions.length === 0}
              onClick={() => void confirmTxtImport()}
            >
              导入 {parsedTxt.questions.length} 道旧版文本题
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
