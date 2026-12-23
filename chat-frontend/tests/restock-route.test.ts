import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { POST } from '../src/app/api/restock/route';
import { getWatchStore } from '../src/lib/watch-store';

test('real restock handler reserves the selected watch once, with ownership and origin checks', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'commerce-restock-route-'));
  const oldPath = process.env.COMMERCE_DB_PATH;
  process.env.COMMERCE_DB_PATH = join(directory, 'isolated.sqlite');
  const store = getWatchStore(), owner = randomUUID();
  const watch = store.create(owner, { productId: 'merch-limited-001', model: '', color: 'Black', quantity: 1, maxTotalCents: 2999, expiresDays: 7 });
  const request = (buyer = owner, origin = 'http://localhost:3000') => new Request('http://localhost:3000/api/restock/', {
    method: 'POST', headers: { host: 'localhost:3000', origin, 'content-type': 'application/json', cookie: `commerce_demo_session=${buyer}` }, body: JSON.stringify({ watchId: watch.id }),
  });
  try {
    assert.equal((await POST(request(owner, 'http://foreign.example'))).status, 403);
    assert.equal((await POST(request(randomUUID()))).status, 404);
    assert.equal(store.get(watch.id)!.status, 'watching');
    const first = await POST(request()); assert.equal(first.status, 200);
    const result = await first.json();
    assert.equal(result.watch.status, 'requesting_approval');
    assert.equal(result.watch.reserved, true);
    assert.equal(result.watch.owner, undefined);
    const retry = await POST(request()); assert.equal(retry.status, 200);
    assert.equal(store.get(watch.id)!.events.filter(event => event.label === 'Limited edition restocked (simulated)').length, 1);
    assert.equal(store.products().find(product => product.id === 'merch-limited-001')!.availability[0].available, 0);
    assert.equal(store.get(watch.id)!.spendRequestId, undefined);
  } finally {
    store.db.close();
    if (oldPath === undefined) delete process.env.COMMERCE_DB_PATH; else process.env.COMMERCE_DB_PATH = oldPath;
    rmSync(directory, { recursive: true, force: true });
  }
});
