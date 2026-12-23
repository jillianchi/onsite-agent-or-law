import type { ConversationTurn, RunResult, ShoppingErrorDetails, TraceEvent } from './types';

export class ShoppingRequestError extends Error {
  constructor(message: string, public trace: TraceEvent[] = [], public details?: ShoppingErrorDetails) { super(message); }
}

export async function sendMessage(
  message: string,
  conversationHistory: ConversationTurn[],
  model: string,
  provider?: string
): Promise<RunResult> {
  const response = await fetch('/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message, conversationHistory, model, ...(provider ? { provider } : {}) }),
  });

  const body = await response.json();
  if (!response.ok) throw new ShoppingRequestError(body.error || `Request failed (${response.status}).`, body.trace, body.details);
  return body;
}

export function shoppingErrorMessage(error: unknown): string {
  if (error instanceof ShoppingRequestError && error.details?.code === 'free_daily_quota_exhausted') {
    const reset = error.details.resetAt ? new Date(error.details.resetAt) : undefined;
    const when = reset && Number.isFinite(reset.getTime())
      ? ` Try again after ${new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }).format(reset)}.`
      : ' Please try again after the daily reset.';
    return `The shopping assistant has reached its daily free usage limit.${when}`;
  }
  return 'I couldn’t complete that request. Please try again in a moment.';
}
