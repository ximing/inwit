import { installTransport, setSession } from '../build/tests/core/Client.js';

export const reply = (data, status = 200) => ({ status, body: data === undefined ? '' : JSON.stringify(data) });

// No account, HTTP clients or external services. An unexpected route fails the test.
export function session(handler, expired = () => {}) {
  const calls = [];
  installTransport(async (path, method, body, token, cookie) => {
    const call = { path, method, data: body ? JSON.parse(body) : undefined, token, cookie };
    calls.push(call);
    return handler(call);
  }, expired);
  setSession('fixture-session');
  return calls;
}
