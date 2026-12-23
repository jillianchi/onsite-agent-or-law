import { WatchStore, terminal, WatchError } from './watch-store';
import { linkWallet, safeApprovalUrl, spendRequestArgs, linkRequest, stripePaymentBody, STRIPE_VERSION, type WalletAdapter, type SpendRequest } from './link-wallet';
import type { PurchaseWatch } from './watch-types';
import { updateCheckout } from './direct-checkout';
import { processOrderConfirmation } from './confirmation-worker';
import { orderEmail, type OrderEmailAdapter } from './order-email';

function event(w: PurchaseWatch, label: string, request?: unknown, response?: unknown) {
  w.events.push({ at: Date.now(), label, request, response });
}
// Persist actual adapter attempts before waiting; tokens/auth never enter the log.
async function walletCall<T>(store: WatchStore, w: PurchaseWatch, label: string, request: unknown,
  action: () => Promise<T>, summarize: (result: T) => unknown): Promise<T> {
  const entry = { at: Date.now(), label, request, response: { state: 'in_progress' } as unknown };
  w.events.push(entry); store.save(w);
  try { const result = await action(); entry.response = summarize(result); store.save(w); return result; }
  catch (error) { entry.response = { error: error instanceof WatchError ? error.message : 'Operation failed; credentials omitted.' }; store.save(w); throw error; }
}
export async function processWatch(store: WatchStore, id: string, wallet: WalletAdapter = linkWallet) {
  if (!store.claim(id)) return;
  try {
    const w = store.get(id);
    if (!w || w.checkoutMode === 'direct' || terminal(w.status) || w.nextAttempt > Date.now()) return;
    if (w.expiresAt <= Date.now() && w.status !== 'purchasing') {
      if (w.spendRequestId) await walletCall(store, w, 'Link: cancel expired spend request',
        linkRequest(['spend-request', 'cancel', w.spendRequestId]), () => wallet.cancel(w.spendRequestId!), () => ({ cancelled: true }));
      event(w, 'Purchase instructions expired'); store.finish(w, 'expired', true); return;
    }
    try {
      if (w.status === 'watching') {
        const product = store.products().find(p => p.id === w.productId)!;
        const currentTotal = Math.round(product.price * 100) * w.quantity;
        if (currentTotal > w.maxTotalCents) return;
        w.amountCents = currentTotal;
        if (!store.reserve(w)) return;
        event(w, 'Stock available; reserved selected variant', { productId: w.productId, model: w.model, color: w.color, quantity: w.quantity }, { totalCents: w.amountCents });
        store.save(w);
      }
      if (w.status === 'requesting_approval') {
        if (!w.spendRequestId) {
          const sr = await walletCall(store, w, 'Link: create test spend request',
            linkRequest(spendRequestArgs(w, '[configured test profile]')),
            () => wallet.create(w), sr => ({ id: sr.id, status: sr.status, amount: sr.amount, currency: sr.currency, approval_url: safeApprovalUrl(sr.approval_url) }));
          w.spendRequestId = sr.id;
          w.approvalUrl = safeApprovalUrl(sr.approval_url);
          if (['pending_approval', 'approved', 'succeeded', 'submitted'].includes(sr.status)) w.status = 'awaiting_approval';
          store.save(w);
        }
        if (w.status === 'requesting_approval') {
          const result = await walletCall(store, w, 'Link: request customer approval',
            linkRequest(['spend-request', 'request-approval', w.spendRequestId]),
            () => wallet.requestApproval(w.spendRequestId!), result => ({ approval_url: safeApprovalUrl(result.approval_url) }));
          w.approvalUrl = safeApprovalUrl(result.approval_url);
          w.status = 'awaiting_approval'; w.error = undefined;
          store.save(w);
        }
      }
      if (w.status === 'awaiting_approval' || w.status === 'purchasing') {
        if (w.status === 'purchasing' && Date.now() - (w.paymentStartedAt ?? w.updatedAt) > 23 * 3600000) {
          w.error = 'Payment outcome needs reconciliation before retrying.'; store.finish(w, 'needs_attention'); return;
        }
        let sr: SpendRequest;
        try { sr = await wallet.retrieve(w.spendRequestId!); }
        catch (error) {
          const last = w.events[w.events.length - 1];
          if (last?.label !== 'Link: retrieve spend request failed' && w.error === undefined) {
            event(w, 'Link: retrieve spend request failed', linkRequest(['spend-request', 'retrieve', w.spendRequestId!]), { error: 'Unable to retrieve status; the worker will retry safely.' }); store.save(w);
          }
          throw error;
        }
        const lastRead = [...w.events].reverse().find(e => e.label === 'Link: retrieve spend request');
        if (!lastRead || (lastRead.response as { status?: string })?.status !== sr.status) {
          event(w, 'Link: retrieve spend request', linkRequest(['spend-request', 'retrieve', w.spendRequestId!]),
            { id: sr.id, status: sr.status, amount: sr.amount, currency: sr.currency, shared_payment_token: sr.shared_payment_token ? '[redacted]' : undefined });
          store.save(w);
        }
        if (sr.id !== w.spendRequestId || sr.amount !== w.amountCents || sr.currency !== 'usd' || sr.livemode === true) {
          throw new WatchError('Link request details changed; this purchase needs review.', 409);
        }
        w.approvalUrl = safeApprovalUrl(sr.approval_url) ?? w.approvalUrl;
        if (['declined', 'denied', 'rejected', 'cancelled', 'canceled', 'expired'].includes(sr.status)) {
          if (w.status === 'purchasing') { w.error = 'The payment outcome needs review; stock remains reserved.'; store.finish(w, 'needs_attention'); return; }
          event(w, 'Link approval ended', undefined, { id: sr.id, status: sr.status });
          store.finish(w, sr.status === 'expired' ? 'expired' : 'declined', true); return;
        }
        if (sr.shared_payment_token?.id && ['approved', 'succeeded', 'submitted'].includes(sr.status)) {
          if (w.status !== 'purchasing') {
            event(w, 'Link approval received; payment credential stays on the server', undefined, { id: sr.id, status: sr.status, shared_payment_token: '[redacted]' });
            w.status = 'purchasing'; w.paymentStartedAt = Date.now(); store.save(w);
          }
          const pi = await walletCall(store, w, 'Stripe: confirm test PaymentIntent',
            { transport: 'HTTP', method: 'POST', url: 'https://api.stripe.com/v1/payment_intents',
              headers: { 'Stripe-Version': STRIPE_VERSION, 'Content-Type': 'application/x-www-form-urlencoded', 'Idempotency-Key': `commerce-watch-payment-${w.id}` },
              body: stripePaymentBody(w, '[redacted]') },
            () => wallet.pay(w, sr), pi => ({ id: pi.id, status: pi.status, amount: pi.amount, currency: pi.currency, livemode: pi.livemode }));
          w.paymentIntentId = pi.id; w.paymentStatus = pi.status;
          if (pi.status === 'succeeded') { w.error = undefined; store.finish(w, 'purchased'); return; }
          w.error = 'Payment requires attention. No order has been confirmed.'; store.finish(w, 'needs_attention'); return;
        }
      }
      w.error = undefined; w.nextAttempt = Date.now() + 5000; store.save(w);
    } catch (error) {
      const message = error instanceof WatchError ? error.message : 'The wallet step failed. The worker will retry safely.';
      if (w.error !== message) event(w, 'Wallet step needs attention', undefined, { error: message });
      w.error = message; w.nextAttempt = Date.now() + 30000;
      if (error instanceof WatchError && error.status === 409) store.finish(w, 'needs_attention');
      else store.save(w);
    }
  } finally { store.release(id); }
}
export async function tick(store: WatchStore, wallet: WalletAdapter = linkWallet, email: OrderEmailAdapter = orderEmail) {
  store.heartbeat();
  for (const watch of store.list()) {
    if (!terminal(watch.status)) {
      try {
        if (watch.checkoutMode === 'direct') await updateCheckout(store, watch.id, undefined, 'reconcile');
        else await processWatch(store, watch.id, wallet);
      } catch { /* A failed cancellation/expired request is retried next tick. */ }
    }
    const completed = store.get(watch.id);
    if (completed?.status === 'purchased' && completed.confirmation?.status === 'pending') {
      try { await processOrderConfirmation(store, watch.id, email); } catch { /* Durable email state is retried independently of payment. */ }
    }
    store.heartbeat();
  }
}
export async function cancelWatch(store: WatchStore, id: string, owner: string, wallet: WalletAdapter = linkWallet) {
  if (store.get(id)?.checkoutMode === 'direct') { await updateCheckout(store, id, owner, 'cancel'); return; }
  if (!store.claim(id)) throw new WatchError('This request is being updated. Try cancelling again in a moment.', 409);
  try {
    const w = store.get(id);
    if (!w || w.owner !== owner) throw new WatchError('Purchase request not found.', 404);
    if (w.status === 'cancelled') return;
    if (w.status === 'purchasing' || w.paymentIntentId || w.status === 'purchased' || w.status === 'needs_attention') throw new WatchError('This purchase requires payment review before cancellation.', 409);
    if (w.spendRequestId) await walletCall(store, w, 'Link: cancel spend request',
      linkRequest(['spend-request', 'cancel', w.spendRequestId]), () => wallet.cancel(w.spendRequestId!), () => ({ cancelled: true }));
    event(w, 'Customer cancelled purchase instructions'); store.finish(w, 'cancelled', true);
  } finally { store.release(id); }
}
