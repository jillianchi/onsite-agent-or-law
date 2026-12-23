export type WatchStatus = 'awaiting_payment' | 'watching' | 'requesting_approval' | 'awaiting_approval' | 'purchasing' | 'purchased' | 'cancelled' | 'expired' | 'declined' | 'needs_attention';
export interface StockOption { model: string; color: string; available: number }
export interface WatchDraft {
  productId: string; model: string; color: string; quantity: number;
  maxTotalCents: number; expiresDays: number;
}
export interface OrderConfirmation {
  status: 'pending' | 'sent' | 'needs_attention' | 'skipped'; to: string; from: string; queuedAt: number;
  attempts: number; nextAttempt: number; firstSendAt?: number; sentAt?: number; emailId?: string; receiptUrl?: string; error?: string;
}
export interface PurchaseWatch extends WatchDraft {
  id: string; owner: string; productName: string; status: WatchStatus; createdAt: number;
  expiresAt: number; updatedAt: number; amountCents: number; reserved: boolean;
  paymentStartedAt?: number; spendRequestId?: string; approvalUrl?: string; paymentIntentId?: string; paymentStatus?: string;
  startedOutOfStock?: boolean;
  checkoutMode?: 'direct' | 'wallet';
  checkoutRequestId?: string;
  confirmation?: OrderConfirmation;
  error?: string; nextAttempt: number; events: WalletEvent[];
}
export interface WalletEvent { at: number; label: string; request?: unknown; response?: unknown }
export type PublicWatch = Omit<PurchaseWatch, 'owner' | 'nextAttempt'>;
export interface WalletConfig { ready: boolean; loggedIn: boolean; missing: string[]; mode: 'test'; checkout?: { ready: boolean }; buyer: string; email?: { ready: boolean; recipient?: string; sender: string; missing: string[] } }
