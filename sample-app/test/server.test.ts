import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createServer } from '../src/server.js';
import { TodoStore } from '../src/todos.js';

let server: Server;
let base: string;

beforeEach(async () => {
  server = createServer(new TodoStore());
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  await new Promise<void>((r) => server.close(() => r()));
});

const post = (body: string, type = 'application/json') =>
  fetch(`${base}/todos`, { method: 'POST', headers: { 'content-type': type }, body });

describe('server', () => {
  it('GET /health', async () => {
    const r = await fetch(`${base}/health`);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ status: 'ok' });
  });

  it('GET /todos starts empty', async () => {
    const r = await fetch(`${base}/todos`);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual([]);
  });

  it('POST /todos creates (201) and the todo is listed', async () => {
    const r = await post(JSON.stringify({ title: ' write tests ' }));
    expect(r.status).toBe(201);
    expect(await r.json()).toEqual({ id: 1, title: 'write tests', done: false });
    expect(await (await fetch(`${base}/todos`)).json()).toEqual([{ id: 1, title: 'write tests', done: false }]);
  });

  it('POST /todos with an empty title is 400 with an error', async () => {
    const r = await post(JSON.stringify({ title: '  ' }));
    expect(r.status).toBe(400);
    expect(typeof ((await r.json()) as { error: string }).error).toBe('string');
  });

  it('POST /todos with a non-string title is 400', async () => {
    expect((await post(JSON.stringify({ title: 5 }))).status).toBe(400);
  });

  it('POST /todos with invalid JSON is 400', async () => {
    const r = await post('{not json');
    expect(r.status).toBe(400);
    expect(((await r.json()) as { error: string }).error).toBeTruthy();
  });

  it('POST /todos with a non-JSON content type is 415', async () => {
    expect((await post('title=x', 'text/plain')).status).toBe(415);
  });

  it('POST /todos accepts application/json with a charset', async () => {
    expect((await post(JSON.stringify({ title: 'x' }), 'application/json; charset=utf-8')).status).toBe(201);
  });

  it('POST /todos over 16 KiB is 413', async () => {
    const r = await post(JSON.stringify({ title: 'x'.repeat(17 * 1024) }));
    expect(r.status).toBe(413);
  });

  it('PATCH /todos/:id/complete completes', async () => {
    await post(JSON.stringify({ title: 'a' }));
    const r = await fetch(`${base}/todos/1/complete`, { method: 'PATCH' });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ id: 1, title: 'a', done: true });
  });

  it('PATCH unknown id is 404', async () => {
    expect((await fetch(`${base}/todos/99/complete`, { method: 'PATCH' })).status).toBe(404);
  });

  it('PATCH bad id is 400', async () => {
    expect((await fetch(`${base}/todos/abc/complete`, { method: 'PATCH' })).status).toBe(400);
    expect((await fetch(`${base}/todos/0/complete`, { method: 'PATCH' })).status).toBe(400);
  });

  it('anything else is a JSON 404', async () => {
    const r = await fetch(`${base}/nope`);
    expect(r.status).toBe(404);
    expect(((await r.json()) as { error: string }).error).toBeTruthy();
    expect((await fetch(`${base}/health`, { method: 'POST' })).status).toBe(404);
  });
});
