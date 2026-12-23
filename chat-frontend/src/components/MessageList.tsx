'use client';

import { useEffect, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { Message, TypingIndicator } from './Message';
import { RecommendationCard } from './RecommendationCard';
import { PurchaseSetup, PurchaseStatus } from './PurchaseFlow';
import type { WalletConfig, PublicWatch } from '@/src/lib/watch-types';
import { WelcomeScreen } from './WelcomeScreen';
import type { ChatMessage, ProductSummary } from '@/src/lib/types';
import { cn } from '@/src/lib/utils';

export function MessageList({
  messages,
  isLoading,
  personaName,
  merchantName,
  onPromptSelect,
  onProductBuy,
  disabled = false,
  liveProducts, wallet, onPurchaseSaved, onPurchaseChanged, purchases, purchaseContent,
}: {
  messages: ChatMessage[];
  isLoading: boolean;
  personaName: string;
  merchantName: string;
  onPromptSelect: (prompt: string) => void;
  onProductBuy: (product: ProductSummary, model: string, color: string) => void;
  disabled?: boolean;
  liveProducts: ProductSummary[]; wallet?: WalletConfig; onPurchaseSaved: (messageId: string, watch: PublicWatch) => void; onPurchaseChanged: () => void; purchases: PublicWatch[]; purchaseContent?: React.ReactNode;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const [isAtBottom, setIsAtBottom] = useState(true);

  // Polling creates new objects even when nothing changed. Scroll only for
  // conversation activity or meaningful purchase progress, never idle polling.
  const purchaseProgress = JSON.stringify(purchases.map(watch => [watch.id, watch.status, watch.paymentStatus, watch.confirmation?.status, watch.approvalUrl, watch.error]));
  useEffect(() => {
    if (isAtBottom && (messages.length > 0 || isLoading)) {
      bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, isLoading, isAtBottom, purchaseProgress]);

  const handleScroll = () => {
    const el = containerRef.current;
    if (!el) return;
    setIsAtBottom(el.scrollHeight - el.scrollTop - el.clientHeight < 60);
  };

  const isEmpty = messages.length === 0 && !isLoading;
  useEffect(() => {
    if (isEmpty && containerRef.current) containerRef.current.scrollTop = 0;
  }, [isEmpty]);

  return (
    <div className="relative flex-1 overflow-hidden">
      <div
        ref={containerRef}
        onScroll={handleScroll}
        className="h-full overflow-y-auto scrollbar-hide px-4 md:px-6"
      >
        <div className="mx-auto py-6 pb-40 max-w-3xl">
          {isEmpty ? (
            <WelcomeScreen
              personaName={personaName}
              merchantName={merchantName}
              onPromptSelect={onPromptSelect}
              disabled={disabled}
            />
          ) : (
            <>
              {messages.map((msg) => (
                <div key={msg.id}>
                  {msg.content && <Message message={msg} />}

                  {/* Recommendation cards — shown instead of the AI listing text */}
                  {msg.role === 'assistant' && msg.productList && msg.productList.length > 0 && (
                    <div className="flex gap-3 overflow-x-auto pb-3 pl-10 scrollbar-hide mt-2">
                      {msg.productList.map((product) => (
                        <RecommendationCard
                          key={product.id}
                          product={liveProducts.find(p => p.id === product.id) ?? product}
                          onBuy={onProductBuy}
                          disabled={isLoading || disabled}
                        />
                      ))}
                    </div>
                  )}

                  {msg.watchDraft && <PurchaseSetup draft={msg.watchDraft} products={liveProducts} wallet={wallet} onSaved={watch => onPurchaseSaved(msg.id, watch)} />}
                  {msg.purchaseId && <div className="ml-10 my-3 max-w-lg">{purchases.find(w => w.id === msg.purchaseId)
                    ? <PurchaseStatus watch={purchases.find(w => w.id === msg.purchaseId)!} products={liveProducts} onChanged={onPurchaseChanged} />
                    : <p className="text-sm text-muted-foreground">Updating your purchase…</p>}</div>}
                </div>
              ))}
              {isLoading && <TypingIndicator />}
            </>
          )}
          {purchaseContent}
          <div ref={bottomRef} />
        </div>
      </div>

      {!isAtBottom && (
        <button
          onClick={() => {
            bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
            setIsAtBottom(true);
          }}
          className={cn(
            'absolute bottom-4 left-1/2 -translate-x-1/2',
            'size-8 rounded-full bg-card border border-border shadow-lg',
            'flex items-center justify-center',
            'text-muted-foreground hover:text-foreground transition-colors z-10'
          )}
        >
          <ChevronDown className="size-4" />
        </button>
      )}
    </div>
  );
}
