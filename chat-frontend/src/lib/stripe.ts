import { loadStripe } from '@stripe/stripe-js';

const key = process.env.NEXT_PUBLIC_STRIPE_PK;
export const stripePromise = key ? loadStripe(key) : Promise.resolve(null);
