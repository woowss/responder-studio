import type { QuestionRecord } from '../../shared/types.js';

export function inspectQuestion(q: QuestionRecord): Array<{ field: string; message: string }> {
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
