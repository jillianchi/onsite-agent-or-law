import type { StockOption, WatchDraft } from './watch-types';
export interface ProductSummary {
  id: string;
  name: string;
  description: string;
  price: number;
  availability?: StockOption[];
  imageUrl?: string | null;
  category?: string | null;
  options?: {
    models?: string[];
    colors?: string[];
  };
}

export interface PaymentData {
  clientSecret: string;
  paymentIntentId: string;
  amount: number;
  currency: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  productList?: ProductSummary[];
  watchDraft?: WatchDraft;
  purchaseId?: string;
}

export interface RunResult {
  message: string;
  conversationHistory: ConversationTurn[];
  productList?: ProductSummary[];
  watchDraft?: WatchDraft;
  trace: TraceEvent[];
  metrics: {
    model: string; providers: string[]; elapsedMs: number;
    inputTokens: number; outputTokens: number; cost: number | null; calls: number;
  };
}

export interface ConversationTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface ModelOption { id: string; name: string; pricing?: { prompt: number; completion: number }; providers?: { id: string; name: string }[] }
export interface TraceEvent {
  type: 'model_request' | 'model_response' | 'tool_result';
  label: string; elapsedMs?: number; data: unknown;
  http?: { method: 'POST'; url: string; status?: number };
}
export interface ShoppingErrorDetails {
  code: 'free_daily_quota_exhausted';
  resetAt?: string;
}
