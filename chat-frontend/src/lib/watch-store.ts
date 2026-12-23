import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, chmodSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { LIMITED_DROP_PRODUCT_ID } from './demo-inventory';
import catalog from '../data/catalog.json';
import { newOrderConfirmation } from './email-config';
import type { PurchaseWatch, WatchDraft, StockOption } from './watch-types';

export class WatchError extends Error {
  constructor(message: string, public status = 400, public code?: 'checkout_busy') { super(message); }
}
export function variants(product: typeof catalog.products[number]): StockOption[] {
  const options = product.options as { models?: string[]; colors?: string[] };
  return (options.models?.length ? options.models : ['']).flatMap(model =>
    (options.colors?.length ? options.colors : ['']).map(color => ({ model, color, available: 10 })));
}
export function stockKey(productId: string, model: string, color: string) { return JSON.stringify([productId, model, color]); }
export class WatchStore {
  db: DatabaseSync;
  constructor(path = process.env.COMMERCE_DB_PATH || resolve(process.cwd(), '.local-commerce/state.sqlite')) {
    if (path !== ':memory:') { mkdirSync(dirname(path), { recursive: true, mode: 0o700 }); }
    this.db = new DatabaseSync(path);
    if (path !== ':memory:') chmodSync(path, 0o600);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS inventory (variant TEXT PRIMARY KEY, available INTEGER NOT NULL CHECK(available >= 0));
      CREATE TABLE IF NOT EXISTS watches (id TEXT PRIMARY KEY, owner TEXT NOT NULL, data TEXT NOT NULL, lease_until INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS worker (id INTEGER PRIMARY KEY, heartbeat INTEGER);`);
    const insert = this.db.prepare('INSERT OR IGNORE INTO inventory VALUES (?, ?)');
    for (const product of catalog.products) for (const option of variants(product)) {
      // The limited edition item always starts sold out.
      insert.run(stockKey(product.id, option.model, option.color), product.id === LIMITED_DROP_PRODUCT_ID ? 0 : 10);
    }
  }
  transaction<T>(action: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = action(); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  availability(product: typeof catalog.products[number]) {
    return variants(product).map(option => ({ ...option, available: Number(this.db.prepare('SELECT available FROM inventory WHERE variant=?').get(stockKey(product.id, option.model, option.color))?.available ?? 0) }));
  }
  products() { return catalog.products.map(product => ({ ...product, availability: this.availability(product) })); }
  get(id: string): PurchaseWatch | undefined {
    const row = this.db.prepare('SELECT data FROM watches WHERE id=?').get(id);
    return row ? JSON.parse(String(row.data)) : undefined;
  }
  list(owner?: string): PurchaseWatch[] {
    const rows = owner ? this.db.prepare('SELECT data FROM watches WHERE owner=? ORDER BY rowid DESC').all(owner) : this.db.prepare('SELECT data FROM watches ORDER BY rowid').all();
    return rows.map(row => JSON.parse(String(row.data)));
  }
  save(watch: PurchaseWatch) {
    watch.updatedAt = Date.now();
    this.db.prepare('INSERT INTO watches(id, owner, data) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').run(watch.id, watch.owner, JSON.stringify(watch));
  }
  create(owner: string, value: unknown) {
    const draft = validateDraft(value);
    const product = catalog.products.find(p => p.id === draft.productId)!;
    const now = Date.now();
    const watch: PurchaseWatch = { ...draft, id: randomUUID(), owner, productName: product.name,
      status: 'watching', createdAt: now, updatedAt: now, expiresAt: now + draft.expiresDays * 86400000,
      amountCents: Math.round(product.price * 100) * draft.quantity, reserved: false, nextAttempt: 0,
      events: [{ at: now, label: 'Customer saved purchase instructions', response: { ...draft, approval: 'Required before every purchase', mode: 'test' } }] };
    return this.transaction(() => {
      if (this.list(owner).some(w => (w.status === 'needs_attention' || !terminal(w.status)) && w.productId === draft.productId && w.model === draft.model && w.color === draft.color)) {
        throw new WatchError('You already have an active purchase request for this item.');
      }
      if (this.list(owner).filter(w => w.status === 'needs_attention' || !terminal(w.status)).length >= 10) throw new WatchError('Cancel an existing request before adding another.');
      watch.startedOutOfStock = (this.availability(product).find(option => option.model === draft.model && option.color === draft.color)?.available ?? 0) < draft.quantity;
      this.save(watch); return watch;
    });
  }
  createCheckout(owner: string, value: unknown, requestId: string) {
    if (!/^[0-9a-f-]{36}$/.test(requestId)) throw new WatchError('Invalid checkout request.');
    const draft = validateDraft(value);
    return this.transaction(() => {
      const previous = this.list(owner).find(w => w.checkoutRequestId === requestId);
      if (previous) {
        if (JSON.stringify(validateDraft(previous)) !== JSON.stringify(draft)) throw new WatchError('Checkout details changed. Start a new checkout.', 409);
        return previous;
      }
      const product = catalog.products.find(p => p.id === draft.productId)!;
      if (this.list(owner).some(w => (w.status === 'needs_attention' || !terminal(w.status)) && w.productId === draft.productId && w.model === draft.model && w.color === draft.color)) throw new WatchError('You already have an active purchase request for this item.');
      if (this.list(owner).filter(w => w.status === 'needs_attention' || !terminal(w.status)).length >= 10) throw new WatchError('Cancel an existing request before adding another.');
      const amountCents = Math.round(product.price * 100) * draft.quantity;
      if (product.id === LIMITED_DROP_PRODUCT_ID) throw new WatchError('This item is sold out. Choose Buy when available.', 409);
      const stock = this.db.prepare('UPDATE inventory SET available=available-? WHERE variant=? AND available>=?').run(draft.quantity, stockKey(draft.productId, draft.model, draft.color), draft.quantity);
      if (!stock.changes) throw new WatchError('This item just sold out. Choose Buy when available.', 409);
      const now = Date.now();
      const watch: PurchaseWatch = { ...draft, id: randomUUID(), owner, productName: product.name,
        status: 'awaiting_payment', checkoutMode: 'direct', checkoutRequestId: requestId,
        startedOutOfStock: false, createdAt: now, updatedAt: now, expiresAt: now + 30 * 60000,
        amountCents, reserved: true, nextAttempt: 0,
        events: [{ at: now, label: 'Customer started checkout; stock reserved', response: { productId: draft.productId, quantity: draft.quantity, amount: amountCents, currency: 'usd' } }] };
      this.save(watch); return watch;
    });
  }
  claim(id: string, now = Date.now()) {
    return Number(this.db.prepare('UPDATE watches SET lease_until=? WHERE id=? AND lease_until<?').run(now + 300000, id, now).changes) === 1;
  }
  release(id: string) { this.db.prepare('UPDATE watches SET lease_until=0 WHERE id=?').run(id); }
  reserve(watch: PurchaseWatch) {
    return this.transaction(() => {
      if (watch.reserved) return true;
      if (watch.productId === LIMITED_DROP_PRODUCT_ID) return false;
      const result = this.db.prepare('UPDATE inventory SET available=available-? WHERE variant=? AND available>=?').run(watch.quantity, stockKey(watch.productId, watch.model, watch.color), watch.quantity);
      if (!result.changes) return false;
      watch.reserved = true; watch.status = 'requesting_approval'; this.save(watch); return true;
    });
  }
  finish(watch: PurchaseWatch, status: PurchaseWatch['status'], returnStock = false) {
    this.transaction(() => {
      if (returnStock && watch.reserved) {
        if (watch.productId !== LIMITED_DROP_PRODUCT_ID) this.db.prepare('UPDATE inventory SET available=available+? WHERE variant=?').run(watch.quantity, stockKey(watch.productId, watch.model, watch.color));
        watch.reserved = false;
      }
      watch.status = status;
      if (status === 'purchased' && watch.paymentStatus === 'succeeded' && watch.startedOutOfStock === true && !watch.confirmation) watch.confirmation = newOrderConfirmation();
      this.save(watch);
    });
  }
  releaseLimitedDrop(id: string, owner: string) {
    const initial = this.get(id);
    if (!initial || initial.owner !== owner) throw new WatchError('Purchase request not found.', 404);
    if (!this.claim(id)) throw new WatchError('This request is updating. Try again in a moment.', 409);
    try {
      return this.transaction(() => {
        const watch = this.get(id);
        if (!watch || watch.owner !== owner) throw new WatchError('Purchase request not found.', 404);
        if (watch.productId !== LIMITED_DROP_PRODUCT_ID) throw new WatchError('This restock control is only for the limited-edition item.');
        // Retried clicks must never allocate stock or request payment twice.
        if (watch.events.some(event => event.label === 'Limited edition restocked (simulated)')) return watch;
        if (watch.status !== 'watching' || watch.reserved || watch.expiresAt <= Date.now()) throw new WatchError('This watch is no longer waiting for a restock.', 409);
        const product = catalog.products.find(p => p.id === watch.productId)!;
        const amount = Math.round(product.price * 100) * watch.quantity;
        if (amount > watch.maxTotalCents) throw new WatchError('The current price exceeds your purchase limit.', 409);
        // Release exactly this watch's units and reserve them in the same transaction.
        // Other shoppers and subsequent demos continue to see this drop as sold out.
        const key = stockKey(watch.productId, watch.model, watch.color);
        this.db.prepare('UPDATE inventory SET available=available+? WHERE variant=?').run(watch.quantity, key);
        this.db.prepare('UPDATE inventory SET available=available-? WHERE variant=? AND available>=?').run(watch.quantity, key, watch.quantity);
        watch.amountCents = amount; watch.reserved = true; watch.status = 'requesting_approval'; watch.nextAttempt = 0;
        watch.events.push({ at: Date.now(), label: 'Limited edition restocked (simulated)',
          request: { transport: 'Local inventory', operation: 'release_limited_drop', purchaseId: watch.id, quantity: watch.quantity },
          response: { reservedForThisPurchase: watch.quantity } });
        this.save(watch); return watch;
      });
    } finally { this.release(id); }
  }
  heartbeat() { this.db.prepare('INSERT INTO worker VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET heartbeat=excluded.heartbeat').run(Date.now()); }
  workerActive() { return Date.now() - Number(this.db.prepare('SELECT heartbeat FROM worker WHERE id=1').get()?.heartbeat ?? 0) < 20000; }
}
export function terminal(status: PurchaseWatch['status']) { return ['purchased', 'cancelled', 'expired', 'declined', 'needs_attention'].includes(status); }
export function validateDraft(value: unknown): WatchDraft {
  if (!value || typeof value !== 'object') throw new WatchError('Choose a product first.');
  const d = value as WatchDraft;
  const product = catalog.products.find(p => p.id === d.productId);
  if (!product || !variants(product).some(v => v.model === d.model && v.color === d.color)) throw new WatchError('Choose a valid product and variant.');
  if (!Number.isSafeInteger(d.quantity) || d.quantity < 1 || d.quantity > 10) throw new WatchError('Quantity must be 1–10.');
  if (!Number.isSafeInteger(d.maxTotalCents) || d.maxTotalCents < Math.round(product.price * 100) * d.quantity || d.maxTotalCents > 100000) throw new WatchError('Set a total limit that covers the purchase, up to $1,000.');
  if (!Number.isSafeInteger(d.expiresDays) || d.expiresDays < 1 || d.expiresDays > 30) throw new WatchError('Choose an expiry of 1–30 days.');
  return { productId: product.id, model: d.model, color: d.color, quantity: d.quantity, maxTotalCents: d.maxTotalCents, expiresDays: d.expiresDays };
}
let store: WatchStore | undefined;
export function getWatchStore() { return store ??= new WatchStore(); }
export function publicWatch(watch: PurchaseWatch) {
  const { owner: _owner, nextAttempt: _next, ...safe } = watch; return safe;
}
