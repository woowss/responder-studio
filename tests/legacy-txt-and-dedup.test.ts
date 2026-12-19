import { describe, expect, it } from 'vitest';
import { findDuplicatesForCandidate, findDuplicatesInBank } from '../src/shared/dedup.js';
import { parseLegacyTxt } from '../src/shared/legacy-txt.js';

describe('Legacy .txt bank parser', () => {
  it('parses choice (0), fill-in (1), and info (2) blocks with CRLF and BOM', () => {
    const raw = [
      '\uFEFF2 0',
      '下列哪个仪器用于观察电压波形？',
      '示波器',
      '游标卡尺',
      '天平',
      '秒表',
      'a',
      '',
      '1 1',
      '水的化学式是？',
      'H2O',
      '',
      '3 2',
      '请猜一位物理学家',
      '提出万有引力定律',
      '著有自然哲学的数学原理',
      '创立微积分',
      '被苹果砸到头',
      '牛顿',
      '',
      '4 0',
      '非法难度块',
    ].join('\r\n');

    const res = parseLegacyTxt(raw, 'Alice');
    expect(res.questions).toHaveLength(3);
    expect(res.errors).toHaveLength(1);
    expect(res.questions[0].type).toBe(0);
    expect(res.questions[0].answer).toBe('A');
    expect(res.questions[0].author).toBe('Alice');
    expect(res.questions[1].type).toBe(1);
    expect(res.questions[2].type).toBe(2);
    expect(res.questions[2].info).toHaveLength(4);
  });

  it('reports line-numbered errors for malformed blocks', () => {
    const raw = '2 0\n只有两行\n答案\n\n2 1\n缺答案\n\n1 0\n题干\nA\nB\nC\nD\nZ';
    const res = parseLegacyTxt(raw);
    expect(res.questions).toHaveLength(0);
    expect(res.errors).toHaveLength(3);
    expect(res.errors[0].startLine).toBe(1);
    expect(res.errors[1].startLine).toBe(5);
    expect(res.errors[2].startLine).toBe(8);
  });
});

describe('Local 3-gram Jaccard dedup pre-screen', () => {
  it('flags exact and near-duplicate Chinese/English questions', () => {
    const bank = [
      { uid: '1', content: '以下哪项设备用于测量交流电路的电压波形？' },
      { uid: '2', content: '以下哪项设备用于测量交流电路的电压波形!' },
      { uid: '3', content: '以下哪款设备常用于测量交流电路的电压波形？' },
      { uid: '4', content: '中国第一颗人造地球卫星东方红一号哪年发射？' },
    ];

    const hits = findDuplicatesInBank(bank, 0.5);
    expect(hits.some((m) => m.sourceUid === '1' && m.targetUid === '2' && m.reason === 'exact')).toBe(true);
    expect(hits.some((m) => m.sourceUid === '1' && m.targetUid === '3' && m.similarity >= 0.5)).toBe(true);
    expect(hits.some((m) => m.targetUid === '4')).toBe(false);

    const candHits = findDuplicatesForCandidate(
      { uid: 'new', content: '请问以下哪项设备用于测量交流电路中的电压波形' },
      bank,
      0.5,
    );
    expect(candHits.length).toBeGreaterThan(0);
  });
});
