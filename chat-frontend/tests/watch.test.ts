import { setStock, addStock } from './helpers/inventory';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WatchStore, WatchError, publicWatch } from '../src/lib/watch-store';
import { processWatch, cancelWatch } from '../src/lib/watch-worker';
import { linkWallet, safeApprovalUrl, type WalletAdapter, type SpendRequest } from '../src/lib/link-wallet';
const draft = { productId: 'bag-classic-001', model: '', color: 'Navy', quantity: 1, maxTotalCents: 3000, expiresDays: 7 };
function setup() {
 const store = new WatchStore(':memory:');
 setStock(store, draft, 0);
 let approved = false, created = 0, paid = 0, cancelled = 0;
 const wallet: WalletAdapter = {
  async create(w) { created++; return { id: 'lsrq_test', status: 'created', amount: w.amountCents, currency: 'usd' }; },
  async requestApproval() { return { approval_url: 'https://app.link.com/activity/approve/lsrq_test' }; },
  async retrieve() { return { id: 'lsrq_test', status: approved ? 'approved' : 'pending_approval', amount: 1999, currency: 'usd', ...(approved ? { shared_payment_token: { id: 'spt_secret_value' } } : {}) }; },
  async cancel() { cancelled++; },
  async pay(w) { paid++; return { id: 'pi_test', status: 'succeeded', amount: w.amountCents, currency: 'usd', livemode: false }; },
 };
 const watch = store.create('buyer', draft);
 const ready = () => { const w = store.get(watch.id)!; w.nextAttempt = 0; store.save(w); };
 return { store, wallet, watch, ready, approve: () => { approved = true; ready(); }, counts: () => ({ created, paid, cancelled }) };
}
test('sold-out watch waits, then requests real approval before a single payment; public state contains no credential', async () => {
 const s = setup();
 try {
  await processWatch(s.store, s.watch.id, s.wallet); assert.equal(s.counts().created, 0);
  addStock(s.store, { ...draft, quantity: 1 }); await processWatch(s.store, s.watch.id, s.wallet);
  assert.equal(s.store.get(s.watch.id)!.status, 'awaiting_approval'); assert.equal(s.counts().paid, 0);
  s.approve(); await Promise.all([processWatch(s.store, s.watch.id, s.wallet), processWatch(s.store, s.watch.id, s.wallet)]);
  assert.equal(s.store.get(s.watch.id)!.status, 'purchased'); assert.equal(s.counts().paid, 1);
  await processWatch(s.store, s.watch.id, s.wallet); assert.equal(s.counts().paid, 1);
  const serialized = JSON.stringify(publicWatch(s.store.get(s.watch.id)!));
  assert.ok(!serialized.includes('spt_secret_value')); assert.ok(!serialized.includes('"owner"'));
  assert.equal(s.store.availability(s.store.products().find(p => p.id === draft.productId)!).find(v => v.color === 'Navy')!.available, 0);
 } finally { s.store.db.close(); }
});
test('validation rejects invented variants, invalid quantities, low total limits and duplicate active watches', () => {
 const s = setup(); try {
  for (const change of [{ productId: 'invented' }, { color: 'Purple' }, { quantity: 0 }, { quantity: 1.5 }, { quantity: 11 }, { maxTotalCents: 100 }, { expiresDays: 31 }]) assert.throws(() => s.store.create('other', { ...draft, ...change }));
  assert.throws(() => s.store.create('buyer', draft), /already/);
 } finally { s.store.db.close(); }
});
test('variant reservation is atomic across watches and cancellation releases only its own reservation', async () => {
 const s = setup(); try {
  const other = s.store.create('other', draft); addStock(s.store, { ...draft, quantity: 1 });
  await Promise.all([processWatch(s.store, s.watch.id, s.wallet), processWatch(s.store, other.id, s.wallet)]);
  assert.equal(s.counts().created, 1); assert.equal(s.store.get(other.id)!.status, 'watching');
  await assert.rejects(cancelWatch(s.store, s.watch.id, 'other', s.wallet), /not found/);
  await cancelWatch(s.store, s.watch.id, 'buyer', s.wallet); assert.equal(s.counts().cancelled, 1);
  await processWatch(s.store, other.id, s.wallet); assert.equal(s.store.get(other.id)!.status, 'awaiting_approval');
 } finally { s.store.db.close(); }
});
test('expiry revokes pending approval and returns inventory; terminal requests never purchase', async () => {
 const s = setup(); try {
  addStock(s.store, { ...draft, quantity: 1 }); await processWatch(s.store, s.watch.id, s.wallet);
  const w = s.store.get(s.watch.id)!; w.expiresAt = Date.now() - 1; w.nextAttempt = 0; s.store.save(w);
  await processWatch(s.store, w.id, s.wallet); assert.equal(s.store.get(w.id)!.status, 'expired'); assert.equal(s.counts().cancelled, 1);
  s.approve(); await processWatch(s.store, w.id, s.wallet); assert.equal(s.counts().paid, 0);
 } finally { s.store.db.close(); }
});
test('changed Link amount cannot reach payment', async () => {
 const s = setup(); try {
  addStock(s.store, { ...draft, quantity: 1 }); s.wallet.retrieve = async () => ({ id: 'lsrq_test', amount: 1, currency: 'usd', status: 'approved', shared_payment_token: { id: 'spt_secret' } });
  await processWatch(s.store, s.watch.id, s.wallet); assert.equal(s.store.get(s.watch.id)!.status, 'needs_attention'); assert.equal(s.counts().paid, 0);
 } finally { s.store.db.close(); }
});
test('lost payment response retains purchase identity and reservation for an idempotent retry', async () => {
 const s = setup(); try {
  const ids: string[] = []; let calls = 0;
  s.wallet.pay = async w => { ids.push(w.id); if (++calls === 1) throw new WatchError('Temporary outage', 502); return { id: 'pi_same', status: 'succeeded', amount: w.amountCents, currency: 'usd', livemode: false }; };
  addStock(s.store, { ...draft, quantity: 1 }); s.approve(); await processWatch(s.store, s.watch.id, s.wallet);
  assert.equal(s.store.get(s.watch.id)!.status, 'purchasing'); s.ready(); await processWatch(s.store, s.watch.id, s.wallet);
  assert.equal(s.store.get(s.watch.id)!.status, 'purchased'); assert.deepEqual(ids, [s.watch.id, s.watch.id]); assert.equal(s.counts().created, 1);
 } finally { s.store.db.close(); }
});
test('Stripe adapter rejects live keys and unapproved tokens, uses a stable idempotency key, returns no client secret', async () => {
 const s = setup(); const originalFetch = globalThis.fetch; const key = process.env.STRIPE_SECRET_KEY, network = process.env.NETWORK_ID;
 try {
  const w = s.store.get(s.watch.id)!; w.spendRequestId = 'lsrq_test';
  const sr: SpendRequest = { id: 'lsrq_test', amount: 1999, currency: 'usd', status: 'approved', shared_payment_token: { id: 'spt_secret' } };
  process.env.STRIPE_SECRET_KEY = 'sk_live_invalid'; process.env.NETWORK_ID = 'profile_test_example';
  await assert.rejects(linkWallet.pay(w, sr), /test key/);
  process.env.STRIPE_SECRET_KEY = 'sk_test_mock';
  await assert.rejects(linkWallet.pay(w, { ...sr, status: 'pending_approval' }), /approval/);
  const idempotency: string[] = [];
  globalThis.fetch = async (_url, init) => { idempotency.push((init!.headers as Record<string,string>)['Idempotency-Key']); const body = new URLSearchParams(String(init!.body)); assert.equal(body.get('amount'), '1999'); assert.equal(body.get('payment_method_data[shared_payment_granted_token]'), 'spt_secret'); return new Response(JSON.stringify({ id: 'pi_mock', status: 'succeeded', amount: 1999, currency: 'usd', livemode: false, client_secret: 'never_expose' }), { status: 200 }); };
  const result = await linkWallet.pay(w, sr); await linkWallet.pay(w, sr);
  assert.equal(idempotency[0], idempotency[1]); assert.ok(!JSON.stringify(result).includes('never_expose'));
 } finally { globalThis.fetch = originalFetch; if (key === undefined) delete process.env.STRIPE_SECRET_KEY; else process.env.STRIPE_SECRET_KEY = key; if (network === undefined) delete process.env.NETWORK_ID; else process.env.NETWORK_ID = network; s.store.db.close(); }
});
test('only HTTPS Link approval URLs are exposed', () => { assert.equal(safeApprovalUrl('https://evil.example/approve'), undefined); assert.equal(safeApprovalUrl('javascript:alert(1)'), undefined); assert.equal(safeApprovalUrl('https://app.link.com/activity/approve/lsrq_test'), 'https://app.link.com/activity/approve/lsrq_test'); });

test('purchase instructions and stock reservations survive database reopen and leases exclude another worker', async () => {
 const { mkdtempSync, rmSync } = await import('node:fs');
 const { tmpdir } = await import('node:os');
 const { join } = await import('node:path');
 const dir = mkdtempSync(join(tmpdir(), 'commerce-watch-'));
 try {
  const path = join(dir, 'state.sqlite'); const first = new WatchStore(path); setStock(first, draft, 0);
  const watch = first.create('buyer', draft); addStock(first, { ...draft, quantity: 1 }); first.reserve(watch); first.db.close();
  const second = new WatchStore(path), third = new WatchStore(path);
  try {
   const restored = second.get(watch.id)!; assert.equal(restored.reserved, true); assert.equal(restored.status, 'requesting_approval');
   assert.equal(second.availability(second.products().find(p => p.id === draft.productId)!).find(v => v.color === 'Navy')!.available, 0);
   assert.equal(second.claim(watch.id), true); assert.equal(third.claim(watch.id), false); second.release(watch.id); assert.equal(third.claim(watch.id), true);
  } finally { second.db.close(); third.db.close(); }
 } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('an uncertain payment followed by Link expiry remains reserved for review and blocks another purchase', async () => {
 const s = setup(); try {
  addStock(s.store, { ...draft, quantity: 1 }); s.approve();
  s.wallet.pay = async () => { throw new WatchError('Connection lost after submission', 502); };
  await processWatch(s.store, s.watch.id, s.wallet);
  s.ready(); s.wallet.retrieve = async () => ({ id: 'lsrq_test', status: 'expired', amount: 1999, currency: 'usd' });
  await processWatch(s.store, s.watch.id, s.wallet);
  assert.equal(s.store.get(s.watch.id)!.status, 'needs_attention');
  assert.equal(s.store.get(s.watch.id)!.reserved, true);
  assert.throws(() => s.store.create('buyer', draft), /already/);
 } finally { s.store.db.close(); }
});


test('wallet log records CLI operations and the Stripe request before payment, without credentials', async () => {
 const s = setup(); try {
  addStock(s.store, { ...draft, quantity: 1 });
  await processWatch(s.store, s.watch.id, s.wallet);
  let w = s.store.get(s.watch.id)!;
  const create = w.events.find(e => e.label === 'Link: create test spend request')!;
  const createRequest = create.request as { transport: string; args: string[] };
  assert.equal(createRequest.transport, 'Link CLI');
  assert.ok(createRequest.args.includes('--no-request-approval'));
  assert.ok(createRequest.args.includes('--test'));
  assert.ok(w.events.some(e => e.label === 'Link: request customer approval'));
  const readCount = w.events.filter(e => e.label === 'Link: retrieve spend request').length;
  s.ready(); await processWatch(s.store, s.watch.id, s.wallet);
  assert.equal(s.store.get(w.id)!.events.filter(e => e.label === 'Link: retrieve spend request').length, readCount);
  s.wallet.pay = async watch => {
   const pending = s.store.get(watch.id)!.events.find(e => e.label === 'Stripe: confirm test PaymentIntent')!;
   assert.deepEqual(pending.response, { state: 'in_progress' });
   const request = pending.request as any;
   assert.equal(request.method, 'POST');
   assert.equal(request.url, 'https://api.stripe.com/v1/payment_intents');
   assert.equal(request.body['payment_method_data[shared_payment_granted_token]'], '[redacted]');
   assert.equal(request.body['automatic_payment_methods[allow_redirects]'], 'never');
   assert.equal(request.headers.Authorization, undefined);
   return { id: 'pi_logged', status: 'succeeded', amount: watch.amountCents, currency: 'usd', livemode: false };
  };
  s.approve(); s.ready(); await processWatch(s.store, w.id, s.wallet);
  w = s.store.get(w.id)!;
  assert.equal(w.status, 'purchased');
  assert.ok(!JSON.stringify(publicWatch(w)).includes('spt_secret_value'));
  assert.ok(w.events.some(e => e.label === 'Stripe: confirm test PaymentIntent' && (e.response as any).status === 'succeeded'));
 } finally { s.store.db.close(); }
});



test('limited drop stays sold out across demos and only the selected owner watch is released', async () => {
 const store = new WatchStore(':memory:');
 const limited = { productId: 'merch-limited-001', model: '', color: 'Black', quantity: 1, maxTotalCents: 2999, expiresDays: 7 };
 let created = 0, paid = 0, approved = false;
 const requests = new Map<string, { amount: number }>();
 const wallet: WalletAdapter = {
  async create(w) { created++; const id = `lsrq_${w.id.replaceAll('-', '')}`; requests.set(id, { amount: w.amountCents }); return { id, status: 'created', amount: w.amountCents, currency: 'usd' }; },
  async requestApproval(id) { return { approval_url: `https://app.link.com/approve/${id}` }; },
  async retrieve(id) { return { id, status: approved ? 'approved' : 'pending_approval', amount: requests.get(id)!.amount, currency: 'usd', ...(approved ? { shared_payment_token: { id: 'spt_private' } } : {}) }; },
  async pay(w) { paid++; return { id: 'pi_limited', status: 'succeeded', amount: w.amountCents, currency: 'usd', livemode: false }; },
  async cancel() {},
 };
 const available = () => store.products().find(p => p.id === limited.productId)!.availability[0].available;
 try {
  assert.equal(available(), 0);
  assert.equal(store.products().find(p => p.id === 'bag-classic-001')!.availability.find(v => v.color === 'Navy')!.available, 10);
  const a = store.create('buyer-a', limited), b = store.create('buyer-b', limited);
  await processWatch(store, a.id, wallet); await processWatch(store, b.id, wallet); assert.equal(created, 0);
  assert.throws(() => store.releaseLimitedDrop(a.id, 'buyer-b'), /not found/);
  assert.throws(() => store.releaseLimitedDrop('unknown', 'buyer-a'), /not found/);
  assert.equal(store.claim(b.id), true); assert.throws(() => store.releaseLimitedDrop(b.id, 'buyer-b'), /updating/); store.release(b.id);
  const released = store.releaseLimitedDrop(a.id, 'buyer-a');
  assert.equal(released.status, 'requesting_approval'); assert.equal(released.reserved, true); assert.equal(available(), 0);
  assert.equal(store.get(b.id)!.status, 'watching');
  assert.equal(store.releaseLimitedDrop(a.id, 'buyer-a').events.filter(e => e.label === 'Limited edition restocked (simulated)').length, 1);
  await processWatch(store, a.id, wallet); assert.equal(created, 1); assert.equal(paid, 0);
  approved = true; const pending = store.get(a.id)!; pending.nextAttempt = 0; store.save(pending); await processWatch(store, a.id, wallet);
  assert.equal(store.get(a.id)!.status, 'purchased'); assert.equal(paid, 1); assert.equal(available(), 0);
  assert.equal(store.releaseLimitedDrop(a.id, 'buyer-a').status, 'purchased'); assert.equal(paid, 1);
  const next = store.create('buyer-a', limited); await processWatch(store, next.id, wallet); assert.equal(store.get(next.id)!.status, 'watching'); assert.equal(created, 1);
  await cancelWatch(store, b.id, 'buyer-b', wallet); assert.equal(available(), 0);
  assert.ok(!JSON.stringify(publicWatch(store.get(a.id)!)).includes('spt_private'));
 } finally { store.db.close(); }
});

test('limited-drop expiry/cancellation never leaves stock available for the next run', async () => {
 const store = new WatchStore(':memory:');
 const limited = { productId: 'merch-limited-001', model: '', color: 'Black', quantity: 2, maxTotalCents: 5998, expiresDays: 7 };
 const wallet: WalletAdapter = {
  async create() { throw new Error('No Link call expected'); }, async requestApproval() { throw new Error('No Link call expected'); },
  async retrieve() { throw new Error('No Link call expected'); }, async pay() { throw new Error('No payment expected'); }, async cancel() {},
 };
 try {
  const expired = store.create('expired-buyer', limited); expired.expiresAt = Date.now()-1; store.save(expired);
  assert.throws(() => store.releaseLimitedDrop(expired.id, 'expired-buyer'), /no longer/);
  await processWatch(store, expired.id, wallet); assert.equal(store.get(expired.id)!.status, 'expired');
  const active = store.create('buyer', limited); store.releaseLimitedDrop(active.id, 'buyer'); await cancelWatch(store, active.id, 'buyer', wallet);
  assert.equal(store.get(active.id)!.reserved, false);
  assert.equal(store.products().find(p => p.id === limited.productId)!.availability[0].available, 0);
  assert.equal(store.create('buyer', limited).status, 'watching');
  const normal = store.create('normal-buyer', draft); assert.throws(() => store.releaseLimitedDrop(normal.id, 'normal-buyer'), /limited-edition/);
 } finally { store.db.close(); }
});
