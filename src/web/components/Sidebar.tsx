import { RichMath } from './RichMath.js';
import './sidebar.css';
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
  const extraCount = Number(filters.media !== 'all') + Number(Boolean(filters.tag)) + Number(Boolean(filters.author));
  const activeCount = Number(filters.type !== 'all') + Number(filters.level !== 'all') + Number(filters.status !== 'all') + extraCount;
  return (
    <aside className="sidebar bank-sidebar" aria-label="题库">
      {questions.length > 0 && <div className="sidebar-controls bank-filter-panel">
        <div className="search-row bank-search">
          <input
            className="input"
            type="search"
            aria-label="搜索题目"
            placeholder="搜题干、答案或编号"
            value={filters.keyword}
            onChange={(e) => onFilterChange({ ...filters, keyword: e.target.value })}
          />
          {questions.length > 0 && <button type="button" className="btn" aria-label="新建" onClick={onCreate}><span aria-hidden="true">＋ </span>新建</button>}
        </div>

        <div className="bank-quick-filters" aria-label="常用筛选">
          <select
            className="select"
            aria-label="按题型筛选"
            data-active={filters.type !== 'all'}
            value={filters.type}
            onChange={(e) =>
              onFilterChange({ ...filters, type: e.target.value as BankFilters['type'] })
            }
          >
            <option value="all">题型</option>
            <option value="0">选择题</option>
            <option value="1">填空题</option>
            <option value="2">信息题</option>
          </select>

          <select
            className="select"
            aria-label="按难度筛选"
            data-active={filters.level !== 'all'}
            value={filters.level}
            onChange={(e) =>
              onFilterChange({ ...filters, level: e.target.value as BankFilters['level'] })
            }
          >
            <option value="all">难度</option>
            <option value="1">易</option>
            <option value="2">中</option>
            <option value="3">难</option>
            <option value="0">未定</option>
          </select>

          <select
            className="select"
            aria-label="按状态筛选"
            data-active={filters.status !== 'all'}
            value={filters.status}
            onChange={(e) =>
              onFilterChange({ ...filters, status: e.target.value as BankFilters['status'] })
            }
          >
            <option value="all">状态</option>
            <option value="ready">就绪</option>
            <option value="draft">草稿</option>
          </select>

        </div>
        <details className="bank-more-filters">
          <summary><span>更多筛选{extraCount > 0 && <b aria-label={`${extraCount} 项已选`}>{extraCount}</b>}</span><span className="bank-disclosure" aria-hidden="true">⌄</span></summary>
          <div className="bank-extra-selects">
          <select
            className="select"
            aria-label="按媒体筛选"
            data-active={filters.media !== 'all'}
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
            data-active={filters.tag !== ''}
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
            data-active={filters.author !== ''}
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
        </details>
        <div className="filter-meta">
          <span className="bank-match-count" aria-live="polite">
            <strong>{filtered.length}</strong>{activeCount > 0 ? ` / ${questions.length} 题` : ' 道题'}{activeCount > 0 && <span> · {activeCount} 项筛选</span>}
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
      </div>}

      {questions.length > 0 && <div className="bank-actions bank-actions-main">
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
            <span>{questions.length === 0 ? '题库里还没有题目' : '没有符合当前筛选条件的题目。'}</span>
            {questions.length > 0 && <button type="button" className="btn btn-ghost" onClick={()=>onFilterChange({keyword:'',type:'all',level:'all',status:'all',media:'all',tag:'',author:''})}>查看全部题目</button>}
            {questions.length === 0 && (
              <><button type="button" className="btn btn-primary" onClick={onImport}>导入题目</button>
              <button type="button" className="btn" onClick={onCreate}>＋ 新建题目</button>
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
                    <span className={`badge ${q.status}`}>{q.status === 'ready' ? '就绪' : '草稿'}</span>
                    <span className="badge">{QUESTION_TYPE_LABELS[q.type]}</span>
                    <span className="badge">{QUESTION_LEVEL_LABELS[q.level]}</span>
                    {hasImg && <span className="badge media">图</span>}
                    {hasAudio && <span className="badge media">音</span>}
                    {hasErr && <span className="badge error">待修</span>}
                  </div>
                </div>
                <div className="q-item-title"><RichMath text={preview} compact /></div>
              </button>
            );
          })
        )}
      </div>
    </aside>
  );
}
