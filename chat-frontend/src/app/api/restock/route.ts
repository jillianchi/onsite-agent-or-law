import { getWatchStore, publicWatch, WatchError } from '@/src/lib/watch-store';
import { ownerFor, requireLocalMutation, readBody, jsonFor, errorResponse } from '@/src/lib/watch-http';
export const runtime = 'nodejs';
export async function POST(request: Request) {
  const owner = ownerFor(request);
  try {
    requireLocalMutation(request);
    const { watchId } = await readBody(request);
    if (typeof watchId !== 'string') throw new WatchError('Choose a saved watch.');
    const watch = getWatchStore().releaseLimitedDrop(watchId, owner);
    return jsonFor(owner, { watch: publicWatch(watch) });
  } catch (error) { return errorResponse(owner, error); }
}
