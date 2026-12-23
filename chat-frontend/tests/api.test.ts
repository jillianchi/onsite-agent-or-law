import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sendMessage, ShoppingRequestError, shoppingErrorMessage } from '../src/lib/api';

test('quota details survive the API client and give the shopper a local reset time', async () => {
  const originalFetch = globalThis.fetch;
  const details = { code: 'free_daily_quota_exhausted' as const, resetAt: '2026-12-22T00:00:00.000Z' };
  globalThis.fetch = async () => new Response(JSON.stringify({ error: 'Daily quota exhausted.', trace: [], details }), { status: 429 });
  try {
    await assert.rejects(sendMessage('Gifts', [], 'example/shop:free'), error => {
      assert.ok(error instanceof ShoppingRequestError);
      assert.deepEqual(error.details, details);
      const text = shoppingErrorMessage(error);
      assert.match(text, /daily free usage limit/);
      assert.match(text, /Dec 22/);
      assert.doesNotMatch(text, /Invalid Date|another model/);
      return true;
    });
  } finally { globalThis.fetch = originalFetch; }
});

test('missing reset times and unrelated failures stay safe for the storefront', () => {
  for (const resetAt of [undefined, 'bad-date']) {
    assert.match(shoppingErrorMessage(new ShoppingRequestError('Quota', [], { code: 'free_daily_quota_exhausted', resetAt })), /after the daily reset/);
  }
  assert.equal(shoppingErrorMessage(new Error('secret server configuration')), 'I couldn’t complete that request. Please try again in a moment.');
});
