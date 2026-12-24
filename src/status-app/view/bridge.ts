import { App, applyHostFonts, applyHostStyleVariables, type McpUiHostContext } from '@modelcontextprotocol/ext-apps';
import type { PollResult } from '../store.js';

export type Theme = 'light' | 'dark';

/** The first answer the card was opened with: `screen` and the tool's structuredContent as `data`. */
export interface Initial {
  screen: string;
  data: unknown;
  /** Where polling continues from; null when the tool gave no cursor (the first poll then asks for everything). */
  cursor: number | null;
}

/** What a poll may ask for beyond the differences. */
export interface PollAsk {
  merged?: boolean;
  reviewText?: boolean;
}

/** Everything the view needs from its host; tests use a fake. */
export interface Bridge {
  initial(): Promise<Initial>;
  /** `merged`: send the merged changes even when they did not change. `reviewText`: the texts of every open change. */
  poll(cursor: number | null, o?: PollAsk): Promise<PollResult>;
  openLink(url: string): Promise<boolean>;
  theme(): Theme;
  onTheme(cb: (t: Theme) => void): void;
}

type ToolResult = { structuredContent?: Record<string, unknown>; content?: { type: string; text?: string }[]; isError?: boolean };

const textOf = (r: ToolResult): string =>
  (r.content ?? [])
    .map((c) => (c.type === 'text' ? (c.text ?? '') : ''))
    .join(' ')
    .trim();

/** A tool result as the first screen; a result without a screen (only text, e.g. an error) becomes `error`. */
export function initialFrom(r: ToolResult): Initial {
  const sc = r.structuredContent;
  if (sc !== undefined && typeof sc['screen'] === 'string') {
    const cursor = typeof sc['cursor'] === 'number' ? sc['cursor'] : null;
    return { screen: sc['screen'], data: sc, cursor };
  }
  return { screen: 'error', data: textOf(r) || 'The zforge server gave no answer.', cursor: null };
}

const preferred = (): Theme =>
  typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';

/** The real bridge: the ext-apps `App` over postMessage to the host. */
export function createAppBridge(): Bridge {
  const app = new App({ name: 'zforge-status', version: '1.0.0' }, {});
  const themeCbs: ((t: Theme) => void)[] = [];
  let theme: Theme = preferred();
  let resolveInitial: (i: Initial) => void = () => undefined;
  const initial = new Promise<Initial>((resolve) => (resolveInitial = resolve));

  const applyContext = (ctx: McpUiHostContext | undefined): void => {
    if (ctx === undefined) return;
    if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
    if (ctx.styles?.css?.fonts) applyHostFonts(ctx.styles.css.fonts);
    if (ctx.theme === 'light' || ctx.theme === 'dark') {
      if (ctx.theme !== theme) {
        theme = ctx.theme;
        for (const cb of themeCbs) cb(theme);
      }
    }
  };

  // Handlers before connect, so the first tool result is not missed.
  app.ontoolresult = (r) => resolveInitial(initialFrom(r as ToolResult));
  app.onhostcontextchanged = (ctx) => applyContext(ctx);
  const connected = app.connect().then(() => applyContext(app.getHostContext()));
  // A failed handshake leaves the card on its first screen; there is nothing to show without a host.
  connected.catch(() => resolveInitial({ screen: 'error', data: 'Could not connect to the chat app.', cursor: null }));

  return {
    initial: () => initial,
    async poll(cursor, o) {
      await connected;
      const r = (await app.callServerTool({ name: 'zforge_poll', arguments: { cursor, ...(o?.merged ? { merged: true } : {}), ...(o?.reviewText ? { reviewText: true } : {}) } })) as ToolResult;
      const sc = r.structuredContent;
      if (r.isError || sc === undefined || typeof sc['cursor'] !== 'number') throw new Error(textOf(r) || 'zforge_poll gave no result');
      return sc as unknown as PollResult;
    },
    async openLink(url) {
      try {
        await connected;
        const r = await app.openLink({ url });
        return r.isError !== true;
      } catch {
        return false;
      }
    },
    theme: () => theme,
    onTheme: (cb) => void themeCbs.push(cb),
  };
}
