import { getWatchStore } from '@/src/lib/watch-store';
import { checkoutReady, updateCheckout } from '@/src/lib/direct-checkout';
import { WatchError } from '@/src/lib/watch-store';
import { ownerFor, requireLocalMutation, readBody, jsonFor, errorResponse } from '@/src/lib/watch-http';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
  const owner = ownerFor(request);
  try {
    requireLocalMutation(request);
    if (!checkoutReady()) throw new WatchError('Configure matching Stripe test keys before checkout.', 503);
    const body = await readBody(request);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new WatchError('Choose a valid checkout action.');
    const store = getWatchStore();
    if (body.action === 'create') {
      if (typeof body.requestId !== 'string') throw new WatchError('Choose a checkout request.');
      const watch = store.createCheckout(owner, body.draft, body.requestId);
      return jsonFor(owner, await updateCheckout(store, watch.id, owner, 'open'));
    }
    if (typeof body.id !== 'string' || !['open', 'verify', 'cancel'].includes(body.action)) throw new WatchError('Choose a valid checkout action.');
    return jsonFor(owner, await updateCheckout(store, body.id, owner, body.action));
  } catch (error) { return errorResponse(owner, error); }
}
