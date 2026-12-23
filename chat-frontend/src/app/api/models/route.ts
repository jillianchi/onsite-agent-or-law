import { NextResponse } from 'next/server';
import { getShoppingModels, bedrockAvailable } from '@/src/lib/commerce';

import { BEDROCK_SHOPPING_MODEL } from '@/src/lib/model-options';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const models = await getShoppingModels();
    if (models.some(m => m.id === BEDROCK_SHOPPING_MODEL) && await bedrockAvailable()) {
      models.find(m => m.id === BEDROCK_SHOPPING_MODEL)!.providers = [{ id: 'amazon-bedrock', name: 'Amazon Bedrock' }];
    }
    return NextResponse.json({ models, configured: Boolean(process.env.OPENROUTER_API_KEY) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return NextResponse.json({ error: 'Cannot load the model catalog. Check connectivity and reload.' }, { status: 503 });
  }
}
