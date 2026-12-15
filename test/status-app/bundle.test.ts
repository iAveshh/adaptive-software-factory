import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
// @ts-expect-error plain .mjs build script
import { buildStatusApp } from '../../scripts/bundle.mjs';
import { VIEW_URI } from '../../src/status-app/server.js';

let dir = '';
let outfile = '';

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'factory-status-'));
  outfile = join(dir, 'factory-status.mjs');
  await buildStatusApp(outfile);
}, 60_000);

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('bundled status app', () => {
  it('serves five tools and one self-contained HTML view over stdio', async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [outfile, '--repo', 'o/r'],
      env: { PATH: process.env.PATH ?? '', GH_TOKEN: 'x' },
    });
    const client = new Client({ name: 'bundle-test', version: '0.0.0' });
    try {
      await client.connect(transport);
      const tools = await client.listTools();
      expect(tools.tools).toHaveLength(5);
      expect(tools.tools.map((t) => t.name)).toContain('factory_in_flight');
      const res = await client.readResource({ uri: VIEW_URI });
      expect(res.contents).toHaveLength(1);
      const html = (res.contents[0] as { text: string }).text;
      expect(html.startsWith('<!doctype html>')).toBe(true);
      expect(html).toContain('id="factory-status"');
      expect(html).toMatch(/class="[^"]*\bboard\b|\.board\b|'board'/);
      expect(html).toMatch(/class="[^"]*\bchip\b|\.chip\b|'chip'/);
      expect(html).not.toMatch(/<script[^>]*\ssrc=/i);
      expect(html).not.toMatch(/<link[^>]*href="http/i);
      expect(html).not.toContain('View not bundled');
    } finally {
      await client.close();
    }
  }, 30_000);
});
