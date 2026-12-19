import type { DuplicateMatch } from './types.js';

export interface DedupCandidate {
  uid: string;
  content: string;
  options?: readonly string[];
  info?: readonly string[];
  answer?: string;
}

const PUNCT_AND_SPACE_REGEX = /[\s\p{P}\p{S}]+/gu;

export function normalizeTextForDedup(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(PUNCT_AND_SPACE_REGEX, '');
}

export function buildQuestionSignatureText(q: DedupCandidate): string {
  const parts = [q.content];
  if (q.options) parts.push(...q.options);
  if (q.info) parts.push(...q.info);
  return normalizeTextForDedup(parts.join(''));
}

export function buildTrigrams(normalized: string): Set<string> {
  const set = new Set<string>();
  if (!normalized) return set;
  if (normalized.length <= 3) {
    set.add(normalized);
    return set;
  }
  for (let i = 0; i <= normalized.length - 3; i++) {
    set.add(normalized.slice(i, i + 3));
  }
  return set;
}

export function jaccardSimilarity(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  const [smaller, larger] = a.size <= b.size ? [a, b] : [b, a];
  for (const gram of smaller) {
    if (larger.has(gram)) intersection++;
  }
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function previewText(q: DedupCandidate): string {
  const raw = q.content.trim() || q.info?.find((x) => x.trim()) || q.answer?.trim() || '(纯媒体题)';
  return raw.length > 48 ? `${raw.slice(0, 48)}…` : raw;
}

export function findDuplicatesInBank(
  questions: readonly DedupCandidate[],
  threshold = 0.5,
): DuplicateMatch[] {
  const entries = questions.map((q) => {
    const normContent = normalizeTextForDedup(q.content);
    const normFull = buildQuestionSignatureText(q);
    return {
      q,
      normContent,
      normFull,
      grams: buildTrigrams(normContent.length >= 6 ? normContent : normFull),
    };
  });

  const matches: DuplicateMatch[] = [];
  for (let i = 0; i < entries.length; i++) {
    const a = entries[i];
    if (!a.normFull) continue;
    for (let j = i + 1; j < entries.length; j++) {
      const b = entries[j];
      if (!b.normFull) continue;

      if (a.normContent && a.normContent === b.normContent) {
        // 纯题干相同（或完整内容相同）
        matches.push({
          sourceUid: a.q.uid,
          targetUid: b.q.uid,
          similarity: 1,
          reason: 'exact',
          sourcePreview: previewText(a.q),
          targetPreview: previewText(b.q),
        });
        continue;
      }

      if (a.normFull === b.normFull) {
        matches.push({
          sourceUid: a.q.uid,
          targetUid: b.q.uid,
          similarity: 1,
          reason: 'exact',
          sourcePreview: previewText(a.q),
          targetPreview: previewText(b.q),
        });
        continue;
      }

      const sim = jaccardSimilarity(a.grams, b.grams);
      if (sim >= threshold) {
        matches.push({
          sourceUid: a.q.uid,
          targetUid: b.q.uid,
          similarity: Math.round(sim * 1000) / 1000,
          reason: 'ngram',
          sourcePreview: previewText(a.q),
          targetPreview: previewText(b.q),
        });
      }
    }
  }

  return matches.sort((a, b) => b.similarity - a.similarity);
}

export function findDuplicatesForCandidate(
  candidate: DedupCandidate,
  existing: readonly DedupCandidate[],
  threshold = 0.5,
): DuplicateMatch[] {
  const normContent = normalizeTextForDedup(candidate.content);
  const normFull = buildQuestionSignatureText(candidate);
  if (!normFull) return [];
  const candGrams = buildTrigrams(normContent.length >= 6 ? normContent : normFull);

  const matches: DuplicateMatch[] = [];
  for (const item of existing) {
    if (item.uid === candidate.uid) continue;
    const itemContent = normalizeTextForDedup(item.content);
    const itemFull = buildQuestionSignatureText(item);
    if (!itemFull) continue;

    if ((normContent && normContent === itemContent) || normFull === itemFull) {
      matches.push({
        sourceUid: candidate.uid,
        targetUid: item.uid,
        similarity: 1,
        reason: 'exact',
        sourcePreview: previewText(candidate),
        targetPreview: previewText(item),
      });
      continue;
    }

    const itemGrams = buildTrigrams(itemContent.length >= 6 ? itemContent : itemFull);
    const sim = jaccardSimilarity(candGrams, itemGrams);
    if (sim >= threshold) {
      matches.push({
        sourceUid: candidate.uid,
        targetUid: item.uid,
        similarity: Math.round(sim * 1000) / 1000,
        reason: 'ngram',
        sourcePreview: previewText(candidate),
        targetPreview: previewText(item),
      });
    }
  }

  return matches.sort((a, b) => b.similarity - a.similarity);
}
