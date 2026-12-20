import type { QuestionRecord, StoredMediaMeta, StoredMediaRecord } from '../../shared/types.js';

const DB_NAME = 'responder-studio-db';
const DB_VERSION = 1;
const STORE_QUESTIONS = 'questions';
const STORE_MEDIA = 'media';

let dbPromise: Promise<IDBDatabase> | null = null;

function openDatabase(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_QUESTIONS)) {
        db.createObjectStore(STORE_QUESTIONS, { keyPath: 'uid' });
      }
      if (!db.objectStoreNames.contains(STORE_MEDIA)) {
        db.createObjectStore(STORE_MEDIA, { keyPath: 'filename' });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      dbPromise = null;
      reject(request.error ?? new Error('无法打开浏览器本地 IndexedDB 数据库。'));
    };
  });
  return dbPromise;
}

function reqToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB 操作失败。'));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB 事务失败。'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB 事务已中止。'));
  });
}

export async function loadAllQuestions(): Promise<QuestionRecord[]> {
  const db = await openDatabase();
  const tx = db.transaction(STORE_QUESTIONS, 'readonly');
  const list = await reqToPromise<QuestionRecord[]>(tx.objectStore(STORE_QUESTIONS).getAll());
  return list.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
}

export async function putQuestion(question: QuestionRecord): Promise<void> {
  const db = await openDatabase();
  const tx = db.transaction(STORE_QUESTIONS, 'readwrite');
  tx.objectStore(STORE_QUESTIONS).put(question);
  await txDone(tx);
}

export async function replaceQuestionStem(snapshot: QuestionRecord, content: string, editor: string): Promise<QuestionRecord | null> {
  const db = await openDatabase();
  const tx = db.transaction(STORE_QUESTIONS, 'readwrite');
  const store = tx.objectStore(STORE_QUESTIONS);
  const done = txDone(tx);
  // Read and write in the same transaction so another tab's edit cannot be overwritten.
  const result = new Promise<QuestionRecord | null>((resolve, reject) => {
    const req = store.get(snapshot.uid);
    req.onsuccess = () => {
      const current = req.result as QuestionRecord | undefined;
      if (!current || JSON.stringify(current) !== JSON.stringify(snapshot)) { resolve(null); return; }
      const updated = {...current,content,updated_by:editor || current.updated_by,updatedAt:new Date().toISOString()};
      store.put(updated);
      resolve(updated);
    };
    req.onerror = () => reject(req.error);
  });
  const [updated] = await Promise.all([result, done]);
  return updated;
}

export async function putQuestionsBatch(questions: readonly QuestionRecord[]): Promise<void> {
  if (questions.length === 0) return;
  const db = await openDatabase();
  const tx = db.transaction(STORE_QUESTIONS, 'readwrite');
  const store = tx.objectStore(STORE_QUESTIONS);
  for (const q of questions) {
    store.put(q);
  }
  await txDone(tx);
}

export async function deleteQuestion(uid: string): Promise<void> {
  const db = await openDatabase();
  const tx = db.transaction(STORE_QUESTIONS, 'readwrite');
  tx.objectStore(STORE_QUESTIONS).delete(uid);
  await txDone(tx);
}

export async function clearAllData(): Promise<void> {
  const db = await openDatabase();
  const tx = db.transaction([STORE_QUESTIONS, STORE_MEDIA], 'readwrite');
  tx.objectStore(STORE_QUESTIONS).clear();
  tx.objectStore(STORE_MEDIA).clear();
  await txDone(tx);
}

export async function loadAllMediaMetas(): Promise<StoredMediaMeta[]> {
  const db = await openDatabase();
  const tx = db.transaction(STORE_MEDIA, 'readonly');
  const records = await reqToPromise<StoredMediaRecord[]>(tx.objectStore(STORE_MEDIA).getAll());
  return records.map(({ blob: _blob, ...meta }) => meta);
}

export async function getMediaRecord(filename: string): Promise<StoredMediaRecord | undefined> {
  const db = await openDatabase();
  const tx = db.transaction(STORE_MEDIA, 'readonly');
  return reqToPromise<StoredMediaRecord | undefined>(tx.objectStore(STORE_MEDIA).get(filename));
}

export async function putMediaRecord(record: StoredMediaRecord): Promise<void> {
  const db = await openDatabase();
  const tx = db.transaction(STORE_MEDIA, 'readwrite');
  tx.objectStore(STORE_MEDIA).put(record);
  await txDone(tx);
}

export async function putMediaBatch(records: readonly StoredMediaRecord[]): Promise<void> {
  if (records.length === 0) return;
  const db = await openDatabase();
  const tx = db.transaction(STORE_MEDIA, 'readwrite');
  const store = tx.objectStore(STORE_MEDIA);
  for (const r of records) {
    store.put(r);
  }
  await txDone(tx);
}

export async function deleteUnusedMedia(referencedSet: ReadonlySet<string>): Promise<number> {
  const db = await openDatabase();
  const tx = db.transaction(STORE_MEDIA, 'readwrite');
  const store = tx.objectStore(STORE_MEDIA);
  const keys = await reqToPromise<IDBValidKey[]>(store.getAllKeys());
  let removed = 0;
  for (const key of keys) {
    if (typeof key === 'string' && !referencedSet.has(key)) {
      store.delete(key);
      removed++;
    }
  }
  await txDone(tx);
  return removed;
}
