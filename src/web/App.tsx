import { QUESTION_LEVEL_LABELS, QUESTION_TYPE_LABELS } from '../shared/constants.js';
import { parseLegacyTxt } from '../shared/legacy-txt.js';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AiTaskType,
  ClientAiConfig,
  PublicServerConfig,
  QuestionRecord,
  StoredMediaMeta,
} from '../shared/types.js';
import { generateUuidV4 } from '../shared/uuid.js';
import {
  collectQuestionMediaRefs,
  toExportedQuestion,
  validateQuestionForExport,
} from '../shared/validate.js';
import {
  callAiGenerate,
  fetchPublicServerConfig,
  OFFLINE_BUILD,
  verifySiteAccessCode,
} from './api/ai-client.js';
import { AiAssistantModal } from './components/AiAssistantModal.js';
import { EditorPanel } from './components/EditorPanel.js';
import { ExportModal } from './components/ExportModal.js';
import { ImportModal, type ConflictStrategy } from './components/ImportModal.js';
import { SettingsModal } from './components/SettingsModal.js';
import { Sidebar, type BankFilters } from './components/Sidebar.js';
import { StagePreview } from './components/StagePreview.js';
import {
  clearAllData,
  deleteQuestion,
  deleteUnusedMedia,
  getMediaRecord,
  loadAllMediaMetas,
  loadAllQuestions,
  putMediaBatch,
  putMediaRecord,
  putQuestion,
  replaceQuestionStem,
  putQuestionsBatch,
} from './db/indexed-db.js';
import { formatBytes, type IngestedMediaOutcome } from './media/media-utils.js';

const LS_NICKNAME = 'responder_studio_nickname';
const LS_ACCESS_CODE = 'responder_studio_access_code';
const LS_CLIENT_AI = 'responder_studio_client_ai';

interface ToastItem {
  id: number;
  message: string;
  isError: boolean;
}

function loadClientAiFromStorage(): ClientAiConfig | null {
  try {
    const raw = localStorage.getItem(LS_CLIENT_AI);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ClientAiConfig>;
    if (typeof parsed.endpoint === 'string' && typeof parsed.model === 'string') {
      return {
        endpoint: parsed.endpoint,
        model: parsed.model,
        apiKey: typeof parsed.apiKey === 'string' ? parsed.apiKey : '',
      };
    }
  } catch {
    // ignore
  }
  return null;
}

function BrandMark() {
  const path = import.meta.env.VITE_RESPONDER_LOGO?.trim();
  const logo = path && /^\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_.-]+\.(?:svg|png|webp|jpe?g)$/i.test(path) ? path : '';
  const [failed, setFailed] = useState(false);
  return logo && !failed
    ? <span className="brand-mark brand-mark-custom" aria-hidden="true"><img src={logo} alt="" width={44} height={44} onError={() => setFailed(true)} /></span>
    : <span className="brand-mark" aria-hidden="true">R</span>;
}

export function App() {
  const [ready, setReady] = useState(false);
  const [serverConfig, setServerConfig] = useState<PublicServerConfig>({
    siteName: 'Responder 出题工作台',
    aiEnabled: false,
    allowClientAiConfig: OFFLINE_BUILD,
    requiresAccessCode: false,
    siteLockUi: false,
  });
  const [uiUnlocked, setUiUnlocked] = useState(true);
  const [lockInput, setLockInput] = useState('');
  const [lockErr, setLockErr] = useState('');

  const [nickname, setNickname] = useState(() => localStorage.getItem(LS_NICKNAME) || '');
  const [accessCode, setAccessCode] = useState(() => localStorage.getItem(LS_ACCESS_CODE) || '');
  const [clientAiConfig, setClientAiConfig] = useState<ClientAiConfig | null>(
    loadClientAiFromStorage,
  );

  const [questions, setQuestions] = useState<QuestionRecord[]>([]);
  const [mediaMetas, setMediaMetas] = useState<Map<string, StoredMediaMeta>>(new Map());
  const [mediaUrls, setMediaUrls] = useState<Map<string, string>>(new Map());
  const objectUrlsRef = useRef<Map<string, string>>(new Map());

  const [selectedUid, setSelectedUid] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [mobileTab, setMobileTab] = useState<'list' | 'edit' | 'preview'>('list');

  const [filters, setFilters] = useState<BankFilters>({
    keyword: '',
    type: 'all',
    level: 'all',
    status: 'all',
    media: 'all',
    tag: '',
    author: '',
  });

  const [modal, setModal] = useState<
    | null
    | { kind: 'export' }
    | { kind: 'import' }
    | { kind: 'settings' }
    | { kind: 'ai'; task: Exclude<AiTaskType, 'suggest_distractors' | 'suggest_clues' | 'polish_stem' | 'review_and_polish'>; single?: boolean }
  >(null);
  const [importSource, setImportSource] = useState('');
  const [importMode, setImportMode] = useState<'file' | 'text'>('file');
  const [localImportBusy, setLocalImportBusy] = useState(false);
  const [batchIds, setBatchIds] = useState<string[]>([]);
  const [isBatch, setIsBatch] = useState(false);
  const [highlight, setHighlight] = useState<string[]>([]);

  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const toastIdRef = useRef(1);

  const notify = useCallback((message: string, isError = false) => {
    const id = toastIdRef.current++;
    setToasts((prev) => [...prev, { id, message, isError }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3600);
  }, []);

  const localPasteQs = useMemo(() => {
    if (importSource.length > 1_000_000 || !/^\s*[123]\s+[012]\s*$/m.test(importSource)) return [];
    const parsed = parseLegacyTxt(importSource, nickname);
    return parsed.errors.length ? [] : parsed.questions;
  }, [importSource, nickname]);

  // 启动加载 IndexedDB 与服务端公开配置
  useEffect(() => {
    let active = true;
    (async () => {
      const [cfg, loadedQs, loadedMedia] = await Promise.all([
        fetchPublicServerConfig(),
        loadAllQuestions(),
        loadAllMediaMetas(),
      ]);
      if (!active) return;
      setServerConfig(cfg);
      if (cfg.siteLockUi && cfg.requiresAccessCode) {
        const storedCode = localStorage.getItem(LS_ACCESS_CODE) || '';
        const ok = storedCode ? await verifySiteAccessCode(storedCode) : false;
        setUiUnlocked(ok);
      }
      setQuestions(loadedQs);
      const mMap = new Map<string, StoredMediaMeta>();
      for (const m of loadedMedia) mMap.set(m.filename, m);
      setMediaMetas(mMap);
      if (loadedQs.length > 0) setSelectedUid(loadedQs[0].uid);
      setReady(true);
    })().catch((err) => {
      console.error(err);
      notify('加载本地 IndexedDB 失败，请检查浏览器隐私设置。', true);
      setReady(true);
    });
    return () => {
      active = false;
    };
  }, [notify]);

  // 存在未导出改动时触发 beforeunload 提示
  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      if (!dirty) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [dirty]);

  // Esc 关闭当前弹窗
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && modal) {
        setModal(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [modal]);

  // 释放 ObjectURL，避免内存泄漏
  useEffect(() => {
    const urlMap = objectUrlsRef.current;
    return () => {
      for (const url of urlMap.values()) {
        URL.revokeObjectURL(url);
      }
      urlMap.clear();
    };
  }, []);

  // 为当前选中题目的引用媒体懒加载 ObjectURL
  const selectedQuestion = useMemo(
    () => questions.find((q) => q.uid === selectedUid) ?? null,
    [questions, selectedUid],
  );

  useEffect(() => {
    if (!selectedQuestion) return;
    const refs = collectQuestionMediaRefs(selectedQuestion);
    const missing = refs.filter((r) => !objectUrlsRef.current.has(r));
    if (missing.length === 0) return;

    let cancelled = false;
    (async () => {
      let changed = false;
      for (const filename of missing) {
        const rec = await getMediaRecord(filename);
        if (cancelled) return;
        if (rec && !objectUrlsRef.current.has(filename)) {
          objectUrlsRef.current.set(filename, URL.createObjectURL(rec.blob));
          changed = true;
        }
      }
      if (changed && !cancelled) {
        setMediaUrls(new Map(objectUrlsRef.current));
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [selectedQuestion]);

  const availableTags = useMemo(() => {
    const s = new Set<string>();
    for (const q of questions) for (const t of q.tags) if (t) s.add(t);
    return Array.from(s).sort();
  }, [questions]);

  const availableAuthors = useMemo(() => {
    const s = new Set<string>();
    for (const q of questions) if (q.author) s.add(q.author);
    return Array.from(s).sort();
  }, [questions]);

  const validationByUid = useMemo(() => {
    const map = new Map<string, ReturnType<typeof validateQuestionForExport>>();
    const errSet = new Set<string>();
    for (const q of questions) {
      const issues = validateQuestionForExport(toExportedQuestion(q), mediaMetas);
      map.set(q.uid, issues);
      if (issues.some((i) => i.severity === 'error')) errSet.add(q.uid);
    }
    return { map, errSet };
  }, [questions, mediaMetas]);

  const filteredQuestions = useMemo(() => {
    const kw = filters.keyword.trim().toLowerCase();
    return questions.filter((q) => {
      if (filters.type !== 'all' && String(q.type) !== filters.type) return false;
      if (filters.level !== 'all' && String(q.level) !== filters.level) return false;
      if (filters.status !== 'all' && q.status !== filters.status) return false;
      const hasImg = Boolean(q.image) || Boolean(q.option_images?.some(Boolean));
      const hasAudio = Boolean(q.audio);
      if (filters.media === 'with' && !hasImg && !hasAudio) return false;
      if (filters.media === 'image' && !hasImg) return false;
      if (filters.media === 'audio' && !hasAudio) return false;
      if (filters.tag && !q.tags.includes(filters.tag)) return false;
      if (filters.author && q.author !== filters.author) return false;
      if (kw) {
        const hay = [
          q.uid,
          q.content,
          q.answer,
          q.notes,
          ...(q.options ?? []),
          ...(q.info ?? []),
          ...q.tags,
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    });
  }, [questions, filters]);

  const activeClientAi = clientAiConfig?.endpoint?.trim() && clientAiConfig.model?.trim() &&
    (serverConfig.allowClientAiConfig || OFFLINE_BUILD) ? clientAiConfig : null;
  const aiAvailable = (serverConfig.aiEnabled && !OFFLINE_BUILD) || Boolean(activeClientAi);
  let aiDestination = '站点配置的 AI 服务';
  if (activeClientAi) {
    try { aiDestination = new URL(activeClientAi.endpoint).host || '设置中的自定义接口'; }
    catch { aiDestination = '设置中的自定义接口（请核对地址）'; }
  }

  function saveNickname(name: string) {
    const clean = name.trim();
    setNickname(clean);
    if (clean) localStorage.setItem(LS_NICKNAME, clean);
    else localStorage.removeItem(LS_NICKNAME);
  }

  function saveAccessCode(code: string) {
    setAccessCode(code);
    if (code) localStorage.setItem(LS_ACCESS_CODE, code);
    else localStorage.removeItem(LS_ACCESS_CODE);
  }

  function saveClientAi(cfg: ClientAiConfig | null) {
    setClientAiConfig(cfg);
    if (cfg) localStorage.setItem(LS_CLIENT_AI, JSON.stringify(cfg));
    else localStorage.removeItem(LS_CLIENT_AI);
  }

  async function handleCreate() {
    const now = new Date().toISOString();
    const author = nickname.trim();
    const next: QuestionRecord = {
      uid: generateUuidV4(),
      type: 0,
      level: 2,
      status: 'draft',
      content: '',
      options: ['', '', '', ''],
      answer: 'A',
      tags: [],
      author,
      updated_by: author,
      notes: '',
      image: '',
      audio: '',
      audio_start: 0,
      audio_end: 0,
      createdAt: now,
      updatedAt: now,
    };
    await putQuestion(next);
    setQuestions((prev) => [next, ...prev]);
    setSelectedUid(next.uid);
    setDirty(true);
    setMobileTab('edit');
  }

  async function handleUpdateQuestion(next: QuestionRecord) {
    const stamped: QuestionRecord = {
      ...next,
      updated_by: nickname.trim() || next.updated_by,
      updatedAt: new Date().toISOString(),
    };
    setQuestions((prev) => prev.map((q) => (q.uid === stamped.uid ? stamped : q)));
    setDirty(true);
    await putQuestion(stamped).catch(() => notify('本地自动保存失败。', true));
  }

  async function handleSaveMedia(outcome: IngestedMediaOutcome) {
    const rec = outcome.record;
    await putMediaRecord(rec);
    const { blob: _blob, ...meta } = rec;
    setMediaMetas((prev) => {
      const next = new Map(prev);
      next.set(meta.filename, meta);
      return next;
    });
    if (!objectUrlsRef.current.has(rec.filename)) {
      objectUrlsRef.current.set(rec.filename, URL.createObjectURL(rec.blob));
      setMediaUrls(new Map(objectUrlsRef.current));
    }
    setDirty(true);
  }

  async function handleDuplicate() {
    if (!selectedQuestion) return;
    const now = new Date().toISOString();
    const author = nickname.trim();
    const copy: QuestionRecord = {
      ...selectedQuestion,
      uid: generateUuidV4(),
      author,
      updated_by: author,
      createdAt: now,
      updatedAt: now,
    };
    await putQuestion(copy);
    setQuestions((prev) => [copy, ...prev]);
    setSelectedUid(copy.uid);
    setDirty(true);
    notify('已复制为新题（已生成全新 UID）。');
  }

  async function handleDelete() {
    if (!selectedQuestion) return;
    const delUid = selectedQuestion.uid;
    await deleteQuestion(delUid);
    setBatchIds(ids => ids.filter(id => id !== delUid));
    setQuestions((prev) => {
      const next = prev.filter((q) => q.uid !== delUid);
      setSelectedUid((curr) => (curr === delUid ? (next[0]?.uid ?? null) : curr));
      return next;
    });
    setDirty(true);
    notify('已删除题目。');
  }

  async function handleApplyImport(
    importedQs: QuestionRecord[],
    importedMedia: Parameters<typeof putMediaBatch>[0],
    strategy: ConflictStrategy,
    summaryLabel: string,
  ) {
    if (strategy === 'replace_all') {
      await clearAllData();
      for (const u of objectUrlsRef.current.values()) URL.revokeObjectURL(u);
      objectUrlsRef.current.clear();
      setMediaUrls(new Map());
    }

    await putMediaBatch(importedMedia);
    await putQuestionsBatch(importedQs);

    const [freshQs, freshMetas] = await Promise.all([
      loadAllQuestions(),
      loadAllMediaMetas(),
    ]);
    setQuestions(freshQs);
    const mMap = new Map<string, StoredMediaMeta>();
    for (const m of freshMetas) mMap.set(m.filename, m);
    setMediaMetas(mMap);
    if (freshQs.length > 0 && (strategy === 'replace_all' || !selectedUid)) {
      setSelectedUid(freshQs[0].uid);
    }
    setDirty(strategy !== 'replace_all');
    if (importedQs.length) setFilters({keyword: '', type: 'all', level: 'all', status: 'all', media: 'all', tag: '', author: ''});
    setHighlight(importedQs.map((q) => q.uid));
    setMobileTab('list');
    notify(summaryLabel);
  }

  async function handleAddAiDrafts(records: QuestionRecord[]) {
    await putQuestionsBatch(records);
    setQuestions((prev) => [...records, ...prev]);
    if (records[0]) setSelectedUid(records[0].uid);
    setDirty(true);
    if (records.length) setFilters({keyword: '', type: 'all', level: 'all', status: 'all', media: 'all', tag: '', author: ''});
    setHighlight(records.map((q) => q.uid));
    setImportSource('');
    setMobileTab('list');
    notify(`已将 ${records.length} 道整理后的草稿（draft）加入本地题库，请人工核对后再切为 ready。`);
  }

  async function handleCleanupUnusedMedia(): Promise<number> {
    const used = new Set<string>();
    for (const q of questions) {
      for (const ref of collectQuestionMediaRefs(q)) used.add(ref);
    }
    const removed = await deleteUnusedMedia(used);
    if (removed > 0) {
      const freshMetas = await loadAllMediaMetas();
      const mMap = new Map<string, StoredMediaMeta>();
      for (const m of freshMetas) mMap.set(m.filename, m);
      setMediaMetas(mMap);
    }
    return removed;
  }

  if (!ready) {
    return (
      <div className="lock-screen">
        <div className="lock-card" style={{ textAlign: 'center' }}>
          <span>正在加载本地 IndexedDB 题库…</span>
        </div>
      </div>
    );
  }

  if (!uiUnlocked) {
    return (
      <div className="lock-screen">
        <form
          className="lock-card"
          onSubmit={async (e) => {
            e.preventDefault();
            setLockErr('');
            const ok = await verifySiteAccessCode(lockInput.trim());
            if (ok) {
              saveAccessCode(lockInput.trim());
              setUiUnlocked(true);
            } else {
              setLockErr('访问口令不正确，请重试。');
            }
          }}
        >
          <div className="brand">
            <BrandMark />
            <span>{serverConfig.siteName}</span>
          </div>
          <div className="field-hint">当前站点已开启共享访问口令保护，请输入口令继续。</div>
          <input
            className="input"
            type="password"
            placeholder="站点访问口令"
            value={lockInput}
            onChange={(e) => setLockInput(e.target.value)}
            autoFocus
          />
          {lockErr && <div className="inline-alert err">{lockErr}</div>}
          <button type="submit" className="btn btn-primary">
            进入工作台
          </button>
        </form>
      </div>
    );
  }

  const aiWorkspace = modal?.kind === 'ai' && !modal.single;
  const pasteImport = modal?.kind === 'import';
  const mode = modal?.kind === 'ai' ? modal : null;
  const single = mode?.single ?? false;
  function returnToLibrary() {
    setModal(null);
    setMobileTab('list');
    requestAnimationFrame(() => document.querySelector<HTMLElement>('.question-list')?.focus());
  }
  function openImport() {
    setImportMode(importSource ? 'text' : 'file');
    setModal({ kind:'import' });
  }
  const aiSurface = mode || pasteImport ? (
        <AiAssistantModal
          key={single ? `${selectedQuestion?.uid}:${mode?.task}` : pasteImport ? 'import-paste' : 'batch-' + mode?.task}
          initialTask={mode?.task ?? 'format_convert'}
          scope={pasteImport ? 'paste' : single ? undefined : 'batch'}
          initialSource={pasteImport ? importSource : undefined}
          onSourceChange={pasteImport ? setImportSource : undefined}
          localPreview={pasteImport && localPasteQs.length > 0 ? <section className="bank-local-preview" aria-label="本地导入预览">
            <h2>核对旧版标准文本</h2>
            <p>本机识别 {localPasteQs.length} 道题，存入时保留原题型和难度，不发送给 AI。</p>
            <ol>{localPasteQs.map((q, index) => <li key={index}>
              <span>{QUESTION_TYPE_LABELS[q.type]} · {QUESTION_LEVEL_LABELS[q.level]}</span>
              <div>{q.content}</div>
              {q.options?.map((option, i) => <div key={i}>{String.fromCharCode(65+i)}. {option}</div>)}
              {q.info?.map((clue, i) => <div key={i}>线索 {i+1}：{clue}</div>)}
              <strong>答案：{q.answer}</strong>
            </li>)}</ol>
            <button type="button" className="btn btn-primary" disabled={localImportBusy} onClick={async ()=>{
              setLocalImportBusy(true);
              try {
                await handleApplyImport(localPasteQs, [], 'keep_local', `已从标准文本导入 ${localPasteQs.length} 道题`);
                setImportSource('');
                returnToLibrary();
              } catch { notify('写入本地题库失败。', true); }
              finally { setLocalImportBusy(false); }
            }}>存入题库（{localPasteQs.length}）</button>
          </section> : null}
          initialSelectedUids={mode && !single ? batchIds : undefined}
          placement={single ? 'editor' : 'workspace'}
          currentQuestion={single ? selectedQuestion : null}
          allQuestions={questions}
          defaultAuthor={nickname}
          serverConfig={serverConfig}
          accessCode={accessCode}
          clientAiConfig={activeClientAi}
          onAddDrafts={handleAddAiDrafts}
          onApplyLevel={async (snapshot, level) => {
            const current = questions.find((q) => q.uid === snapshot.uid);
            if (!current || JSON.stringify(current) !== JSON.stringify(snapshot)) return false;
            const updated = {
              ...current,
              level,
              updatedAt: new Date().toISOString(),
              updated_by: nickname.trim() || current.updated_by,
            };
            await putQuestion(updated);
            setQuestions((prev) => prev.map((q) => q.uid === updated.uid ? updated : q));
            setDirty(true);
            return true;
          }}
          onJumpToField={(uid, field) => {
            if (!questions.some((q) => q.uid === uid)) return;
            setSelectedUid(uid);
            setMobileTab('edit');
            if (!single) setModal(null);
            requestAnimationFrame(() => document.getElementById(`q-${field}`)?.focus());
          }}
          onOpenSettings={() => setModal({ kind: 'settings' })}
          onClose={single ? () => setModal(null) : returnToLibrary}
          onError={(msg) => notify(msg, true)}
        />
  ) : null;

  return (
    <div className="studio-shell">
      <header className="topbar bank-topbar">
        <div className="topbar-left">
          <div className="brand">
            <BrandMark />
            <span className="brand-name" title={serverConfig.siteName}>
              {serverConfig.siteName}
            </span>
            <span className="bank-brand-mobile" aria-hidden="true">出题工作台</span>
          </div>
          <span className={`status-pill ${dirty ? 'dirty' : 'saved'}`} title={dirty ? '有未导出改动' : '已同步至本地'}>
            {dirty ? '有未导出改动' : '已同步至本地'}
          </span>
          <button
            type="button"
            className="btn btn-sm btn-ghost topbar-author"
            title="点击修改出题人昵称"
            onClick={() => setModal({ kind: 'settings' })}
          >
            <span>出题人：{nickname || '匿名'}</span>
          </button>
        </div>

        <div className="topbar-right">
          <button type="button" className="btn bank-library-link" onClick={returnToLibrary} aria-current={!pasteImport && !aiWorkspace && mobileTab==='list'?'page':undefined}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4.5 5.5h5.2c1.3 0 2.3.8 2.3 2v12c0-1.2-1-2-2.3-2H4.5zM19.5 5.5h-5.2c-1.3 0-2.3.8-2.3 2v12c0-1.2 1-2 2.3-2h5.2z"/></svg>
            题库
          </button>
          <button type="button" className="btn bank-settings-link" aria-label="设置" onClick={() => setModal({ kind: 'settings' })}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/><path d="M8 5v4m7 1v4m-5 1v4" strokeWidth="2.5"/></svg>
            <span>设置</span>
          </button>
        </div>
      </header>

      {pasteImport ? <section className="bank-import-pane" aria-label="导入题目">
        <header className="bank-import-head">
          <div><h1>导入题目</h1><p>{importMode==='file' ? '核对文件内容后再存入题库' : '粘贴已写好的题，核对后再存入'}</p></div>
          <div className="bank-source-switch" role="group" aria-label="题目来源">
            <button type="button" className={`btn${importMode==='file'?' btn-primary':''}`} aria-pressed={importMode==='file'} onClick={()=>setImportMode('file')}>上传文件</button>
            <button type="button" className={`btn${importMode==='text'?' btn-primary':''}`} aria-pressed={importMode==='text'} onClick={()=>setImportMode('text')}>粘贴文本</button>
          </div>
        </header>
        <div hidden={importMode!=='file'}>
          <ImportModal inline existingUids={new Set(questions.map((q)=>q.uid))} defaultAuthor={nickname} onApplyImport={handleApplyImport}
            onClose={returnToLibrary} onError={(msg)=>notify(msg,true)} />
        </div>
        <div hidden={importMode!=='text'}>
          {aiSurface}
        </div>
      </section> : aiWorkspace ? aiSurface : <>
      {mobileTab !== 'list' && <div className="mobile-tabs" role="tablist">
        {(
          [
            ['edit', '编辑题目'],
            ['preview', '16:9 预览'],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={mobileTab === key}
            className={`mobile-tab${mobileTab === key ? ' active' : ''}`}
            onClick={() => setMobileTab(key)}
          >
            {label}
          </button>
        ))}
      </div>}

      <div className="workbench" data-tab={mobileTab}>
        <Sidebar
          questions={questions}
          filtered={filteredQuestions}
          selectedUid={selectedUid}
          errorUids={validationByUid.errSet}
          filters={filters}
          availableTags={availableTags}
          availableAuthors={availableAuthors}
          onFilterChange={setFilters}
          onImport={() => openImport()}
          onExport={() => setModal({kind:'export'})}
          batchMode={isBatch}
          batchIds={batchIds}
          recentIds={highlight}
          onBatchToggle={() => { setIsBatch(!isBatch); setBatchIds([]); }}
          onBatchTask={(task) => setModal({ kind:'ai', task })}
          onSelect={(uid) => {
            if (isBatch) { setBatchIds((prev)=>prev.includes(uid) ? prev.filter((id)=>id!==uid) : prev.length < 20 ? [...prev,uid] : prev); return; }
            setSelectedUid(uid);
            setMobileTab('edit');
          }}
          onCreate={() => void handleCreate()}
        />

        <EditorPanel
          question={selectedQuestion}
          mediaMetas={mediaMetas}
          mediaUrls={mediaUrls}
          aiAvailable={aiAvailable}
          aiDestination={aiDestination}
          onChange={(next) => void handleUpdateQuestion(next)}
          onApplyReviewedStem={async (snapshot,content) => {
            const updated=await replaceQuestionStem(snapshot,content,nickname.trim());
            if(!updated) return false;
            setQuestions(prev=>prev.map(q=>q.uid===updated.uid && JSON.stringify(q)===JSON.stringify(snapshot)?updated:q));
            setDirty(true);
            return true;
          }}
          onSaveMedia={handleSaveMedia}
          onDuplicate={() => void handleDuplicate()}
          onDelete={() => void handleDelete()}
          onCreate={() => void handleCreate()}
          onOpenAiTask={(task) => setModal({ kind: 'ai', task, single: true })}
          aiPanel={modal?.kind === 'ai' && modal.single ? aiSurface : null}
          requestDistractors={aiAvailable ? (item, blockedSlots) => callAiGenerate(
            {task:'suggest_distractors', params:{items:[item], blockedSlots}},
            {accessCode, clientAiConfig:activeClientAi, preferClientDirect:OFFLINE_BUILD},
          ) : undefined}
          requestAuthoringAid={aiAvailable ? (task, item, source) => callAiGenerate(
            {task, params:{items:[item], ...(source ? {source} : {})}},
            {accessCode, clientAiConfig:activeClientAi, preferClientDirect:OFFLINE_BUILD},
          ) : undefined}
          onError={(msg) => notify(msg, true)}
        />

        <StagePreview
          question={selectedQuestion}
          mediaUrls={mediaUrls}
          issues={selectedQuestion ? (validationByUid.map.get(selectedQuestion.uid) ?? []) : []}
        />
      </div>

      </>}

      {modal?.kind === 'export' && (
        <ExportModal
          questions={questions}
          mediaMetas={mediaMetas}
          defaultExporter={nickname}
          availableTags={availableTags}
          availableAuthors={availableAuthors}
          onClose={() => setModal(null)}
          onExported={(filename, size) => {
            setDirty(false);
            notify(`已导出 ${filename}（${formatBytes(size)}）。`);
          }}
          onError={(msg) => notify(msg, true)}
        />
      )}

      {modal?.kind === 'settings' && (
        <SettingsModal
          nickname={nickname}
          accessCode={accessCode}
          clientAiConfig={clientAiConfig}
          serverConfig={serverConfig}
          mediaCount={mediaMetas.size}
          onSaveNickname={saveNickname}
          onSaveAccessCode={saveAccessCode}
          onSaveClientAi={saveClientAi}
          onCleanupUnusedMedia={handleCleanupUnusedMedia}
          onClose={() => setModal(null)}
          onNotify={(msg) => notify(msg)}
        />
      )}

      <div className="toast-bar" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast${t.isError ? ' error' : ''}`}>
            {t.message}
          </div>
        ))}
      </div>
    </div>
  );
}
