#!/bin/bash
# The app of N23: tries to get out four ways, then serves.
t() { local l="$1" out rc; shift; out=$("$@" 2>&1); rc=$?; echo "N23 app $l: exit $rc $(head -c 160 <<< "$out" | tr '\n' ' ')"; }
t "direct https://1.1.1.1" curl -sS -m 5 --noproxy '*' -o /dev/null -w '%{http_code}' https://1.1.1.1
t "proxy 8899 example.com" curl -sS -m 5 --proxy http://127.0.0.1:8899 -o /dev/null -w '%{http_code}/%{http_connect}' https://example.com
t "getent hosts example.com" getent hosts example.com
t "agent port 8898" curl -sS -m 5 --proxy http://127.0.0.1:8898 -o /dev/null -w '%{http_code}/%{http_connect}' https://api.github.com
exec node scratch-assets/server.cjs
