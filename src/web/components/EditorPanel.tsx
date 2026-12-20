import { inspectQuestion } from './local-question-check.js';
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
import { StemDiff } from './StemDiff.js';
import { MediaDropzone } from './MediaDropzone.js';

interface EditorPanelProps {
  question: QuestionRecord | null;
  mediaMetas: ReadonlyMap<string, StoredMediaMeta>;
  mediaUrls: ReadonlyMap<string, string>;
  aiAvailable: boolean;
  aiDestination: string;
  aiPanel?: ReactNode;
  requestAuthoringAid?: AuthoringAidRequest;
  requestDistractors?: (item: AiItem, blockedSlots: number[]) => Promise<AiGenerateResult>;
  onChange: (next: QuestionRecord) => void;
  onApplyReviewedStem: (snapshot: QuestionRecord, content:string) => Promise<boolean>;
  onSaveMedia: (outcome: IngestedMediaOutcome) => Promise<void>;
  onDuplicate: () => void;
  onDelete: () => void;
  onCreate: () => void;
  onOpenAiTask: (task: 'assess_difficulty') => void;
  onError: (msg: string) => void;
}

export function EditorPanel({
  question,
  mediaMetas,
  mediaUrls,
  aiAvailable,
  aiDestination,
  aiPanel,
  requestDistractors,
  requestAuthoringAid,
  onChange,
  onApplyReviewedStem,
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
  const [imagesFor, setImagesFor] = useState<string|null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  if (!question) {
    return (
      <main className="editor-pane">
        <div className="editor-sheet" style={{ alignItems: 'center', padding: 48, textAlign: 'center' }}>
          <h2 style={{ margin: 0, fontSize: 18 }}>开始出题</h2>
          <p style={{ margin: 0, color: 'var(--ink-muted)', maxWidth: 440 }}>
            题目与附件默认保存在本机浏览器。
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
        <div className="editor-meta-bar studio-meta">
          <div className="studio-type-tabs" role="group" aria-label="题型">
            {([0, 1, 2] as const).map(t => (
              <button key={t} type="button" aria-pressed={question.type === t} onClick={() => switchType(t)}>
                {QUESTION_TYPE_LABELS[t]}
              </button>
            ))}
          </div>
          <div className="studio-meta-line">
            <label className="studio-meta-choice">难度
              <select aria-label="题目难度" value={question.level} onChange={e => updateField('level', Number(e.target.value) as QuestionLevel)}>
                {([0, 1, 2, 3] as const).map(lv => <option value={lv} key={lv}>{QUESTION_LEVEL_LABELS[lv]}</option>)}
              </select>
            </label>
            {aiAvailable && <button type="button" className="studio-link" onClick={() => onOpenAiTask('assess_difficulty')}>AI 评难度</button>}
            <label className="studio-meta-choice studio-status">状态
              <select aria-label="题目状态" value={question.status} onChange={e => updateField('status', e.target.value as QuestionRecord['status'])}>
                <option value="draft">草稿</option><option value="ready">就绪</option>
              </select>
            </label>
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
            <ByteLimit used={contentBytes} limit={MAX_CONTENT_BYTES}/>
          </div>
          <textarea
            id="q-content"
            className="textarea"
            placeholder="在这里写题目…"
            value={question.content}
            onChange={(e) => updateField('content', e.target.value)}
          />
        </div>

        {requestAuthoringAid && (
          <ContextReviewPanel key={'review-'+question.uid} question={question} request={requestAuthoringAid}
            getCurrent={()=>latestQuestion.current} onApply={onApplyReviewedStem} />
        )}
        {aiPanel}

        {/* 题干媒体 */}
        <details className="studio-attachments" key={'media-'+question.uid} open={Boolean(question.image || question.audio) || undefined}>
          <summary>题干图片与音频</summary>
          <div className="field">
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
        </details>

        {/* 选择题选项 */}
        {question.type === 0 && (
          <div className="field">
            <div className="field-head">
              <span className="field-label">选项 <span className="studio-option-hint">点字母选答案</span></span>
              <button type="button" className="studio-link" aria-expanded={imagesFor===question.uid} onClick={()=>setImagesFor(imagesFor===question.uid?null:question.uid)}>
                {imagesFor===question.uid?'收起配图':'添加配图'}
              </button>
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
                        title={`设 ${letter} 为正确答案`} aria-label={`设 ${letter} 为正确答案`} aria-pressed={isCorrect}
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
                    {(optImgName || imagesFor===question.uid) && <MediaDropzone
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
                    />}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {question.type===0 && aiAvailable && requestDistractors && (
          <DistractorPanel key={question.uid} question={question} destination={aiDestination} request={requestDistractors}
            getCurrent={()=>latestQuestion.current} onChange={onChange} />
        )}
        {/* 信息题 4 条线索 */}
        {question.type === 2 && (
          <div className="field">
            <div className="field-head">
              <span className="field-label">线索 · 由难到易</span>
            </div>
            <div className="options-editor">
              {[0, 1, 2, 3].map((idx) => (
                <input
                  key={idx}
                  id={`q-info.${idx}`}
                  className="input"
                  aria-label={`线索 ${idx + 1}（${['最难','较难','较易','最易'][idx]}）`}
                  placeholder={`线索 ${idx + 1}（${['最难','较难','较易','最易'][idx]}）`}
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
            {requestAuthoringAid && (
              <AuthoringAidPanel key={'clues-'+question.uid} kind="suggest_clues" question={question} request={requestAuthoringAid}
                getCurrent={()=>latestQuestion.current} onChange={onChange} />
            )}
          </div>
        )}

        {/* 答案 */}
        <div className="field">
          <div className="field-head">
            <label className="field-label" htmlFor="q-answer">
              答案（必填）
            </label>
            <ByteLimit used={answerBytes} limit={MAX_ANSWER_BYTES}/>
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
              标签
            </label>
            {question.tags.length >= MAX_TAGS - 1 && <span className="field-hint">{question.tags.length} / {MAX_TAGS}</span>}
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
              内部备注
            </label>
            <ByteLimit used={notesBytes} limit={MAX_NOTES_BYTES}/>
          </div>
          <textarea
            id="q-notes"
            className="textarea"
            style={{ minHeight: 60 }}
            placeholder="出处、核对依据等，不会投屏。"
            value={question.notes}
            onChange={(e) => updateField('notes', e.target.value)}
          />
        </div>

        <div className="editor-footer">
          <details className="studio-record"><summary>题目信息</summary>
            <div><span>编号：{question.uid}</span><span>作者：{question.author || '匿名'}</span><span>更新人：{question.updated_by || '匿名'}</span></div>
          </details>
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

function ByteLimit({used,limit}:{used:number;limit:number}) {
  if (used < limit * 0.85) return null;
  return <span className="studio-limit" role="status">{used > limit ? '已超出' : '剩余'} {Math.abs(limit-used)} 字节</span>;
}

function DistractorPanel({question,request,getCurrent,onChange,destination}:{
  question:QuestionRecord;
  request:(item:AiItem,blockedSlots:number[])=>Promise<AiGenerateResult>;
  destination:string;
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
      {!eligible&&<p className="ai-small">请填写题干和正确选项文字，并至少留一个空白且没有配图的错误选项。</p>}
      {eligible&&<><label><input type="checkbox" disabled={busy} checked={confirmed===snapshot} onChange={e=>setConfirmed(e.target.checked?snapshot:'')}/> 我确认 {answer} 是正确选项</label>
        <button type="button" className="btn btn-sm" disabled={busy||confirmed!==snapshot} onClick={()=>void suggest()}>{busy?'正在获取…':'获取干扰项建议'}</button>
        <span className="ai-small">发送本题题干、选项和答案字母至 {destination}，不发送图片。</span></>}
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

type AuthoringAidKind = 'suggest_clues';
type AuthoringAidRequest = (task: AuthoringAidKind | 'review' | 'polish_stem' | 'review_and_polish', item: AiItem, source?: string) => Promise<AiGenerateResult>;
function AuthoringAidPanel({kind, question, request, getCurrent, onChange}:{
  kind: AuthoringAidKind;
  question: QuestionRecord;
  request: AuthoringAidRequest;
  getCurrent: () => QuestionRecord | null;
  onChange: (q: QuestionRecord) => void;
}) {
  const clues = true;
  const title = 'AI 补线索';
  const slots = question.info ?? ['', '', '', ''];
  const snapshot = JSON.stringify(question);
  const [opened, setOpened] = useState(false);
  const [source, setSource] = useState('');
  const [confirmed, setConfirmed] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [state, setState] = useState<{snapshot:string; result: AiGenerateResult}|null>(null);
  const [picked, setPicked] = useState<number[]>([]);
  const eligible = Boolean(question.content.trim()) && (!clues || (
    question.type===2 && question.answer.trim() && source.trim() && utf8ByteLength(source)<=4000 && slots.some(x=>!x.trim())
  ));
  const confirmation = snapshot + source;
  function resetSource(value:string) { setSource(value); setState(null); setPicked([]); setMessage(''); setConfirmed(''); }

  async function run() {
    if (!eligible || (clues && confirmed!==confirmation)) return;
    setBusy(true); setMessage(''); setPicked([]); setState(null);
    try {
      const result = await request(kind, {
        id:'1', type:question.type, content:question.content, answer:question.answer,
        ...(question.type===0 ? {options:[...(question.options ?? ['', '', '', ''])]} : {}),
        ...(question.type===2 ? {info:[...slots]} : {}),
      }, clues ? source.trim() : undefined);
      if (JSON.stringify(getCurrent())!==snapshot) { setMessage('原题有变动，请重新获取建议。'); return; }
      if (result.task!==kind) throw new Error('接口返回了不同类型的结果。');
      setState({snapshot,result});
    } catch(e) { setMessage(e instanceof Error ? e.message : '获取建议失败。'); }
    finally { setBusy(false); }
  }
  function apply() {
    const current = getCurrent();
    if (!current || !state || JSON.stringify(current)!==state.snapshot) { setMessage('原题有变动，请重新获取建议。'); return; }
    if (state.result.task==='suggest_clues' && current.type===2 && picked.length) {
      const info:[string,string,string,string] = [...(current.info ?? ['', '', '', ''])];
      for (const s of state.result.suggestions) if (picked.includes(s.slot) && !info[s.slot]?.trim()) info[s.slot]=s.text;
      onChange({...current,info});
    } else return;
    setState(null);setPicked([]);setMessage(clues?'已填入勾选的空白线索，原线索与答案未改。':'已替换题干，答案、选项和素材未改。');
  }
  const result = state?.snapshot===snapshot ? state.result : null;
  return <section className="ai-result-card field editor-author-aid" aria-label={title}>
    <button type="button" className="btn btn-sm" aria-expanded={opened} onClick={()=>setOpened(!opened)}>{title}</button>
    {opened && <>
      {clues ? <>
        <p className="ai-small">用已核实的资料补空白线索。</p>
        <label className="field"><span className="field-label">参考事实或关键词</span>
          <textarea className="textarea" rows={3} value={source} disabled={busy} onChange={e=>resetSource(e.target.value)}
            placeholder="每行写一条确认无误的资料，供 AI 引用。" /></label>
        <span className="ai-small">只发送本题文字和参考资料。<ByteLimit used={utf8ByteLength(source)} limit={4000}/></span>
        <label><input type="checkbox" disabled={!eligible||busy} checked={confirmed===confirmation}
          onChange={e=>setConfirmed(e.target.checked?confirmation:'')}/> 我已核实答案和参考资料</label>
      </> : <p className="ai-small">给出措辞建议和歧义提醒。只发本题文字；不改答案、选项或素材。</p>}
      <button type="button" className="btn btn-sm" disabled={busy || !eligible || (clues && confirmed!==confirmation)}
        onClick={()=>void run()}>{busy?'正在获取…':clues?'获取线索建议':'获取润色与歧义建议'}</button>
      {state && !result && <p role="status">原题有变动，旧建议不能写入。</p>}
      {result?.task==='suggest_clues' && <>
        {!result.suggestions.length && <p>现有资料不足，没有补写线索。</p>}
        {result.suggestions.map(s=><label className="ai-result-card field" key={s.slot}>
          <span><input type="checkbox" checked={picked.includes(s.slot)} onChange={e=>setPicked(prev=>e.target.checked?[...prev,s.slot]:prev.filter(x=>x!==s.slot))}/>
          线索 {s.slot+1}（{['最难','较难','较易','最易'][s.slot]}）</span><span>{s.text}</span><span className="ai-evidence">依据：{s.evidence}</span></label>)}
        {result.suggestions.length>0 && <button type="button" className="btn btn-sm btn-primary" disabled={!picked.length} onClick={apply}>填入勾选的线索</button>}
      </>}
      {message && <div role="status">{message}</div>}
    </>}
  </section>;
}


function ContextReviewPanel({question, request, getCurrent, onApply}:{
  question:QuestionRecord;request:AuthoringAidRequest; getCurrent:()=>QuestionRecord|null; onApply:(snapshot:QuestionRecord,content:string)=>Promise<boolean>;
}) {
  const [open,setOpen]=useState(false);
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  const [review,setReview]=useState<{snapshot:string;result:Extract<AiGenerateResult,{task:'review_and_polish'}>}|null>(null);
  const snapshot=JSON.stringify(question);
  const activeReview=review?.snapshot===snapshot ? review.result : null;
  const polish=activeReview?.polish;
  const local=inspectQuestion(question);
  const hasText=[question.content,question.answer,...(question.options??[]),...(question.info??[])].some(v=>v.trim());

  async function run(){
    if(busy)return;
    setOpen(true);setMessage('');
    if(!hasText){setMessage('先填写题目文字，才能进行 AI 审阅。');return;}
    setBusy(true);setReview(null);
    try {
      const result=await request('review_and_polish',{id:'1',type:question.type,content:question.content,answer:question.answer,
        ...(question.type===0 ? {options:[...(question.options??[])]} : {}),
        ...(question.type===2 ? {info:[...(question.info??[])]} : {})});
      if(JSON.stringify(getCurrent())!==snapshot){setMessage('原题已更新，请重新审阅。');return;}
      if(result.task!=='review_and_polish')throw new Error('接口没有返回本题审阅结果。');
      setReview({snapshot,result});
    }catch(e){setMessage(e instanceof Error?e.message:'审阅失败，请重试。');}
    finally{setBusy(false);}
  }
  async function apply(){
    const current=getCurrent();
    if(!current||!polish||!activeReview||JSON.stringify(current)!==snapshot){setMessage('原题已更新，请重新审阅。');return;}
    const content=polish.text;
    if(!content.trim()||content===current.content||utf8ByteLength(content)>MAX_CONTENT_BYTES)return;
    setBusy(true);
    try {
      if(!await onApply(current,content)){setMessage('原题已更新，请重新审阅。');return;}
      setReview(null);setMessage('已替换题干，答案和其他内容未改。');
    }catch{setMessage('未能保存题干，原题不变。');}
    finally{setBusy(false);}
  }
  const findings=(activeReview?.issues.length??0)+(polish?.flags.length??0);
  const hasDiff=Boolean(polish?.text.trim() && polish.text!==question.content);
  return <section className="field editor-author-aid studio-review" aria-label="单题 AI 审阅" aria-busy={busy}>
    <div className="studio-review-bar">
      <button type="button" className="studio-review-trigger" disabled={busy} onClick={()=>void run()}
        aria-expanded={open} aria-describedby={open?undefined:'review-scope-'+question.uid}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M13 20H5V4h12v6M8 8h6M8 12h3m3 4 2 2 4-5"/></svg>
        {busy?'审阅中…':open?'重新审阅':'AI 审阅'}
      </button>
      {!open&&<span className="studio-scope" id={'review-scope-'+question.uid}>仅发送本题文字</span>}
      {open&&<button type="button" className="studio-link" onClick={()=>setOpen(false)}>收起</button>}
    </div>
    {open&&<div className="studio-review-body">
      {local.length>0&&<details>
        <summary>有 {local.length} 处待补</summary>
        <div className="field">
          {local.map((i,j)=><button type="button" key={j} className="btn btn-sm" onClick={()=>document.getElementById(`q-${i.field}`)?.focus()}>{i.message}</button>)}
        </div>
      </details>}
      {review&&!activeReview&&<p role="status">原题已更新，请重新审阅。</p>}
      {activeReview&&<div className="studio-review-findings">
        {findings>0 && <h3>需核对 · {findings} 处</h3>}
        {activeReview.issues.map((i,j)=><div key={j} className="field">
          <span>{i.message}</span><blockquote className="ai-evidence">{i.evidence}</blockquote>
        </div>)}
        {polish?.flags.map((f,i)=><div key={'flag'+i} className="field">
          <span>{f.message}</span><blockquote className="ai-evidence">{f.evidence}</blockquote>
        </div>)}
        {!findings&&!hasDiff&&<p>这次没有给出可应用的修改。</p>}
        {hasDiff&&polish&&<>
          <StemDiff original={question.content} suggested={polish.text}/>
          <button type="button" className="btn btn-sm btn-primary studio-apply" disabled={busy} onClick={()=>void apply()}>确认替换题干</button>
        </>}
      </div>}
      {message&&<p role="status">{message}</p>}
    </div>}
  </section>;
}
