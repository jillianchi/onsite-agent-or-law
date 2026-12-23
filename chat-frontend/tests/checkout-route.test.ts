import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { POST } from '../src/app/api/checkout/route';
import { getWatchStore } from '../src/lib/watch-store';

test('real checkout route enforces origin/owner and server prices, hides secrets in snapshots and verifies before confirming', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'checkout-route-'));
  const keys = ['COMMERCE_DB_PATH', 'STRIPE_SECRET_KEY', 'NEXT_PUBLIC_STRIPE_PK'] as const;
  const previous = keys.map(k => process.env[k]); const originalFetch = globalThis.fetch;
  process.env.COMMERCE_DB_PATH = join(directory, 'state.sqlite'); process.env.STRIPE_SECRET_KEY = 'sk_test_mock'; process.env.NEXT_PUBLIC_STRIPE_PK = 'pk_test_mock';
  const store = getWatchStore(), owner = randomUUID(), requestId = randomUUID();
  const draft = { productId: 'bag-classic-001', model: '', color: 'Navy', quantity: 1, maxTotalCents: 3000, expiresDays: 7, amountCents: 1, checkoutMode: 'wallet' };
  let creates = 0, status = 'requires_payment_method', id = '';
  globalThis.fetch = async (_url, init) => {
    if (init?.method === 'POST') {
      creates++; const body = new URLSearchParams(String(init.body));
      assert.equal(body.get('amount'), '1999'); id = body.get('metadata[purchase_id]')!;
    }
    return Response.json({ id: 'pi_route', status, amount: 1999, currency: 'usd', livemode: false, metadata: { purchase_id: id }, client_secret: 'pi_route_secret_private' });
  };
  const request = (body: unknown, buyer = owner, origin = 'http://localhost:3000') => new Request('http://localhost:3000/api/checkout/', { method: 'POST',
    headers: { host: 'localhost:3000', origin, cookie: `commerce_demo_session=${buyer}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  try {
    assert.equal((await POST(request({ action: 'create', draft, requestId }, owner, 'https://foreign.example'))).status, 403); assert.equal(creates, 0);
    const response = await POST(request({ action: 'create', draft, requestId })); assert.equal(response.status, 200);
    const result = await response.json(); assert.equal(result.watch.amountCents, 1999); assert.equal(result.watch.checkoutMode, 'direct');
    assert.equal(result.paymentData.clientSecret, 'pi_route_secret_private'); assert.equal(result.watch.owner, undefined);
    assert.ok(!JSON.stringify(result.watch).includes('secret_private'));
    const retry = await POST(request({ action: 'create', draft, requestId })); assert.equal(retry.status, 200); assert.equal(creates, 1);
    assert.equal((await POST(request({ action: 'open', id }, randomUUID()))).status, 404);
    store.claim(id);
    const busy = await POST(request({ action: 'open', id }));
    assert.equal(busy.status, 409); assert.equal((await busy.json()).code, 'checkout_busy');
    assert.equal(store.get(id)!.status, 'awaiting_payment');
    store.release(id);
    const waiting = await (await POST(request({ action: 'verify', id, status: 'succeeded', amount: 1 }))).json(); assert.equal(waiting.watch.status, 'awaiting_payment');
    status = 'succeeded'; const verified = await (await POST(request({ action: 'verify', id }))).json();
    assert.equal(verified.watch.status, 'purchased'); assert.equal(verified.watch.confirmation, undefined); assert.equal(verified.paymentData, undefined);
    assert.equal(store.get(id)!.spendRequestId, undefined);
    process.env.STRIPE_SECRET_KEY = 'sk_live_not_allowed'; assert.equal((await POST(request({ action: 'open', id }))).status, 503);
  } finally {
    globalThis.fetch = originalFetch; store.db.close(); keys.forEach((k, i) => { if (previous[i] === undefined) delete process.env[k]; else process.env[k] = previous[i]; });
    rmSync(directory, { recursive: true, force: true });
  }
});
