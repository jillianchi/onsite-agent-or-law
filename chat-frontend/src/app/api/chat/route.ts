import { getWatchStore } from '@/src/lib/watch-store';
import { ownerFor } from '@/src/lib/watch-http';
import { NextResponse } from 'next/server';
import { CommerceError, getProducts, runShopping, validateInput } from '@/src/lib/commerce';

export const runtime = 'nodejs';
export const maxDuration = 150;

export async function POST(request: Request) {
  try {
    const raw = await request.text();
    if (raw.length > 100000) throw new CommerceError('Request is too large.', 413);
    let body: unknown;
    try { body = JSON.parse(raw); } catch { throw new CommerceError('Request must be valid JSON.'); }
    const input = validateInput(body);
    const result = await runShopping(input, { apiKey: process.env.OPENROUTER_API_KEY, purchases: getWatchStore().list(ownerFor(request)), productLookup: args => {
      const result = getProducts(args);
      const live = getWatchStore().products();
      return { ...result, products: result.products.map(product => live.find(p => p.id === product.id)!) };
    } });
    return NextResponse.json(result);
  } catch (error) {
    const known = error instanceof CommerceError;
    return NextResponse.json({ error: known ? error.message : 'Unable to complete the request.', trace: known ? error.trace : [], details: known ? error.details : undefined },
      { status: known ? error.status : 502 });
  }
}
