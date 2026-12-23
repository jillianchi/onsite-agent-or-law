import { WatchError } from './watch-store';

// Next.js can use localhost internally even when the browser connects to 127.0.0.1.
// Validate the browser Origin against the actual HTTP Host, not NextRequest.url.
export function requireLocalMutation(request: Request) {
  const host = request.headers.get('host');
  let target: URL;
  try { target = new URL(`http://${host || ''}`); }
  catch { throw new WatchError('Wallet demo controls are local only.', 403); }
  if (!['localhost', '127.0.0.1', '[::1]'].includes(target.hostname) || target.username || target.password || target.pathname !== '/') {
    throw new WatchError('Wallet demo controls are local only.', 403);
  }
  let origin: URL;
  try { origin = new URL(request.headers.get('origin') || ''); }
  catch { throw new WatchError('Use the controls from this demo page.', 403); }
  if (!['http:', 'https:'].includes(origin.protocol) || origin.host !== target.host
    || origin.username || origin.password || request.headers.get('sec-fetch-site') === 'cross-site') {
    throw new WatchError('Use the controls from this demo page.', 403);
  }
}
