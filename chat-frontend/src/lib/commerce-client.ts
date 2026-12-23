export class CommerceActionError extends Error {
  constructor(message: string, public status: number, public code?: string) { super(message); }
}
export function checkoutIsBusy(error: unknown): error is CommerceActionError {
  return error instanceof CommerceActionError && error.status === 409 && error.code === 'checkout_busy';
}

// Only restock retries uncertain transport failures: the server deduplicates it by watch ID.
// Never retry creation or payment operations after an uncertain response.
export async function commerceAction(path: string, method: string, body: unknown) {
  const attempts = path === '/api/restock/' && method === 'POST' ? 2 : 1;
  let response: Response | undefined;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      response = await fetch(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      break;
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
      if (attempt + 1 === attempts) throw new Error('Couldn’t reach the app. Please try again in a moment.');
      await new Promise(resolve => setTimeout(resolve, 500));
    }
  }
  let result;
  try { result = await response!.json(); }
  catch { throw new Error('The app returned an incomplete response. Please try again in a moment.'); }
  if (!response!.ok) throw new CommerceActionError(result.error || 'Unable to update purchase request.', response!.status, result.code);
  return result;
}

// A checkout_busy response means the lease was refused before the operation started.
// Retry only that definitive response, on the same saved checkout. Never replay a
// network failure, create/cancel request, Stripe confirmation, or payment error.
export async function readCheckout(id: string, action: 'open' | 'verify', wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))) {
  for (let attempt = 0; ; attempt++) {
    try { return await commerceAction('/api/checkout/', 'POST', { action, id }); }
    catch (error) {
      if (!checkoutIsBusy(error) || attempt === 4) throw error;
      await wait(250 * (attempt + 1));
    }
  }
}
