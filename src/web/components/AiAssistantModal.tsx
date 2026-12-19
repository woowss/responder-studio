import { useMemo, useState } from 'react';
import { QUESTION_LEVEL_LABELS, QUESTION_TYPE_LABELS } from '../../shared/constants.js';
import { findDuplicatesForCandidate } from '../../shared/dedup.js';
import type {
  AiDraftQuestion,
  AiGenerateResult,
  AiTaskType,
  ClientAiConfig,
  PublicServerConfig,
  QuestionLevel,
  QuestionRecord,
  QuestionType,
} from '../../shared/types.js';
import { generateUuidV4 } from '../../shared/uuid.js';
import { callAiGenerate, OFFLINE_BUILD } from '../api/ai-client.js';

interface AiAssistantModalProps {
  initialTask: AiTaskType;
  currentQuestion: QuestionRecord | null;
  allQuestions: readonly QuestionRecord[];
  defaultAuthor: string;
  serverConfig: PublicServerConfig;
  accessCode: string;
  clientAiConfig: ClientAiConfig | null;
  onAddDrafts: (records: QuestionRecord[]) => Promise<void>;
  onApplyToCurrent: (patch: Partial<QuestionRecord>) => void;
  onOpenSettings: () => void;
  onClose: () => void;
  onError: (msg: string) => void;
}

const TASK_LABELS: Record<AiTaskType, string> = {
  batch_generate: '批量生成草稿',
  distractors: '补齐选择题干扰项',
  info_clues: '生成信息题 4 条线索',
  polish: '题干润色与歧义检查',
  media_shell: '多媒体题文案壳',
};

export function AiAssistantModal({
  initialTask,
  currentQuestion,
  allQuestions,
  defaultAuthor,
  serverConfig,
  accessCode,
  clientAiConfig,
  onAddDrafts,
  onApplyToCurrent,
  onOpenSettings,
  onClose,
  onError,
}: AiAssistantModalProps) {
  const [task, setTask] = useState<AiTaskType>(initialTask);
  const [type, setType] = useState<QuestionType>(currentQuestion?.type ?? 0);
  const [level, setLevel] = useState<QuestionLevel>(currentQuestion?.level === 0 ? 2 : currentQuestion?.level ?? 2);
  const [topic, setTopic] = useState('');
  const [count, setCount] = useState(3);
  const [mediaKind, setMediaKind] = useState<'image' | 'audio'>('image');
  const [extraInstructions, setExtraInstructions] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<AiGenerateResult | null>(null);
  const [selectedIndexes, setSelectedIndexes] = useState<Set<number>>(new Set());

  const hasClientConfig = Boolean(clientAiConfig?.endpoint?.trim() && clientAiConfig?.model?.trim());
  const canCallAi =
    (serverConfig.aiEnabled && !OFFLINE_BUILD) ||
    (hasClientConfig && (serverConfig.allowClientAiConfig || OFFLINE_BUILD));

  const dedupHits = useMemo(() => {
    if (!result || result.task !== 'batch_generate') return new Map<number, number>();
    const map = new Map<number, number>();
    result.questions.forEach((draft, idx) => {
      const hits = findDuplicatesForCandidate(
        {
          uid: `ai-preview-${idx}`,
          content: draft.content,
          options: draft.options,
          info: draft.info,
          answer: draft.answer,
        },
        allQuestions,
        0.5,
      );
      if (hits.length > 0) {
        map.set(idx, hits[0].similarity);
      }
    });
    return map;
  }, [result, allQuestions]);

  function draftToRecord(d: AiDraftQuestion): QuestionRecord {
    const now = new Date().toISOString();
    const author = defaultAuthor.trim();
    return {
      uid: generateUuidV4(),
      type: d.type,
      level: d.level,
      // 强制 draft
      status: 'draft',
      content: d.content,
      answer: d.answer,
      ...(d.type === 0 && d.options ? { options: d.options } : {}),
      ...(d.type === 2 && d.info ? { info: d.info } : {}),
      tags: d.tags,
      author,
      updated_by: author,
      notes: d.notes || '由 AI 辅助生成，请人工核对事实与答案后再切为 ready。',
      image: '',
      audio: '',
      audio_start: 0,
      audio_end: 0,
      createdAt: now,
      updatedAt: now,
      ...(d.pendingMediaKind
        ? {
            pendingMediaNote:
              d.pendingMediaKind === 'image'
                ? '待补图片：请在下方题干图片槽位粘贴（Ctrl+V）或拖入图片后核对题目与答案。'
                : '待补音频：请在下方音频槽位拖入 MP3/WAV/OGG/M4A 并设置起止片段后核对答案。',
          }
        : {}),
    };
  }

  async function runAi() {
    setBusy(true);
    setResult(null);
    setSelectedIndexes(new Set());
    try {
      const res = await callAiGenerate(
        {
          task,
          params: {
            type,
            level,
            topic: topic.trim() || undefined,
            count: task === 'batch_generate' ? count : undefined,
            mediaKind: task === 'media_shell' ? mediaKind : undefined,
            content: currentQuestion?.content,
            answer: currentQuestion?.answer,
            options: currentQuestion?.options,
            info: currentQuestion?.info,
            extraInstructions: extraInstructions.trim() || undefined,
          },
        },
        {
          accessCode,
          clientAiConfig: hasClientConfig ? clientAiConfig : null,
          preferClientDirect: OFFLINE_BUILD,
        },
      );
      setResult(res);
      if (res.task === 'batch_generate') {
        setSelectedIndexes(new Set(res.questions.map((_, i) => i)));
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : 'AI 生成失败。');
    } finally {
      setBusy(false);
    }
  }

  async function commitBatchDrafts() {
    if (!result || result.task !== 'batch_generate') return;
    const picked = result.questions
      .filter((_, idx) => selectedIndexes.has(idx))
      .map(draftToRecord);
    if (picked.length === 0) {
      onError('请至少勾选一道要入库的草稿题目。');
      return;
    }
    await onAddDrafts(picked);
    onClose();
  }

  function applyDistractors() {
    if (!result || result.task !== 'distractors' || !currentQuestion) return;
    const ansIdx = ['A', 'B', 'C', 'D'].indexOf(currentQuestion.answer.trim().toUpperCase());
    const targetIdx = ansIdx >= 0 ? ansIdx : 0;
    const prevOpts = currentQuestion.options ?? ['', '', '', ''];
    const correctText = prevOpts[targetIdx] || currentQuestion.answer;
    const nextOpts: [string, string, string, string] = ['', '', '', ''];
    let dIdx = 0;
    for (let i = 0; i < 4; i++) {
      if (i === targetIdx) nextOpts[i] = correctText;
      else nextOpts[i] = result.distractors[dIdx++] ?? '';
    }
    onApplyToCurrent({
      options: nextOpts,
      status: 'draft',
      notes: [currentQuestion.notes, result.explanation ? `干扰项说明：${result.explanation}` : '']
        .filter(Boolean)
        .join('\n'),
    });
    onClose();
  }

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="AI 结构化辅助出题" onClick={onClose}>
      <div className="modal-card wide" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2>AI 结构化出题助手</h2>
          <button type="button" className="btn btn-sm btn-ghost" onClick={onClose}>
            关闭
          </button>
        </div>

        <div className="modal-body">
          <div className="inline-alert warn">
            <span>
              质量护栏：仅将当前指令文本发送给 AI 代理（不会上传未发布题库或图片/音频）。所有 AI 产出强制设为 <strong>draft</strong>，请人工核对事实与答案后再切为 ready。
            </span>
          </div>

          {!canCallAi && (
            <div className="inline-alert info">
              <span>
                当前尚未启用可用 AI 接口。管理员可在服务端配置 OpenAI-Compatible 环境变量；或若开启了自定义 AI（BYOK），你可在「设置」中填入自己的接口、模型与 API Key。
              </span>
              <button type="button" className="btn btn-sm" onClick={onOpenSettings}>
                打开设置
              </button>
            </div>
          )}

          <div className="segmented" style={{ flexWrap: 'wrap' }}>
            {(Object.keys(TASK_LABELS) as AiTaskType[]).map((t) => (
              <button
                key={t}
                type="button"
                className={`seg-btn${task === t ? ' active' : ''}`}
                onClick={() => {
                  setTask(t);
                  setResult(null);
                }}
              >
                {TASK_LABELS[t]}
              </button>
            ))}
          </div>

          {(task === 'batch_generate' || task === 'media_shell') && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 10 }}>
              <label className="field">
                <span className="field-label">题型</span>
                <select className="select" value={type} onChange={(e) => setType(Number(e.target.value) as QuestionType)}>
                  <option value={0}>选择题</option>
                  <option value={1}>填空题</option>
                  <option value={2}>信息题</option>
                </select>
              </label>
              <label className="field">
                <span className="field-label">难度</span>
                <select className="select" value={level} onChange={(e) => setLevel(Number(e.target.value) as QuestionLevel)}>
                  <option value={1}>易 (1)</option>
                  <option value={2}>中 (2)</option>
                  <option value={3}>难 (3)</option>
                </select>
              </label>
              {task === 'batch_generate' ? (
                <label className="field">
                  <span className="field-label">数量（1–10）</span>
                  <input
                    className="input"
                    type="number"
                    min={1}
                    max={10}
                    value={count}
                    onChange={(e) => setCount(Math.min(10, Math.max(1, Number(e.target.value) || 1)))}
                  />
                </label>
              ) : (
                <label className="field">
                  <span className="field-label">待补媒体类型</span>
                  <select className="select" value={mediaKind} onChange={(e) => setMediaKind(e.target.value as 'image' | 'audio')}>
                    <option value="image">图片题文案壳</option>
                    <option value="audio">音频题文案壳</option>
                  </select>
                </label>
              )}
            </div>
          )}

          {(task === 'batch_generate' || task === 'media_shell' || task === 'info_clues') && (
            <label className="field">
              <span className="field-label">知识点 / 主题</span>
              <input
                className="input"
                placeholder="例如：中国航天史、大学物理电磁学、常见电子仪器识别…"
                value={topic}
                onChange={(e) => setTopic(e.target.value)}
              />
            </label>
          )}

          {(task === 'distractors' || task === 'info_clues' || task === 'polish') && (
            <div className="ai-draft-card">
              <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>将读取当前编辑题目的以下文本：</div>
              {currentQuestion ? (
                <>
                  <div><strong>题干：</strong>{currentQuestion.content || '（空）'}</div>
                  <div><strong>答案：</strong>{currentQuestion.answer || '（空）'}</div>
                </>
              ) : (
                <div style={{ color: 'var(--danger)' }}>请先选中或新建一道题目。</div>
              )}
            </div>
          )}

          <label className="field">
            <span className="field-label">补充约束（可选）</span>
            <input
              className="input"
              placeholder="例如：面向大一通识竞赛、避免冷门缩写、控制在一句话内…"
              value={extraInstructions}
              onChange={(e) => setExtraInstructions(e.target.value)}
            />
          </label>

          {/* 结构化结果预览 */}
          {result?.task === 'batch_generate' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <strong>生成了 {result.questions.length} 道草稿（勾选要入库的题目）：</strong>
              {result.questions.map((d, idx) => {
                const dupSim = dedupHits.get(idx);
                return (
                  <label key={idx} className="ai-draft-card" style={{ cursor: 'pointer' }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <input
                          type="checkbox"
                          checked={selectedIndexes.has(idx)}
                          onChange={(e) => {
                            const next = new Set(selectedIndexes);
                            if (e.target.checked) next.add(idx);
                            else next.delete(idx);
                            setSelectedIndexes(next);
                          }}
                        />
                        <span className="badge draft">draft</span>
                        <span className="badge">{QUESTION_TYPE_LABELS[d.type]}</span>
                        <span className="badge">{QUESTION_LEVEL_LABELS[d.level]}</span>
                      </div>
                      {dupSim !== undefined && (
                        <span className="badge error">
                          疑似与现有题重复 ({Math.round(dupSim * 100)}%)
                        </span>
                      )}
                    </div>
                    <div style={{ fontWeight: 600 }}>{d.content}</div>
                    {d.options && (
                      <div className="field-hint">
                        {d.options.map((o, i) => `${String.fromCharCode(65 + i)}. ${o}`).join('  |  ')}
                      </div>
                    )}
                    {d.info && (
                      <ol style={{ margin: 0, paddingLeft: 18, fontSize: 12, color: 'var(--ink-secondary)' }}>
                        {d.info.map((c, i) => (
                          <li key={i}>{c}</li>
                        ))}
                      </ol>
                    )}
                    <div style={{ fontSize: 12 }}>
                      <strong>参考答案：</strong>{d.answer}
                      {d.notes ? ` · 依据：${d.notes}` : ''}
                    </div>
                  </label>
                );
              })}
            </div>
          )}

          {result?.task === 'distractors' && (
            <div className="ai-draft-card">
              <strong>生成的 3 个干扰项：</strong>
              <ul style={{ margin: 0, paddingLeft: 18 }}>
                {result.distractors.map((d, i) => (
                  <li key={i}>{d}</li>
                ))}
              </ul>
              {result.explanation && <div className="field-hint">{result.explanation}</div>}
            </div>
          )}

          {result?.task === 'info_clues' && (
            <div className="ai-draft-card">
              <strong>生成的 4 条渐进线索（由难到易）：</strong>
              <ol style={{ margin: 0, paddingLeft: 18 }}>
                {result.clues.map((c, i) => (
                  <li key={i}>{c}</li>
                ))}
              </ol>
              {result.explanation && <div className="field-hint">{result.explanation}</div>}
            </div>
          )}

          {result?.task === 'polish' && (
            <div className="ai-draft-card">
              <div><strong>润色后题干：</strong>{result.polishedContent}</div>
              {result.uniquenessCheck && (
                <div className="field-hint"><strong>答案唯一性：</strong>{result.uniquenessCheck}</div>
              )}
              {result.ambiguityNotes.length > 0 && (
                <div className="field-hint">
                  <strong>歧义检查：</strong>{result.ambiguityNotes.join('；')}
                </div>
              )}
              {result.suggestedNotes && (
                <div className="field-hint"><strong>建议备注：</strong>{result.suggestedNotes}</div>
              )}
            </div>
          )}

          {result?.task === 'media_shell' && (
            <div className="ai-draft-card">
              <div style={{ display: 'flex', gap: 6 }}>
                <span className="badge draft">draft</span>
                <span className="badge media">
                  待补{result.question.pendingMediaKind === 'audio' ? '音频' : '图片'}
                </span>
              </div>
              <div style={{ fontWeight: 600 }}>{result.question.content}</div>
              <div className="field-hint">参考答案：{result.question.answer}</div>
              <div className="field-hint">{result.question.notes}</div>
            </div>
          )}
        </div>

        <div className="modal-footer">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            关闭
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={
              busy ||
              !canCallAi ||
              ((task === 'distractors' || task === 'info_clues' || task === 'polish') &&
                !currentQuestion)
            }
            onClick={() => void runAi()}
          >
            {busy ? '生成中…' : '执行 AI 生成'}
          </button>

          {result?.task === 'batch_generate' && (
            <button type="button" className="btn btn-primary" onClick={() => void commitBatchDrafts()}>
              将选中 {selectedIndexes.size} 题以 draft 入库
            </button>
          )}
          {result?.task === 'distractors' && (
            <button type="button" className="btn btn-primary" onClick={applyDistractors}>
              填入当前选项（保留答案）
            </button>
          )}
          {result?.task === 'info_clues' && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                onApplyToCurrent({ info: result.clues, status: 'draft' });
                onClose();
              }}
            >
              填入 4 条线索
            </button>
          )}
          {result?.task === 'polish' && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                onApplyToCurrent({
                  content: result.polishedContent,
                  notes: [currentQuestion?.notes ?? '', result.suggestedNotes]
                    .filter(Boolean)
                    .join('\n'),
                });
                onClose();
              }}
            >
              应用润色结果
            </button>
          )}
          {result?.task === 'media_shell' && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={async () => {
                await onAddDrafts([draftToRecord(result.question)]);
                onClose();
              }}
            >
              以 draft 入库并稍后补媒体
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
