import { walletConfig } from '@/src/lib/link-wallet';
import { checkoutReady } from '@/src/lib/direct-checkout';
import { emailConfig } from '@/src/lib/email-config';
import { ownerFor, jsonFor, errorResponse } from '@/src/lib/watch-http';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export async function GET(request: Request) {
  const owner = ownerFor(request);
  try { return jsonFor(owner, { ...await walletConfig(), email: emailConfig(), checkout: { ready: checkoutReady() } }); } catch (error) { return errorResponse(owner, error); }
}
