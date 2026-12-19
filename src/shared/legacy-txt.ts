import type { QuestionLevel, QuestionRecord, QuestionType } from './types.js';
import { generateUuidV4 } from './uuid.js';

export interface LegacyTxtError {
  blockIndex: number;
  startLine: number;
  message: string;
}

export interface LegacyTxtParseResult {
  questions: QuestionRecord[];
  errors: LegacyTxtError[];
}

/**
 * 解析 Responder 旧版纯文本题库（.txt）：
 * 按空行分隔题目块，首行 `<难度 1-3> <题型 0|1|2>`
 * - 0 选择题：题干、4 行选项、答案 (A-D)
 * - 1 填空题：题干、答案
 * - 2 信息题：题干、4 行线索、答案
 */
export function parseLegacyTxt(
  rawText: string,
  defaultAuthor = '',
): LegacyTxtParseResult {
  const cleaned = rawText.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = cleaned.split('\n');

  const blocks: Array<{ startLine: number; lines: string[] }> = [];
  let current: string[] = [];
  let currentStart = 1;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) {
      if (current.length > 0) {
        blocks.push({ startLine: currentStart, lines: current });
        current = [];
      }
    } else {
      if (current.length === 0) currentStart = i + 1;
      current.push(trimmed);
    }
  }
  if (current.length > 0) {
    blocks.push({ startLine: currentStart, lines: current });
  }

  const questions: QuestionRecord[] = [];
  const errors: LegacyTxtError[] = [];
  const now = new Date().toISOString();
  const author = defaultAuthor.trim();

  blocks.forEach((block, blockIndex) => {
    const header = block.lines[0];
    const match = /^([123])\s+([012])$/.exec(header);
    if (!match) {
      errors.push({
        blockIndex,
        startLine: block.startLine,
        message: `首行格式应为 "<难度 1-3> <题型 0|1|2>"，实际为：「${header}」`,
      });
      return;
    }

    const level = Number(match[1]) as QuestionLevel;
    const type = Number(match[2]) as QuestionType;
    const body = block.lines.slice(1);

    if (type === 0) {
      if (body.length !== 6) {
        errors.push({
          blockIndex,
          startLine: block.startLine,
          message: `选择题应包含 题干(1行) + 选项(4行) + 答案(1行) 共 6 行，实际 ${body.length} 行。`,
        });
        return;
      }
      const [content, o0, o1, o2, o3, rawAnswer] = body;
      const answer = rawAnswer.trim().toUpperCase();
      if (!/^[ABCD]$/.test(answer)) {
        errors.push({
          blockIndex,
          startLine: block.startLine,
          message: `选择题答案必须为 A-D，实际为：「${rawAnswer}」`,
        });
        return;
      }
      questions.push({
        uid: generateUuidV4(),
        type: 0,
        level,
        status: 'ready',
        content,
        options: [o0, o1, o2, o3],
        answer,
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
      });
    } else if (type === 1) {
      if (body.length !== 2) {
        errors.push({
          blockIndex,
          startLine: block.startLine,
          message: `填空题应包含 题干(1行) + 答案(1行) 共 2 行，实际 ${body.length} 行。`,
        });
        return;
      }
      const [content, answer] = body;
      if (!content || !answer) {
        errors.push({
          blockIndex,
          startLine: block.startLine,
          message: '填空题题干与答案均不能为空。',
        });
        return;
      }
      questions.push({
        uid: generateUuidV4(),
        type: 1,
        level,
        status: 'ready',
        content,
        answer,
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
      });
    } else if (type === 2) {
      if (body.length !== 6) {
        errors.push({
          blockIndex,
          startLine: block.startLine,
          message: `信息题应包含 题干(1行) + 线索(4行) + 答案(1行) 共 6 行，实际 ${body.length} 行。`,
        });
        return;
      }
      const [content, i0, i1, i2, i3, answer] = body;
      if (!content || !answer || !i0 || !i1 || !i2 || !i3) {
        errors.push({
          blockIndex,
          startLine: block.startLine,
          message: '信息题题干、4 条线索及答案均不能为空。',
        });
        return;
      }
      questions.push({
        uid: generateUuidV4(),
        type: 2,
        level,
        status: 'ready',
        content,
        info: [i0, i1, i2, i3],
        answer,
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
      });
    }
  });

  return { questions, errors };
}
