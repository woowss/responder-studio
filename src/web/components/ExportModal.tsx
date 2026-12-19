import { useMemo, useState } from 'react';
import { findDuplicatesInBank } from '../../shared/dedup.js';
import type {
  QuestionRecord,
  StoredMediaMeta,
} from '../../shared/types.js';
import {
  buildManifest,
  validateQuestionForExport,
  toExportedQuestion,
} from '../../shared/validate.js';
import { exportBankToZip } from '../../shared/zip-export.js';
import { getMediaRecord } from '../db/indexed-db.js';
import { formatBytes } from '../media/media-utils.js';

interface ExportModalProps {
  questions: readonly QuestionRecord[];
  mediaMetas: ReadonlyMap<string, StoredMediaMeta>;
  defaultExporter: string;
  availableTags: readonly string[];
  availableAuthors: readonly string[];
  onClose: () => void;
  onExported: (filename: string, byteSize: number) => void;
  onError: (msg: string) => void;
}

export function ExportModal({
  questions,
  mediaMetas,
  defaultExporter,
  availableTags,
  availableAuthors,
  onClose,
  onExported,
  onError,
}: ExportModalProps) {
  const [statusScope, setStatusScope] = useState<'all' | 'ready' | 'draft'>('all');
  const [tagFilter, setTagFilter] = useState('');
  const [authorFilter, setAuthorFilter] = useState('');
  const [exporter, setExporter] = useState(defaultExporter);
  const [notes, setNotes] = useState('');
  const [exporting, setExporting] = useState(false);
  const [progressText, setProgressText] = useState('');

  const scopedQuestions = useMemo(() => {
    return questions.filter((q) => {
      if (statusScope !== 'all' && q.status !== statusScope) return false;
      if (tagFilter && !q.tags.includes(tagFilter)) return false;
      if (authorFilter && q.author !== authorFilter) return false;
      return true;
    });
  }, [questions, statusScope, tagFilter, authorFilter]);

  const summary = useMemo(() => {
    const draftCount = scopedQuestions.filter((q) => q.status === 'draft').length;
    const readyCount = scopedQuestions.filter((q) => q.status === 'ready').length;
    let emptyAnswerCount = 0;
    let missingMediaCount = 0;
    let oversizedCount = 0;

    for (const q of scopedQuestions) {
      const issues = validateQuestionForExport(toExportedQuestion(q), mediaMetas);
      for (const issue of issues) {
        if (issue.code === 'empty_answer') emptyAnswerCount++;
        if (issue.code === 'missing_media') missingMediaCount++;
        if (issue.code.endsWith('_too_large')) oversizedCount++;
      }
    }

    const { referencedFilenames, issues } = buildManifest(
      scopedQuestions,
      mediaMetas,
      exporter,
      notes,
    );
    const errors = issues.filter((i) => i.severity === 'error');
    const duplicates = findDuplicatesInBank(scopedQuestions, 0.5);

    const mediaTotalBytes = referencedFilenames.reduce(
      (sum, name) => sum + (mediaMetas.get(name)?.size ?? 0),
      0,
    );

    return {
      draftCount,
      readyCount,
      emptyAnswerCount,
      missingMediaCount,
      oversizedCount,
      errors,
      duplicates,
      referencedCount: referencedFilenames.length,
      mediaTotalBytes,
    };
  }, [scopedQuestions, mediaMetas, exporter, notes]);

  async function handleExport() {
    if (scopedQuestions.length === 0) {
      onError('当前筛选范围内没有可导出的题目。');
      return;
    }
    setExporting(true);
    setProgressText('准备校验题库与媒体…');
    try {
      const result = await exportBankToZip({
        questions: scopedQuestions,
        media: {
          getMeta: (filename) => mediaMetas.get(filename),
          readBlob: async (filename) => (await getMediaRecord(filename))?.blob,
        },
        exporter,
        notes,
        allowDrafts: true,
        onProgress: (_cur, _tot, stage) => setProgressText(stage),
      });

      const stamp = new Date().toISOString().slice(0, 10);
      const filename = `responder-bank-${stamp}.zip`;
      const url = URL.createObjectURL(result.blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      onExported(filename, result.byteSize);
      onClose();
    } catch (err) {
      onError(err instanceof Error ? err.message : '导出失败。');
    } finally {
      setExporting(false);
      setProgressText('');
    }
  }

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="导出题库包" onClick={onClose}>
      <div className="modal-card wide" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2>导出 Responder 标准 .zip 题库包</h2>
          <button type="button" className="btn btn-sm btn-ghost" onClick={onClose}>
            关闭
          </button>
        </div>

        <div className="modal-body">
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 10 }}>
            <label className="field">
              <span className="field-label">导出状态范围</span>
              <select
                className="select"
                value={statusScope}
                onChange={(e) => setStatusScope(e.target.value as 'all' | 'ready' | 'draft')}
              >
                <option value="all">全部题目（含草稿）</option>
                <option value="ready">仅 ready 题目</option>
                <option value="draft">仅 draft 草稿</option>
              </select>
            </label>
            <label className="field">
              <span className="field-label">按标签筛选</span>
              <select className="select" value={tagFilter} onChange={(e) => setTagFilter(e.target.value)}>
                <option value="">全部标签</option>
                {availableTags.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span className="field-label">按作者筛选</span>
              <select className="select" value={authorFilter} onChange={(e) => setAuthorFilter(e.target.value)}>
                <option value="">全部作者</option>
                {availableAuthors.map((a) => (
                  <option key={a} value={a}>
                    {a}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="stat-grid">
            <div className="stat-tile">
              <div className="stat-val">{scopedQuestions.length}</div>
              <div className="stat-label">待导出题目</div>
            </div>
            <div className="stat-tile">
              <div className="stat-val" style={{ color: 'var(--ready)' }}>
                {summary.readyCount}
              </div>
              <div className="stat-label">ready</div>
            </div>
            <div className="stat-tile">
              <div className="stat-val" style={{ color: 'var(--draft)' }}>
                {summary.draftCount}
              </div>
              <div className="stat-label">draft 草稿</div>
            </div>
            <div className="stat-tile">
              <div className="stat-val">{summary.referencedCount}</div>
              <div className="stat-label">引用媒体（{formatBytes(summary.mediaTotalBytes)}）</div>
            </div>
            <div className="stat-tile">
              <div className="stat-val" style={{ color: summary.duplicates.length > 0 ? 'var(--draft)' : 'inherit' }}>
                {summary.duplicates.length}
              </div>
              <div className="stat-label">疑似重复对</div>
            </div>
          </div>

          {(summary.emptyAnswerCount > 0 ||
            summary.missingMediaCount > 0 ||
            summary.oversizedCount > 0 ||
            summary.errors.length > 0) && (
            <div className="inline-alert err" style={{ flexDirection: 'column', alignItems: 'flex-start' }}>
              <strong>导出前存在 {summary.errors.length} 项阻断性错误（请先修正或筛选仅导出 ready 题）：</strong>
              <ul style={{ margin: 0, paddingLeft: 18 }}>
                {summary.errors.slice(0, 8).map((err, i) => (
                  <li key={i}>
                    {err.uid ? `[${err.uid.slice(0, 8)}] ` : ''}
                    {err.message}
                  </li>
                ))}
                {summary.errors.length > 8 && <li>……其余 {summary.errors.length - 8} 项略</li>}
              </ul>
            </div>
          )}

          {summary.duplicates.length > 0 && (
            <div className="inline-alert warn" style={{ flexDirection: 'column', alignItems: 'flex-start' }}>
              <strong>本地查重预筛发现 {summary.duplicates.length} 组疑似重复题目：</strong>
              <ul style={{ margin: 0, paddingLeft: 18 }}>
                {summary.duplicates.slice(0, 5).map((d, i) => (
                  <li key={i}>
                    相似度 {Math.round(d.similarity * 100)}%：「{d.sourcePreview}」 vs 「{d.targetPreview}」
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 2fr', gap: 10 }}>
            <label className="field">
              <span className="field-label">导出人（exporter，≤64 B）</span>
              <input
                className="input"
                value={exporter}
                onChange={(e) => setExporter(e.target.value)}
                placeholder="你的昵称"
              />
            </label>
            <label className="field">
              <span className="field-label">导出备注（notes，可选）</span>
              <input
                className="input"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="例如：初赛理科组第一批出题"
              />
            </label>
          </div>

          <div className="field-hint">
            导出契约：schema_version 1 · 不含运行期 used 字段 · .jpeg 自动归一化为 .jpg · 图片及 MP3/OGG/M4A 使用 STORE（0 压缩），manifest.json 与 WAV 使用 DEFLATE。
          </div>

          {progressText && (
            <div className="inline-alert info">
              <span>{progressText}</span>
            </div>
          )}
        </div>

        <div className="modal-footer">
          <button type="button" className="btn" onClick={onClose} disabled={exporting}>
            取消
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={exporting || scopedQuestions.length === 0 || summary.errors.length > 0}
            onClick={() => void handleExport()}
          >
            {exporting ? '正在打包…' : `导出 ${scopedQuestions.length} 题为 .zip`}
          </button>
        </div>
      </div>
    </div>
  );
}
