import { test } from 'node:test';
import assert from 'node:assert/strict';
import { requireLocalMutation } from '../src/lib/local-origin';
function request(host: string, origin?: string, site = 'same-origin') {
  return new Request('http://localhost:3000/api/restock/', { method: 'POST', headers: { host, ...(origin ? { origin } : {}), 'sec-fetch-site': site } });
}
test('browser loopback host is accepted even when Next uses localhost in its internal URL', () => {
  assert.doesNotThrow(() => requireLocalMutation(request('127.0.0.1:3000', 'http://127.0.0.1:3000')));
  assert.doesNotThrow(() => requireLocalMutation(request('localhost:3000', 'http://localhost:3000')));
  assert.doesNotThrow(() => requireLocalMutation(request('[::1]:3000', 'http://[::1]:3000')));
});
test('wallet controls reject foreign hosts, missing origins, other ports, and cross-site requests', () => {
  for (const req of [request('evil.example', 'http://evil.example'), request('127.0.0.1:3000'), request('127.0.0.1:3000', 'http://evil.example'), request('127.0.0.1:3000', 'http://127.0.0.1:4000'), request('127.0.0.1:3000', 'http://localhost:3000'), request('127.0.0.1:3000', 'http://127.0.0.1:3000', 'cross-site')]) assert.throws(() => requireLocalMutation(req));
});
