import { test } from 'node:test';
import assert from 'node:assert/strict';
import { purchaseCompletionMessage } from '../src/lib/purchase-feedback';
import type { PublicWatch, WatchStatus } from '../src/lib/watch-types';

const watch: PublicWatch = {
  id: 'confirmed-order', productId: 'merch-limited-001', productName: 'Dunder Mifflin Limited Edition Tote',
  model: '', color: 'Black', quantity: 2, maxTotalCents: 5998, amountCents: 5998,
  expiresDays: 7, createdAt: 1, updatedAt: 1, expiresAt: 2, reserved: true, events: [], status: 'purchased',
};

test('only a newly completed purchase gets an assistant closing message', () => {
  assert.equal(purchaseCompletionMessage(watch), undefined);
  assert.equal(purchaseCompletionMessage(watch, 'purchased'), undefined);
  for (const status of ['watching', 'requesting_approval', 'awaiting_approval', 'purchasing', 'needs_attention', 'declined', 'cancelled', 'expired'] as WatchStatus[]) {
    assert.equal(purchaseCompletionMessage({ ...watch, status }, 'watching'), undefined);
  }
  const message = purchaseCompletionMessage(watch, 'purchasing')!;
  assert.equal(message.role, 'assistant');
  assert.match(message.content, /2 × Dunder Mifflin Limited Edition Tote \(Black\)/);
  assert.match(message.content, /Payment is complete/);
  assert.equal(message.id, purchaseCompletionMessage(watch, 'awaiting_approval')!.id);
});


test('restock closure reflects actual email state and updates the same message after sending', () => {
  const restock = { ...watch, startedOutOfStock: true };
  const confirmation = { status: 'pending' as const, to: 'buyer@example.com', from: 'store@example.com', queuedAt: 1, attempts: 0, nextAttempt: 0 };
  const pending = purchaseCompletionMessage({ ...restock, confirmation }, 'purchasing')!;
  assert.equal(pending.content, 'Order placed. Sending email confirmation to buyer@example.com.');
  const sent = purchaseCompletionMessage({ ...restock, confirmation: { ...confirmation, status: 'sent' } }, 'purchased')!;
  assert.equal(sent.content, 'Order placed. Email confirmation sent to buyer@example.com.');
  assert.equal(sent.id, pending.id);
  assert.equal(purchaseCompletionMessage({ ...restock, confirmation: { ...confirmation, status: 'sent' } }), undefined);
  assert.equal(purchaseCompletionMessage(restock, 'purchasing')!.content, 'Order placed.');
  assert.equal(purchaseCompletionMessage({ ...restock, confirmation: { ...confirmation, status: 'needs_attention' } }, 'purchased')!.content, 'Order placed. Email confirmation needs attention.');
  assert.equal(purchaseCompletionMessage({ ...restock, confirmation: { ...confirmation, status: 'skipped' } }, 'purchased')!.content, 'Order placed.');
});
