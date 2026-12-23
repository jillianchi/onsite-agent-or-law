import { validateDraft } from './watch-store';
import type { WatchDraft, PurchaseWatch } from './watch-types';
import { BEDROCK_SHOPPING_MODEL, PAID_MODEL_LIMITS, FREE_SHOPPING_MODELS, SHOPPING_MODEL_ORDER } from './model-options';
import { OPENROUTER_CHAT_ENDPOINT } from './openrouter';
import catalog from '../data/catalog.json';
import type { ConversationTurn, ModelOption, RunResult, ShoppingErrorDetails, TraceEvent } from './types';

// OpenRouter max_price values are USD per million tokens.
export function providerPolicy(model: string, provider?: string) {
  if (provider !== undefined && provider !== 'amazon-bedrock') throw new CommerceError('Choose a supported provider.');
  if (provider && model !== BEDROCK_SHOPPING_MODEL) throw new CommerceError('Amazon Bedrock routing is available for Claude Sonnet in this demo.');
  return { require_parameters: true, max_price: PAID_MODEL_LIMITS[model] ?? { prompt: 0, completion: 0, request: 0 },
    ...(provider ? { only: [provider], allow_fallbacks: false } : {}) };
}

const API = 'https://openrouter.ai/api/v1';
export function buildSystemPrompt(): string {
  const personaName = process.env.AI_PERSONA_NAME || process.env.NEXT_PUBLIC_AI_PERSONA_NAME || 'Recyclops';
  const merchantName = process.env.MERCHANT_NAME || process.env.NEXT_PUBLIC_MERCHANT_NAME || 'Dunder Mifflin';
  const personaDescription = process.env.AI_PERSONA_DESCRIPTION || 'shopping assistant';

  return `You are ${personaName}, a ${personaDescription} at ${merchantName}. Help customers find and purchase the right product.

STYLE:
- Warm, concise — 1-2 sentences per thought
- No emojis. No filler phrases like "Great choice!" or "Absolutely!"
- Never be pushy

CRITICAL RULES — follow without exception:
1. For any product discovery, recommendation, availability, or purchase question, call get_products on this turn before answering. Earlier product cards and past lookup results are not the complete catalog or current stock. Only conversational clarifications and order-status replies may skip lookup.
2. NEVER ask for information the customer already gave you.
3. Use exact product IDs and variants from get_products. Stock is per variant; never silently substitute a color or product. Never invent product details, discounts, or delivery promises. Product IDs are internal: use them in tool arguments, never in shopper-facing prose.
4. Preparing a purchase form does not save instructions or make a payment. For in-stock items, the customer pays directly in the inline Stripe checkout (card or eligible wallets, including regular Link). For sold-out items, customer confirmation saves a watch; later Link Agent Wallet approval lets the agent pay after restock. Never claim an order is paid based on a chat message or a text prefix.
5. Previous assistant turns may include Storefront context with displayed products in order or an unsaved form. Use it to understand references like "the second one" or "watch it"; verify current catalog and stock facts with get_products.

CONVERSATION FLOW:
1. Help the customer choose, rather than treating every request as a catalog search. For a broad goal like team gifts, ask one natural question about the useful missing context, such as budget per person and practical versus playful preferences. Use what they already told you; do not ask who the recipients are when they said the team. After their answer, offer useful options rather than continuing an interview. If enough context is already given, or they explicitly want to browse, go straight to get_products.
2. get_products returns the whole store, including live availability; select only the products that fit the current request. A request for something limited-edition, special, or new applies across the store unless the customer explicitly restricts it. Do not carry over a mugs-only filter from an earlier turn. Products described as collectible are not necessarily limited-edition. Include sold-out products when they match, clearly state their availability, and offer the buy-when-available flow. After lookup, use show_recommendations to display one to three suitable products and briefly explain why they fit this customer's goal. The tool displays the cards; a plain-text introduction does not. If a clarification is necessary after lookup, show the relevant cards alongside your question. Use no_matching_products only when no catalog product fits; sold-out items still count as matches. Never fill extra cards with unsuitable products; one good fit is enough. Respect budgets, distinguish alternatives from combined purchases, and do not recommend office paper as a gift unless requested.
3. If a customer selects a product and you still need their color or quantity → ask for both in ONE message, never separately.
4. A request such as "Can you get me [specific product]?", "I want that one", "buy it", or "get it when it is back" is purchase intent, not a request for an explanation or alternatives. When the customer wants to buy → call prepare_purchase with the exact retrieved productId and any supplied variant, quantity, budget limit, and duration. The editable review form appears automatically. Optional settings can be omitted for the app to prefill; do not describe defaults as customer instructions.
5. If a customer asks to get a specific sold-out product, call prepare_purchase immediately for that exact item: it opens Buy when available. Do not stop at saying you can notify them, ask whether they want a watch, or redirect to in-stock alternatives unless requested. The form itself requests their confirmation. Explain that you will watch for restock, then ask for Link approval and place the order. Saving the form starts the watch; the app handles inventory, approval, and test payment.
6. Checkout uses a sandbox with $0 shipping and tax. Keep sandbox setup details out of ordinary shopping replies; explain them only if asked. Do not ask for card details in chat.

CURRENT CATALOG DIRECTORY (names and categories only; call get_products for details and live stock):
${JSON.stringify(catalog.products.map(({ id, name, category }) => ({ id, name, category })))}`;
}

const TOOLS = [{
  type: 'function',
  function: {
    name: 'get_products',
    description: 'Read the complete retailer catalog with current stock, including sold-out items. Always check the whole store before selecting suitable products. No category filters.',
    parameters: {
      type: 'object', properties: {}, required: [], additionalProperties: false,
    },
  },
}];

type CatalogProduct = ReturnType<typeof getProducts>['products'][number];

function recommendationTool(retrieved: Map<string, CatalogProduct>) {
  const ids = [...retrieved.keys()];
  const modelOptions = [...new Set([...retrieved.values()].flatMap(p => (p.options as { models?: string[] }).models ?? ['']))];
  const colorOptions = [...new Set([...retrieved.values()].flatMap(p => p.options.colors ?? ['']))];
  return [{ type: 'function', function: {
    name: 'show_recommendations',
    description: 'Display one to three selected product cards. Use this to recommend or show products after lookup; explain briefly why they fit the customer. Saying here are products in a text-only response does not display cards.',
    parameters: {
      type: 'object', properties: {
        message: { type: 'string', description: 'Brief, natural shopping advice explaining why these selected products fit the customer. One or two sentences per thought. Product cards handle specifications. Do not invent product facts or delivery promises.' },
        productIds: { type: 'array', items: { type: 'string', enum: ids }, minItems: 1, maxItems: 3, uniqueItems: true },
      }, required: ['message', 'productIds'], additionalProperties: false,
    },
  } }, { type: 'function', function: {
    name: 'no_matching_products',
    description: 'Explain that no catalog product matches the request and ask how else to help. Use only when there are no suitable products at all. A sold-out product IS a match: display its card or prepare its buy-when-available form. Never use this to answer about, name, offer, or buy a product that exists in the catalog.',
    parameters: { type: 'object', properties: { message: { type: 'string', minLength: 1 } }, required: ['message'], additionalProperties: false },
  } }, { type: 'function', function: {
    name: 'prepare_purchase', description: 'Open the editable purchase/watch review form for a specific product. Use immediately for requests like Can you get me this named product?, I want it, buy it, or watch it. A sold-out item uses this same tool to open Buy when available; do not give a text-only availability answer or alternatives. Use for buy/watch requests even when quantity, limit, expiry or variant is not given: omit missing fields and the app prefills editable defaults. Customer confirmation is required to save; this never pays.',
    parameters: { type: 'object', properties: {
      message: { type: 'string' }, productId: { type: 'string', enum: ids },
      model: { type: 'string', enum: modelOptions }, color: { type: 'string', enum: colorOptions }, quantity: { type: 'integer', minimum: 1, maximum: 10, description: 'Only set when the customer specified a quantity. Otherwise omit; the form defaults to 1.' },
      maxTotalCents: { type: 'integer', minimum: 1, maximum: 100000, description: 'Customer-provided purchase limit in cents. Omit when not specified; form defaults to the item total.' }, expiresDays: { type: 'integer', minimum: 1, maximum: 30, description: 'Customer-provided duration in days. Omit if not specified; form defaults to 7 days.' },
    }, required: ['message', 'productId'], additionalProperties: false },
  } }];
}

export function selectRecommendations(args: unknown, retrieved: Map<string, CatalogProduct>) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new CommerceError('Invalid recommendation selection.', 502);
  const { message, productIds } = args as Record<string, unknown>;
  if (typeof message !== 'string' || !message.trim() || !Array.isArray(productIds)
    || productIds.length < 1 || productIds.length > 3 || new Set(productIds).size !== productIds.length
    || productIds.some(id => typeof id !== 'string' || !retrieved.has(id))) {
    throw new CommerceError('Recommendations must select one to three distinct products from the retrieved catalog.', 502);
  }
  return { message: message.trim(), productList: productIds.map(id => retrieved.get(id)!) };
}

export function preparePurchaseDraft(value: unknown, retrieved: Map<string, CatalogProduct>): WatchDraft {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new CommerceError('Choose a product first.', 502);
  const args = value as Record<string, unknown>;
  const product = typeof args.productId === 'string' ? retrieved.get(args.productId) : undefined;
  if (!product) throw new CommerceError('The purchase form must use a product from the catalog lookup.', 502);
  const options = product.options as { models?: string[]; colors?: string[] };
  const quantity = args.quantity === undefined ? 1 : args.quantity;
  try {
    return validateDraft({ productId: product.id,
      model: args.model === undefined ? options.models?.[0] ?? '' : args.model,
      color: args.color === undefined ? options.colors?.[0] ?? '' : args.color,
      quantity, maxTotalCents: args.maxTotalCents === undefined ? Math.round(product.price * 100) * Number(quantity) : args.maxTotalCents,
      expiresDays: args.expiresDays === undefined ? 7 : args.expiresDays });
  } catch (error) { throw new CommerceError(error instanceof Error ? error.message : 'Invalid purchase options.', 502); }
}

export class CommerceError extends Error {
  constructor(message: string, public status = 400, public trace: TraceEvent[] = [], public details?: ShoppingErrorDetails) { super(message); }
}

type CatalogModel = {
  id: string; name: string; supported_parameters?: string[];
  pricing?: { prompt?: string; completion?: string; request?: string };
};

export function isFreeToolModel(model: CatalogModel): boolean {
  const p = model.pricing;
  return model.id.endsWith(':free') && !!p && Number(p.prompt) === 0 && Number(p.completion) === 0
    && Number(p.request ?? '0') === 0
    && ['tools', 'tool_choice', 'max_tokens'].every(k => model.supported_parameters?.includes(k));
}

export function isAllowedShoppingModel(model: CatalogModel): boolean {
  if (isFreeToolModel(model)) return FREE_SHOPPING_MODELS.includes(model.id);
  const limit = PAID_MODEL_LIMITS[model.id];
  if (!limit || !model.pricing) return false;
  const p = model.pricing;
  return p.prompt !== undefined && p.completion !== undefined
    && Number.isFinite(Number(p.prompt)) && Number(p.prompt) >= 0 && Number(p.prompt) <= limit.prompt / 1e6
    && Number.isFinite(Number(p.completion)) && Number(p.completion) >= 0 && Number(p.completion) <= limit.completion / 1e6
    && Number(p.request ?? '0') === 0
    && ['tools', 'tool_choice', 'max_tokens'].every(k => model.supported_parameters?.includes(k));
}

export async function getShoppingModels(fetcher: typeof fetch = fetch): Promise<ModelOption[]> {
  const response = await fetcher(`${API}/models`, { signal: AbortSignal.timeout(15000), cache: 'no-store' });
  if (!response.ok) throw new CommerceError('Cannot verify the model catalog. Try again shortly.', 503);
  const body = await response.json();
  if (!Array.isArray(body.data)) throw new CommerceError('Invalid model catalog response.', 503);
  return (body.data as CatalogModel[]).filter(isAllowedShoppingModel)
    .map(m => ({ id: m.id, name: m.name.replace(/(?:\s*\((?:free|paid)\))+\s*$/i, '').trim(),
      pricing: { prompt: Number((Number(m.pricing!.prompt) * 1e6).toFixed(6)), completion: Number((Number(m.pricing!.completion) * 1e6).toFixed(6)) } }))
    .sort((a, b) => SHOPPING_MODEL_ORDER.indexOf(a.id) - SHOPPING_MODEL_ORDER.indexOf(b.id));
}

// Provider-specific health and prices are checked before every pinned Bedrock run.
export async function bedrockAvailable(fetcher: typeof fetch = fetch): Promise<boolean> {
  try {
    const response = await fetcher(`${API}/models/${BEDROCK_SHOPPING_MODEL}/endpoints`, { signal: AbortSignal.timeout(15000), cache: 'no-store' });
    if (!response.ok) return false;
    const body = await response.json();
    return Array.isArray(body.data?.endpoints) && body.data.endpoints.some((e: {
      tag?: string; status?: number; uptime_last_30m?: number; supported_parameters?: string[]; pricing?: CatalogModel['pricing'];
    }) => e.tag === 'amazon-bedrock' && e.status === 0 && e.uptime_last_30m !== 0
      && isAllowedShoppingModel({ id: BEDROCK_SHOPPING_MODEL, name: '', pricing: e.pricing, supported_parameters: e.supported_parameters }));
  } catch { return false; }
}

export function getProducts(args: unknown) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new CommerceError('Invalid catalog arguments.');
  const input = args as Record<string, unknown>;
  if (Object.keys(input).some(k => k !== 'category') || (input.category !== undefined && typeof input.category !== 'string')) {
    throw new CommerceError('Catalog accepts only an optional category string.');
  }
  const category = (input.category as string | undefined)?.trim().toLowerCase();
  return { products: category && category !== 'all' ? catalog.products.filter(p => p.category.toLowerCase() === category) : catalog.products,
    currency: catalog.currency };
}

export function validateInput(value: unknown): { message: string; model: string; provider?: string; conversationHistory: ConversationTurn[] } {
  if (!value || typeof value !== 'object') throw new CommerceError('A JSON request is required.');
  const { message, model, provider, conversationHistory = [] } = value as Record<string, unknown>;
  if (typeof message !== 'string' || !message.trim() || message.length > 4000) throw new CommerceError('Enter a message of 1–4,000 characters.');
  if (typeof model !== 'string' || model.length > 200) throw new CommerceError('Select a verified model.');
  if (!Array.isArray(conversationHistory) || conversationHistory.length > 30 || conversationHistory.some(t =>
    !t || !['user', 'assistant'].includes(t.role) || typeof t.content !== 'string' || t.content.length > 12000)) {
    throw new CommerceError('Invalid conversation history. Start a new chat.');
  }
  if (provider !== undefined && provider !== 'amazon-bedrock') throw new CommerceError('Choose a supported provider.');
  if (provider && model !== BEDROCK_SHOPPING_MODEL) throw new CommerceError('Amazon Bedrock routing is available for Claude Sonnet in this demo.');
  return { message: message.trim(), model, ...(provider ? { provider } : {}), conversationHistory };
}

// Deliberately explicit HTTP + tool execution so the learning UI can show every step.
// The demo catalog is small: retrieve it completely so stale category choices cannot hide relevant products.
export async function runShopping(input: ReturnType<typeof validateInput>, options: {
  apiKey?: string; fetcher?: typeof fetch; productLookup?: typeof getProducts; purchases?: PurchaseWatch[];
} = {}): Promise<RunResult> {
  const fetcher = options.fetcher ?? fetch;
  const models = await getShoppingModels(fetcher);
  if (!models.some(m => m.id === input.model)) throw new CommerceError('Blocked: select an approved, currently listed model within the demo price limits.');
  const routing = providerPolicy(input.model, input.provider);
  if (input.provider && !await bedrockAvailable(fetcher)) throw new CommerceError('Amazon Bedrock is unavailable for this model within the demo limits. Choose automatic routing or try again later.', 503);
  const key = options.apiKey;
  if (!key) throw new CommerceError('Add OPENROUTER_API_KEY to chat-frontend/.env.local, then restart the app.', 503);
  const trace: TraceEvent[] = [];
  const started = performance.now();
  const purchaseContext = (options.purchases ?? []).slice(0, 10).map(watch => ({
    orderReference: watch.id.slice(0, 8), productName: watch.productName, model: watch.model, color: watch.color,
    quantity: watch.quantity, amountCents: watch.amountCents, currency: 'usd', status: watch.status, checkoutMode: watch.checkoutMode ?? 'wallet', mode: 'test',
  }));
  const purchaseInstructions = purchaseContext.length
    ? `\n\nSERVER PURCHASE STATUS (current buyer only): ${JSON.stringify(purchaseContext)}\nUse this server state when answering order/payment questions. Only purchased means confirmed payment and order. Sandbox mode is an implementation detail; mention it only if asked. awaiting_payment means the customer should complete the inline payment form; it never needs Link Agent Wallet approval. awaiting_approval and purchasing refer to the agent-wallet flow and are not completed payments. watching means waiting for inventory; never claim an order was placed. Do not start a duplicate purchase just because someone asks for a status update.` : '';
  const messages: Record<string, unknown>[] = [{ role: 'system', content: buildSystemPrompt() + purchaseInstructions }, ...input.conversationHistory,
    { role: 'user', content: input.message }];
  let inputTokens = 0;
  let outputTokens = 0;
  let cost: number | null = 0;
  const providers = new Set<string>();
  const products = new Map<string, ReturnType<typeof getProducts>['products'][number]>();
  let calls = 0;
  function finish(message: string, productList: CatalogProduct[] = [], watchDraft?: WatchDraft): RunResult {
    // Cards/forms are visible to the shopper but absent from plain reply text.
    // Preserve only their identity and order; re-fetch prices/stock on later turns.
    const context = productList.length
      ? { displayedProducts: productList.map((product, index) => ({ position: index + 1, id: product.id, name: product.name })) }
      : watchDraft ? { unsavedPurchaseForm: watchDraft } : undefined;
    const historyContent = context ? `${message}\n\n[Storefront context: ${JSON.stringify(context)}]` : message;
    return {
      message, conversationHistory: [...input.conversationHistory,
        { role: 'user', content: input.message }, { role: 'assistant', content: historyContent }],
      productList, watchDraft, trace,
      metrics: { model: input.model, providers: [...providers], elapsedMs: Math.round(performance.now() - started),
        inputTokens, outputTokens, cost, calls },
    };
  }

  try {
    // The model may clarify immediately, or look up the catalog then explicitly select cards.
    for (let step = 0; step < 2; step++) {
      if (step === 1 && products.size) messages.push({ role: 'system', content:
        'Catalog lookup is complete. Act on the latest customer request. Earlier product cards do not restrict a new request to their category. For discovery questions such as "is there something limited edition?", display matching products now with show_recommendations, including sold-out matches and their availability. Do not ask permission to show products or offer to provide details later. A named-product request such as "Can you get me the limited-edition Dunder Mifflin tote?" means prepare_purchase for that exact product, even when sold out: the form opens Buy when available. Do not redirect to alternatives or stop at offering notifications. Use no_matching_products only if no catalog product fits at all. A sold-out item is still a match. Use product names in replies; keep internal product IDs in tool arguments only.' });
      const payload = {
        model: input.model, messages: [...messages],
        tools: step === 0 ? TOOLS : products.size ? recommendationTool(products) : [],
        tool_choice: step === 0 ? 'auto' : products.size ? 'required' : 'none',
        max_tokens: 2500,
        provider: routing,
      };
      trace.push({ type: 'model_request', label: `Call ${step + 1}: ${step === 0 ? 'clarify or look up products' : 'select recommendations'}`, data: payload, http: { method: 'POST', url: OPENROUTER_CHAT_ENDPOINT } });
      calls++;
      const callStart = performance.now();
      const response = await fetcher(OPENROUTER_CHAT_ENDPOINT, {
        method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json',
          'X-OpenRouter-Title': 'OpenRouter Commerce Demo' }, body: JSON.stringify(payload),
        signal: AbortSignal.timeout(60000),
      });
      const body = await response.json();
      trace.push({ type: 'model_response', label: `Call ${step + 1}: response`,
        elapsedMs: Math.round(performance.now() - callStart), data: body, http: { method: 'POST', url: OPENROUTER_CHAT_ENDPOINT, status: response.status } });
      if (!response.ok || body.error) {
        const metadata = body.error?.metadata;
        if (metadata?.limit_source === 'openrouter_free_tier_daily'
          || (typeof body.error?.message === 'string' && body.error.message.includes('free-models-per-day'))) {
          const rawReset = metadata?.headers?.['X-RateLimit-Reset'] ?? response.headers.get('x-ratelimit-reset');
          const resetMs = typeof rawReset === 'string' || typeof rawReset === 'number' ? Number(rawReset) : NaN;
          const resetAt = Number.isFinite(resetMs) && resetMs > 0 && resetMs <= 8.64e15
            ? new Date(resetMs).toISOString() : undefined;
          throw new CommerceError(
            `This OpenRouter account has reached its daily free-model limit.${resetAt ? ` Resets at ${resetAt}.` : ' Try again after the daily reset.'} Switching free models will not restore the allowance.`,
            429, [], { code: 'free_daily_quota_exhausted', resetAt });
        }
        throw new CommerceError(response.status === 429
          ? 'This model endpoint is temporarily rate-limited. Try again later.'
          : `OpenRouter could not complete the request (${response.status}). No paid model fallback was attempted. Inspect the response trace.`, response.status >= 400 && response.status < 600 ? response.status : 502);
      }
      if (body.model && body.model !== input.model && body.model !== input.model.replace(/:free$/, '')) throw new CommerceError('Unexpected model returned; the run was stopped.', 502);
      if (body.provider) providers.add(body.provider);
      inputTokens += body.usage?.prompt_tokens ?? 0;
      outputTokens += body.usage?.completion_tokens ?? 0;
      cost = cost !== null && typeof body.usage?.cost === 'number' ? cost + body.usage.cost : null;
      const choice = body.choices?.[0];
      const answer = choice?.message;
      if (!answer || choice.finish_reason === 'length') throw new CommerceError('The model response was missing or hit its output limit. Try another available model.', 502);
      if (!answer.tool_calls?.length) {
        if (typeof answer.content !== 'string' || !answer.content.trim()) throw new CommerceError('The model returned an empty answer.', 502);
        // After a successful lookup, require an explicit UI action instead of
        // accepting an introduction that claims to show cards but displays none.
        if (step === 1 && products.size) throw new CommerceError('The model did not choose a storefront action after the catalog lookup.', 502);
        return finish(answer.content);
      }
      if (step === 0) {
        const calls = answer.tool_calls;
        if (!Array.isArray(calls) || calls.length < 1 || calls.length > 4) throw new CommerceError('The model did not return a valid catalog lookup.', 502);
        messages.push(answer);
        for (const call of calls) {
          if (call.type !== 'function' || call.function?.name !== 'get_products' || typeof call.id !== 'string') {
            throw new CommerceError('Blocked: this demo only executes get_products.', 502);
          }
          const args = JSON.parse(call.function.arguments);
          if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).length) {
            throw new CommerceError('Catalog lookup does not accept filters.', 502);
          }
          const result = (options.productLookup ?? getProducts)({ category: 'all' });
          result.products.forEach(p => products.set(p.id, p));
          trace.push({ type: 'tool_result', label: 'Application executes get_products (local catalog)', data: { toolCallId: call.id, arguments: args, result } });
          messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result) });
        }
      } else {
        const selections = answer.tool_calls;
        if (!Array.isArray(selections) || selections.length !== 1 || selections[0].type !== 'function'
          || !['show_recommendations', 'no_matching_products', 'prepare_purchase'].includes(selections[0].function?.name)) {
          throw new CommerceError('The model did not return a valid recommendation selection.', 502);
        }
        if (selections[0].function.name === 'no_matching_products') {
          const args = JSON.parse(selections[0].function.arguments);
          if (typeof args?.message !== 'string' || !args.message.trim()) throw new CommerceError('The model returned an empty customer reply.', 502);
          trace.push({ type: 'tool_result', label: 'Application explains no matching catalog products', data: { message: args.message.trim() } });
          return finish(args.message.trim());
        }
        if (selections[0].function.name === 'prepare_purchase') {
          const args = JSON.parse(selections[0].function.arguments);
          if (!products.has(args.productId) || typeof args.message !== 'string' || !args.message.trim()) throw new CommerceError('Invalid purchase draft.', 502);
          const draft = preparePurchaseDraft(args, products);
          trace.push({ type: 'tool_result', label: 'Application prepares purchase form; customer confirmation required', data: draft });
          const product = products.get(draft.productId)!;
          const stock = (product as typeof product & { availability?: { model: string; color: string; available: number }[] }).availability
            ?.find(variant => variant.model === draft.model && variant.color === draft.color)?.available;
          const message = stock !== undefined && stock < draft.quantity
            ? 'It’s sold out right now. Confirm below and I’ll watch for a restock, then ask you to approve the purchase in Link when it’s back.'
            : 'Check the details below, then pay securely right here.';
          return finish(message, [], draft);
        }
        const selection = selectRecommendations(JSON.parse(selections[0].function.arguments), products);
        trace.push({ type: 'tool_result', label: 'Application displays selected product cards', data: selection });
        return finish(selection.message, selection.productList);
      }
    }
    throw new CommerceError('The shopping flow ended without a response.', 502);
  } catch (error) {
    if (error instanceof CommerceError) { error.trace = trace; throw error; }
    throw new CommerceError(error instanceof Error && error.name === 'TimeoutError'
      ? 'The provider timed out. Try another available model.' : 'The model returned an invalid response or the connection failed. Inspect the trace.', 502, trace);
  }
}
