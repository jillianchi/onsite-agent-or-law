import type { ChatMessage } from './types';
import type { PublicWatch, WatchStatus } from './watch-types';

// Announce a newly completed payment, never an old receipt found on initial load.
// Use trusted purchase state rather than another inference call for payment facts.
export function purchaseCompletionMessage(watch: PublicWatch, previous?: WatchStatus): ChatMessage | undefined {
  if (!previous || watch.status !== 'purchased' || (previous === 'purchased' && !watch.startedOutOfStock)) return;
  if (watch.startedOutOfStock) {
    const email = watch.confirmation;
    const update = email?.status === 'sent' ? ` Email confirmation sent to ${email.to}.`
      : email?.status === 'pending' ? ` Sending email confirmation to ${email.to}.`
      : email?.status === 'needs_attention' ? ' Email confirmation needs attention.' : '';
    return { id: `purchase-confirmed-${watch.id}`, role: 'assistant', content: `Order placed.${update}` };
  }
  const variant = [watch.model, watch.color].filter(Boolean).join(', ');
  return {
    id: `purchase-confirmed-${watch.id}`,
    role: 'assistant',
    content: `I’ve placed your order for ${watch.quantity} × ${watch.productName}${variant ? ` (${variant})` : ''}. Payment is complete, and you’re all set.`,
  };
}
