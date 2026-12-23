import { test } from 'node:test';
import assert from 'node:assert/strict';
import { commerceAction, readCheckout, checkoutIsBusy } from '../src/lib/commerce-client';

test('restock retries a lost connection once with the same watch identity', async () => {
  const original = globalThis.fetch, requests: string[] = [];
  globalThis.fetch = async (_path, init) => {
    requests.push(String(init?.body));
    if (requests.length === 1) throw new TypeError('Failed to fetch');
    return Response.json({ watch: { id: 'same-watch', status: 'requesting_approval' } });
  };
  try {
    const result = await commerceAction('/api/restock/', 'POST', { watchId: 'same-watch' });
    assert.equal(result.watch.status, 'requesting_approval');
    assert.deepEqual(requests, ['{"watchId":"same-watch"}', '{"watchId":"same-watch"}']);
  } finally { globalThis.fetch = original; }
});

test('persistent network failure gives a usable error; purchase creation is never retried', async () => {
  const original = globalThis.fetch; let calls = 0;
  globalThis.fetch = async () => { calls++; throw new TypeError('Failed to fetch'); };
  try {
    await assert.rejects(commerceAction('/api/restock/', 'POST', { watchId: 'same-watch' }), /Couldn’t reach the app/);
    assert.equal(calls, 2); calls = 0;
    await assert.rejects(commerceAction('/api/watches/', 'POST', {}), /Couldn’t reach the app/);
    assert.equal(calls, 1);
  } finally { globalThis.fetch = original; }
});

test('server validation errors are preserved and never retried', async () => {
  const original = globalThis.fetch; let calls = 0;
  globalThis.fetch = async () => { calls++; return Response.json({ error: 'Use the controls from this demo page.' }, { status: 403 }); };
  try {
    await assert.rejects(commerceAction('/api/restock/', 'POST', { watchId: 'same-watch' }), /Use the controls/);
    assert.equal(calls, 1);
  } finally { globalThis.fetch = original; }
});

test('checkout reads wait on a confirmed busy lease, preserving the saved checkout identity', async () => {
  const original = globalThis.fetch, bodies: unknown[] = [], delays: number[] = [];
  globalThis.fetch = async (_path, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    return bodies.length < 3
      ? Response.json({ error: 'Checkout is updating.', code: 'checkout_busy' }, { status: 409 })
      : Response.json({ watch: { id: 'saved-checkout', status: 'awaiting_payment' } });
  };
  try {
    const result = await readCheckout('saved-checkout', 'open', async ms => { delays.push(ms); });
    assert.equal(result.watch.id, 'saved-checkout');
    assert.deepEqual(bodies, Array(3).fill({ action: 'open', id: 'saved-checkout' }));
    assert.deepEqual(delays, [250, 500]);
  } finally { globalThis.fetch = original; }
});
test('checkout contention is bounded; validation, uncertain responses and mutations are never replayed', async () => {
  const original = globalThis.fetch; let calls = 0;
  try {
    globalThis.fetch = async () => { calls++; return Response.json({ error: 'Updating', code: 'checkout_busy' }, { status: 409 }); };
    await assert.rejects(readCheckout('same', 'verify', async () => {}), checkoutIsBusy);
    assert.equal(calls, 5); calls = 0;
    await assert.rejects(commerceAction('/api/checkout/', 'POST', { action: 'create' }), checkoutIsBusy);
    assert.equal(calls, 1); calls = 0;
    globalThis.fetch = async () => { calls++; return Response.json({ error: 'Payment details do not match' }, { status: 409 }); };
    await assert.rejects(readCheckout('same', 'verify', async () => {}), /details do not match/);
    assert.equal(calls, 1); calls = 0;
    globalThis.fetch = async () => { calls++; throw new TypeError('Failed to fetch'); };
    await assert.rejects(readCheckout('same', 'open', async () => {}), /Couldn’t reach the app/);
    assert.equal(calls, 1);
  } finally { globalThis.fetch = original; }
});
