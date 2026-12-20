import { useEffect, useMemo, useRef } from 'react';
import type KaTeX from 'katex';
import './rich-math.css';

let engine: Promise<typeof KaTeX> | null = null;
function loadEngine() {
  return engine ??= Promise.all([import('katex'), import('katex/dist/katex.min.css')])
    .then(([katex]) => katex.default)
    .catch((error: unknown) => { engine = null; throw error; });
}

type MathPart = { raw: string; tex?: string; display?: boolean };

function splitMath(text: string): MathPart[] {
  if (text.length > 20000) return [{ raw: text }];
  const parts: MathPart[] = [];
  // Consume escaped characters atomically. Single-dollar math cannot span lines.
  const pattern = /\\\[([\s\S]*?)\\\]|\\\(([^\n]*?)\\\)|\$\$((?:\\.|[^$]|\$(?!\$))*?)\$\$|(?<!\$)\$(?![\s$])((?:\\[^\n]|[^\\$\n]){1,1500}?)\$(?![$\d])|\\[\s\S]/g;
  let end = 0, matches = 0;
  for (const match of text.matchAll(pattern)) {
    const tex = match[1] ?? match[2] ?? match[3] ?? match[4];
    if (!tex?.trim() || tex.length > 1500 || ++matches > 40) continue;
    const index = match.index;
    if (index > end) parts.push({ raw: text.slice(end, index) });
    parts.push({ raw: match[0], tex, display: match[1] !== undefined || match[3] !== undefined });
    end = index + match[0].length;
  }
  if (end < text.length) parts.push({ raw: text.slice(end) });
  return parts;
}

function Formula({ part, compact }: { part: MathPart; compact: boolean }) {
  const node = useRef<HTMLSpanElement>(null);
  const block = Boolean(part.display && !compact);
  useEffect(() => {
    const target = node.current;
    if (!target) return;
    target.textContent = part.raw;
    let active = true;
    void loadEngine().then((katex) => {
      if (!active) return;
      katex.render(part.tex ?? '', target, {
        displayMode: block,
        trust: false,
        strict: 'error',
        throwOnError: true,
        maxSize: 10,
        maxExpand: 100,
      });
    }).catch(() => {
      if (active) target.textContent = part.raw;
    });
    return () => { active = false; };
  }, [part, block]);
  return <span ref={node} className={block ? 'rich-math-block' : 'rich-math-inline'} />;
}

export function RichMath({text, compact = false}: {text:string; compact?:boolean}) {
  const parts = useMemo(() => splitMath(text), [text]);
  return <span className="rich-math">{parts.map((part, i) =>
    part.tex === undefined ? part.raw : <Formula key={i} part={part} compact={compact} />)}</span>;
}
