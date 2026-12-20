import { useMemo, useState } from 'react';
import { QUESTION_LEVEL_LABELS, QUESTION_TYPE_LABELS } from '../../shared/constants.js';
import { findDuplicatesForCandidate } from '../../shared/dedup.js';
import type { AiGenerateResult, AiTaskType, ClientAiConfig, PublicServerConfig, QuestionRecord } from '../../shared/types.js';
import { generateUuidV4 } from '../../shared/uuid.js';
import { callAiGenerate, OFFLINE_BUILD } from '../api/ai-client.js';

interface Props {
  initialTask: AiTaskType;
  currentQuestion: QuestionRecord | null;
  allQuestions: readonly QuestionRecord[];
  defaultAuthor: string;
  serverConfig: PublicServerConfig;
  accessCode: string;
  clientAiConfig: ClientAiConfig | null;
  onAddDrafts: (records: QuestionRecord[]) => Promise<void>;
  onApplyLevel: (snapshot: QuestionRecord, level: 1 | 2 | 3) => Promise<boolean>;
  onOpenSettings: () => void;
  onJumpToField: (uid: string, field: string) => void;
  onClose: () => void;
  onError: (message: string) => void;
}

const labels = { format_convert: '粘贴转格式', review: '审阅题目', assess_difficulty: '标注难度' } as const;
const severityNames = { error: '错误', warning: '警告', suggestion: '建议' };
const fields: Record<string, string> = { content: '题干', answer: '答案', options: '选项', info: '线索', notes: '备注', type: '题型' };
const batchLimit = 20;
const sourceLimit = 16_000;
function tuple(x: string[]): [string, string, string, string] {
  return [x[0] ?? '', x[1] ?? '', x[2] ?? '', x[3] ?? ''];
}
function sameQuestion(a: QuestionRecord | undefined, b: QuestionRecord) {
  return Boolean(a) && JSON.stringify(a) === JSON.stringify(b);
}

function inspectQuestion(q: QuestionRecord): Array<{ field: string; message: string }> {
  const issues: Array<{ field: string; message: string }> = [];
  if (!q.content.trim() && !q.image && !q.audio) {
    issues.push({ field: 'content', message: '未填写题干，也未绑定题干图片或音频。' });
  }
  if (!q.answer.trim()) issues.push({ field: 'answer', message: '未填写答案。' });
  if (q.type === 0) {
    for (let i = 0; i < 4; i++) {
      if (!q.options?.[i]?.trim() && !q.option_images?.[i]) {
        issues.push({ field: `options.${i}`, message: `选项 ${String.fromCharCode(65 + i)} 缺少文字与图片。` });
      }
    }
    if (q.answer.trim() && !/^[ABCD]$/i.test(q.answer.trim())) {
      issues.push({ field: 'answer', message: '选择题答案必须指向 A、B、C 或 D。' });
    }
    const index = ['A', 'B', 'C', 'D'].indexOf(q.answer.trim().toUpperCase());
    if (index >= 0 && !q.options?.[index]?.trim() && !q.option_images?.[index]) {
      issues.push({ field: 'answer', message: `答案指向空选项 ${q.answer.trim().toUpperCase()}。` });
    }
  } else if (q.type === 2) {
    for (let i = 0; i < 4; i++) {
      if (!q.info?.[i]?.trim()) issues.push({ field: `info.${i}`, message: `未填写第 ${i + 1} 条线索。` });
    }
  }
  return issues;
}

export function AiAssistantModal(p: Props) {
  const [task, setTask] = useState<AiTaskType>(p.initialTask);
  const [source, setSource] = useState('');
  const [audience, setAudience] = useState('');
  const [anchors, setAnchors] = useState<string[]>(Array.from({length: 9}, () => ''));
  const [selected, setSelected] = useState<string[]>(p.currentQuestion ? [p.currentQuestion.uid] : []);
  const [picked, setPicked] = useState<number[]>([]);
  const [applied, setApplied] = useState<string[]>([]);
  const [focused, setFocused] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<AiGenerateResult | null>(null);
  const [sent, setSent] = useState<readonly QuestionRecord[]>([]);

  const byok = Boolean(
    p.clientAiConfig?.endpoint?.trim() && p.clientAiConfig?.model?.trim() &&
    (p.serverConfig.allowClientAiConfig || OFFLINE_BUILD),
  );
  const canCall = byok || (!OFFLINE_BUILD && p.serverConfig.aiEnabled);
  const destination = byok ? (() => {
    try { return new URL(p.clientAiConfig!.endpoint).host; }
    catch { return '设置中的自定义接口（请核对地址）'; }
  })() : '站点管理员配置的 AI 服务（具体域名由站点管理）';
  const choices = p.currentQuestion ? [p.currentQuestion] : p.allQuestions;
  const chosen = choices.filter((q) => selected.includes(q.uid));
  const sourceLines = source.split(/\r\n|\n|\r/);
  const oversizedSource = sourceLines.length > 400 || new TextEncoder().encode(source).length > sourceLimit;
  const byResultId = (id: string) => sent[Number(id) - 1];
  const dup = useMemo(() => {
    if (result?.task !== 'format_convert') return [];
    const candidates = result.candidates.map((x, i) => ({ ...x, uid: `format-${i}` }));
    return candidates.map((q) => findDuplicatesForCandidate(q, [...p.allQuestions, ...candidates])[0]);
  }, [result, p.allQuestions]);

  function resetResult() {
    setResult(null);
    setPicked([]);
    setApplied([]);
    setFocused(null);
  }

  async function run() {
    setBusy(true);
    resetResult();
    setSent(chosen);
    try {
      setResult(await callAiGenerate({
        task,
        params: task === 'format_convert' ? { source } : {
          items: chosen.map((q, i) => ({
            id: String(i + 1), type: q.type, content: q.content, answer: q.answer,
            ...(q.type === 0 && q.options ? { options: q.options } : {}),
            ...(q.type === 2 && q.info ? { info: q.info } : {}),
          })),
          ...(task === 'assess_difficulty' ? {
            audience: audience.trim(),
            anchors: anchors.flatMap((content, i) => content.trim() ?
              [{ content: content.trim(), level: (Math.floor(i / 3) + 1) as 1 | 2 | 3 }] : []),
          } : {}),
        },
      }, {
        accessCode: p.accessCode,
        clientAiConfig: byok ? p.clientAiConfig : null,
        preferClientDirect: OFFLINE_BUILD,
      }));
    } catch (err) {
      p.onError(err instanceof Error ? err.message : 'AI 处理失败。');
    } finally {
      setBusy(false);
    }
  }

  async function importDrafts() {
    if (result?.task !== 'format_convert') return;
    const now = new Date().toISOString();
    const author = p.defaultAuthor.trim();
    const records = result.candidates.flatMap((q, i): QuestionRecord[] =>
      !picked.includes(i) || q.type === null || q.missingFields.length ? [] : [{
        uid: generateUuidV4(), type: q.type, level: 0, status: 'draft',
        content: q.content, answer: q.answer, notes: q.notes,
        ...(q.type === 0 ? { options: tuple(q.options) } : {}),
        ...(q.type === 2 ? { info: tuple(q.info) } : {}),
        tags: [], author, updated_by: author, image: '', audio: '', audio_start: 0, audio_end: 0,
        createdAt: now, updatedAt: now,
      }]);
    if (!records.length) return;
    setBusy(true);
    try {
      await p.onAddDrafts(records);
      p.onClose();
    } catch {
      p.onError('导入未成功，草稿尚未加入。');
    } finally {
      setBusy(false);
    }
  }

  async function apply(id: string, level: 1 | 2 | 3) {
    const snapshot = byResultId(id);
    if (!snapshot) return;
    setBusy(true);
    try {
      if (await p.onApplyLevel(snapshot, level)) setApplied((prev) => [...prev, id]);
      else p.onError('这道题已变化，请重新评估后再采纳。');
    } catch {
      p.onError('难度未能保存。');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="AI 助手" onClick={() => !busy && p.onClose()}>
      <div className="modal-card wide" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2>AI 助手</h2>
          <button type="button" className="btn btn-sm btn-ghost" disabled={busy} onClick={p.onClose}>关闭</button>
        </div>
        <div className="modal-body">
          <div className="inline-alert info">AI 只整理原文、指出疑点和建议难度，不代写题目。</div>
          {!canCall && <div className="inline-alert warn">
            当前未配置 AI。手工出题和导入导出不受影响。
            <button type="button" className="btn btn-sm" onClick={p.onOpenSettings}>打开设置</button>
          </div>}
          <div role="group" aria-label="AI 功能" style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {(Object.keys(labels) as AiTaskType[]).map((t) => (
              <button key={t} type="button" className={`btn btn-sm${task === t ? ' btn-primary' : ''}`}
                disabled={busy} aria-pressed={task === t} onClick={() => { setTask(t); resetResult(); }}>{labels[t]}</button>
            ))}
          </div>
          {task === 'format_convert' ? (
            <label className="field">
              <span className="field-label">粘贴已写好的题目</span>
              {oversizedSource && <span role="alert">原文超过 400 行或 16 KB，请分批整理。</span>}
              <textarea className="textarea" rows={7} disabled={busy} value={source} maxLength={sourceLimit}
                placeholder="保留原编号、选项和明确标注的答案。AI 不会补写缺失内容。"
                onChange={(e) => { setSource(e.target.value); resetResult(); }} />
            </label>
          ) : (
            <>
              <fieldset disabled={busy} className="field">
                <legend>选择要发送的题目（{chosen.length}/{batchLimit}）</legend>
                <div style={{ maxHeight: '14rem', overflow: 'auto', overflowWrap: 'anywhere' }}>
                  {!choices.length && <p>题库中没有可选题目。</p>}
                  {choices.map((q, idx) => {
                    const checked = selected.includes(q.uid);
                    return <label key={q.uid} style={{ display: 'block' }}>
                      <input type="checkbox" checked={checked} disabled={!checked && selected.length >= batchLimit}
                        onChange={() => { setSelected((prev) => checked ? prev.filter((x) => x !== q.uid) : [...prev, q.uid]); resetResult(); }} />
                      {idx + 1}. {q.content.trim().slice(0, 90) || q.info?.find(Boolean)?.slice(0, 90) || '未填写题干'}
                    </label>;
                  })}
                </div>
              </fieldset>
              {task === 'assess_difficulty' && <>
                <label className="field">
                  <span className="field-label">参赛对象和作答条件</span>
                  <input className="input" value={audience} disabled={busy} maxLength={200}
                    placeholder="例如：高中组，限时 30 秒，不查资料"
                    onChange={(e) => { setAudience(e.target.value); resetResult(); }} />
                </label>
                <details>
                  <summary>可选：添加人工确认的难度参照（也会发送）</summary>
                  <p className="muted">建议每档提供 2–3 道不同的已确认参照题。可以少填；参照不全的档次按通用标准评估。</p>
                  {([1, 2, 3] as const).map((level) => {
                    const offset = (level - 1) * 3;
                    return <fieldset key={level}>
                      <legend>{QUESTION_LEVEL_LABELS[level]}级参照题</legend>
                      {anchors.slice(offset, offset + 3).map((anchor, slot) => (
                        <label className="field" key={slot}>
                          <span className="field-label">{QUESTION_LEVEL_LABELS[level]}级参照题 {slot + 1}</span>
                          <textarea className="textarea" rows={2} disabled={busy} value={anchor}
                            onChange={(e) => { setAnchors((prev) => prev.map((x, i) => i === offset + slot ? e.target.value : x)); resetResult(); }} />
                        </label>
                      ))}
                    </fieldset>;
                  })}

                </details>
              </>}
            </>
          )}
          <div className="inline-alert info" style={{ overflowWrap: 'anywhere' }}>
            将发送至 {destination}：{task === 'format_convert' ? '上方粘贴的原文' : `选中的 ${chosen.length} 道题及已填写的评估条件`}。不发送附件或整个题库。
          </div>

          {result?.task === 'format_convert' && <section aria-label="格式整理结果">
            <h3>核对原文和提取结果</h3>
            {!result.candidates.length && <p>没有可识别的题目，请核对原文标记。</p>}
            {result.unmappedLines.length > 0 && <details open>
              <summary>有 {result.unmappedLines.length} 行未识别，不会自动导入</summary>
              <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{result.unmappedLines.map((line) => `${line}  ${sourceLines[line - 1] ?? ''}`).join('\n')}</pre>
            </details>}
            {result.candidates.map((q, i) => {
              const missing = q.type === null || q.missingFields.length > 0;
              return <div className="field" key={i} style={{ borderBottom: '1px solid var(--border, #ccc)', padding: '0.75rem 0', overflowWrap: 'anywhere' }}>
                <label>
                  <input type="checkbox" disabled={busy || missing} checked={picked.includes(i)}
                    onChange={(e) => { setPicked((prev) => e.target.checked ? [...prev, i] : prev.filter((x) => x !== i)); }} />
                  <strong>{i + 1}. {q.type === null ? '待确认题型' : QUESTION_TYPE_LABELS[q.type]}</strong>
                </label>
                {missing && <div className="inline-alert warn">待补：{q.missingFields.map((f) => fields[f] ?? f).join('、') || '题型'}。在上方粘贴框补齐原文中缺少的字段，再点「发送并粘贴转格式」重新核对。</div>}
                {dup[i] && <div className="inline-alert warn">可能重复（{Math.round(dup[i].similarity * 100)}%）：{dup[i].targetPreview}。核对后仍可勾选。</div>}
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
                  <div style={{ flex: '1 1 14rem', minWidth: 0 }}>
                    <strong>原文</strong>
                    <pre style={{ whiteSpace: 'pre-wrap', margin: '4px 0' }}>{q.sourceLines.map((line) => `${line}  ${sourceLines[line - 1] ?? ''}`).join('\n')}</pre>
                  </div>
                  <div style={{ flex: '1 1 14rem', minWidth: 0, whiteSpace: 'pre-wrap' }}>
                    <strong>提取结果</strong>
                    <div>{q.content || '题干未识别'}</div>
                    {q.options.map((text, idx) => <div key={idx}>{String.fromCharCode(65 + idx)}. {text || '未识别'}</div>)}
                    {q.info.map((text, idx) => <div key={idx}>线索 {idx + 1}：{text || '未识别'}</div>)}
                    <div>答案：{q.answer || '未识别'}</div>
                    {q.notes && <div>备注：{q.notes}</div>}
                  </div>
                </div>
              </div>;
            })}
          </section>}
          {task === 'review' && chosen.length > 0 && <section aria-label="本地结构检查">
            <h3>本地结构检查</h3>
            <p>选题后自动检查，不发送给 AI。</p>
            {chosen.every((q) => !inspectQuestion(q).length) && <p>未发现必填项、选项或答案格式错误。</p>}
            {chosen.flatMap((q, index) => inspectQuestion(q).map((issue) =>
              <div key={`${q.uid}-${issue.field}-${issue.message}`} className="field">
                <strong>错误 · 第 {index + 1} 题</strong>
                <div>{issue.message}</div>
                <button type="button" className="btn btn-sm" disabled={busy}
                  onClick={() => p.onJumpToField(q.uid, issue.field)}>去编辑此处（关闭审阅）</button>
              </div>,
            ))}
          </section>}
          {result?.task === 'review' && <section aria-label="审阅结果" style={{ overflowWrap: 'anywhere' }}>
            <h3>审阅结果</h3>
            {!result.issues.length && <p>本次未发现可指出的问题，不等同于事实已核实。</p>}
            {[...result.issues].sort((a, b) =>
              Object.keys(severityNames).indexOf(a.severity) - Object.keys(severityNames).indexOf(b.severity))
              .map((issue, i) => <div key={i} className="field">
                <button type="button" className="btn btn-sm" aria-expanded={focused === String(i)}
                  onClick={() => setFocused((old) => old === String(i) ? null : String(i))}>
                  {severityNames[issue.severity]} · 第 {issue.id} 题 · {fields[issue.field] ?? (issue.field.startsWith('options.') ? `选项 ${String.fromCharCode(65 + Number(issue.field.slice(8)))}` : issue.field.startsWith('info.') ? `线索 ${Number(issue.field.slice(5)) + 1}` : issue.field)}
                </button>
                <div>{issue.message}</div>
                <div>原文证据：{issue.evidence}</div>
                {focused === String(i) && <div>
                  <div>题干：{byResultId(issue.id)?.content || '无文本题干'}</div>
                  {byResultId(issue.id) && <button className="btn btn-sm" type="button" disabled={busy}
                    onClick={() => p.onJumpToField(byResultId(issue.id).uid, issue.field)}>去编辑此处（关闭审阅）</button>}
                </div>}
              </div>)}
          </section>}
          {result?.task === 'assess_difficulty' && <section aria-label="难度评估结果" style={{ overflowWrap: 'anywhere' }}>
            <h3>难度建议</h3>
            {result.ratings.map((rating) => {
              const q = byResultId(rating.id);
              const stale = q ? !sameQuestion(p.allQuestions.find((current) => current.uid === q.uid), q) : true;
              const level = rating.level;
              return <div key={rating.id} className="field">
                <strong>第 {rating.id} 题 · {q?.content.slice(0, 80) || '无文本题干'}</strong>
                <div>{q && QUESTION_LEVEL_LABELS[q.level]} → {level === null ? '待人工' : QUESTION_LEVEL_LABELS[level]}</div>
                <div>{rating.reason}</div>
                {applied.includes(rating.id) ? <span>已采纳</span> :
                  stale ? <span>题目已更新，请重新评估</span> :
                  level !== null && level !== q?.level &&
                  <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void apply(rating.id, level)}>采纳此题难度</button>}
              </div>;
            })}
          </section>}
        </div>
        <div className="modal-footer">
          <button type="button" className="btn" onClick={() => void run()}
            disabled={busy || !canCall || (task === 'format_convert' ? !source.trim() || oversizedSource : !chosen.length) ||
              (task === 'assess_difficulty' && !audience.trim())}>
            {busy ? '处理中…' : `发送并${labels[task]}`}
          </button>
          {task === 'format_convert' && result?.task === 'format_convert' &&
            <button type="button" className="btn btn-primary" disabled={busy || !picked.length}
              onClick={() => void importDrafts()}>导入选中的草稿（{picked.length}）</button>}
        </div>
      </div>
    </div>
  );
}
