import { setStock, addStock } from './helpers/inventory';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { WatchStore, publicWatch } from '../src/lib/watch-store';
import { processOrderConfirmation } from '../src/lib/confirmation-worker';
import { tick } from '../src/lib/watch-worker';
import { emailConfig, newOrderConfirmation } from '../src/lib/email-config';
import { confirmationBody, orderEmail, safeReceiptUrl, OrderEmailError, type OrderEmailAdapter } from '../src/lib/order-email';
import type { WalletAdapter } from '../src/lib/link-wallet';
const draft = { productId: 'bag-classic-001', model: '', color: 'Navy', quantity: 1, maxTotalCents: 3000, expiresDays: 7 };
const receipt = 'https://pay.stripe.com/receipts/payment/example';
async function configured(run: () => Promise<void>) {
  const names = ['ORDER_CONFIRMATION_TO', 'ORDER_CONFIRMATION_FROM', 'RESEND_API_KEY', 'STRIPE_SECRET_KEY'];
  const previous = names.map(name => process.env[name]); const originalFetch = globalThis.fetch;
  Object.assign(process.env, { ORDER_CONFIRMATION_TO: 'buyer@example.com', ORDER_CONFIRMATION_FROM: 'Dunder Mifflin <onboarding@resend.dev>', RESEND_API_KEY: 're_private_test', STRIPE_SECRET_KEY: 'sk_test_private' });
  try { await run(); } finally { globalThis.fetch = originalFetch; names.forEach((name, i) => { if (previous[i] === undefined) delete process.env[name]; else process.env[name] = previous[i]; }); }
}
function purchased(store: WatchStore, outOfStock = true) {
  if (outOfStock) setStock(store, draft, 0);
  const watch = store.create('buyer', draft); watch.paymentIntentId = 'pi_example'; watch.paymentStatus = 'succeeded';
  store.finish(watch, 'purchased'); return store.get(watch.id)!;
}
function stripeReceipt(amount: number) {
  return { id: 'pi_example', status: 'succeeded', amount, currency: 'usd', livemode: false,
    latest_charge: { id: 'ch_example', payment_intent: 'pi_example', status: 'succeeded', amount, currency: 'usd', livemode: false, paid: true, refunded: false, receipt_url: receipt } };
}

test('only a successful restock order queues confirmation; no email is sent for stock return or approval alone', async () => configured(async () => {
  const store = new WatchStore(':memory:'); let approved = false, payments = 0, emails = 0;
  const wallet: WalletAdapter = {
    async create(w) { return { id: 'lsrq_example', status: 'pending_approval', amount: w.amountCents, currency: 'usd' }; },
    async requestApproval() { return {}; }, async cancel() {},
    async retrieve() { return { id: 'lsrq_example', status: approved ? 'approved' : 'pending_approval', amount: 1999, currency: 'usd', ...(approved ? { shared_payment_token: { id: 'spt_private' } } : {}) }; },
    async pay(w) { payments++; return { id: 'pi_example', status: 'succeeded', amount: w.amountCents, currency: 'usd', livemode: false }; },
  };
  const email: OrderEmailAdapter = { async receipt() { return receipt; }, async send() { emails++; return { id: 'email_example' }; } };
  try {
    setStock(store, draft, 0);
    const watch = store.create('buyer', draft);
    await tick(store, wallet, email);
    addStock(store, { ...draft, quantity: 1 });
    await tick(store, wallet, email); assert.equal(emails, 0); assert.equal(payments, 0); assert.equal(store.get(watch.id)!.confirmation, undefined);
    approved = true; const current = store.get(watch.id)!; current.nextAttempt = 0; store.save(current);
    await tick(store, wallet, email); await tick(store, wallet, email);
    const final = store.get(watch.id)!; assert.equal(final.status, 'purchased'); assert.equal(final.confirmation!.status, 'sent');
    assert.equal(final.confirmation!.to, 'buyer@example.com'); assert.equal(payments, 1); assert.equal(emails, 1);
  } finally { store.db.close(); }
}));

test('confirmation jobs persist and a lost send response retries one stable provider payload', async () => configured(async () => {
  const directory = mkdtempSync(join(tmpdir(), 'commerce-email-')), path = join(directory, 'state.sqlite');
  let store = new WatchStore(path); const watch = purchased(store); store.db.close(); store = new WatchStore(path);
  let reads = 0, sends = 0; const accepted = new Map<string, string>(); const payloads: string[] = [];
  globalThis.fetch = async (url, init) => {
    const headers = init!.headers as Record<string, string>;
    if (String(url).startsWith('https://api.stripe.com/')) {
      reads++; assert.equal(headers.Authorization, 'Bearer sk_test_private'); assert.match(String(url), /expand%5B%5D=latest_charge/);
      return Response.json(stripeReceipt(watch.amountCents));
    }
    assert.equal(String(url), 'https://api.resend.com/emails'); assert.equal(headers.Authorization, 'Bearer re_private_test');
    const key = headers['Idempotency-Key']; payloads.push(String(init!.body));
    accepted.set(key, 'email_same'); if (++sends === 1) throw new TypeError('Connection dropped after acceptance');
    return Response.json({ id: accepted.get(key) });
  };
  try {
    await processOrderConfirmation(store, watch.id);
    let state = store.get(watch.id)!; assert.equal(state.status, 'purchased'); assert.equal(state.confirmation!.status, 'pending');
    process.env.ORDER_CONFIRMATION_TO = 'different@example.com'; state.confirmation!.nextAttempt = 0; store.save(state);
    store.db.close(); store = new WatchStore(path);
    await processOrderConfirmation(store, watch.id); await processOrderConfirmation(store, watch.id);
    state = store.get(watch.id)!; assert.equal(state.confirmation!.status, 'sent'); assert.equal(state.confirmation!.to, 'buyer@example.com');
    assert.equal(state.confirmation!.emailId, 'email_same'); assert.equal(reads, 1); assert.equal(sends, 2); assert.equal(accepted.size, 1); assert.equal(payloads[0], payloads[1]);
    const log = JSON.stringify(publicWatch(state)); assert.doesNotMatch(log, /sk_test_private|re_private_test|spt_private/);
    assert.ok(state.events.some(event => event.label === 'Email: send order confirmation' && (event.response as any).status === 'accepted'));
  } finally { store.db.close(); rmSync(directory, { recursive: true, force: true }); }
}));

test('missing email credentials leave an order paid and queued without network requests', async () => configured(async () => {
  const store = new WatchStore(':memory:'); const watch = purchased(store); delete process.env.RESEND_API_KEY;
  globalThis.fetch = async () => { throw new Error('Must not call network'); };
  try {
    await processOrderConfirmation(store, watch.id);
    const state = store.get(watch.id)!; assert.equal(state.status, 'purchased'); assert.equal(state.confirmation!.status, 'pending');
    assert.equal(state.confirmation!.firstSendAt, undefined); assert.match(state.confirmation!.error!, /RESEND_API_KEY/);
    assert.equal(state.events.length, 1);
  } finally { store.db.close(); }
}));

test('concurrent email workers cannot send twice, and uncertain sends stop before idempotency expiry', async () => configured(async () => {
  const store = new WatchStore(':memory:'); const watch = purchased(store); let sends = 0;
  const email: OrderEmailAdapter = { async receipt() { return receipt; }, async send() { sends++; await Promise.resolve(); return { id: 'email_once' }; } };
  try {
    await Promise.all([processOrderConfirmation(store, watch.id, email), processOrderConfirmation(store, watch.id, email)]); assert.equal(sends, 1);
    const state = store.get(watch.id)!; state.confirmation!.status = 'pending'; state.confirmation!.firstSendAt = Date.now() - 24 * 3600000; store.save(state);
    await processOrderConfirmation(store, watch.id, email); assert.equal(sends, 1); assert.equal(store.get(watch.id)!.status, 'purchased'); assert.equal(store.get(watch.id)!.confirmation!.status, 'needs_attention');
  } finally { store.db.close(); }
}));

test('enabling email does not backfill old payments, failed orders or invalid recipients', async () => configured(async () => {
  const store = new WatchStore(':memory:'); let calls = 0;
  const email: OrderEmailAdapter = { async receipt() { calls++; return receipt; }, async send() { calls++; return { id: 'never' }; } };
  try {
    delete process.env.ORDER_CONFIRMATION_TO; const old = purchased(store);
    process.env.ORDER_CONFIRMATION_TO = 'buyer@example.com'; await processOrderConfirmation(store, old.id, email); assert.equal(calls, 0);
    const other = store.create('other', draft); store.finish(other, 'declined', true); await processOrderConfirmation(store, other.id, email); assert.equal(calls, 0);
    process.env.ORDER_CONFIRMATION_TO = 'buyer@example.com\r\nBcc: other@example.com'; assert.equal(emailConfig().ready, false);
    assert.equal(purchased(store).confirmation, undefined);
    assert.doesNotMatch(JSON.stringify(emailConfig()), /re_private_test/);
  } finally { store.db.close(); }
}));

test('Stripe receipt retrieval checks payment identity, amount, mode, charge and URL', async () => configured(async () => {
  const store = new WatchStore(':memory:'); const watch = purchased(store);
  try {
    process.env.STRIPE_SECRET_KEY = 'sk_live_blocked'; await assert.rejects(orderEmail.receipt(watch), /sandbox key/); process.env.STRIPE_SECRET_KEY = 'sk_test_private';
    for (const change of [ { id: 'pi_other' }, { status: 'processing' }, { livemode: true }, { amount: 1 }, { currency: 'sgd' }, { latest_charge: { ...stripeReceipt(watch.amountCents).latest_charge, payment_intent: 'pi_other' } }, { latest_charge: { ...stripeReceipt(watch.amountCents).latest_charge, receipt_url: 'https://evil.example/receipts/fake' } } ]) {
      globalThis.fetch = async () => Response.json({ ...stripeReceipt(watch.amountCents), ...change });
      await assert.rejects(orderEmail.receipt(watch), OrderEmailError);
    }
    globalThis.fetch = async () => Response.json(stripeReceipt(watch.amountCents)); assert.equal(await orderEmail.receipt(watch), receipt);
    for (const value of ['http://pay.stripe.com/receipts/a', 'https://pay.stripe.com.evil.example/receipts/a', 'javascript:alert(1)', 'https://user@pay.stripe.com/receipts/a']) assert.equal(safeReceiptUrl(value), undefined);
  } finally { store.db.close(); }
}));

test('email errors never reopen payment, and message content escapes retailer data', async () => configured(async () => {
  const store = new WatchStore(':memory:'); const watch = purchased(store); watch.productName = '<script>alert("x")</script>'; watch.confirmation!.receiptUrl = receipt; store.save(watch);
  try {
    const body = confirmationBody(watch, watch.confirmation!); assert.match(body.html, /&lt;script&gt;/); assert.doesNotMatch(body.html, /<script>/); assert.match(body.text, /\$19\.99 paid/);
    assert.match(body.subject, /^Back in stock and ordered:/);
    assert.match(body.text, /you asked us to watch became available again/);
    assert.match(body.text, /After your Link approval, we ordered it for you and completed payment/);
    assert.match(body.html, /Your item came back in stock/);
    const email: OrderEmailAdapter = { async receipt() { return receipt; }, async send() { throw new OrderEmailError('Sender is not verified.', false); } };
    await processOrderConfirmation(store, watch.id, email); const final = store.get(watch.id)!;
    assert.equal(final.status, 'purchased'); assert.equal(final.paymentStatus, 'succeeded'); assert.equal(final.confirmation!.status, 'needs_attention');
    assert.throws(() => confirmationBody({ ...watch, status: 'awaiting_approval' }, watch.confirmation!), /succeeded payment/);
    globalThis.fetch = async () => Response.json({ message: 'private provider diagnostics' }, { status: 403 });
    await assert.rejects(orderEmail.send(watch, watch.confirmation!), error => error instanceof OrderEmailError && !error.retryable && !error.message.includes('private provider diagnostics'));
  } finally { store.db.close(); }
}));


test('in-stock purchases do not queue mail and an old queued normal confirmation is skipped', async () => configured(async () => {
  const store = new WatchStore(':memory:'); let calls = 0;
  const email: OrderEmailAdapter = { async receipt() { calls++; return receipt; }, async send() { calls++; return { id: 'must-not-send' }; } };
  try {
    const watch = purchased(store, false);
    assert.equal(watch.startedOutOfStock, false); assert.equal(watch.confirmation, undefined);
    await processOrderConfirmation(store, watch.id, email); assert.equal(calls, 0);
    watch.confirmation = newOrderConfirmation(); store.save(watch);
    await processOrderConfirmation(store, watch.id, email);
    assert.equal(calls, 0); assert.equal(store.get(watch.id)!.status, 'purchased'); assert.equal(store.get(watch.id)!.confirmation!.status, 'skipped');
    const queued = { ...newOrderConfirmation()!, receiptUrl: receipt };
    assert.throws(() => confirmationBody(watch, queued), /started out of stock/);
  } finally { store.db.close(); }
}));

test('restock eligibility uses saved variant availability and quantity, ignoring supplied flags', async () => configured(async () => {
  const store = new WatchStore(':memory:');
  try {
    setStock(store, draft, 0);
    const navy = store.create('navy-buyer', { ...draft, startedOutOfStock: false });
    const white = store.create('white-buyer', { ...draft, color: 'White', startedOutOfStock: true });
    assert.equal(navy.startedOutOfStock, true); assert.equal(white.startedOutOfStock, false);
    addStock(store, { ...draft, quantity: 10 });
    navy.paymentIntentId = 'pi_example'; navy.paymentStatus = 'succeeded'; store.finish(navy, 'purchased');
    assert.equal(store.get(navy.id)!.confirmation!.status, 'pending');
    setStock(store, { ...draft, color: 'White' }, 0);
    white.paymentIntentId = 'pi_example'; white.paymentStatus = 'succeeded'; store.finish(white, 'purchased');
    assert.equal(store.get(white.id)!.confirmation, undefined);
    addStock(store, { ...draft, color: 'White', quantity: 1 });
    const shortage = store.create('quantity-buyer', { ...draft, color: 'White', quantity: 2, maxTotalCents: 4000 });
    assert.equal(shortage.startedOutOfStock, true);
  } finally { store.db.close(); }
}));
