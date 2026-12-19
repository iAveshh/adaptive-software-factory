/**
 * Atlassian Document Format (the JSON a Jira Cloud description arrives in) to plain text for the agent's ticket file.
 * Pure and total: it never throws, and whatever it does not know becomes `[unsupported: <type>]`. Headings become `##`
 * lines so the ticket's sections (Problem, Desired outcome, ...) read as in the GitHub form. Mentions and links become
 * inert text: a mention is `@` and a zero-width space before the name, a link is `text (url)` with nothing clickable.
 */

type Node = { type?: unknown; text?: unknown; attrs?: Record<string, unknown>; content?: unknown; marks?: unknown };

/** Nesting deeper than this is not rendered (a hostile description cannot exhaust the stack). */
export const ADF_MAX_DEPTH = 40;

const ZWSP = '\u200b';
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const kids = (n: Node): Node[] => (Array.isArray(n.content) ? (n.content.filter((c) => c !== null && typeof c === 'object') as Node[]) : []);
const unsupported = (n: Node): string => `[unsupported: ${typeof n.type === 'string' ? n.type.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) || 'node' : 'node'}]`;

function linkOf(n: Node): string | null {
  if (!Array.isArray(n.marks)) return null;
  for (const m of n.marks as Node[]) {
    if (m !== null && typeof m === 'object' && m.type === 'link') return str(m.attrs?.['href']) || null;
  }
  return null;
}

function inline(nodes: Node[], depth: number): string {
  let out = '';
  for (const n of nodes) {
    if (depth > ADF_MAX_DEPTH) return `${out}[unsupported: too deep]`;
    switch (n.type) {
      case 'text': {
        const t = str(n.text);
        const href = linkOf(n);
        out += href !== null && href !== t ? `${t} (${href})` : t;
        break;
      }
      case 'hardBreak': out += '\n'; break;
      case 'mention': out += `@${ZWSP}${str(n.attrs?.['text']).replace(/^@/, '') || 'someone'}`; break;
      case 'emoji': out += str(n.attrs?.['text']) || str(n.attrs?.['shortName']); break;
      case 'inlineCard': out += str(n.attrs?.['url']) || unsupported(n); break;
      case 'status': out += `[${str(n.attrs?.['text'])}]`; break;
      case 'date': {
        const ms = Number(str(n.attrs?.['timestamp']));
        out += Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString().slice(0, 10) : unsupported(n);
        break;
      }
      default: out += kids(n).length > 0 ? inline(kids(n), depth + 1) : unsupported(n);
    }
  }
  return out;
}

const indent = (s: string, pre: string): string => s.split('\n').map((l) => (l === '' ? l : pre + l)).join('\n');

function block(n: Node, depth: number): string {
  if (depth > ADF_MAX_DEPTH) return '[unsupported: too deep]';
  const c = kids(n);
  switch (n.type) {
    case 'doc': return blocks(c, depth + 1);
    case 'paragraph': return inline(c, depth + 1);
    case 'heading': {
      const level = Number(n.attrs?.['level']);
      return `${level >= 3 ? '###' : '##'} ${inline(c, depth + 1).replace(/\n/g, ' ')}`;
    }
    case 'bulletList':
    case 'orderedList': {
      const start = Number(n.attrs?.['order']);
      let i = Number.isInteger(start) && start > 0 ? start : 1;
      return c.map((item) => {
        const mark = n.type === 'orderedList' ? `${i++}. ` : '- ';
        const body = blocks(kids(item), depth + 2).replace(/\n\n+/g, '\n');
        return mark + indent(body, ' '.repeat(mark.length)).slice(mark.length);
      }).join('\n');
    }
    case 'taskList': return c.map((t) => `- [${t.attrs?.['state'] === 'DONE' ? 'x' : ' '}] ${inline(kids(t), depth + 2)}`).join('\n');
    case 'codeBlock': return `\`\`\`${str(n.attrs?.['language']).replace(/[^A-Za-z0-9+#-]/g, '')}\n${c.map((t) => str(t.text)).join('')}\n\`\`\``;
    case 'blockquote':
    case 'panel': return indent(blocks(c, depth + 1), '> ');
    case 'expand':
    case 'nestedExpand': return `${str(n.attrs?.['title'])}\n${blocks(c, depth + 1)}`.trim();
    case 'rule': return '---';
    case 'table': return c.map((row) => `| ${kids(row).map((cell) => blocks(kids(cell), depth + 3).replace(/\s*\n+\s*/g, ' ').replace(/\|/g, '\\|')).join(' | ')} |`).join('\n');
    case 'blockCard':
    case 'embedCard': return str(n.attrs?.['url']) || unsupported(n);
    case 'text':
    case 'mention':
    case 'emoji':
    case 'inlineCard':
    case 'hardBreak':
    case 'status':
    case 'date': return inline([n], depth);
    default: return unsupported(n);
  }
}

function blocks(nodes: Node[], depth: number): string {
  return nodes.map((n) => block(n, depth)).filter((s) => s !== '').join('\n\n');
}

export function adfToText(doc: unknown): string {
  if (doc === null || doc === undefined) return '';
  if (typeof doc === 'string') return doc;
  if (typeof doc !== 'object' || (doc as Node).type !== 'doc') return '[unsupported: document]';
  try {
    return block(doc as Node, 0).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim();
  } catch {
    return '[unsupported: document]';
  }
}
