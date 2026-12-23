'use client';

import { useState, useCallback, useEffect, useRef } from 'react';
import { RotateCcw, SlidersHorizontal } from 'lucide-react';
import { MessageList } from './MessageList';
import { InputArea } from './InputArea';
import { ThemeToggle } from './ThemeToggle';
import { DebugPanel, type DebugEntry } from './DebugPanel';
import { sendMessage, ShoppingRequestError, shoppingErrorMessage } from '@/src/lib/api';
import type { ChatMessage, ConversationTurn, ModelOption, ProductSummary } from '@/src/lib/types';
import { PurchaseStatus, CheckoutRequestLog } from './PurchaseFlow';
import type { PublicWatch, WalletConfig } from '@/src/lib/watch-types';
import { cn } from '@/src/lib/utils';
import { defaultShoppingModel } from '@/src/lib/model-options';
import { purchaseCompletionMessage } from '@/src/lib/purchase-feedback';
import { checkoutEventsSince, snapshotCheckoutEvents, type CheckoutLogBaseline } from '@/src/lib/checkout-log';

const MERCHANT_NAME = process.env.NEXT_PUBLIC_MERCHANT_NAME || 'Dunder Mifflin';
const PERSONA_NAME = process.env.NEXT_PUBLIC_AI_PERSONA_NAME || 'Recyclops';
const PERSONA_DESCRIPTION = process.env.NEXT_PUBLIC_AI_PERSONA_DESCRIPTION || 'Your shopping assistant';

export function Chat() {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [chatSession, setChatSession] = useState(0);
  const [purchases, setPurchases] = useState<PublicWatch[]>([]);
  const [checkoutLogBaseline, setCheckoutLogBaseline] = useState<CheckoutLogBaseline | null>(null);
  const [liveProducts, setLiveProducts] = useState<ProductSummary[]>([]);
  const [wallet, setWallet] = useState<WalletConfig>();
  const [workerActive, setWorkerActive] = useState(false);
  const [purchaseError, setPurchaseError] = useState('');
  const [purchaseFeedback, setPurchaseFeedback] = useState('');
  const purchaseStatuses = useRef(new Map<string, PublicWatch['status']>());
  const refreshPurchases = useCallback(async () => {
    try {
      const response = await fetch('/api/watches/', { cache: 'no-store' });
      const body = await response.json(); if (!response.ok) throw new Error(body.error);
      setCheckoutLogBaseline(previous => previous ?? snapshotCheckoutEvents(body.watches));
      for (const watch of body.watches as PublicWatch[]) {
        const previous = purchaseStatuses.current.get(watch.id);
        if (previous) {
          const completion = purchaseCompletionMessage(watch, previous);
          if (completion) setMessages(messages => {
            const existing = messages.find(message => message.id === completion.id);
            if (existing) return existing.content === completion.content ? messages
              : messages.map(message => message.id === completion.id ? completion : message);
            // Email status can change after payment; only update a closing message already shown.
            if (previous === 'purchased') return messages;
            return [...messages, completion];
          });
        }
        if (previous && previous !== watch.status) {
          if (watch.status === 'needs_attention') setPurchaseFeedback(`Your ${watch.productName} purchase needs attention. Check the order status below.`);
          if (watch.status === 'declined') setPurchaseFeedback('Link approval was declined. No order was placed.');
        }
        purchaseStatuses.current.set(watch.id, watch.status);
      }
      setPurchases(body.watches); setLiveProducts(body.products); setWorkerActive(body.workerActive); setPurchaseError('');
    } catch (e) { setPurchaseError(e instanceof Error ? e.message : 'Could not refresh purchase requests.'); }
  }, []);
  const refreshWallet = useCallback(async () => {
    try { const response = await fetch('/api/wallet-config/', { cache: 'no-store' }); const body = await response.json(); if (!response.ok) throw new Error(body.error); setWallet(body); }
    catch { setPurchaseError('Could not check the Link connection.'); }
  }, []);
  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => { await refreshPurchases(); if (!disposed) timer = setTimeout(poll, 3000); };
    void (async () => { await refreshPurchases(); if (!disposed) { await refreshWallet(); timer = setTimeout(poll, 3000); } })();
    return () => { disposed = true; clearTimeout(timer); };
  }, [refreshPurchases, refreshWallet]);
  const [conversationHistory, setConversationHistory] = useState<ConversationTurn[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [debugOpen, setDebugOpen] = useState(false);
  const [debugLog, setDebugLog] = useState<DebugEntry[]>([]);
  const [models, setModels] = useState<ModelOption[]>([]);
  const [selected, setSelected] = useState('');
  const [selectedProvider, setSelectedProvider] = useState('');
  const [configured, setConfigured] = useState(false);
  const [modelsLoading, setModelsLoading] = useState(true);
  const [catalogError, setCatalogError] = useState('');
  const sending = useRef(false);
  const consoleToggle = useRef<HTMLButtonElement>(null);
  const closeConsole = useCallback(() => {
    setDebugOpen(false);
    consoleToggle.current?.focus();
  }, []);

  const loadModels = useCallback(async () => {
    setModelsLoading(true); setCatalogError('');
    try {
      const response = await fetch('/api/models/');
      const body = await response.json();
      if (!response.ok) throw new Error(body.error);
      const list = body.models as ModelOption[];
      setModels(list); setConfigured(body.configured);
      setSelected(previous => list.some(model => model.id === previous) ? previous : defaultShoppingModel(list));
      setSelectedProvider('');
      if (!list.length) setCatalogError('No compatible approved models are available right now.');
    } catch (error) { setCatalogError(error instanceof Error ? error.message : 'Cannot load the model catalog.'); }
    finally { setModelsLoading(false); }
  }, []);
  useEffect(() => { void loadModels(); }, [loadModels]);

  const ready = configured && !modelsLoading && !catalogError && !!selected;

  const handleSend = useCallback(async (text: string) => {
    if (sending.current || !ready || !text.trim()) return;
    sending.current = true; setIsLoading(true); setPurchaseFeedback('');
    const id = crypto.randomUUID();
    const history = conversationHistory.slice(-28);
    const request = { message: text, historyLength: history.length, model: selected, ...(selectedProvider ? { provider: selectedProvider } : {}) };
    setMessages(previous => [...previous, { id: `u-${id}`, role: 'user', content: text }]);
    try {
      const result = await sendMessage(text, history, selected, selectedProvider || undefined);
      setConversationHistory(result.conversationHistory);
      setMessages(previous => [...previous, { id, role: 'assistant', content: result.message, productList: result.productList, watchDraft: result.watchDraft }]);
      setDebugLog(previous => [...previous, { timestamp: new Date().toLocaleTimeString(), request,
        response: result, metrics: result.metrics, trace: result.trace }]);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Request failed.';
      setDebugLog(previous => [...previous, { timestamp: new Date().toLocaleTimeString(), request,
        response: { error: message, details: error instanceof ShoppingRequestError ? error.details : undefined }, trace: error instanceof ShoppingRequestError ? error.trace : [] }]);
      setMessages(previous => [...previous, { id, role: 'assistant',
        content: shoppingErrorMessage(error) }]);
    } finally { sending.current = false; setIsLoading(false); }
  }, [ready, conversationHistory, selected, selectedProvider]);

  const handleNewChat = () => {
    if (sending.current) return;
    setMessages([]); setConversationHistory([]); setDebugLog([]); setPurchaseFeedback('');
    setChatSession(session => session + 1);
    setCheckoutLogBaseline(snapshotCheckoutEvents(purchases));
  };

  const handlePurchaseSaved = (messageId: string, watch: PublicWatch) => {
    purchaseStatuses.current.set(watch.id, watch.status);
    setPurchases(previous => [watch, ...previous.filter(w => w.id !== watch.id)]);
    setMessages(previous => previous.map(message => message.id === messageId
      ? { ...message, content: '', watchDraft: undefined, purchaseId: watch.id } : message));
    void refreshPurchases();
  };
  const unattachedPurchases = purchases.filter(watch => !['purchased', 'cancelled', 'expired', 'declined'].includes(watch.status) && !messages.some(message => message.purchaseId === watch.id));

  const handleProductBuy = (product: ProductSummary, model: string, color: string) => {
    if (isLoading) return;
    setPurchaseFeedback('');
    setMessages(prev => [...prev, { id: crypto.randomUUID(), role: 'assistant', content: '',
      watchDraft: { productId: product.id, model, color, quantity: 1, maxTotalCents: Math.round(product.price * 100), expiresDays: 7 } }]);
  };

  const checkoutLog = checkoutEventsSince(purchases, checkoutLogBaseline);

  const settings = <div className="p-4 space-y-5 text-sm">
    <h3 className="font-medium">Model settings</h3>
    <label className="block text-xs text-muted-foreground">Assistant model
      <select value={selected} disabled={isLoading || modelsLoading} onChange={e => { setSelected(e.target.value); setSelectedProvider(''); }}
        className="block w-full mt-2 p-2.5 border border-border rounded-md bg-background text-foreground text-sm">
        {!!models.length && !selected && <option value="" disabled>Choose a model</option>}
        {!models.length && <option>{modelsLoading ? 'Loading models…' : 'No models available'}</option>}
        {['Paid', 'Free'].map(tier => <optgroup key={tier} label={`${tier} models`}>{models.filter(model => model.id.endsWith(':free') === (tier === 'Free')).map(model => <option key={model.id} value={model.id}>{model.name}</option>)}</optgroup>)}
      </select>
    </label>
    {models.find(m => m.id === selected)?.pricing && <p className="text-xs text-muted-foreground">Input ${models.find(m => m.id === selected)!.pricing!.prompt} · Output ${models.find(m => m.id === selected)!.pricing!.completion} / 1M tokens</p>}
    {!!models.find(m => m.id === selected)?.providers?.length && <label className="block text-xs text-muted-foreground">Provider
      <select aria-label="Model provider" value={selectedProvider} disabled={isLoading} onChange={e => setSelectedProvider(e.target.value)} className="block w-full mt-2 p-2.5 border border-border rounded-md bg-background text-foreground text-sm">
        <option value="">Automatic</option>
        {models.find(m => m.id === selected)!.providers!.map(provider => <option key={provider.id} value={provider.id}>{provider.name}</option>)}
      </select>
    </label>}
    {catalogError && <p role="alert" className="text-xs text-destructive">{catalogError}</p>}
    <button disabled={isLoading || modelsLoading} onClick={() => void loadModels()} className="text-xs underline disabled:opacity-40">Refresh model catalog</button>
    {!configured && !modelsLoading && <p className="text-xs text-muted-foreground">Set OPENROUTER_API_KEY in chat-frontend/.env.local and restart the app.</p>}
    <div className="text-xs border-t border-border pt-3 space-y-2">
      <p>{wallet?.checkout?.ready ? 'Inline checkout ready' : 'Inline checkout unavailable'}</p>
      <p>{wallet?.ready ? 'Local Link account connected' : 'Link unavailable'} · {workerActive ? 'Worker running' : 'Worker offline'}</p>
      <p>{wallet?.email?.ready ? `Confirmation email ready · ${wallet.email.recipient}` : 'Confirmation email not configured'}</p>
      {wallet?.email && !wallet.email.ready && <p>Set {wallet.email.missing.join(', ')} in chat-frontend/.env.local.</p>}
      {purchaseError && <p role="alert" className="text-destructive">{purchaseError}</p>}
      <button onClick={() => { void refreshWallet(); void refreshPurchases(); }} className="underline">Refresh connection</button>
    </div>
  </div>;

  return (
    <div className="flex flex-col md:flex-row h-dvh overflow-hidden bg-background">
      <main className="flex flex-col flex-1 min-w-0 min-h-0">
      <header className="flex-shrink-0 h-14 flex items-center justify-between px-5 border-b border-border">
        <div className="flex items-center gap-3">
          <span className="font-display font-semibold text-sm tracking-tight">{MERCHANT_NAME}</span>
          <span className="text-xs text-muted-foreground hidden sm:block">{PERSONA_DESCRIPTION}</span>
        </div>
        <div className="flex items-center gap-1">
          <button onClick={handleNewChat} disabled={isLoading} aria-label="New chat"
            className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors px-2 py-1.5 rounded-md hover:bg-accent disabled:opacity-40">
            <RotateCcw className="size-3.5" /><span className="hidden sm:inline">New chat</span>
          </button>
          <button ref={consoleToggle} onClick={() => setDebugOpen(open => !open)} aria-label="Open demo console" aria-expanded={debugOpen}
            className={cn('flex items-center gap-1.5 text-xs px-2 py-1.5 rounded-md transition-colors', debugOpen ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground hover:bg-accent')}>
            <SlidersHorizontal className="size-3.5" /><span className="hidden sm:inline">Demo console</span>
          </button>
          <ThemeToggle />
        </div>
      </header>
      {purchaseFeedback && <div role="status" className="border-b border-border bg-accent px-5 py-3 text-sm flex justify-between gap-4"><span>{purchaseFeedback}</span><button aria-label="Dismiss purchase update" onClick={() => setPurchaseFeedback('')} className="text-xs underline shrink-0">Dismiss</button></div>}
      <div className="relative flex flex-col flex-1 min-h-0 overflow-hidden">
        <MessageList messages={messages} isLoading={isLoading} personaName={PERSONA_NAME} merchantName={MERCHANT_NAME}
          onPromptSelect={handleSend} onProductBuy={handleProductBuy}
          disabled={!ready} liveProducts={liveProducts} wallet={wallet} onPurchaseSaved={handlePurchaseSaved} onPurchaseChanged={() => void refreshPurchases()} purchases={purchases}
          purchaseContent={unattachedPurchases.length ? <section key={chatSession} className="space-y-3 mt-5" aria-label="Active purchases"><h2 className="text-xs font-semibold text-muted-foreground">Active purchases</h2>{unattachedPurchases.map(w => <PurchaseStatus key={w.id} watch={w} products={liveProducts} autoOpenPayment={false} onChanged={() => void refreshPurchases()} />)}</section> : undefined} />
        <InputArea onSend={handleSend} isLoading={isLoading} disabled={!ready}
          placeholder={modelsLoading ? 'Connecting to your assistant…' : 'Message your assistant…'} />
      </div>
      </main>
      <DebugPanel isOpen={debugOpen} onClose={closeConsole} conversationHistory={conversationHistory} debugLog={debugLog} settings={settings}
        checkoutRequests={<CheckoutRequestLog watches={checkoutLog} />} checkoutRequestCount={checkoutLog.reduce((sum, watch) => sum + watch.events.filter(event => event.request).length, 0)} />
    </div>
  );
}
