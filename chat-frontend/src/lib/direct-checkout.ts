import { WatchError, WatchStore, terminal, publicWatch } from './watch-store';
import { STRIPE_VERSION } from './link-wallet';
import type { PurchaseWatch } from './watch-types';
import type { PaymentData } from './types';

export interface CheckoutIntent {
  id: string; status: string; amount: number; currency: string; livemode: boolean;
  metadata: { purchase_id?: string }; client_secret?: string;
}
export interface CheckoutAdapter {
  create(watch: PurchaseWatch): Promise<CheckoutIntent>;
  retrieve(id: string): Promise<CheckoutIntent>;
  cancel(id: string): Promise<CheckoutIntent>;
}
export function checkoutReady() {
  return !!process.env.STRIPE_SECRET_KEY?.startsWith('sk_test_') && !!process.env.NEXT_PUBLIC_STRIPE_PK?.startsWith('pk_test_');
}
export function checkoutBody(w: PurchaseWatch) {
  return { amount: String(w.amountCents), currency: 'usd', 'automatic_payment_methods[enabled]': 'true',
    'automatic_payment_methods[allow_redirects]': 'never', 'metadata[purchase_id]': w.id,
    description: `Dunder Mifflin order ${w.id}` };
}
async function stripeRequest(path: string, method: string, body?: Record<string, string>, key?: string): Promise<CheckoutIntent> {
  if (!process.env.STRIPE_SECRET_KEY?.startsWith('sk_test_')) throw new WatchError('Configure a Stripe test key before checkout.', 503);
  const response = await fetch(`https://api.stripe.com/v1/${path}`, { method,
    headers: { Authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}`, 'Stripe-Version': STRIPE_VERSION,
      ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}), ...(key ? { 'Idempotency-Key': key } : {}) },
    body: body ? new URLSearchParams(body) : undefined, signal: AbortSignal.timeout(30000) });
  const pi = await response.json();
  if (!response.ok || pi.error) throw new WatchError('Stripe could not update this checkout. Please try again.', 502);
  return pi;
}
function intentPath(id: string) {
  if (!/^pi_[A-Za-z0-9]+$/.test(id)) throw new WatchError('Invalid payment reference.', 409);
  return `payment_intents/${id}`;
}
export const stripeCheckout: CheckoutAdapter = {
  create: w => stripeRequest('payment_intents', 'POST', checkoutBody(w), `commerce-direct-${w.id}`),
  retrieve: id => stripeRequest(intentPath(id), 'GET'),
  cancel: id => stripeRequest(`${intentPath(id)}/cancel`, 'POST', {}, `commerce-direct-cancel-${id}`),
};
function summary(pi: CheckoutIntent) {
  return { id: pi.id, status: pi.status, amount: pi.amount, currency: pi.currency, livemode: pi.livemode };
}
function validate(w: PurchaseWatch, pi: CheckoutIntent) {
  if (!/^pi_[A-Za-z0-9]+$/.test(pi.id) || (w.paymentIntentId && pi.id !== w.paymentIntentId)
    || pi.livemode !== false || pi.amount !== w.amountCents || pi.currency !== 'usd' || pi.metadata?.purchase_id !== w.id) {
    throw new WatchError('Payment details do not match this order. The payment needs review.', 409);
  }
}
async function attempt(store: WatchStore, w: PurchaseWatch, label: string, request: unknown, action: () => Promise<CheckoutIntent>) {
  const entry = { at: Date.now(), label, request, response: { state: 'in_progress' } as unknown };
  w.events.push(entry); store.save(w);
  try { const pi = await action(); validate(w, pi); entry.response = summary(pi); store.save(w); return pi; }
  catch (error) { entry.response = { error: error instanceof WatchError ? error.message : 'Unable to reach Stripe. Retry this checkout to check its status.' }; store.save(w); throw error; }
}
/** Always reconcile on the server. Client callbacks never mark an order paid. */
export async function updateCheckout(store: WatchStore, id: string, owner: string | undefined,
  action: 'open' | 'verify' | 'cancel' | 'reconcile', adapter: CheckoutAdapter = stripeCheckout) {
  const initial = store.get(id);
  if (!initial || (owner !== undefined && initial.owner !== owner) || initial.checkoutMode !== 'direct') throw new WatchError('Checkout not found.', 404);
  if (!store.claim(id)) throw new WatchError('Checkout is updating. Try again in a moment.', 409, 'checkout_busy');
  try {
    const w = store.get(id)!;
    if (terminal(w.status)) return { watch: publicWatch(w) };
    try {
      let pi: CheckoutIntent | undefined;
      if (!w.paymentIntentId) {
        if (!w.paymentStartedAt && action === 'reconcile') {
          if (w.expiresAt <= Date.now()) store.finish(w, 'expired', true);
          return { watch: publicWatch(w) };
        }
        if (w.paymentStartedAt && Date.now() - w.paymentStartedAt > 23 * 3600000) throw new WatchError('Checkout needs payment review before retrying.', 409);
        w.paymentStartedAt ??= Date.now(); store.save(w);
        pi = await attempt(store, w, 'Stripe: create PaymentIntent for inline checkout',
          { transport: 'HTTP', method: 'POST', url: 'https://api.stripe.com/v1/payment_intents', headers: { 'Stripe-Version': STRIPE_VERSION, 'Idempotency-Key': `commerce-direct-${w.id}` }, body: checkoutBody(w) },
          () => adapter.create(w));
        w.paymentIntentId = pi.id; store.save(w);
      } else {
        pi = await adapter.retrieve(w.paymentIntentId); validate(w, pi);
        if (action !== 'reconcile' || w.paymentStatus !== pi.status) {
          w.events.push({ at: Date.now(), label: 'Stripe: retrieve PaymentIntent and verify order',
            request: { transport: 'HTTP', method: 'GET', url: `https://api.stripe.com/v1/payment_intents/${w.paymentIntentId}` }, response: summary(pi) });
          store.save(w);
        }
      }
      w.paymentStatus = pi.status; w.error = undefined;
      if (pi.status === 'succeeded') { store.finish(w, 'purchased'); return { watch: publicWatch(w) }; }
      if (pi.status === 'canceled') { store.finish(w, 'cancelled', true); return { watch: publicWatch(w) }; }
      if ((action === 'cancel' || w.expiresAt <= Date.now()) && pi.status !== 'processing') {
        pi = await attempt(store, w, 'Stripe: cancel unfinished checkout',
          { transport: 'HTTP', method: 'POST', url: `https://api.stripe.com/v1/payment_intents/${pi.id}/cancel` }, () => adapter.cancel(pi!.id));
        w.paymentStatus = pi.status;
        if (pi.status === 'succeeded') store.finish(w, 'purchased');
        else if (pi.status === 'canceled') store.finish(w, action === 'cancel' ? 'cancelled' : 'expired', true);
        else throw new WatchError('Payment outcome needs review before releasing stock.', 409);
        return { watch: publicWatch(w) };
      }
      store.save(w);
      let paymentData: PaymentData | undefined;
      if (action === 'open' && ['requires_payment_method', 'requires_confirmation', 'requires_action'].includes(pi.status)) {
        if (!pi.client_secret) throw new WatchError('Stripe did not return a checkout session. Try again.', 502);
        paymentData = { clientSecret: pi.client_secret, paymentIntentId: pi.id, amount: w.amountCents / 100, currency: 'usd' };
      }
      return { watch: publicWatch(w), ...(paymentData ? { paymentData } : {}) };
    } catch (error) {
      w.error = error instanceof WatchError ? error.message : 'Unable to check payment. Please try again; your checkout is saved.';
      if (error instanceof WatchError && error.status === 409) store.finish(w, 'needs_attention'); else store.save(w);
      throw error instanceof WatchError ? error : new WatchError(w.error, 502);
    }
  } finally { store.release(id); }
}
