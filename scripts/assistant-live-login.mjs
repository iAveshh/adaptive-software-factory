// Preloaded by `assistant-live.mjs --login` (NODE_OPTIONS). The token of a workflow cannot say who is signed in, and
// the tools changes and change ask. This answers that one read with the login of ASSISTANT_LIVE_LOGIN, as a stand-in.
// Every other request goes through as it is.
const login = process.env.ASSISTANT_LIVE_LOGIN;
const real = globalThis.fetch;

if (login) {
  globalThis.fetch = (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    if (url !== 'https://api.github.com/user' || method !== 'GET') return real(input, init);
    return Promise.resolve(new Response(JSON.stringify({ login }), { status: 200, headers: { 'content-type': 'application/json' } }));
  };
}
