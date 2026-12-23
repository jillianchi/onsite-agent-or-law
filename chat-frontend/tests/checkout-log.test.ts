import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkoutEventsSince, snapshotCheckoutEvents } from '../src/lib/checkout-log';
import type { PublicWatch } from '../src/lib/watch-types';
const watch: PublicWatch = { id: 'old-order', productId: 'merch-limited-001', productName: 'Limited Tote', model: '', color: 'Black', quantity: 1, maxTotalCents: 2999, amountCents: 2999, expiresDays: 7, createdAt: 1, updatedAt: 1, expiresAt: 2, reserved: false, status: 'watching', events: [{ at: 1, label: 'Old purchase instructions' }] };

test('refresh and New chat baseline hide old logs while preserving watches and new events', () => {
  const baseline = snapshotCheckoutEvents([watch]);
  assert.deepEqual(checkoutEventsSince([watch], null), []);
  assert.deepEqual(checkoutEventsSince([watch], baseline), []);
  const updated = { ...watch, events: [...watch.events, { at: 2, label: 'Restocked now', request: { operation: 'release_limited_drop' } }] };
  const recent = checkoutEventsSince([updated], baseline);
  assert.equal(recent[0].id, watch.id);
  assert.deepEqual(recent[0].events, [updated.events[1]]);
  assert.equal(updated.events.length, 2);
  assert.equal(watch.events.length, 1);
  assert.deepEqual(checkoutEventsSince([updated], snapshotCheckoutEvents([updated])), []);
  assert.equal(checkoutEventsSince([{ ...watch, id: 'new-watch' }], baseline).length, 1);
});

test('a response completed after page load appears without replaying earlier events', () => {
  const pending = { ...watch, events: [...watch.events, { at: 2, label: 'Link request', request: { operation: 'create' }, response: { state: 'in_progress' } }] };
  const baseline = snapshotCheckoutEvents([pending]);
  pending.events[1].response = { state: 'done' };
  assert.deepEqual(checkoutEventsSince([pending], baseline)[0].events, [pending.events[1]]);
});
