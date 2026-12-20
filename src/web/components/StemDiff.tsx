import { useMemo } from 'react';
import './stem-diff.css';

type Kind = 'same' | 'remove' | 'add';
type Part = { kind: Kind; text: string };

export function diffStem(before: string, after: string): Part[] {
  const a = Array.from(before), b = Array.from(after), parts: Part[] = [];
  function append(kind: Kind, text: string) {
    if (!text) return;
    const tail = parts.at(-1);
    if (tail?.kind === kind) tail.text += text;
    else parts.push({kind,text});
  }
  let start = 0, tail = 0;
  while (start < Math.min(a.length,b.length) && a[start] === b[start]) start++;
  while (tail < Math.min(a.length,b.length)-start && a[a.length-1-tail] === b[b.length-1-tail]) tail++;
  append('same', a.slice(0,start).join(''));
  const x=a.slice(start,a.length-tail), y=b.slice(start,b.length-tail);
  if (x.length*y.length>320_000) {
    append('remove',x.join('')); append('add',y.join(''));
  } else {
    const stride=y.length+1, dp=new Uint16Array((x.length+1)*stride);
    for(let i=x.length-1;i>=0;i--) for(let j=y.length-1;j>=0;j--)
      dp[i*stride+j] = x[i]===y[j] ? 1+dp[(i+1)*stride+j+1] : Math.max(dp[(i+1)*stride+j],dp[i*stride+j+1]);
    let i=0,j=0;
    while(i<x.length || j<y.length) {
      if(i<x.length&&j<y.length&&x[i]===y[j]) {append('same',x[i++]);j++;}
      else if(i<x.length&&(j===y.length||dp[(i+1)*stride+j]>=dp[i*stride+j+1])) append('remove',x[i++]);
      else append('add',y[j++]);
    }
  }
  if(tail) append('same',a.slice(a.length-tail).join(''));
  return parts;
}
export function StemDiff({original,suggested}:{original:string;suggested:string}) {
  const parts=useMemo(()=>diffStem(original,suggested),[original,suggested]);
  return <section className="stem-diff" aria-label="题干改动对照">
    <div className="studio-diff-head"><h3>措辞建议</h3><span><del>删去</del> <ins>新增</ins></span></div>
    <div className="stem-diff-text">{parts.map(({kind,text},i)=>kind==='remove' ?
      <del key={i} aria-label={'删除：'+text}>{text}</del> :
      kind==='add' ? <ins key={i} aria-label={'新增：'+text}>{text}</ins> : <span key={i}>{text}</span>)}</div>
  </section>;
}
