import { type ReactNode } from 'react';

/** Safe, declarative Markdown renderer tailored for AI revision notes (no innerHTML). */
function renderInline(text: string): ReactNode[] {
  const parts: ReactNode[] = [];
  const regex = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let idx = 0;
  while ((m = regex.exec(text)) !== null) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    const token = m[0];
    if (token.startsWith('**')) {
      parts.push(
        <strong key={idx++} className="font-semibold text-zinc-100">
          {token.slice(2, -2)}
        </strong>
      );
    } else if (token.startsWith('`')) {
      parts.push(
        <code
          key={idx++}
          className="rounded bg-white/[0.08] px-1.5 py-0.5 font-mono text-[12px] text-emerald-300"
        >
          {token.slice(1, -1)}
        </code>
      );
    } else {
      parts.push(
        <em key={idx++} className="italic text-zinc-200">
          {token.slice(1, -1)}
        </em>
      );
    }
    last = m.index + token.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

export function MarkdownView({ content }: { content: string }) {
  const lines = content.split(/\r?\n/);
  const blocks: ReactNode[] = [];
  let listItems: string[] = [];
  let orderedItems: string[] = [];
  let key = 0;

  const flushLists = () => {
    if (listItems.length > 0) {
      blocks.push(
        <ul key={key++} className="my-2.5 space-y-1.5 pl-5 list-disc marker:text-emerald-400/70">
          {listItems.map((item, i) => (
            <li key={i} className="text-sm leading-relaxed text-zinc-300">
              {renderInline(item)}
            </li>
          ))}
        </ul>
      );
      listItems = [];
    }
    if (orderedItems.length > 0) {
      blocks.push(
        <ol key={key++} className="my-2.5 space-y-1.5 pl-5 list-decimal marker:text-emerald-400/80 marker:font-medium">
          {orderedItems.map((item, i) => (
            <li key={i} className="text-sm leading-relaxed text-zinc-300">
              {renderInline(item)}
            </li>
          ))}
        </ol>
      );
      orderedItems = [];
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      flushLists();
      continue;
    }
    if (line.startsWith('### ')) {
      flushLists();
      blocks.push(
        <h4 key={key++} className="mt-5 mb-1.5 text-sm font-semibold text-zinc-100">
          {renderInline(line.slice(4))}
        </h4>
      );
    } else if (line.startsWith('## ')) {
      flushLists();
      blocks.push(
        <h3
          key={key++}
          className="mt-6 mb-2 flex items-center gap-2 text-base font-semibold tracking-tight text-zinc-50 border-b border-white/[0.06] pb-1.5"
        >
          <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
          {renderInline(line.slice(3))}
        </h3>
      );
    } else if (line.startsWith('# ')) {
      flushLists();
      blocks.push(
        <h2 key={key++} className="mt-4 mb-2 text-lg font-semibold text-zinc-50">
          {renderInline(line.slice(2))}
        </h2>
      );
    } else if (line.startsWith('> ')) {
      flushLists();
      blocks.push(
        <blockquote
          key={key++}
          className="my-3 border-l-2 border-emerald-500/50 bg-emerald-500/[0.05] px-4 py-2 text-sm italic text-zinc-300 rounded-r-lg"
        >
          {renderInline(line.slice(2))}
        </blockquote>
      );
    } else if (/^[-*]\s+/.test(line)) {
      if (orderedItems.length > 0) flushLists();
      listItems.push(line.replace(/^[-*]\s+/, ''));
    } else if (/^\d+\.\s+/.test(line)) {
      if (listItems.length > 0) flushLists();
      orderedItems.push(line.replace(/^\d+\.\s+/, ''));
    } else {
      flushLists();
      blocks.push(
        <p key={key++} className="my-2 text-sm leading-relaxed text-zinc-300">
          {renderInline(line)}
        </p>
      );
    }
  }
  flushLists();

  return <div className="space-y-0.5">{blocks}</div>;
}
