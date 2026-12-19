import {
  MAX_ANSWER_BYTES,
  MAX_CONTENT_BYTES,
  MAX_INFO_BYTES,
  MAX_NOTES_BYTES,
  MAX_OPTION_BYTES,
  MAX_TAGS,
  MAX_TAG_BYTES,
  utf8ByteLength,
} from './constants.js';
import type {
  AiDraftQuestion,
  AiGenerateResult,
  AiTaskType,
  QuestionLevel,
  QuestionType,
} from './types.js';

function assertByteLimit(value: string, max: number, label: string): string {
  const trimmed = value.trim();
  if (utf8ByteLength(trimmed) > max) {
    throw new Error(`AI 返回的${label}超出长度限制（最大 ${max} 字节）。`);
  }
  return trimmed;
}

function asNonEmptyString(value: unknown, maxBytes: number, label: string): string {
  if (typeof value !== 'string') {
    throw new Error(`AI 返回的${label}不是字符串。`);
  }
  const s = assertByteLimit(value, maxBytes, label);
  if (!s) {
    throw new Error(`AI 返回的${label}为空。`);
  }
  return s;
}

function asOptionalString(value: unknown, maxBytes: number, label: string): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') {
    throw new Error(`AI 返回的${label}不是字符串。`);
  }
  return assertByteLimit(value, maxBytes, label);
}

function asTags(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    throw new Error('AI 返回的 tags 不是数组。');
  }
  const out: string[] = [];
  for (const item of value.slice(0, MAX_TAGS)) {
    if (typeof item !== 'string') continue;
    const t = item.trim();
    if (!t) continue;
    if (utf8ByteLength(t) <= MAX_TAG_BYTES) out.push(t);
  }
  return out;
}

function asType(value: unknown, fallback?: QuestionType): QuestionType {
  if (value === 0 || value === 1 || value === 2) return value;
  if (fallback !== undefined) return fallback;
  throw new Error('AI 返回的题型 type 非法（仅允许 0/1/2）。');
}

function asLevel(value: unknown, fallback: QuestionLevel = 2): QuestionLevel {
  if (value === 0 || value === 1 || value === 2 || value === 3) return value;
  return fallback;
}

function parseDraftQuestion(
  raw: unknown,
  fallbackType?: QuestionType,
  fallbackLevel: QuestionLevel = 2,
  pendingMediaKind?: 'image' | 'audio',
): AiDraftQuestion {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('AI 返回的题目条目不是 JSON 对象。');
  }
  const q = raw as Record<string, unknown>;
  const type = asType(q.type, fallbackType);
  const level = asLevel(q.level, fallbackLevel);
  const content = asNonEmptyString(q.content, MAX_CONTENT_BYTES, '题干 content');
  const answer = asNonEmptyString(q.answer, MAX_ANSWER_BYTES, '答案 answer');
  const tags = asTags(q.tags);
  const notes = asOptionalString(q.notes, MAX_NOTES_BYTES, '备注 notes');

  const draft: AiDraftQuestion = {
    type,
    level,
    // 强制默认 draft，杜绝未复核内容直接进入 ready
    status: 'draft',
    content,
    answer,
    tags,
    notes,
    ...(pendingMediaKind ? { pendingMediaKind } : {}),
  };

  if (type === 0) {
    if (!Array.isArray(q.options) || q.options.length !== 4) {
      throw new Error('AI 返回的选择题 options 必须是长度为 4 的数组。');
    }
    draft.options = [
      asNonEmptyString(q.options[0], MAX_OPTION_BYTES, '选项 A'),
      asNonEmptyString(q.options[1], MAX_OPTION_BYTES, '选项 B'),
      asNonEmptyString(q.options[2], MAX_OPTION_BYTES, '选项 C'),
      asNonEmptyString(q.options[3], MAX_OPTION_BYTES, '选项 D'),
    ];
    const normAns = answer.toUpperCase();
    if (!/^[ABCD]$/.test(normAns)) {
      throw new Error(`AI 返回的选择题答案必须为 A/B/C/D，实际为：${answer}`);
    }
    draft.answer = normAns;
  } else if (type === 2) {
    if (!Array.isArray(q.info) || q.info.length !== 4) {
      throw new Error('AI 返回的信息题 info 必须是长度为 4 的数组。');
    }
    draft.info = [
      asNonEmptyString(q.info[0], MAX_INFO_BYTES, '线索 1'),
      asNonEmptyString(q.info[1], MAX_INFO_BYTES, '线索 2'),
      asNonEmptyString(q.info[2], MAX_INFO_BYTES, '线索 3'),
      asNonEmptyString(q.info[3], MAX_INFO_BYTES, '线索 4'),
    ];
  }

  return draft;
}

/**
 * 从模型文本输出中安全提取并解析 JSON（兼容 markdown ```json 代码块，拒绝前后畸形垃圾）
 */
export function extractStrictJsonObject(rawText: string): Record<string, unknown> {
  const trimmed = rawText.trim();
  if (!trimmed) {
    throw new Error('AI 返回内容为空。');
  }

  let candidate = trimmed;
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  if (fenced) {
    candidate = fenced[1].trim();
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(candidate);
  } catch {
    throw new Error('AI 未返回合法的 JSON 结构，已拒绝写入题库。');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('AI 返回的 JSON 根节点必须为对象。');
  }
  return parsed as Record<string, unknown>;
}

export function validateAiTaskResponse(
  task: AiTaskType,
  rawModelContent: string,
  meta?: { type?: QuestionType; level?: QuestionLevel; mediaKind?: 'image' | 'audio' },
): AiGenerateResult {
  const obj = extractStrictJsonObject(rawModelContent);

  if (task === 'batch_generate') {
    const rawList = obj.questions;
    if (!Array.isArray(rawList) || rawList.length === 0) {
      throw new Error('AI 返回的 questions 列表为空或格式错误。');
    }
    if (rawList.length > 15) {
      throw new Error('AI 返回的题目数量异常超过上限（15 题）。');
    }
    const questions = rawList.map((item) =>
      parseDraftQuestion(item, meta?.type, meta?.level ?? 2),
    );
    return { task, questions };
  }

  if (task === 'distractors') {
    const rawDist = obj.distractors;
    if (!Array.isArray(rawDist) || rawDist.length !== 3) {
      throw new Error('AI 返回的 distractors 必须是长度为 3 的数组。');
    }
    const distractors: [string, string, string] = [
      asNonEmptyString(rawDist[0], MAX_OPTION_BYTES, '干扰项 1'),
      asNonEmptyString(rawDist[1], MAX_OPTION_BYTES, '干扰项 2'),
      asNonEmptyString(rawDist[2], MAX_OPTION_BYTES, '干扰项 3'),
    ];
    const explanation = asOptionalString(obj.explanation, MAX_NOTES_BYTES, '说明 explanation');
    return { task, distractors, explanation };
  }

  if (task === 'info_clues') {
    const rawClues = obj.clues;
    if (!Array.isArray(rawClues) || rawClues.length !== 4) {
      throw new Error('AI 返回的 clues 必须是长度为 4 的数组。');
    }
    const clues: [string, string, string, string] = [
      asNonEmptyString(rawClues[0], MAX_INFO_BYTES, '线索 1'),
      asNonEmptyString(rawClues[1], MAX_INFO_BYTES, '线索 2'),
      asNonEmptyString(rawClues[2], MAX_INFO_BYTES, '线索 3'),
      asNonEmptyString(rawClues[3], MAX_INFO_BYTES, '线索 4'),
    ];
    const explanation = asOptionalString(obj.explanation, MAX_NOTES_BYTES, '说明 explanation');
    return { task, clues, explanation };
  }

  if (task === 'polish') {
    const polishedContent = asNonEmptyString(
      obj.polished_content ?? obj.polishedContent,
      MAX_CONTENT_BYTES,
      '润色题干 polished_content',
    );
    const rawNotes = obj.ambiguity_notes ?? obj.ambiguityNotes ?? [];
    if (!Array.isArray(rawNotes)) {
      throw new Error('AI 返回的 ambiguity_notes 必须是数组。');
    }
    const ambiguityNotes = rawNotes
      .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
      .slice(0, 12)
      .map((x) => assertByteLimit(x, 1024, '歧义说明'));
    const uniquenessCheck = asOptionalString(
      obj.uniqueness_check ?? obj.uniquenessCheck,
      2048,
      '答案唯一性检查',
    );
    const suggestedNotes = asOptionalString(
      obj.suggested_notes ?? obj.suggestedNotes,
      MAX_NOTES_BYTES,
      '建议复核备注',
    );
    return {
      task,
      polishedContent,
      ambiguityNotes,
      uniquenessCheck,
      suggestedNotes,
    };
  }

  if (task === 'media_shell') {
    const rawQ = obj.question ?? obj;
    const question = parseDraftQuestion(
      rawQ,
      meta?.type ?? 0,
      meta?.level ?? 2,
      meta?.mediaKind ?? 'image',
    );
    return { task, question };
  }

  throw new Error(`不支持的 AI 任务类型：${String(task)}`);
}
