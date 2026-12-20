import { utf8ByteLength } from '../../shared/constants.js';

export interface DifficultyReference {
  audience: string;
  /** Three fixed slots each for easy, medium and hard. */
  anchors: string[];
}

const key = 'responder-studio.difficulty-reference.v1';

export function emptyDifficultyReference(): DifficultyReference {
  return { audience: '', anchors: Array.from({ length: 9 }, () => '') };
}

export function referenceIssue({ audience, anchors }: DifficultyReference): string {
  if (utf8ByteLength(audience.trim()) > 500) return '比赛标准太长，请缩短后再试。';
  if (anchors.some(t => utf8ByteLength(t.trim()) > 600)) return '单道参考题最多 600 字节（约 200 个汉字）。';
  const texts = anchors.map(t => t.trim().normalize('NFC').replace(/\s+/g, ' ')).filter(Boolean);
  return new Set(texts).size === texts.length ? '' : '参考题重复了，请每道只填一次。';
}

type LocalStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export function loadDifficultyReference(store?: LocalStore): DifficultyReference {
  try {
    const raw = (store ?? window.localStorage).getItem(key);
    if (!raw || raw.length > 10000) return emptyDifficultyReference();
    const record: unknown = JSON.parse(raw);
    if (!record || typeof record !== 'object' || !('audience' in record) || typeof record.audience !== 'string' ||
        record.audience.length > 500 || !('anchors' in record) || !Array.isArray(record.anchors) ||
        record.anchors.length !== 9 || !record.anchors.every(x => typeof x === 'string' && x.length <= 600)) {
      return emptyDifficultyReference();
    }
    const reference = { audience: record.audience, anchors: record.anchors as string[] };
    return referenceIssue(reference) ? emptyDifficultyReference() : reference;
  } catch {
    return emptyDifficultyReference();
  }
}

/** Only these two settings are stored. Never store questions being assessed or provider credentials. */
export function saveDifficultyReference({ audience, anchors }: DifficultyReference, store?: LocalStore): boolean {
  try {
    if (referenceIssue({ audience, anchors })) return false;
    const storage = store ?? window.localStorage;
    if (audience.trim() || anchors.some(x => x.trim())) {
      storage.setItem(key, JSON.stringify({ audience: audience.trim(), anchors: anchors.map(x => x.trim()) }));
    } else {
      storage.removeItem(key);
    }
    return true;
  } catch {
    return false;
  }
}
