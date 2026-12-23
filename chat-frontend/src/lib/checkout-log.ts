import type { PublicWatch } from './watch-types';

export type CheckoutLogBaseline = Map<string, string[]>;
export function snapshotCheckoutEvents(watches: PublicWatch[]): CheckoutLogBaseline {
  return new Map(watches.map(watch => [watch.id, watch.events.map(event => JSON.stringify(event))]));
}

// Keep durable orders and watches, but show only activity observed in this page session.
// Include an existing in-progress event if its response changes after the baseline.
export function checkoutEventsSince(watches: PublicWatch[], baseline: CheckoutLogBaseline | null): PublicWatch[] {
  if (!baseline) return [];
  return watches.flatMap(watch => {
    const oldEvents = baseline.get(watch.id) ?? [];
    const events = watch.events.filter((event, index) => JSON.stringify(event) !== oldEvents[index]);
    return events.length ? [{ ...watch, events }] : [];
  });
}
