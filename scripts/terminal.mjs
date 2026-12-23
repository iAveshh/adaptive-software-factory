// Shared by assistant-limits.mjs and assistant-live.mjs: a pseudo terminal for Claude Code, what it shows, and the answer
// of a stand-in for the model's API.

/** What a terminal of this size would show: enough of the escape sequences for Claude Code. */
export function screen(cols, rows) {
  const blank = () => Array(cols).fill(' ');
  let grid = Array.from({ length: rows }, blank);
  let x = 0;
  let y = 0;
  let saved = [0, 0];
  let rest = '';
  const clamp = (v, max) => Math.max(0, Math.min(v, max - 1));
  const down = () => {
    if (y < rows - 1) y++;
    else {
      grid.shift();
      grid.push(blank());
    }
  };
  function csi(params, final) {
    const n = params.replace(/^[?<>=]/, '').split(';').map((p) => Number.parseInt(p, 10) || 0);
    const k = n[0] || 1;
    if (/^[?<>=]/.test(params)) {
      if (/^\?(1049|47)$/.test(params) && 'hl'.includes(final)) grid = Array.from({ length: rows }, blank);
      return;
    }
    if (final === 'H' || final === 'f') [y, x] = [clamp(k - 1, rows), clamp((n[1] || 1) - 1, cols)];
    else if (final === 'A') y = clamp(y - k, rows);
    else if (final === 'B') y = clamp(y + k, rows);
    else if (final === 'C') x = clamp(x + k, cols);
    else if (final === 'D') x = clamp(x - k, cols);
    else if (final === 'G') x = clamp(k - 1, cols);
    else if (final === 'd') y = clamp(k - 1, rows);
    else if (final === 'E') [x, y] = [0, clamp(y + k, rows)];
    else if (final === 'F') [x, y] = [0, clamp(y - k, rows)];
    else if (final === 's') saved = [x, y];
    else if (final === 'u') [x, y] = saved;
    else if (final === 'K') grid[y].fill(' ', n[0] === 0 ? x : 0, n[0] === 1 ? x + 1 : cols);
    else if (final === 'X') grid[y].fill(' ', x, x + k);
    else if (final === 'J') {
      if (n[0] === 0) grid[y].fill(' ', x);
      if (n[0] === 1) grid[y].fill(' ', 0, x + 1);
      grid.forEach((line, i) => {
        if (n[0] >= 2 || (n[0] === 0 && i > y) || (n[0] === 1 && i < y)) line.fill(' ');
      });
    }
  }
  return {
    write(data) {
      let s = rest + data;
      rest = '';
      while (s !== '') {
        const esc = /^\x1b(?:\[([0-?]*)[ -/]*([@-~])|\][^\x07\x1b]*(?:\x07|\x1b\\)|[P_^][^\x1b]*\x1b\\|[()][A-Za-z0-9]|[^[\]P_^()])/.exec(s);
        if (esc) {
          if (esc[2]) csi(esc[1], esc[2]);
          else if (esc[0] === '\x1b7') saved = [x, y];
          else if (esc[0] === '\x1b8') [x, y] = saved;
          s = s.slice(esc[0].length);
          continue;
        }
        // An escape sequence that is not whole yet.
        if (s[0] === '\x1b') {
          rest = s;
          return;
        }
        const c = String.fromCodePoint(s.codePointAt(0));
        s = s.slice(c.length);
        if (c === '\r') x = 0;
        else if (c === '\n') down();
        else if (c === '\b') x = clamp(x - 1, cols);
        else if (c === '\t') x = clamp((Math.floor(x / 8) + 1) * 8, cols);
        else if (c >= ' ') {
          if (x >= cols) {
            x = 0;
            down();
          }
          grid[y][x++] = c;
        }
      }
    },
    text: () => grid.map((l) => l.join('').trimEnd()).filter((l) => l !== '').join('\n'),
  };
}

/** python3 only holds the pseudo terminal: node has none. */
export const PTY = `
import os, pty, select, signal, struct, sys, fcntl, termios
pid, fd = pty.fork()
if pid == 0:
    os.execvp(sys.argv[1], sys.argv[1:])
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', 60, 120, 0, 0))
watch = [0, fd]
while True:
    for r in select.select(watch, [], [])[0]:
        try:
            data = os.read(r, 65536)
        except OSError:
            data = b''
        if r == 0:
            if data: os.write(fd, data)
            else: os.killpg(pid, signal.SIGKILL)
        elif data:
            os.write(1, data)
        else:
            code = os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1])
            sys.exit(code if code >= 0 else 128 - code)
`;

/** Streams one message with these blocks, as the API does. */
export function reply(res, id, model, blocks, stop = blocks.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn') {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  send('message_start', { message: { id: id, type: 'message', role: 'assistant', model: model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } });
  blocks.forEach((b, index) => {
    send('content_block_start', { index, content_block: b.type === 'text' ? { type: 'text', text: '' } : { ...b, input: {} } });
    send('content_block_delta', { index, delta: b.type === 'text' ? { type: 'text_delta', text: b.text } : { type: 'input_json_delta', partial_json: b.json ?? JSON.stringify(b.input) } });
    send('content_block_stop', { index });
  });
  send('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 1 } });
  send('message_stop', {});
  res.end();
}
