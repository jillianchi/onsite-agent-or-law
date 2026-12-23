import { getWatchStore } from '../src/lib/watch-store';
import { tick } from '../src/lib/watch-worker';
const store = getWatchStore();
let stopped = false;
process.on('SIGINT', () => { stopped = true; });
process.on('SIGTERM', () => { stopped = true; });
async function main() {
  const heartbeat = setInterval(() => { try { store.heartbeat(); } catch { /* tick will retry */ } }, 5000);
  console.log('Local test-purchase worker running. Checks inventory and Link approval every 5 seconds.');
  while (!stopped) {
    try { await tick(store); } catch { console.error('Worker check failed; retrying.'); }
    await new Promise(resolve => setTimeout(resolve, 5000));
  }
  clearInterval(heartbeat);
  store.db.close();
}
void main();
