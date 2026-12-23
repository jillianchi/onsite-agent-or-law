import { STRIPE_VERSION } from './link-wallet';
import type { PurchaseWatch, OrderConfirmation } from './watch-types';

export class OrderEmailError extends Error {
  constructor(message: string, public retryable = true) { super(message); }
}
export interface OrderEmailAdapter {
  ready?(): boolean;
  receipt(watch: PurchaseWatch): Promise<string>;
  send(watch: PurchaseWatch, confirmation: OrderConfirmation): Promise<{ id: string }>;
}
export function receiptRequest(watch: PurchaseWatch) {
  return { transport: 'HTTP', method: 'GET', url: `https://api.stripe.com/v1/payment_intents/${watch.paymentIntentId}?expand%5B%5D=latest_charge` };
}
export function safeReceiptUrl(value: unknown) {
  try {
    const url = new URL(typeof value === 'string' ? value : '');
    return url.protocol === 'https:' && url.hostname === 'pay.stripe.com' && !url.username && !url.password && !url.port && url.pathname.startsWith('/receipts/') ? url.href : undefined;
  } catch { return undefined; }
}
function escapeHtml(value: string) { return value.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]!)); }
export function confirmationBody(watch: PurchaseWatch, confirmation: OrderConfirmation) {
  const receiptUrl = safeReceiptUrl(confirmation.receiptUrl);
  if (watch.status !== 'purchased' || watch.paymentStatus !== 'succeeded' || !receiptUrl) throw new OrderEmailError('A succeeded payment and Stripe receipt are required before sending email.', false);
  if (watch.startedOutOfStock !== true) throw new OrderEmailError('Restock emails require an order that started out of stock.', false);
  const item = `${watch.quantity} × ${watch.productName}${[watch.model, watch.color].filter(Boolean).length ? ` · ${[watch.model, watch.color].filter(Boolean).join(' · ')}` : ''}`;
  const total = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(watch.amountCents / 100);
  const reference = watch.id.slice(0, 8);
  return {
    from: confirmation.from, to: [confirmation.to], subject: `Back in stock and ordered: ${watch.productName}`,
    text: `Your item came back in stock\n\nThe ${watch.productName} you asked us to watch became available again. After your Link approval, we ordered it for you and completed payment.\n\n${item}\n${total} paid\nOrder ${reference}\n\nView your Stripe receipt: ${receiptUrl}\n\nYou’re all set.`,
    html: `<div style="font-family:Arial,sans-serif;max-width:560px;margin:32px auto;color:#171717"><p style="font-size:14px;color:#666">Dunder Mifflin</p><h1 style="font-size:24px">Your item came back in stock</h1><p>The ${escapeHtml(watch.productName)} you asked us to watch became available again. After your Link approval, we ordered it for you and completed payment.</p><p>${escapeHtml(item)}</p><p><strong>${escapeHtml(total)} paid</strong></p><p style="font-size:14px;color:#666">Order ${escapeHtml(reference)}</p><p style="margin:28px 0"><a style="background:#171717;color:#fff;padding:12px 18px;border-radius:6px;text-decoration:none" href="${escapeHtml(receiptUrl)}">View Stripe receipt</a></p><p>You’re all set.</p></div>`,
  };
}
export function emailRequest(watch: PurchaseWatch, confirmation: OrderConfirmation) {
  return { transport: 'HTTP', method: 'POST', url: 'https://api.resend.com/emails',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': `commerce-confirmation-${watch.id}` }, body: confirmationBody(watch, confirmation) };
}
export const orderEmail: OrderEmailAdapter = {
  ready: () => !!process.env.RESEND_API_KEY?.startsWith('re_'),
  async receipt(watch) {
    if (watch.status !== 'purchased' || watch.paymentStatus !== 'succeeded' || !/^pi_[A-Za-z0-9]+$/.test(watch.paymentIntentId ?? '')) throw new OrderEmailError('A confirmed payment is required before retrieving its receipt.', false);
    if (!process.env.STRIPE_SECRET_KEY?.startsWith('sk_test_')) throw new OrderEmailError('Configure the Stripe sandbox key to retrieve the receipt.');
    const response = await fetch(receiptRequest(watch).url, { headers: { Authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}`, 'Stripe-Version': STRIPE_VERSION }, signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw new OrderEmailError('Stripe receipt lookup failed. The worker will retry.');
    const pi = await response.json(), charge = pi.latest_charge;
    if (pi.id !== watch.paymentIntentId || pi.status !== 'succeeded' || pi.livemode !== false || pi.amount !== watch.amountCents || pi.currency !== 'usd'
      || !charge || typeof charge !== 'object' || charge.payment_intent !== pi.id || charge.paid !== true || charge.status !== 'succeeded'
      || charge.livemode !== false || charge.amount !== watch.amountCents || charge.currency !== 'usd' || charge.refunded === true) throw new OrderEmailError('Stripe receipt does not match this confirmed order.', false);
    const url = safeReceiptUrl(charge.receipt_url);
    if (!url) throw new OrderEmailError('Stripe has not returned a usable receipt yet. The worker will retry.');
    return url;
  },
  async send(watch, confirmation) {
    if (!process.env.RESEND_API_KEY?.startsWith('re_')) throw new OrderEmailError('Configure RESEND_API_KEY to send the confirmation email.');
    const request = emailRequest(watch, confirmation);
    const response = await fetch(request.url, { method: 'POST', headers: { ...request.headers, Authorization: `Bearer ${process.env.RESEND_API_KEY}` }, body: JSON.stringify(request.body), signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw new OrderEmailError(`Email provider rejected the request (HTTP ${response.status}). Check the sender and recipient configuration.`, response.status === 429 || response.status >= 500);
    const result = await response.json();
    if (typeof result.id !== 'string' || !result.id) throw new OrderEmailError('Email provider did not confirm acceptance. The worker will retry safely.');
    return { id: result.id };
  },
};
