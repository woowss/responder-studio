import { describe, it, expect } from 'vitest';
import { diffStem } from '../src/web/components/StemDiff.js';

describe('stem comparison', ()=>{
  it('reconstructs both sides exactly, including raw math and line breaks',()=>{
    const original='原式：$x^{2}$\n删去这句。';
    const proposal='原式：$x^{3}$\n说明一下。';
    const parts=diffStem(original,proposal);
    expect(parts.filter(p=>p.kind!=='add').map(p=>p.text).join('')).toBe(original);
    expect(parts.filter(p=>p.kind!=='remove').map(p=>p.text).join('')).toBe(proposal);
    expect(parts.some(p=>p.kind==='remove')).toBe(true);
    expect(parts.some(p=>p.kind==='add')).toBe(true);
  });
});
