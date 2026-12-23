// Curated demo choices. Rates are ceilings in USD per million tokens, not budgets.
export const DEFAULT_SHOPPING_MODEL = 'nvidia/nemotron-3.5-lightning';
export const BEDROCK_SHOPPING_MODEL = 'anthropic/claude-sonnet-5.5';
export const PAID_MODEL_LIMITS: Record<string, { prompt: number; completion: number; request: number }> = {
  [DEFAULT_SHOPPING_MODEL]: { prompt: 0.03, completion: 0.12, request: 0 },
  'openai/gpt-6.2-sol': { prompt: 2, completion: 10, request: 0 },
  [BEDROCK_SHOPPING_MODEL]: { prompt: 2, completion: 10, request: 0 },
  'google/gemini-4-hydrogen': { prompt: 1.5, completion: 7.5, request: 0 },
  'deepseek/deepseek-v4.1-flash': { prompt: 0.15, completion: 0.6, request: 0 },
  'meta-llama/llama-4-maverick': { prompt: 0.4, completion: 1.2, request: 0 },
};
export const FREE_SHOPPING_MODELS = ['nvidia/nemotron-3.5-lightning:free', 'google/gemma-4-31b-it:free'];
export const SHOPPING_MODEL_ORDER = [...Object.keys(PAID_MODEL_LIMITS), ...FREE_SHOPPING_MODELS];
export function defaultShoppingModel(models: { id: string }[]) {
  return models.find(m => m.id === DEFAULT_SHOPPING_MODEL)?.id ?? models[0]?.id ?? '';
}
