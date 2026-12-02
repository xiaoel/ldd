import { Fragment, type ReactNode } from 'react';
import { Check } from 'lucide-react';

interface MarkdownContentProps {
  content: string;
  streaming?: boolean;
  compact?: boolean;
  className?: string;
}

type Block =
  | { type: 'heading'; level: 1 | 2 | 3; text: string }
  | { type: 'code'; lang: string; code: string }
  | { type: 'blockquote'; lines: string[] }
  | { type: 'ul'; items: string[] }
  | { type: 'ol'; items: Array<{ num: string; text: string }> }
  | { type: 'task'; items: Array<{ checked: boolean; text: string }> }
  | { type: 'hr' }
  | { type: 'paragraph'; lines: string[] };

/**
 * Pure TypeScript + React inline Markdown renderer.
 * Supports: `inline code`, ***bold italic***, **bold**, *italic*, ~~strike~~.
 * Never uses dangerouslySetInnerHTML.
 */
function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let remaining = text;
  let idx = 0;

  // Matches inline code, bold-italic, bold (** or __), strikethrough, or italic (*...*)
  const tokenRegex =
    /(`[^`\n]+`|\*\*\*[^*\n]+?\*\*\*|\*\*[^*\n]+?\*\*|__[^_\n]+?__|~~[^~\n]+?~~|\*(?!\s)[^*\n]+?(?<!\s)\*)/;

  while (remaining.length > 0) {
    const match = tokenRegex.exec(remaining);
    if (!match || match.index === undefined) {
      nodes.push(<Fragment key={`${keyPrefix}-t-${idx++}`}>{remaining}</Fragment>);
      break;
    }

    if (match.index > 0) {
      nodes.push(
        <Fragment key={`${keyPrefix}-t-${idx++}`}>
          {remaining.slice(0, match.index)}
        </Fragment>,
      );
    }

    const token = match[0];
    const tokenKey = `${keyPrefix}-m-${idx++}`;

    if (token.startsWith('`') && token.endsWith('`') && token.length >= 2) {
      nodes.push(
        <code
          key={tokenKey}
          className="rounded-[5px] bg-white/[0.09] px-1.5 py-[1px] font-mono-num text-[0.92em] text-sky-200 ring-1 ring-white/[0.08]"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('***') && token.endsWith('***') && token.length >= 6) {
      nodes.push(
        <strong key={tokenKey} className="font-semibold italic text-zinc-50">
          {renderInline(token.slice(3, -3), tokenKey)}
        </strong>,
      );
    } else if (
      ((token.startsWith('**') && token.endsWith('**')) ||
        (token.startsWith('__') && token.endsWith('__'))) &&
      token.length >= 4
    ) {
      nodes.push(
        <strong key={tokenKey} className="font-semibold text-zinc-50">
          {renderInline(token.slice(2, -2), tokenKey)}
        </strong>,
      );
    } else if (token.startsWith('~~') && token.endsWith('~~') && token.length >= 4) {
      nodes.push(
        <del key={tokenKey} className="text-zinc-400 line-through">
          {renderInline(token.slice(2, -2), tokenKey)}
        </del>,
      );
    } else if (token.startsWith('*') && token.endsWith('*') && token.length >= 2) {
      nodes.push(
        <em key={tokenKey} className="italic text-zinc-100/95">
          {renderInline(token.slice(1, -1), tokenKey)}
        </em>,
      );
    } else {
      nodes.push(<Fragment key={tokenKey}>{token}</Fragment>);
    }

    remaining = remaining.slice(match.index + token.length);
  }

  return nodes;
}

const HEADING_RE = /^(#{1,3})\s+(.*)$/;
const FENCE_RE = /^```([\w.+-]*)\s*$/;
const HR_RE = /^(-{3,}|\*{3,}|_{3,})\s*$/;
const QUOTE_RE = /^>\s?(.*)$/;
const TASK_RE = /^[-*+]\s+\[([ xX])\]\s+(.*)$/;
const UL_RE = /^[-*+•]\s+(.*)$/;
const OL_RE = /^(\d+)[.)]\s+(.*)$/;

function isBlockStarter(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return true;
  return (
    HEADING_RE.test(trimmed) ||
    FENCE_RE.test(trimmed) ||
    HR_RE.test(trimmed) ||
    QUOTE_RE.test(trimmed) ||
    TASK_RE.test(trimmed) ||
    UL_RE.test(trimmed) ||
    OL_RE.test(trimmed)
  );
}

function parseBlocks(markdown: string): Block[] {
  const normalized = markdown.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const blocks: Block[] = [];

  let i = 0;
  while (i < lines.length) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code block (gracefully tolerates unclosed fence during streaming)
    const fenceMatch = FENCE_RE.exec(trimmed);
    if (fenceMatch) {
      const lang = fenceMatch[1] ?? '';
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length && lines[i].trim().startsWith('```')) {
        i += 1;
      }
      blocks.push({ type: 'code', lang, code: codeLines.join('\n') });
      continue;
    }

    // Heading (#, ##, ###)
    const headingMatch = HEADING_RE.exec(trimmed);
    if (headingMatch) {
      const level = Math.min(3, headingMatch[1].length) as 1 | 2 | 3;
      blocks.push({ type: 'heading', level, text: headingMatch[2].trim() });
      i += 1;
      continue;
    }

    // Horizontal rule
    if (HR_RE.test(trimmed)) {
      blocks.push({ type: 'hr' });
      i += 1;
      continue;
    }

    // Blockquote
    if (QUOTE_RE.test(trimmed)) {
      const quoteLines: string[] = [];
      while (i < lines.length) {
        const qm = QUOTE_RE.exec(lines[i].trim());
        if (!qm) break;
        quoteLines.push(qm[1]);
        i += 1;
      }
      blocks.push({ type: 'blockquote', lines: quoteLines });
      continue;
    }

    // Task checklist (- [ ] / - [x])
    if (TASK_RE.test(trimmed)) {
      const items: Array<{ checked: boolean; text: string }> = [];
      while (i < lines.length) {
        const tm = TASK_RE.exec(lines[i].trim());
        if (!tm) break;
        items.push({ checked: tm[1].toLowerCase() === 'x', text: tm[2] });
        i += 1;
      }
      blocks.push({ type: 'task', items });
      continue;
    }

    // Unordered list
    if (UL_RE.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length) {
        const lineTrim = lines[i].trim();
        if (TASK_RE.test(lineTrim)) break;
        const um = UL_RE.exec(lineTrim);
        if (!um) break;
        items.push(um[1]);
        i += 1;
      }
      blocks.push({ type: 'ul', items });
      continue;
    }

    // Ordered list
    if (OL_RE.test(trimmed)) {
      const items: Array<{ num: string; text: string }> = [];
      while (i < lines.length) {
        const om = OL_RE.exec(lines[i].trim());
        if (!om) break;
        items.push({ num: om[1], text: om[2] });
        i += 1;
      }
      blocks.push({ type: 'ol', items });
      continue;
    }

    // Paragraph (group consecutive plain lines)
    const paraLines: string[] = [rawLine];
    i += 1;
    while (i < lines.length && !isBlockStarter(lines[i])) {
      paraLines.push(lines[i]);
      i += 1;
    }
    blocks.push({ type: 'paragraph', lines: paraLines });
  }

  return blocks;
}

function StreamingCursor() {
  return (
    <span
      aria-hidden
      className="ml-1 inline-block h-[13px] w-[5px] animate-pulse rounded-[1.5px] bg-sky-300 align-middle"
    />
  );
}

export function MarkdownContent({
  content,
  streaming = false,
  compact = false,
  className = '',
}: MarkdownContentProps) {
  const blocks = parseBlocks(content);
  const gapCls = compact ? 'space-y-1.5' : 'space-y-2';
  const baseTextCls = compact
    ? 'text-[11.5px] leading-[1.6] text-zinc-200'
    : 'text-[12px] leading-[1.68] text-zinc-200';

  if (blocks.length === 0) {
    return (
      <div className={`select-text ${baseTextCls} ${className}`}>
        {streaming ? <StreamingCursor /> : null}
      </div>
    );
  }

  return (
    <div className={`select-text break-words ${gapCls} ${baseTextCls} ${className}`}>
      {blocks.map((block, index) => {
        const isLast = index === blocks.length - 1;
        const cursor = streaming && isLast ? <StreamingCursor /> : null;
        const key = `md-b-${index}`;

        switch (block.type) {
          case 'heading': {
            const cls =
              block.level === 1
                ? 'border-b border-white/[0.08] pb-1 text-[13.5px] font-semibold tracking-[-0.01em] text-zinc-50'
                : block.level === 2
                  ? 'pt-0.5 text-[12.5px] font-semibold text-zinc-50'
                  : 'text-[12px] font-semibold text-zinc-100';
            return (
              <div key={key} className={cls}>
                {renderInline(block.text, key)}
                {cursor}
              </div>
            );
          }

          case 'code':
            return (
              <div
                key={key}
                className="overflow-hidden rounded-xl bg-black/55 ring-1 ring-white/[0.08]"
              >
                {block.lang && (
                  <div className="border-b border-white/[0.06] bg-white/[0.03] px-2.5 py-1 font-mono-num text-[9.5px] uppercase tracking-wider text-zinc-400">
                    {block.lang}
                  </div>
                )}
                <pre className="island-scroll overflow-x-auto px-3 py-2 font-mono-num text-[11px] leading-[1.55] text-zinc-200">
                  <code>
                    {block.code}
                    {cursor}
                  </code>
                </pre>
              </div>
            );

          case 'blockquote':
            return (
              <blockquote
                key={key}
                className="rounded-r-lg border-l-2 border-sky-400/50 bg-white/[0.03] py-1 pl-2.5 pr-2 text-zinc-300"
              >
                {block.lines.map((line, li) => (
                  <Fragment key={`${key}-q-${li}`}>
                    {li > 0 && <br />}
                    {renderInline(line, `${key}-q-${li}`)}
                    {li === block.lines.length - 1 ? cursor : null}
                  </Fragment>
                ))}
              </blockquote>
            );

          case 'task':
            return (
              <ul key={key} className="space-y-1">
                {block.items.map((item, ti) => (
                  <li key={`${key}-tk-${ti}`} className="flex items-start gap-2">
                    <span
                      className={`mt-[3px] flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[4px] ring-1 ${
                        item.checked
                          ? 'bg-emerald-500/25 text-emerald-300 ring-emerald-400/40'
                          : 'bg-white/[0.04] ring-white/20'
                      }`}
                    >
                      {item.checked && <Check className="h-2.5 w-2.5 stroke-[2.6]" />}
                    </span>
                    <span
                      className={
                        item.checked ? 'text-zinc-400 line-through' : 'text-zinc-200'
                      }
                    >
                      {renderInline(item.text, `${key}-tk-${ti}`)}
                      {ti === block.items.length - 1 ? cursor : null}
                    </span>
                  </li>
                ))}
              </ul>
            );

          case 'ul':
            return (
              <ul key={key} className="space-y-1 pl-1">
                {block.items.map((item, li) => (
                  <li key={`${key}-ul-${li}`} className="flex items-start gap-2">
                    <span className="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-zinc-400" />
                    <span className="min-w-0 flex-1">
                      {renderInline(item, `${key}-ul-${li}`)}
                      {li === block.items.length - 1 ? cursor : null}
                    </span>
                  </li>
                ))}
              </ul>
            );

          case 'ol':
            return (
              <ol key={key} className="space-y-1 pl-0.5">
                {block.items.map((item, li) => (
                  <li key={`${key}-ol-${li}`} className="flex items-start gap-2">
                    <span className="font-mono-num mt-[1px] min-w-[16px] shrink-0 text-[11px] font-medium text-zinc-400">
                      {item.num}.
                    </span>
                    <span className="min-w-0 flex-1">
                      {renderInline(item.text, `${key}-ol-${li}`)}
                      {li === block.items.length - 1 ? cursor : null}
                    </span>
                  </li>
                ))}
              </ol>
            );

          case 'hr':
            return <hr key={key} className="border-t border-white/[0.08]" />;

          case 'paragraph':
            return (
              <p key={key} className="whitespace-pre-wrap">
                {block.lines.map((line, li) => (
                  <Fragment key={`${key}-p-${li}`}>
                    {li > 0 && <br />}
                    {renderInline(line, `${key}-p-${li}`)}
                    {li === block.lines.length - 1 ? cursor : null}
                  </Fragment>
                ))}
              </p>
            );
        }
      })}
    </div>
  );
}
