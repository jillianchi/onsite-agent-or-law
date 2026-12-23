import { setStock } from './helpers/inventory';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { WatchStore, publicWatch, WatchError } from '../src/lib/watch-store';
import { updateCheckout, stripeCheckout, type CheckoutAdapter, type CheckoutIntent } from '../src/lib/direct-checkout';
import { processWatch, tick } from '../src/lib/watch-worker';
import type { WalletAdapter } from '../src/lib/link-wallet';
const draft = { productId: 'bag-classic-001', model: '', color: 'Navy', quantity: 1, maxTotalCents: 3000, expiresDays: 7 };
const forbiddenWallet: WalletAdapter = {
  async create() { throw new Error('Direct checkout must never call Link'); },
  async requestApproval() { throw new Error('Direct checkout must never call Link'); },
  async retrieve() { throw new Error('Direct checkout must never call Link'); },
  async cancel() { throw new Error('Direct checkout must never call Link'); },
  async pay() { throw new Error('Direct checkout must never pay with SPT'); },
};
function setup() {
  const store = new WatchStore(':memory:');
  const requestId = randomUUID(), w = store.createCheckout('buyer', draft, requestId);
  let status = 'requires_payment_method', creates = 0, cancels = 0;
  const intent = (): CheckoutIntent => ({ id: 'pi_direct', status, amount: 1999, currency: 'usd', livemode: false, metadata: { purchase_id: w.id }, client_secret: 'pi_direct_secret_never_log' });
  const adapter: CheckoutAdapter = { async create() { creates++; return intent(); }, async retrieve() { return intent(); }, async cancel() { cancels++; status = 'canceled'; return intent(); } };
  return { store, w, requestId, adapter, intent, status: (value: string) => { status = value; }, counts: () => ({ creates, cancels }) };
}
test('direct checkout uses catalog prices, reserves once and deduplicates a retried request', () => {
  const s = setup(); try {
    assert.equal(s.w.amountCents, 1999); assert.equal(s.w.status, 'awaiting_payment'); assert.equal(s.w.startedOutOfStock, false);
    assert.equal(s.store.createCheckout('buyer', draft, s.requestId).id, s.w.id);
    assert.equal(s.store.products().find(p => p.id === draft.productId)!.availability.find(v => v.color === draft.color)!.available, 9);
    assert.throws(() => s.store.createCheckout('buyer', { ...draft, quantity: 2, maxTotalCents: 6000 }, s.requestId), /details changed/);
    assert.throws(() => s.store.createCheckout('buyer', draft, randomUUID()), /already/);
    assert.throws(() => s.store.createCheckout('other', { ...draft, color: 'Purple' }, randomUUID()), /variant/);
    assert.throws(() => s.store.createCheckout('other', { productId: 'merch-limited-001', model: '', color: 'Black', quantity: 1, maxTotalCents: 2999, expiresDays: 7 }, randomUUID()), /sold out/);
  } finally { s.store.db.close(); }
});
test('only server-verified Stripe success completes a direct order, without an email or Link call', async () => {
  const s = setup(); try {
    const first = await updateCheckout(s.store, s.w.id, 'buyer', 'open', s.adapter);
    assert.equal(first.paymentData!.clientSecret, 'pi_direct_secret_never_log');
    assert.equal(s.store.get(s.w.id)!.status, 'awaiting_payment');
    assert.ok(!JSON.stringify(publicWatch(s.store.get(s.w.id)!)).includes('secret_never_log'));
    const retry = await updateCheckout(s.store, s.w.id, 'buyer', 'open', s.adapter);
    assert.equal(retry.paymentData!.paymentIntentId, 'pi_direct'); assert.equal(s.counts().creates, 1);
    await processWatch(s.store, s.w.id, forbiddenWallet);
    assert.equal(s.store.get(s.w.id)!.spendRequestId, undefined);
    const unconfirmed = await updateCheckout(s.store, s.w.id, 'buyer', 'verify', s.adapter);
    assert.equal(unconfirmed.watch.status, 'awaiting_payment');
    s.status('succeeded'); const paid = await updateCheckout(s.store, s.w.id, 'buyer', 'verify', s.adapter);
    assert.equal(paid.watch.status, 'purchased'); assert.equal(paid.watch.confirmation, undefined); assert.equal(paid.paymentData, undefined);
    await tick(s.store, forbiddenWallet, { async receipt() { throw new Error('No receipt email expected'); }, async send() { throw new Error('No email expected'); } } as any);
    assert.equal(s.counts().creates, 1);
    assert.ok(paid.watch.events.some(e => e.label === 'Stripe: retrieve PaymentIntent and verify order' && (e.response as any).status === 'succeeded'));
  } finally { s.store.db.close(); }
});
test('checkout ownership, leases and stock loss prevent payment operations', async () => {
  const s = setup(); try {
    await assert.rejects(updateCheckout(s.store, s.w.id, 'other', 'open', s.adapter), /not found/);
    s.store.claim(s.w.id); await assert.rejects(updateCheckout(s.store, s.w.id, 'buyer', 'open', s.adapter),
      (error: unknown) => error instanceof WatchError && error.status === 409 && error.code === 'checkout_busy'); s.store.release(s.w.id);
    setStock(s.store, { ...draft, color: 'White' }, 0);
    assert.throws(() => s.store.createCheckout('other', { ...draft, color: 'White' }, randomUUID()), /sold out/);
    assert.equal(s.counts().creates, 0);
  } finally { s.store.db.close(); }
});
test('payment identity, metadata, amount, currency and test mode are checked before confirming', async () => {
  for (const change of [{ id: 'pi_wrong' }, { amount: 1 }, { currency: 'eur' }, { livemode: true }, { metadata: { purchase_id: 'other' } }]) {
    const s = setup(); try {
      await updateCheckout(s.store, s.w.id, 'buyer', 'open', s.adapter);
      s.adapter.retrieve = async () => ({ ...s.intent(), status: 'succeeded', ...change });
      await assert.rejects(updateCheckout(s.store, s.w.id, 'buyer', 'verify', s.adapter), (error: unknown) => error instanceof WatchError && error.status === 409 && error.code === undefined);
      assert.equal(s.store.get(s.w.id)!.status, 'needs_attention'); assert.equal(s.store.get(s.w.id)!.reserved, true); assert.equal(s.store.get(s.w.id)!.confirmation, undefined);
    } finally { s.store.db.close(); }
  }
});
test('a lost create response retries the same purchase with its stock still reserved', async () => {
  const s = setup(); try {
    const ids: string[] = []; let calls = 0;
    s.adapter.create = async w => { ids.push(w.id); if (++calls === 1) throw new WatchError('Connection lost', 502); return s.intent(); };
    await assert.rejects(updateCheckout(s.store, s.w.id, 'buyer', 'open', s.adapter), /Connection lost/);
    assert.equal(s.store.get(s.w.id)!.reserved, true);
    assert.equal(s.store.createCheckout('buyer', draft, s.requestId).id, s.w.id);
    await updateCheckout(s.store, s.w.id, 'buyer', 'open', s.adapter);
    assert.deepEqual(ids, [s.w.id, s.w.id]); assert.equal(s.store.list().length, 1);
    const w = s.store.get(s.w.id)!; w.paymentIntentId = undefined; w.paymentStartedAt = Date.now() - 24 * 3600000; s.store.save(w);
    await assert.rejects(updateCheckout(s.store, s.w.id, 'buyer', 'open', s.adapter), /review/);
    assert.equal(calls, 2); assert.equal(s.store.get(s.w.id)!.reserved, true);
  } finally { s.store.db.close(); }
});
test('cancellation and expiry release stock only after Stripe confirms cancellation', async () => {
  for (const action of ['cancel', 'reconcile'] as const) {
    const s = setup(); try {
      await updateCheckout(s.store, s.w.id, 'buyer', 'open', s.adapter);
      if (action === 'reconcile') { const w = s.store.get(s.w.id)!; w.expiresAt = Date.now() - 1; s.store.save(w); }
      await updateCheckout(s.store, s.w.id, 'buyer', action, s.adapter);
      assert.equal(s.store.get(s.w.id)!.status, action === 'cancel' ? 'cancelled' : 'expired'); assert.equal(s.counts().cancels, 1);
      assert.equal(s.store.products().find(p => p.id === draft.productId)!.availability.find(v => v.color === 'Navy')!.available, 10);
      await updateCheckout(s.store, s.w.id, 'buyer', action, s.adapter); assert.equal(s.counts().cancels, 1);
    } finally { s.store.db.close(); }
  }
});
test('uncertain or processing payments retain stock; a late success reconciles instead of cancelling', async () => {
  const s = setup(); try {
    await updateCheckout(s.store, s.w.id, 'buyer', 'open', s.adapter);
    s.adapter.cancel = async () => { throw new Error('Connection lost'); };
    await assert.rejects(updateCheckout(s.store, s.w.id, 'buyer', 'cancel', s.adapter));
    assert.equal(s.store.get(s.w.id)!.reserved, true);
    s.status('processing'); await updateCheckout(s.store, s.w.id, 'buyer', 'cancel', s.adapter);
    assert.equal(s.store.get(s.w.id)!.status, 'awaiting_payment'); assert.equal(s.store.get(s.w.id)!.reserved, true);
    s.status('succeeded'); await updateCheckout(s.store, s.w.id, 'buyer', 'cancel', s.adapter);
    assert.equal(s.store.get(s.w.id)!.status, 'purchased'); assert.equal(s.counts().cancels, 0);
  } finally { s.store.db.close(); }
});
test('worker skips Link processing for direct orders and expires unopened checkouts without a network call', async () => {
  const s = setup(); try {
    await processWatch(s.store, s.w.id, forbiddenWallet);
    await tick(s.store, forbiddenWallet);
    const w = s.store.get(s.w.id)!; assert.equal(w.status, 'awaiting_payment'); w.expiresAt = Date.now() - 1; s.store.save(w);
    await tick(s.store, forbiddenWallet);
    assert.equal(s.store.get(s.w.id)!.status, 'expired'); assert.equal(s.store.get(s.w.id)!.reserved, false);
  } finally { s.store.db.close(); }
});
test('Stripe adapter sends a stable create key and enables ordinary checkout methods without SPT or confirmation', async () => {
  const s = setup(); const originalFetch = globalThis.fetch, oldKey = process.env.STRIPE_SECRET_KEY;
  try {
    process.env.STRIPE_SECRET_KEY = 'sk_live_invalid'; await assert.rejects(stripeCheckout.create(s.w), /test key/);
    process.env.STRIPE_SECRET_KEY = 'sk_test_mock'; const keys: string[] = [];
    globalThis.fetch = async (_url, init) => {
      keys.push((init!.headers as any)['Idempotency-Key']); const body = new URLSearchParams(String(init!.body));
      assert.equal(body.get('amount'), '1999'); assert.equal(body.get('confirm'), null);
      assert.equal(body.get('automatic_payment_methods[enabled]'), 'true'); assert.equal(body.get('metadata[purchase_id]'), s.w.id);
      assert.ok(!String(init!.body).includes('shared_payment')); return Response.json(s.intent());
    };
    await stripeCheckout.create(s.w); await stripeCheckout.create(s.w); assert.deepEqual(keys, [`commerce-direct-${s.w.id}`, `commerce-direct-${s.w.id}`]);
  } finally { globalThis.fetch = originalFetch; if (oldKey === undefined) delete process.env.STRIPE_SECRET_KEY; else process.env.STRIPE_SECRET_KEY = oldKey; s.store.db.close(); }
});
