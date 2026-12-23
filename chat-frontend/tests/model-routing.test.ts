import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getShoppingModels, isAllowedShoppingModel, bedrockAvailable, providerPolicy, runShopping, validateInput } from '../src/lib/commerce';
import { DEFAULT_SHOPPING_MODEL, BEDROCK_SHOPPING_MODEL, PAID_MODEL_LIMITS, FREE_SHOPPING_MODELS, defaultShoppingModel } from '../src/lib/model-options';
const parameters = ['tools', 'tool_choice', 'max_tokens'];
const model = (id: string, input: number, output: number) => ({ id, name: id, pricing: { prompt: String(input / 1e6), completion: String(output / 1e6) }, supported_parameters: parameters });
const paid = model(BEDROCK_SHOPPING_MODEL, 2, 10);
const endpoint = { tag: 'amazon-bedrock', status: 0, uptime_last_30m: 100, pricing: paid.pricing, supported_parameters: parameters };

test('catalog offers six bounded paid choices and only two free choices; default is paid Nemotron', async () => {
  const choices = Object.entries(PAID_MODEL_LIMITS).map(([id, p]) => model(id, p.prompt, p.completion));
  const free = FREE_SHOPPING_MODELS.map(id => ({ ...model(id, 0, 0), name: `${id} (free) (Free)` }));
  const models = await getShoppingModels(async () => Response.json({ data: [...choices.reverse(), ...free, model('other/paid', 1, 1), model('other/unknown:free', 0, 0)] }));
  assert.equal(models.length, 8); assert.equal(models.filter(m => m.id.endsWith(':free')).length, 2);
  assert.equal(models[0].id, DEFAULT_SHOPPING_MODEL); assert.equal(defaultShoppingModel(models), DEFAULT_SHOPPING_MODEL);
  assert.ok(models.every(m => !/\((?:free|paid)\)/i.test(m.name)));
  assert.equal(isAllowedShoppingModel(model('other/unknown:free', 0, 0)), false);
  assert.equal(isAllowedShoppingModel({ ...paid, pricing: { prompt: '0.000003', completion: '0.00001' } }), false);
  assert.equal(isAllowedShoppingModel({ ...paid, supported_parameters: ['tools'] }), false);
  assert.equal(isAllowedShoppingModel({ ...paid, pricing: { ...paid.pricing, request: '0.01' } }), false);
  const withoutDefault = models.filter(m => m.id !== DEFAULT_SHOPPING_MODEL); assert.equal(defaultShoppingModel(withoutDefault), withoutDefault[0].id);
  assert.equal(defaultShoppingModel([]), '');
});
test('Bedrock requires current operational tool support and in-budget provider prices', async () => {
  for (const [change, expected] of [[{}, true], [{ status: -1 }, false], [{ uptime_last_30m: 0 }, false], [{ tag: 'anthropic' }, false], [{ pricing: { prompt: '0.000004', completion: '0.00002' } }, false], [{ supported_parameters: ['tools'] }, false]] as const) {
    assert.equal(await bedrockAvailable(async () => Response.json({ data: { endpoints: [{ ...endpoint, ...change }] } })), expected);
  }
  assert.equal(await bedrockAvailable(async () => { throw new Error('Unavailable'); }), false);
  assert.equal(await bedrockAvailable(async () => Response.json({ data: { endpoints: [] } })), false);
});
test('pinned Bedrock uses the same real model and endpoint, with only/allow_fallbacks in both shopping calls', async () => {
  const requests: any[] = [];
  const fetcher: typeof fetch = async (url, init) => {
    if (String(url).endsWith('/models')) return Response.json({ data: [paid] });
    if (String(url).endsWith('/endpoints')) return Response.json({ data: { endpoints: [endpoint] } });
    const payload = JSON.parse(String(init!.body)); requests.push(payload);
    const tool = requests.length === 1 ? { name: 'get_products', arguments: '{}' }
      : { name: 'show_recommendations', arguments: JSON.stringify({ message: 'Try this mug.', productIds: ['mug-boss-001'] }) };
    return Response.json({ model: paid.id, provider: 'Amazon Bedrock', choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: [{ id: `tool-${requests.length}`, type: 'function', function: tool }] } }], usage: { cost: 0.001 } });
  };
  const result = await runShopping({ message: 'Show mugs', conversationHistory: [], model: paid.id, provider: 'amazon-bedrock' }, { fetcher, apiKey: 'test' });
  assert.equal(requests.length, 2);
  for (const request of requests) {
    assert.equal(request.model, BEDROCK_SHOPPING_MODEL);
    assert.deepEqual(request.provider, { require_parameters: true, max_price: { prompt: 2, completion: 10, request: 0 }, only: ['amazon-bedrock'], allow_fallbacks: false });
  }
  assert.deepEqual(result.metrics.providers, ['Amazon Bedrock']);
  assert.equal(result.metrics.cost, 0.002); assert.equal(result.productList?.[0].id, 'mug-boss-001');
  assert.ok(result.trace.filter(t => t.type === 'model_request').every(t => t.http?.url === 'https://openrouter.ai/api/v1/chat/completions'));
});
test('arbitrary provider routes and unavailable Bedrock are rejected before inference', async () => {
  assert.throws(() => validateInput({ message: 'Hi', model: BEDROCK_SHOPPING_MODEL, provider: ['amazon-bedrock'] }), /provider/);
  assert.throws(() => validateInput({ message: 'Hi', model: DEFAULT_SHOPPING_MODEL, provider: 'amazon-bedrock' }), /Claude Sonnet/);
  assert.throws(() => providerPolicy(DEFAULT_SHOPPING_MODEL, 'unapproved'), /provider/);
  let calls = 0;
  const fetcher: typeof fetch = async url => {
    if (String(url).endsWith('/models')) return Response.json({ data: [paid] });
    if (String(url).endsWith('/endpoints')) return Response.json({ data: { endpoints: [{ ...endpoint, status: -1 }] } });
    calls++; throw new Error('No inference expected');
  };
  await assert.rejects(runShopping({ message: 'Hi', conversationHistory: [], model: paid.id, provider: 'amazon-bedrock' }, { fetcher, apiKey: 'test' }), /Bedrock is unavailable/);
  assert.equal(calls, 0);
  assert.deepEqual(providerPolicy(BEDROCK_SHOPPING_MODEL).max_price, { prompt: 2, completion: 10, request: 0 });
  assert.equal('only' in providerPolicy(BEDROCK_SHOPPING_MODEL), false);
});
