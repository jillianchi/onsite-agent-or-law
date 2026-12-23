'use client';
import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Clock3, LoaderCircle } from 'lucide-react';
import { LIMITED_DROP_PRODUCT_ID } from '@/src/lib/demo-inventory';
import { PaymentForm } from './PaymentForm';
import type { PaymentData, ProductSummary } from '@/src/lib/types';
import type { PublicWatch, WatchDraft, WalletConfig } from '@/src/lib/watch-types';
const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;
import { commerceAction, readCheckout, checkoutIsBusy } from '@/src/lib/commerce-client';
const field = 'w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground';
const button = 'rounded-lg bg-primary px-3 py-2 text-xs font-semibold text-primary-foreground disabled:opacity-40';
export function PurchaseSetup({ draft, products, wallet, onSaved }: { draft: WatchDraft; products: ProductSummary[]; wallet?: WalletConfig; onSaved: (watch: PublicWatch) => void }) {
  const [requestId] = useState(() => crypto.randomUUID());
  const [selectedModel, setSelectedModel] = useState(draft.model);
  const [selectedColor, setSelectedColor] = useState(draft.color);
  const [quantity, setQuantity] = useState(draft.quantity);
  const [limit, setLimit] = useState((draft.maxTotalCents / 100).toFixed(2));
  const [days, setDays] = useState(draft.expiresDays);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const product = products.find(p => p.id === draft.productId);
  const stock = product?.availability?.find(v => v.model === selectedModel && v.color === selectedColor)?.available;
  const waiting = stock !== undefined && stock < quantity;
  const total = Math.round((product?.price ?? 0) * 100) * quantity;
  function changeQuantity(next: number) {
    if (Math.round(Number(limit) * 100) === total && product) setLimit((product.price * next).toFixed(2));
    setQuantity(next);
  }
  async function save(event: React.FormEvent) {
    event.preventDefault(); if (busy) return; setBusy(true); setError('');
    try {
      const details = { ...draft, model: selectedModel, color: selectedColor, quantity, maxTotalCents: waiting ? Math.round(Number(limit) * 100) : total, expiresDays: days };
      const result = waiting
        ? await commerceAction('/api/watches/', 'POST', details)
        : await commerceAction('/api/checkout/', 'POST', { action: 'create', draft: details, requestId });
      onSaved(result.watch);
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not start purchase.'); setBusy(false); }
  }
  return <form onSubmit={save} aria-label="Confirm purchase" className="ml-10 my-3 max-w-lg rounded-xl border border-border bg-card p-4 space-y-3">
    <div className="flex justify-between gap-3"><h3 className="font-semibold text-sm">{waiting ? 'Buy it when it’s back' : 'Ready to buy?'}</h3></div>
    <p className="text-sm">{quantity} × {product?.name ?? 'Loading item…'}{selectedModel && ` · ${selectedModel}`}{selectedColor && ` · ${selectedColor}`}</p>
    <p className="text-lg font-semibold">{money(total)}<span className="ml-2 text-xs font-normal text-muted-foreground">total</span></p>
    <p className="text-sm text-muted-foreground">{waiting
      ? `I’ll watch this exact item for ${days} ${days === 1 ? 'day' : 'days'}, up to ${money(Math.round(Number(limit) * 100))}. When it’s available, I’ll ask you to approve in Link and then place the order.`
      : 'Pay securely here with your preferred payment method.'}</p>
    {waiting && wallet?.email?.ready && <p className="text-xs text-muted-foreground">Your order confirmation will be emailed to {wallet.email.recipient}.</p>}
    <details><summary className="text-xs underline cursor-pointer w-fit">Change details</summary><div className="space-y-3 pt-3">
      {(product?.options?.models?.length ?? 0) > 1 && <label className="block text-xs space-y-1">Model<select aria-label="Purchase model" className={field} value={selectedModel} onChange={e => setSelectedModel(e.target.value)}>{product!.options!.models!.map(model => <option key={model} value={model}>{model}</option>)}</select></label>}
      {(product?.options?.colors?.length ?? 0) > 1 && <label className="block text-xs space-y-1">Color<select aria-label="Purchase color" className={field} value={selectedColor} onChange={e => setSelectedColor(e.target.value)}>{product!.options!.colors!.map(color => <option key={color} value={color}>{color}</option>)}</select></label>}
      <div className="grid grid-cols-2 gap-3">
        <label className="text-xs space-y-1">Quantity<input aria-label="Purchase quantity" className={field} type="number" min="1" max="10" required value={quantity} onChange={e => changeQuantity(Number(e.target.value))} /></label>
        {waiting && <label className="text-xs space-y-1">Maximum total (USD)<input aria-label="Maximum purchase total" className={field} type="number" min={product ? (product.price * quantity).toFixed(2) : '0.01'} max="1000" step="0.01" required value={limit} onChange={e => setLimit(e.target.value)} /></label>}
      </div>
      {waiting && <label className="block text-xs space-y-1">Keep this request for<select aria-label="Purchase expiry" className={field} value={days} onChange={e => setDays(Number(e.target.value))}>{[...new Set([1, 3, 7, 14, 30, draft.expiresDays])].sort((a, b) => a - b).map(n => <option key={n} value={n}>{n} {n === 1 ? 'day' : 'days'}</option>)}</select></label>}
    </div></details>
    {waiting && !wallet?.ready && <p className="text-xs text-muted-foreground">Link is unavailable. Check Settings in the demo console.</p>}
    {!waiting && !wallet?.checkout?.ready && <p className="text-xs text-muted-foreground">Checkout is unavailable. Check Settings in the demo console.</p>}
    {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    <button className={button} type="submit" disabled={busy || (waiting ? !wallet?.ready : !wallet?.checkout?.ready) || !product || stock === undefined}>{busy ? 'Preparing…' : waiting ? 'Buy when available' : 'Continue to payment'}</button>
  </form>;
}
function DirectPayment({ watch, onChanged }: { watch: PublicWatch; onChanged: () => void }) {
  const [paymentData, setPaymentData] = useState<PaymentData>();
  const [loading, setLoading] = useState(false);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const opening = useRef<Promise<void> | null>(null);
  const verifying = useRef<Promise<void> | null>(null);
  function showError(error: unknown) {
    if (checkoutIsBusy(error)) setNotice('Checkout is still updating. Please check again in a moment.');
    else setError(error instanceof Error ? error.message : 'Could not open checkout.');
  }
  function open() {
    // React development effects can run twice; share the first request.
    if (opening.current) return opening.current;
    setLoading(true); setError(''); setNotice('');
    const request = (async () => {
      try {
        const result = await readCheckout(watch.id, 'open');
        setPaymentData(result.paymentData); setError(''); setNotice(''); onChanged();
      } catch (error) { showError(error); }
      finally { setLoading(false); opening.current = null; }
    })();
    opening.current = request;
    return request;
  }
  useEffect(() => { void open(); }, [watch.id]); // Reopen the same PaymentIntent after refresh.
  function verify(): Promise<void> {
    if (verifying.current) return verifying.current;
    setChecking(true); setError(''); setNotice('');
    const request = (async () => {
      try {
        const result = await readCheckout(watch.id, 'verify');
        onChanged();
        if (result.watch.status !== 'purchased') throw new Error('Payment is still being confirmed. Your order will update here.');
      } finally { setChecking(false); verifying.current = null; }
    })();
    verifying.current = request;
    return request;
  }
  return <div className="space-y-2">
    {watch.paymentStatus === 'processing' ? <p className="text-sm text-muted-foreground">Your payment is processing. I’ll confirm your order here when it’s complete.</p>
      : paymentData ? <PaymentForm paymentData={paymentData} onSuccess={verify} />
      : <button type="button" className={button} onClick={() => void open()} disabled={loading || checking}>{loading ? 'Opening checkout…' : 'Open payment form'}</button>}
    {notice && <p role="status" className="text-xs text-muted-foreground">{notice}</p>}
    {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    <button type="button" className="text-xs underline text-muted-foreground" disabled={loading || checking} onClick={() => { void verify().catch(showError); }}>{checking ? 'Checking payment…' : 'Check payment status'}</button>
  </div>;
}

const statusText: Record<PublicWatch['status'], string> = {
  awaiting_payment: 'Complete your payment', watching: 'Watching for your item', requesting_approval: 'Getting your Link approval ready', awaiting_approval: 'Your order is ready for approval',
  purchasing: 'Approval received — placing your order', purchased: 'You’re all set — order confirmed', cancelled: 'Purchase cancelled', expired: 'Purchase request expired', declined: 'Approval declined', needs_attention: 'Your purchase needs attention',
};
export function PurchaseStatus({ watch, products, onChanged, autoOpenPayment = true }: { watch: PublicWatch; products: ProductSummary[]; onChanged: () => void; autoOpenPayment?: boolean }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [restocking, setRestocking] = useState(false);
  const [paymentOpen, setPaymentOpen] = useState(autoOpenPayment);
  const unfinishedCheckout = watch.checkoutMode === 'direct' && watch.status === 'awaiting_payment';
  useEffect(() => { setError(''); }, [watch.status]);
  const canCancel = ['awaiting_payment', 'watching', 'requesting_approval', 'awaiting_approval'].includes(watch.status) && watch.paymentStatus !== 'processing';
  const available = products.find(p => p.id === watch.productId)?.availability?.find(v => v.model === watch.model && v.color === watch.color)?.available ?? 0;
  const preparing = watch.status === 'watching' && available >= watch.quantity;
  const active = preparing || ['requesting_approval', 'purchasing'].includes(watch.status);
  async function cancel() { setBusy(true); setError(''); try { await commerceAction('/api/watches/', 'DELETE', { id: watch.id }); onChanged(); } catch (e) { setError(e instanceof Error ? e.message : 'Cancellation failed.'); } finally { setBusy(false); } }
  async function restock() {
    setRestocking(true); setError('');
    try { await commerceAction('/api/restock/', 'POST', { watchId: watch.id }); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not restock this item.'); }
    finally { setRestocking(false); onChanged(); }
  }
  return <article aria-live="polite" aria-atomic="true" className={`rounded-xl border bg-card p-4 space-y-3 ${watch.status === 'purchased' ? 'border-green-500/40' : 'border-border'}`}>
    <div className="flex items-center gap-2">
      {watch.status === 'purchased' ? <CheckCircle2 className="size-5 text-green-600 shrink-0" /> : active ? <LoaderCircle className="size-4 animate-spin shrink-0" /> : <Clock3 className="size-4 shrink-0 text-muted-foreground" />}
      <h3 className="text-sm font-semibold">{watch.checkoutMode === 'direct' && watch.paymentStatus === 'processing' ? 'Confirming your payment' : unfinishedCheckout && !paymentOpen ? 'Unfinished checkout' : preparing ? 'Preparing your order' : statusText[watch.status]}</h3>
    </div>
    <p className="text-sm">{watch.quantity} × {watch.productName}{watch.model && ` · ${watch.model}`}{watch.color && ` · ${watch.color}`}</p>
    {unfinishedCheckout && (paymentOpen || watch.paymentStatus === 'processing'
      ? <DirectPayment key={watch.id} watch={watch} onChanged={onChanged} />
      : <div className="flex items-center justify-between gap-3"><span className="text-sm font-semibold">{money(watch.amountCents)}</span><button type="button" className={button} onClick={() => setPaymentOpen(true)}>Resume payment</button></div>)}
    {watch.status === 'watching' && !preparing && <p className="text-sm text-muted-foreground">I’ll watch for it until {new Date(watch.expiresAt).toLocaleDateString()}, up to {money(watch.maxTotalCents)}. When it’s back, you’ll approve in Link before I place the order.</p>}
    {(preparing || watch.status === 'requesting_approval') && <p className="text-sm text-muted-foreground">I’m preparing your {money(watch.amountCents)} purchase. Your Link approval will appear here shortly.</p>}
    {watch.status === 'awaiting_approval' && <p className="text-sm text-muted-foreground">Approve {money(watch.amountCents)} in Link. I’ll complete the payment automatically once you approve, then confirm your order here.</p>}
    {watch.status === 'purchasing' && <p className="text-sm text-muted-foreground">You’ve approved {money(watch.amountCents)}. I’m completing the payment — you don’t need to submit it again.</p>}
    {watch.status === 'purchased' && <p className="text-sm"><strong>{money(watch.amountCents)}</strong> paid.<span className="block text-xs text-muted-foreground mt-1">Order {watch.id.slice(0, 8)}</span></p>}
    {watch.status === 'purchased' && watch.confirmation && watch.confirmation.status !== 'skipped' && <p className="text-xs text-muted-foreground">{watch.confirmation.status === 'sent'
      ? `Confirmation emailed to ${watch.confirmation.to}.`
      : watch.confirmation.status === 'pending' ? `Confirmation email queued for ${watch.confirmation.to}.`
      : 'Your order is confirmed. The confirmation email needs attention.'}</p>}
    {watch.error && !['purchased', 'cancelled'].includes(watch.status) && <p className="text-xs text-destructive">{watch.error}</p>}
    {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    <div className="flex gap-4 items-center">
      {unfinishedCheckout && paymentOpen && watch.paymentStatus !== 'processing' && !autoOpenPayment && <button type="button" className="text-xs text-muted-foreground underline" onClick={() => setPaymentOpen(false)}>Hide payment form</button>}
      {watch.status === 'awaiting_approval' && watch.approvalUrl && <a href={watch.approvalUrl} target="_blank" rel="noopener noreferrer" className={button}>Approve {money(watch.amountCents)} in Link</a>}
      {watch.status === 'awaiting_approval' && !watch.approvalUrl && <p className="text-xs text-muted-foreground">Check the Link app for your approval request.</p>}
      {watch.status === 'purchased' && watch.confirmation?.receiptUrl && <a href={watch.confirmation.receiptUrl} target="_blank" rel="noopener noreferrer" className="text-xs underline">View receipt</a>}
      {watch.status === 'purchased' && !watch.confirmation?.receiptUrl && watch.paymentIntentId && <a href={`https://dashboard.stripe.com/test/payments/${watch.paymentIntentId}`} target="_blank" rel="noopener noreferrer" className="text-xs underline">View payment</a>}
      {canCancel && <button disabled={busy || restocking} onClick={cancel} className="text-xs text-muted-foreground underline disabled:opacity-40">{busy ? 'Cancelling…' : 'Cancel request'}</button>}
    </div>
    {watch.productId === LIMITED_DROP_PRODUCT_ID && watch.status === 'watching' && <div className="border-t border-border pt-2"><button type="button" onClick={() => void restock()} disabled={busy || restocking} className="text-xs underline text-muted-foreground disabled:opacity-40">{restocking ? 'Restocking…' : 'Simulate restock'}</button></div>}
  </article>;
}
export function CheckoutRequestLog({ watches }: { watches: PublicWatch[] }) {
  return <section className="space-y-3" aria-label="Checkout requests"><h3 className="text-sm font-semibold">Payments & email</h3>
    {!watches.length && <p className="text-xs text-muted-foreground">No checkout requests yet.</p>}
    {watches.map(w => <details key={w.id} open className="border border-border rounded-lg p-3"><summary className="text-xs cursor-pointer font-medium">{w.productName} · {statusText[w.status]}</summary>
      <p className="text-[11px] text-muted-foreground mt-2">Purchase {w.id.slice(0, 8)}</p>
      {w.events.map((event, i) => <details key={i} className="mt-3 border-t border-border pt-2"><summary className="text-xs cursor-pointer">{new Date(event.at).toLocaleTimeString()} · {event.label}</summary>
        <pre className="text-[11px] font-mono bg-background rounded p-2 mt-2 overflow-auto max-h-80 whitespace-pre-wrap break-all">{JSON.stringify({ request: event.request, response: event.response }, null, 2)}</pre>
      </details>)}
    </details>)}
  </section>;
}
