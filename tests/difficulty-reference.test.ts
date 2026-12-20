import { describe, expect, it } from 'vitest';
import { emptyDifficultyReference as blank, loadDifficultyReference as load, referenceIssue, saveDifficultyReference as save } from '../src/web/db/difficulty-reference.js';

function memory(value: string | null = null) {
  return { getItem: () => value, setItem: (_key: string, v: string) => { value = v; }, removeItem: () => { value = null; } };
}
describe('local difficulty defaults', () => {
  it('preserves the group and tier slots, and forgets them on clear', () => {
    const store = memory(), value = blank();
    value.audience = '高中组，限时 30 秒'; value.anchors[4] = '一道人定为中等的题';
    expect(save(value, store)).toBe(true); expect(load(store)).toEqual(value);
    expect(save(blank(), store)).toBe(true); expect(store.getItem()).toBe(null);
    expect(load(store)).toEqual(blank());
  });
  it('never serializes unrelated fields', () => {
    const store = memory(), value = { ...blank(), audience: '高中', apiKey: 'not-for-storage', items: ['待评新题'] };
    save(value, store); expect(Object.keys(JSON.parse(store.getItem()!))).toEqual(['audience', 'anchors']);
  });
  it('keeps the last valid defaults when a duplicate or oversized draft is being edited', () => {
    const store = memory(), ok = blank(); ok.audience = '高中'; ok.anchors[0] = 'ABC def';
    save(ok, store); const bad = { ...ok, anchors: [...ok.anchors] }; bad.anchors[3] = ' ABC   def ';
    expect(referenceIssue(bad)).toContain('重复'); expect(save(bad, store)).toBe(false);
    bad.anchors[3] = '题'.repeat(201); expect(referenceIssue(bad)).toContain('600'); expect(save(bad, store)).toBe(false);
    expect(load(store)).toEqual(ok);
  });
  it('persists an ASCII audience that fits the 500-byte limit', () => {
    const store = memory(), value = blank(); value.audience = 'a'.repeat(499);
    expect(save(value, store)).toBe(true);
    expect(load(store)).toEqual(value);
  });
  it('tolerates corrupt data and unavailable storage', () => {
    expect(load(memory('{'))).toEqual(blank()); expect(load(memory('{"audience":"x","anchors":{}}'))).toEqual(blank());
    const blocked = () => { throw new Error('denied'); };
    expect(load({getItem:blocked,setItem:blocked,removeItem:blocked})).toEqual(blank());
    expect(save(blank(), {getItem:blocked,setItem:blocked,removeItem:blocked})).toBe(false);
  });
});
