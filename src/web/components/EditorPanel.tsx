import { useRef, useState, type ReactNode } from 'react';
import {
  CHOICE_LETTERS,
  MAX_ANSWER_BYTES,
  MAX_CONTENT_BYTES,
  MAX_NOTES_BYTES,
  MAX_TAGS,
  QUESTION_LEVEL_LABELS,
  QUESTION_TYPE_LABELS,
  utf8ByteLength,
} from '../../shared/constants.js';
import type {
  AiGenerateResult,
  AiItem,
  QuestionLevel,
  QuestionRecord,
  QuestionType,
  StoredMediaMeta,
} from '../../shared/types.js';
import type { IngestedMediaOutcome } from '../media/media-utils.js';
import { AudioTrimmer } from './AudioTrimmer.js';
import { MediaDropzone } from './MediaDropzone.js';

interface EditorPanelProps {
  question: QuestionRecord | null;
  mediaMetas: ReadonlyMap<string, StoredMediaMeta>;
  mediaUrls: ReadonlyMap<string, string>;
  aiAvailable: boolean;
  aiPanel?: ReactNode;
  requestDistractors?: (item: AiItem, blockedSlots: number[]) => Promise<AiGenerateResult>;
  onChange: (next: QuestionRecord) => void;
  onSaveMedia: (outcome: IngestedMediaOutcome) => Promise<void>;
  onDuplicate: () => void;
  onDelete: () => void;
  onCreate: () => void;
  onOpenAiTask: (task: 'review' | 'assess_difficulty') => void;
  onError: (msg: string) => void;
}

export function EditorPanel({
  question,
  mediaMetas,
  mediaUrls,
  aiAvailable,
  aiPanel,
  requestDistractors,
  onChange,
  onSaveMedia,
  onDuplicate,
  onDelete,
  onCreate,
  onOpenAiTask,
  onError,
}: EditorPanelProps) {
  const latestQuestion = useRef(question);
  latestQuestion.current = question;
  const [tagDraft, setTagDraft] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);

  if (!question) {
    return (
      <main className="editor-pane">
        <div className="editor-sheet" style={{ alignItems: 'center', padding: 48, textAlign: 'center' }}>
          <h2 style={{ margin: 0, fontSize: 18 }}>欢迎使用 Responder 出题工作台</h2>
          <p style={{ margin: 0, color: 'var(--ink-muted)', maxWidth: 440 }}>
            题目与图片/音频默认仅保存在你的浏览器本地 IndexedDB 中，不会上传到公共服务端数据库。
          </p>
          <button type="button" className="btn btn-primary" onClick={onCreate}>
            新建题目
          </button>
        </div>
      </main>
    );
  }

  function updateField<K extends keyof QuestionRecord>(key: K, val: QuestionRecord[K]) {
    onChange({
      ...question!,
      [key]: val,
    });
  }

  function switchType(nextType: QuestionType) {
    if (nextType === question!.type) return;
    const base: QuestionRecord = { ...question!, type: nextType };
    if (nextType === 0) {
      base.options = base.options ?? ['', '', '', ''];
      if (!/^[ABCD]$/i.test(base.answer.trim())) base.answer = 'A';
    } else if (nextType === 2) {
      base.info = base.info ?? ['', '', '', ''];
    }
    onChange(base);
  }

  function addTag(raw: string) {
    const cleaned = raw.trim();
    if (!cleaned) return;
    if (question!.tags.includes(cleaned)) {
      setTagDraft('');
      return;
    }
    if (question!.tags.length >= MAX_TAGS) {
      onError(`单题最多添加 ${MAX_TAGS} 个标签。`);
      return;
    }
    updateField('tags', [...question!.tags, cleaned]);
    setTagDraft('');
  }

  const contentBytes = utf8ByteLength(question.content);
  const answerBytes = utf8ByteLength(question.answer);
  const notesBytes = utf8ByteLength(question.notes);
  const options = question.options ?? ['', '', '', ''];
  const optionImages = question.option_images ?? ['', '', '', ''];
  const info = question.info ?? ['', '', '', ''];

  return (
    <main className="editor-pane">
      <div className="editor-sheet">
        <div className="editor-meta-bar">
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            <div className="segmented" aria-label="题型">
              {([0, 1, 2] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  className={`seg-btn${question.type === t ? ' active' : ''}`}
                  onClick={() => switchType(t)}
                >
                  {QUESTION_TYPE_LABELS[t]}
                </button>
              ))}
            </div>

            <div className="segmented" aria-label="难度">
              {([1, 2, 3, 0] as const).map((lv) => (
                <button
                  key={lv}
                  type="button"
                  className={`seg-btn${question.level === lv ? ' active' : ''}`}
                  onClick={() => updateField('level', lv as QuestionLevel)}
                >
                  {QUESTION_LEVEL_LABELS[lv]}
                </button>
              ))}
            </div>
          </div>

          <div className="segmented" aria-label="题目状态">
            <button
              type="button"
              className={`seg-btn status-ready${question.status === 'ready' ? ' active' : ''}`}
              onClick={() => updateField('status', 'ready')}
            >
              ready
            </button>
            <button
              type="button"
              className={`seg-btn status-draft${question.status === 'draft' ? ' active' : ''}`}
              onClick={() => updateField('status', 'draft')}
            >
              draft
            </button>
          </div>
        </div>

        {question.pendingMediaNote && (
          <div className="inline-alert info">
            <span>{question.pendingMediaNote}</span>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={() => updateField('pendingMediaNote', undefined)}
            >
              知道了
            </button>
          </div>
        )}

        {/* 题干 */}
        <div className="field">
          <div className="field-head">
            <label className="field-label" htmlFor="q-content">
              题干{question.image || question.audio ? '（已绑定媒体，可留空）' : ''}
            </label>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
              {aiAvailable && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => onOpenAiTask('review')}
                >
                  AI 审阅
                </button>
              )}
              {aiAvailable && (
                <button type="button" className="btn btn-sm" onClick={() => onOpenAiTask('assess_difficulty')}>AI 评难度</button>
              )}
              <span className="field-hint mono">
                {contentBytes} / {MAX_CONTENT_BYTES} B
              </span>
            </div>
          </div>
          <textarea
            id="q-content"
            className="textarea"
            placeholder="输入题干文本，或直接粘贴/拖入下方图片或音频…"
            value={question.content}
            onChange={(e) => updateField('content', e.target.value)}
          />
        </div>

        {aiPanel}

        {/* 题干媒体 */}
        <div className="field">
          <span className="field-label">题干图片 / 音频</span>
          <MediaDropzone
            label="题干图片"
            filename={question.image}
            mediaMeta={question.image ? mediaMetas.get(question.image) : undefined}
            mediaUrl={question.image ? mediaUrls.get(question.image) : undefined}
            onAttach={async (outcome) => {
              await onSaveMedia(outcome);
              updateField('image', outcome.record.filename);
            }}
            onClear={() => updateField('image', '')}
            onError={onError}
          />
          <AudioTrimmer
            filename={question.audio}
            mediaMeta={question.audio ? mediaMetas.get(question.audio) : undefined}
            mediaUrl={question.audio ? mediaUrls.get(question.audio) : undefined}
            audioStart={question.audio_start}
            audioEnd={question.audio_end}
            onAttach={async (outcome) => {
              await onSaveMedia(outcome);
              updateField('audio', outcome.record.filename);
            }}
            onRangeChange={(start, end) =>
              onChange({ ...question, audio_start: start, audio_end: end })
            }
            onClear={() =>
              onChange({ ...question, audio: '', audio_start: 0, audio_end: 0 })
            }
            onError={onError}
          />
        </div>

        {/* 选择题选项 */}
        {question.type === 0 && (
          <div className="field">
            <div className="field-head">
              <span className="field-label">选项（点击字母设正确答案；支持纯图或图文混排）</span>
            </div>
            <div className="options-editor">
              {CHOICE_LETTERS.map((letter, idx) => {
                const isCorrect = question.answer.trim().toUpperCase() === letter;
                const optImgName = optionImages[idx] ?? '';
                return (
                  <div
                    key={letter}
                    className={`option-row${isCorrect ? ' is-correct' : ''}`}
                  >
                    <div className="option-row-top">
                      <button
                        type="button"
                        className={`option-key${isCorrect ? ' active' : ''}`}
                        title={`设 ${letter} 为正确答案`}
                        onClick={() => updateField('answer', letter)}
                      >
                        {letter}
                      </button>
                      <input
                        id={`q-options.${idx}`}
                        className="input"
                        placeholder={
                          optImgName
                            ? `选项 ${letter}（已含图片，文本可留空）`
                            : `选项 ${letter} 文本`
                        }
                        value={options[idx] ?? ''}
                        onChange={(e) => {
                          const nextOpts: [string, string, string, string] = [
                            options[0],
                            options[1],
                            options[2],
                            options[3],
                          ];
                          nextOpts[idx] = e.target.value;
                          updateField('options', nextOpts);
                        }}
                      />
                    </div>
                    <MediaDropzone
                      compact
                      label={`选项 ${letter} 图片`}
                      filename={optImgName}
                      mediaMeta={optImgName ? mediaMetas.get(optImgName) : undefined}
                      mediaUrl={optImgName ? mediaUrls.get(optImgName) : undefined}
                      onAttach={async (outcome) => {
                        await onSaveMedia(outcome);
                        const nextImgs: [string, string, string, string] = [
                          optionImages[0],
                          optionImages[1],
                          optionImages[2],
                          optionImages[3],
                        ];
                        nextImgs[idx] = outcome.record.filename;
                        updateField('option_images', nextImgs);
                      }}
                      onClear={() => {
                        const nextImgs: [string, string, string, string] = [
                          optionImages[0],
                          optionImages[1],
                          optionImages[2],
                          optionImages[3],
                        ];
                        nextImgs[idx] = '';
                        updateField(
                          'option_images',
                          nextImgs.some(Boolean) ? nextImgs : undefined,
                        );
                      }}
                      onError={onError}
                    />
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {question.type===0 && aiAvailable && requestDistractors && (
          <DistractorPanel key={question.uid} question={question} request={requestDistractors}
            getCurrent={()=>latestQuestion.current} onChange={onChange} />
        )}
        {/* 信息题 4 条线索 */}
        {question.type === 2 && (
          <div className="field">
            <div className="field-head">
              <span className="field-label">渐进线索（4 条，由难到易；大屏始终垂直单列）</span>
            </div>
            <div className="options-editor">
              {[0, 1, 2, 3].map((idx) => (
                <input
                  key={idx}
                  id={`q-info.${idx}`}
                  className="input"
                  placeholder={`线索 ${idx + 1}（${idx === 0 ? '最难' : idx === 3 ? '最易' : '过渡'}）`}
                  value={info[idx] ?? ''}
                  onChange={(e) => {
                    const nextInfo: [string, string, string, string] = [
                      info[0],
                      info[1],
                      info[2],
                      info[3],
                    ];
                    nextInfo[idx] = e.target.value;
                    updateField('info', nextInfo);
                  }}
                />
              ))}
            </div>
          </div>
        )}

        {/* 答案 */}
        <div className="field">
          <div className="field-head">
            <label className="field-label" htmlFor="q-answer">
              答案（必填）
            </label>
            <span className="field-hint mono">
              {answerBytes} / {MAX_ANSWER_BYTES} B
            </span>
          </div>
          <input
            id="q-answer"
            className="input"
            placeholder={question.type === 0 ? 'A / B / C / D' : '填写唯一标准答案'}
            value={question.answer}
            onChange={(e) => updateField('answer', e.target.value)}
          />
        </div>

        {/* 标签 */}
        <div className="field">
          <div className="field-head">
            <label className="field-label" htmlFor="q-tag-input">
              标签（回车或逗号添加，最多 {MAX_TAGS} 个）
            </label>
            <span className="field-hint">{question.tags.length} / {MAX_TAGS}</span>
          </div>
          <div className="tags-wrap">
            {question.tags.map((tag) => (
              <span key={tag} className="tag-chip">
                {tag}
                <button
                  type="button"
                  aria-label={`移除标签 ${tag}`}
                  onClick={() => updateField('tags', question.tags.filter((t) => t !== tag))}
                >
                  ×
                </button>
              </span>
            ))}
            <input
              id="q-tag-input"
              className="tag-input-bare"
              placeholder="输入标签后按 Enter…"
              value={tagDraft}
              onChange={(e) => setTagDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ',') {
                  e.preventDefault();
                  addTag(tagDraft);
                }
              }}
              onBlur={() => {
                if (tagDraft.trim()) addTag(tagDraft);
              }}
            />
          </div>
        </div>

        {/* 内部复核备注 */}
        <div className="field notes-panel">
          <div className="field-head">
            <label className="field-label" htmlFor="q-notes">
              内部复核备注 / 出处依据（大屏不展示）
            </label>
            <span className="field-hint mono">
              {notesBytes} / {MAX_NOTES_BYTES} B
            </span>
          </div>
          <textarea
            id="q-notes"
            className="textarea"
            style={{ minHeight: 60 }}
            placeholder="记录核对依据、来源链接或待办事项，导出后保留在 notes 字段中，大屏预览与放映均不展示…"
            value={question.notes}
            onChange={(e) => updateField('notes', e.target.value)}
          />
        </div>

        <div className="editor-footer">
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
            <span className="mono">UID: {question.uid}</span>
            <span>作者: {question.author || '匿名'}</span>
            <span>更新: {question.updated_by || '匿名'}</span>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn btn-sm" onClick={onDuplicate}>
              复制为新题
            </button>
            {confirmDelete ? (
              <>
                <button
                  type="button"
                  className="btn btn-sm btn-danger"
                  onClick={() => {
                    setConfirmDelete(false);
                    onDelete();
                  }}
                >
                  确认删除
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={() => setConfirmDelete(false)}
                >
                  取消
                </button>
              </>
            ) : (
              <button
                type="button"
                className="btn btn-sm btn-danger"
                onClick={() => setConfirmDelete(true)}
              >
                删除
              </button>
            )}
          </div>
        </div>
      </div>
    </main>
  );
}

function DistractorPanel({question,request,getCurrent,onChange}:{
  question:QuestionRecord;
  request:(item:AiItem,blockedSlots:number[])=>Promise<AiGenerateResult>;
  getCurrent:()=>QuestionRecord|null;
  onChange:(q:QuestionRecord)=>void;
}){
  const [opened,setOpened]=useState(false);
  const [confirmed,setConfirmed]=useState('');
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  const [state,setState]=useState<{snapshot:string; suggestions:Array<{slot:number;text:string}>}|null>(null);
  const [picked,setPicked]=useState<number[]>([]);
  const snapshot=JSON.stringify(question);
  const answer=question.answer.trim().toUpperCase();
  const opts=question.options ?? ['', '', '', ''];
  const blockedSlots=CHOICE_LETTERS.flatMap((_,i)=>question.option_images?.[i]?[i]:[]);
  const eligible=/^[A-D]$/.test(answer) && question.content.trim() && opts['ABCD'.indexOf(answer)]?.trim() &&
    opts.some((v,i)=>!v.trim()&&!blockedSlots.includes(i));
  async function suggest(){
    if(!eligible || confirmed!==snapshot)return;
    setBusy(true);setMessage('');setPicked([]);setState(null);
    try{
      const result=await request({id:'1',type:0,content:question.content,answer,options:[...opts]},blockedSlots);
      if(JSON.stringify(getCurrent())!==snapshot){setMessage('原题有变动，请重新获取建议。');return;}
      if(result.task!=='suggest_distractors')throw new Error('接口没有返回干扰项建议。');
      setState({snapshot,suggestions:result.suggestions});
      if(!result.suggestions.length)setMessage('这次没有合适的建议，可手动填写。');
    }catch(e){setMessage(e instanceof Error?e.message:'获取建议失败。');}
    finally{setBusy(false);}
  }
  function apply(){
    const q=getCurrent();
    if(!q||!state||JSON.stringify(q)!==state.snapshot){setMessage('原题有变动，请重新获取建议。');return;}
    const options:[string,string,string,string]=[...opts];
    for(const choice of state.suggestions){
      if(picked.includes(choice.slot)&&choice.slot!== 'ABCD'.indexOf(answer) && !options[choice.slot]?.trim() && !q.option_images?.[choice.slot]){
        options[choice.slot]=choice.text;
      }
    }
    onChange({...q,options});
    setState(null);setPicked([]);setMessage('已填入所选选项，请核对是否可能成为另一个正确答案。');
  }
  return <section className="ai-result-card field" aria-label="补充干扰项">
    <button type="button" className="btn btn-sm" aria-expanded={opened}
      onClick={()=>setOpened(!opened)}>AI 补干扰项</button>
    {opened&&<>
      <div className="ai-small">先写好题干和正确选项。只给空白且没有配图的错误选项提建议，不改原题、不自动写入。</div>
      {!eligible&&<p className="ai-small">请填写题干和正确选项文字，并至少留一个空白且没有配图的错误选项。</p>}
      {eligible&&<><label><input type="checkbox" disabled={busy} checked={confirmed===snapshot} onChange={e=>setConfirmed(e.target.checked?snapshot:'')}/> 我确认 {answer} 是正确选项</label>
        <button type="button" className="btn btn-sm" disabled={busy||confirmed!==snapshot} onClick={()=>void suggest()}>{busy?'正在获取…':'获取干扰项建议'}</button>
        <span className="ai-small">只发送本题题干、选项和答案字母，不发送图片。</span></>}
      {state&&state.snapshot!==snapshot&&<p role="status">原题有变动，需要重新获取建议。</p>}
      {state&&state.snapshot===snapshot&&state.suggestions.length>0&&<>
        {state.suggestions.map(v=><label key={v.slot}><input type="checkbox" checked={picked.includes(v.slot)}
          onChange={e=>setPicked(old=>e.target.checked?[...old,v.slot]:old.filter(i=>i!==v.slot))}/>
          {CHOICE_LETTERS[v.slot]}：{v.text}</label>)}
        <button type="button" className="btn btn-sm btn-primary" disabled={!picked.length||busy} onClick={apply}>填入勾选的选项</button>
      </>}
      {message&&<div role="status">{message}</div>}
    </>}
  </section>;
}
