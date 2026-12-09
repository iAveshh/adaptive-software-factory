import { createServer as createHttpServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { pathToFileURL } from 'node:url';
import { NotFoundError, TodoStore, ValidationError } from './todos.js';

const MAX_BODY_BYTES = 16 * 1024;

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

function send(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) });
  res.end(text);
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const type = (req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
  if (type !== 'application/json') throw new HttpError(415, 'content-type must be application/json');
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) throw new HttpError(413, 'request body too large');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, 'request body too large');
    chunks.push(chunk as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'request body is not valid JSON');
  }
}

async function handle(store: TodoStore, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const path = url.pathname;
  const method = req.method ?? 'GET';

  if (method === 'GET' && path === '/health') return send(res, 200, { status: 'ok' });
  if (method === 'GET' && path === '/todos') return send(res, 200, store.list());
  if (method === 'POST' && path === '/todos') {
    const body = await readJson(req);
    const title = typeof body === 'object' && body !== null ? (body as Record<string, unknown>)['title'] : undefined;
    if (typeof title !== 'string') throw new ValidationError('title must be a string');
    return send(res, 201, store.add(title));
  }
  const m = /^\/todos\/([^/]+)\/complete$/.exec(path);
  if (method === 'PATCH' && m) {
    if (!/^[1-9][0-9]{0,15}$/.test(m[1]!)) throw new HttpError(400, 'id must be a positive integer');
    return send(res, 200, store.complete(Number(m[1])));
  }
  throw new HttpError(404, 'not found');
}

export function createServer(store: TodoStore): Server {
  return createHttpServer((req, res) => {
    handle(store, req, res).catch((e: unknown) => {
      if (res.headersSent) return res.destroy();
      if (e instanceof HttpError) return send(res, e.status, { error: e.message });
      if (e instanceof ValidationError) return send(res, 400, { error: e.message });
      if (e instanceof NotFoundError) return send(res, 404, { error: e.message });
      send(res, 500, { error: 'internal error' });
    });
  });
}

export function main(): Server {
  const port = Number(process.env['PORT'] ?? 3000);
  const server = createServer(new TodoStore());
  server.listen(port, () => console.log(`listening on ${port}`));
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
