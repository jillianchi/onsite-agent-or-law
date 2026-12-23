import { getWatchStore, publicWatch, WatchError } from '@/src/lib/watch-store';
import { cancelWatch } from '@/src/lib/watch-worker';
import { walletConfig } from '@/src/lib/link-wallet';
import { ownerFor, requireLocalMutation, readBody, jsonFor, errorResponse } from '@/src/lib/watch-http';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export async function GET(request: Request) {
  const owner = ownerFor(request);
  try {
    const store = getWatchStore();
    return jsonFor(owner, { watches: store.list(owner).map(publicWatch), products: store.products(), workerActive: store.workerActive() });
  } catch (error) { return errorResponse(owner, error); }
}
export async function POST(request: Request) {
  const owner = ownerFor(request);
  try {
    requireLocalMutation(request);
    const store = getWatchStore();
    if (!(await walletConfig()).ready) throw new WatchError('Sign in to the local Link CLI and configure the Stripe sandbox first.', 503);
    const watch = store.create(owner, await readBody(request));
    return jsonFor(owner, { watch: publicWatch(watch) }, 201);
  } catch (error) { return errorResponse(owner, error); }
}
export async function DELETE(request: Request) {
  const owner = ownerFor(request);
  try {
    requireLocalMutation(request); const { id } = await readBody(request);
    if (typeof id !== 'string') throw new WatchError('Choose a purchase request.');
    await cancelWatch(getWatchStore(), id, owner); return jsonFor(owner, { ok: true });
  } catch (error) { return errorResponse(owner, error); }
}
