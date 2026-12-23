import { WatchStore } from './watch-store';
import { orderEmail, OrderEmailError, receiptRequest, emailRequest, type OrderEmailAdapter } from './order-email';

export async function processOrderConfirmation(store: WatchStore, id: string, adapter: OrderEmailAdapter = orderEmail) {
  if (!store.claim(id)) return;
  try {
    const watch = store.get(id), confirmation = watch?.confirmation;
    if (!watch || watch.status !== 'purchased' || watch.paymentStatus !== 'succeeded' || !confirmation || confirmation.status !== 'pending' || confirmation.nextAttempt > Date.now()) return;
    if (watch.startedOutOfStock !== true) {
      confirmation.status = 'skipped'; confirmation.error = undefined;
      watch.events.push({ at: Date.now(), label: 'Email skipped: purchase did not start out of stock' });
      store.save(watch); return;
    }
    if (adapter.ready && !adapter.ready()) {
      confirmation.error = 'Configure RESEND_API_KEY to send the confirmation email.';
      confirmation.nextAttempt = Date.now() + 30000; store.save(watch); return;
    }
    // Resend retains idempotency keys for 24 hours. Never replay an uncertain send beyond that window.
    if (confirmation.firstSendAt && Date.now() - confirmation.firstSendAt >= 23 * 3600000) {
      confirmation.status = 'needs_attention'; confirmation.error = 'Email delivery needs review before retrying.'; store.save(watch); return;
    }
    confirmation.attempts++;
    async function record<T>(label: string, request: unknown, action: () => Promise<T>, summarize: (result: T) => unknown) {
      const event = { at: Date.now(), label, request, response: { state: 'in_progress' } as unknown };
      watch!.events.push(event); store.save(watch!);
      try { const result = await action(); event.response = summarize(result); store.save(watch!); return result; }
      catch (error) { event.response = { error: error instanceof OrderEmailError ? error.message : 'Connection failed; credentials omitted.' }; store.save(watch!); throw error; }
    }
    try {
      if (!confirmation.receiptUrl) confirmation.receiptUrl = await record('Stripe: retrieve payment receipt', receiptRequest(watch), () => adapter.receipt(watch), url => ({ receipt_url: url }));
      confirmation.firstSendAt ??= Date.now(); store.save(watch);
      const email = await record('Email: send order confirmation', emailRequest(watch, confirmation), () => adapter.send(watch, confirmation), result => ({ id: result.id, status: 'accepted' }));
      confirmation.status = 'sent'; confirmation.sentAt = Date.now(); confirmation.emailId = email.id; confirmation.error = undefined; store.save(watch);
    } catch (error) {
      confirmation.error = error instanceof OrderEmailError ? error.message : 'Email connection failed. The worker will retry safely.';
      confirmation.nextAttempt = Date.now() + Math.min(30000 * 2 ** Math.min(confirmation.attempts - 1, 6), 3600000);
      if (error instanceof OrderEmailError && !error.retryable) confirmation.status = 'needs_attention';
      // Email failure must never change the successful payment/order state or retry a payment.
      store.save(watch);
    }
  } finally { store.release(id); }
}
