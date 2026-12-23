import type { PurchaseWatch, WalletConfig } from './watch-types';
import { WatchError } from './watch-store';
import { runLinkCli } from './link-cli-runner';
const cli = runLinkCli;
export const STRIPE_VERSION = '2026-09-30.preview';
export interface SpendRequest {
  id: string; status: string; amount: number; currency: string; approval_url?: string;
  livemode?: boolean; shared_payment_token?: { id: string };
}
export interface PaymentResult { id: string; status: string; amount: number; currency: string; livemode: boolean }
export interface WalletAdapter {
  create(watch: PurchaseWatch): Promise<SpendRequest>;
  requestApproval(id: string): Promise<{ approval_url?: string }>;
  retrieve(id: string): Promise<SpendRequest>;
  cancel(id: string): Promise<void>;
  pay(watch: PurchaseWatch, sr: SpendRequest): Promise<PaymentResult>;
}
function testConfig() {
  if (!process.env.STRIPE_SECRET_KEY?.startsWith('sk_test_') || !/^profile_test_[A-Za-z0-9]+$/.test(process.env.NETWORK_ID || '')) {
    throw new WatchError('Configure a Stripe test key and test profile before starting wallet purchases.', 503);
  }
}
function validId(id: string) { if (!/^lsrq_[A-Za-z0-9]+$/.test(id)) throw new WatchError('Invalid Link spend request.', 502); }
export async function walletConfig(): Promise<WalletConfig> {
  const missing: string[] = [];
  try { testConfig(); } catch { missing.push('Stripe sandbox key and test profile'); }
  let loggedIn = false;
  try { loggedIn = !!(await cli(['auth', 'status'])).authenticated; } catch { /* setup remains unavailable */ }
  if (!loggedIn) missing.push('Link CLI login');
  return { ready: !missing.length, loggedIn, missing, mode: 'test', buyer: 'Local demo uses the Link account signed in through link-cli.' };
}
export function spendRequestArgs(watch: PurchaseWatch, networkId = process.env.NETWORK_ID!) {
  return ['spend-request', 'create', '--credential-type', 'shared_payment_token', '--network-id', networkId,
      '--amount', String(watch.amountCents), '--currency', 'usd', '--test', '--no-request-approval',
      '--idempotency-key', `commerce-watch-${watch.id}`,
      '--context', `The customer asked their Dunder Mifflin shopping agent to buy ${watch.quantity} ${watch.productName} (${watch.model || 'standard'}, ${watch.color || 'standard'}) when available. Total is $${(watch.amountCents / 100).toFixed(2)}. This is a test purchase; customer approval is required before payment.`,
      '--line-item', `name:${watch.productName.replaceAll(',', ' ')},quantity:${watch.quantity},unit_amount:${watch.amountCents / watch.quantity}`,
      '--total', `type:total,display_text:Test purchase total,amount:${watch.amountCents}`];
}
export function linkRequest(args: string[]) {
  return { transport: 'Link CLI', command: 'link-cli', args: [...args, '--format', 'json'] };
}
export function stripePaymentBody(watch: PurchaseWatch, token: string) {
  return { amount: String(watch.amountCents), currency: 'usd', confirm: 'true',
    'payment_method_data[shared_payment_granted_token]': token,
    'automatic_payment_methods[enabled]': 'true', 'automatic_payment_methods[allow_redirects]': 'never',
    description: `Dunder Mifflin test order ${watch.id}`, 'metadata[link_spend_request_id]': watch.spendRequestId!, 'metadata[watch_id]': watch.id };
}
export const linkWallet: WalletAdapter = {
  async create(watch) {
    testConfig();
    const sr = await cli(spendRequestArgs(watch));
    validId(sr.id); return sr;
  },
  async requestApproval(id) { validId(id); return cli(['spend-request', 'request-approval', id]); },
  async retrieve(id) { validId(id); return cli(['spend-request', 'retrieve', id]); },
  async cancel(id) { validId(id); await cli(['spend-request', 'cancel', id]); },
  async pay(watch, sr) {
    testConfig(); validId(sr.id);
    if (sr.id !== watch.spendRequestId || sr.livemode === true || sr.amount !== watch.amountCents || sr.currency !== 'usd'
      || !sr.shared_payment_token?.id?.startsWith('spt_') || !['approved', 'succeeded', 'submitted'].includes(sr.status)) {
      throw new WatchError('Link approval or payment details do not match this purchase.', 409);
    }
    const params = new URLSearchParams(stripePaymentBody(watch, sr.shared_payment_token.id));
    const response = await fetch('https://api.stripe.com/v1/payment_intents', { method: 'POST',
      headers: { Authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}`, 'Content-Type': 'application/x-www-form-urlencoded',
        'Stripe-Version': STRIPE_VERSION, 'Idempotency-Key': `commerce-watch-payment-${watch.id}` }, body: params, signal: AbortSignal.timeout(30000) });
    const pi = await response.json();
    if (!response.ok || pi.error) throw new WatchError('Stripe could not complete the test payment. The same purchase will be retried safely.', 502);
    if (pi.livemode !== false || pi.amount !== watch.amountCents || pi.currency !== 'usd') throw new WatchError('Unexpected Stripe payment response.', 502);
    return { id: pi.id, status: pi.status, amount: pi.amount, currency: pi.currency, livemode: pi.livemode };
  },
};
export function safeApprovalUrl(value?: string) {
  try { const url = new URL(value || ''); return url.protocol === 'https:' && url.hostname === 'app.link.com' ? url.href : undefined; }
  catch { return undefined; }
}
