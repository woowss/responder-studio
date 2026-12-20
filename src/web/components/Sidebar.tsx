import { QUESTION_LEVEL_LABELS, QUESTION_TYPE_LABELS } from '../../shared/constants.js';
import type { QuestionRecord } from '../../shared/types.js';

export interface BankFilters {
  keyword: string;
  type: 'all' | '0' | '1' | '2';
  level: 'all' | '0' | '1' | '2' | '3';
  status: 'all' | 'ready' | 'draft';
  media: 'all' | 'with' | 'image' | 'audio';
  tag: string;
  author: string;
}

interface SidebarProps {
  questions: readonly QuestionRecord[];
  filtered: readonly QuestionRecord[];
  selectedUid: string | null;
  errorUids: ReadonlySet<string>;
  filters: BankFilters;
  availableTags: readonly string[];
  availableAuthors: readonly string[];
  onFilterChange: (next: BankFilters) => void;
  onSelect: (uid: string) => void;
  onCreate: () => void;
  onImport: () => void;
  onExport: () => void;
  batchMode: boolean;
  batchIds: readonly string[];
  recentIds: readonly string[];
  onBatchToggle: () => void;
  onBatchTask: (task: 'review' | 'assess_difficulty') => void;
}

export function Sidebar({
  questions,
  filtered,
  selectedUid,
  errorUids,
  filters,
  availableTags,
  availableAuthors,
  onFilterChange,
  onSelect,
  onCreate, onImport, onExport, batchMode, batchIds, recentIds, onBatchToggle, onBatchTask,
}: SidebarProps) {
  return (
    <aside className="sidebar">
      <div className="sidebar-controls">
        <div className="search-row">
          <input
            className="input"
            type="search"
            placeholder="搜索题干 / 答案 / UID…"
            value={filters.keyword}
            onChange={(e) => onFilterChange({ ...filters, keyword: e.target.value })}
          />
          {questions.length > 0 && <button type="button" className="btn" onClick={onCreate}>新建</button>}
        </div>

        <div className="filter-grid">
          <select
            className="select"
            aria-label="按题型筛选"
            value={filters.type}
            onChange={(e) =>
              onFilterChange({ ...filters, type: e.target.value as BankFilters['type'] })
            }
          >
            <option value="all">全部题型</option>
            <option value="0">选择题</option>
            <option value="1">填空题</option>
            <option value="2">信息题</option>
          </select>

          <select
            className="select"
            aria-label="按难度筛选"
            value={filters.level}
            onChange={(e) =>
              onFilterChange({ ...filters, level: e.target.value as BankFilters['level'] })
            }
          >
            <option value="all">全部难度</option>
            <option value="1">易 (1)</option>
            <option value="2">中 (2)</option>
            <option value="3">难 (3)</option>
            <option value="0">未定 (0)</option>
          </select>

          <select
            className="select"
            aria-label="按状态筛选"
            value={filters.status}
            onChange={(e) =>
              onFilterChange({ ...filters, status: e.target.value as BankFilters['status'] })
            }
          >
            <option value="all">全部状态</option>
            <option value="ready">仅 ready</option>
            <option value="draft">仅 draft</option>
          </select>

          <select
            className="select"
            aria-label="按媒体筛选"
            value={filters.media}
            onChange={(e) =>
              onFilterChange({ ...filters, media: e.target.value as BankFilters['media'] })
            }
          >
            <option value="all">媒体不限</option>
            <option value="with">含任意媒体</option>
            <option value="image">含图片</option>
            <option value="audio">含音频</option>
          </select>

          <select
            className="select"
            aria-label="按标签筛选"
            value={filters.tag}
            onChange={(e) => onFilterChange({ ...filters, tag: e.target.value })}
          >
            <option value="">全部标签</option>
            {availableTags.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>

          <select
            className="select"
            aria-label="按作者筛选"
            value={filters.author}
            onChange={(e) => onFilterChange({ ...filters, author: e.target.value })}
          >
            <option value="">全部作者</option>
            {availableAuthors.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>
        </div>

        <div className="filter-meta">
          <span>
            显示 {filtered.length} / {questions.length} 题
          </span>
          {(filters.keyword ||
            filters.type !== 'all' ||
            filters.level !== 'all' ||
            filters.status !== 'all' ||
            filters.media !== 'all' ||
            filters.tag ||
            filters.author) && (
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={() =>
                onFilterChange({
                  keyword: '',
                  type: 'all',
                  level: 'all',
                  status: 'all',
                  media: 'all',
                  tag: '',
                  author: '',
                })
              }
            >
              清空筛选
            </button>
          )}
        </div>
      </div>

      {questions.length > 0 && <div className="bank-actions">
        <button type="button" className="btn btn-sm btn-primary" onClick={onImport}>导入题目</button>
        <button type="button" className="btn btn-sm" onClick={onExport}>导出</button>
        <button type="button" className="btn btn-sm" aria-pressed={batchMode} onClick={onBatchToggle}>{batchMode?'取消选择':'批量选择'}</button>
      </div>}
      {batchMode && <div className="bank-actions" aria-live="polite">
        <span>已选 {batchIds.length}/20</span>
        {batchIds.length > 0 && <><button type="button" className="btn btn-sm" onClick={()=>onBatchTask('review')}>批量审阅</button>
        <button type="button" className="btn btn-sm" onClick={()=>onBatchTask('assess_difficulty')}>批量标难度</button></>}
      </div>}
      <div className="question-list" tabIndex={-1} role="listbox" aria-multiselectable={batchMode || undefined} aria-label="题目列表">
        {filtered.length === 0 ? (
          <div className="empty-list">
            <span>{questions.length === 0 ? '题库还是空的。从一份已有题目开始，或自己新建。' : '没有符合当前筛选条件的题目。'}</span>
            {questions.length === 0 && (
              <><button type="button" className="btn btn-primary" onClick={onImport}>导入题目</button>
              <button type="button" className="btn" onClick={onCreate}>新建题目</button>
              </>
            )}
          </div>
        ) : (
          filtered.map((q) => {
            const hasImg = Boolean(q.image) || Boolean(q.option_images?.some(Boolean));
            const hasAudio = Boolean(q.audio);
            const hasErr = errorUids.has(q.uid);
            const preview =
              q.content.trim() ||
              (hasImg ? '（纯图片题干）' : hasAudio ? '（纯音频题干）' : '（未填写题干）');

            return (
              <button
                key={q.uid}
                type="button"
                role="option"
                aria-selected={batchMode ? batchIds.includes(q.uid) : q.uid === selectedUid}
                className={`q-item ${q.status}${(batchMode ? batchIds.includes(q.uid) : q.uid === selectedUid) ? ' selected' : ''}`}
                onClick={() => onSelect(q.uid)}
              >
                <div className="q-item-head">
                  <div className="q-item-badges">{recentIds.includes(q.uid) && <span className="bank-new-badge">刚导入</span>}
                    <span className={`badge ${q.status}`}>{q.status}</span>
                    <span className="badge">{QUESTION_TYPE_LABELS[q.type]}</span>
                    <span className="badge">{QUESTION_LEVEL_LABELS[q.level]}</span>
                    {hasImg && <span className="badge media">图</span>}
                    {hasAudio && <span className="badge media">音</span>}
                    {hasErr && <span className="badge error">待修</span>}
                  </div>
                </div>
                <div className="q-item-title">{preview}</div>
              </button>
            );
          })
        )}
      </div>
    </aside>
  );
}
