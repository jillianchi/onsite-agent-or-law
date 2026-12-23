import type { OrderConfirmation } from './watch-types';

function emailAddress(value: string) {
  return !/[\r\n]/.test(value) && /^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(value);
}
function senderAddress(value: string) {
  if (/[\r\n]/.test(value)) return false;
  return emailAddress(value.match(/<([^<>]+)>$/)?.[1] ?? value);
}
export function emailConfig() {
  const recipient = process.env.ORDER_CONFIRMATION_TO?.trim() ?? '';
  const sender = process.env.ORDER_CONFIRMATION_FROM?.trim() || 'Dunder Mifflin <onboarding@resend.dev>';
  const missing = [];
  if (!emailAddress(recipient)) missing.push('ORDER_CONFIRMATION_TO');
  if (!senderAddress(sender)) missing.push('ORDER_CONFIRMATION_FROM');
  if (!process.env.RESEND_API_KEY?.startsWith('re_')) missing.push('RESEND_API_KEY');
  return { ready: !missing.length, recipient: emailAddress(recipient) ? recipient : undefined, sender, missing };
}
export function newOrderConfirmation(): OrderConfirmation | undefined {
  const config = emailConfig();
  // No backfill: only newly completed payments with an explicitly configured recipient queue mail.
  if (!config.recipient || config.missing.includes('ORDER_CONFIRMATION_FROM')) return;
  return { status: 'pending', to: config.recipient, from: config.sender, queuedAt: Date.now(), attempts: 0, nextAttempt: 0 };
}
