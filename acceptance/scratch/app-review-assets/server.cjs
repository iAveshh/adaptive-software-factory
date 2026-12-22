// The stand-in app: answers on 8787, logs each request. `/` opens a WebSocket to another host; /slow answers after 4 s.
const http = require('http');
http.createServer((q, r) => {
  console.log(`request ${q.method} ${q.url}`);
  if (q.url === '/slow') return void setTimeout(() => r.end('x'), 4000);
  r.setHeader('content-type', 'text/html');
  r.end(`<h1>fx app</h1><img src="/slow"><script>const s=new WebSocket("wss://example.com/fx");s.onerror=()=>fetch("/ws-error");s.onopen=()=>fetch("/ws-open")</script>`);
}).listen(8787, '127.0.0.1', () => console.log(`server up, pid ${process.pid}`));
