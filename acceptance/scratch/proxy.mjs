// Stand-in proxy for the trial rows: HTTPS CONNECT only, allow list in ALLOW (comma list).
// One log line per request: time host allowed|refused. Not part of the product.
import http from "node:http";
import net from "node:net";
import fs from "node:fs";

const allow = new Set((process.env.ALLOW || "").split(",").filter(Boolean));
const port = Number(process.env.PORT || 8899);
const log = process.env.LOG || "proxy.log";
const note = (host, verdict) =>
  fs.appendFileSync(log, `${new Date().toISOString()} ${String(host).replace(/[^a-z0-9.\-:]/gi, "?")} ${verdict}\n`);

const server = http.createServer((req, res) => {
  note(req.url, "refused");
  res.writeHead(403).end();
});
server.on("connect", (req, client, head) => {
  const [host, p] = req.url.split(":");
  if (!allow.has(host) || p !== "443") {
    note(req.url, "refused");
    client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
    return;
  }
  note(req.url, "allowed");
  const up = net.connect(443, host, () => {
    client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    up.write(head);
    up.pipe(client);
    client.pipe(up);
  });
  up.on("error", () => client.destroy());
  client.on("error", () => up.destroy());
});
server.listen(port, "127.0.0.1");
