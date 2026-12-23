import { stockKey, type WatchStore } from '../../src/lib/watch-store';

type Variant = { productId: string; model: string; color: string };
export function setStock(store: WatchStore, variant: Variant, quantity: number) {
  store.db.prepare('UPDATE inventory SET available=? WHERE variant=?').run(quantity, stockKey(variant.productId, variant.model, variant.color));
}
export function addStock(store: WatchStore, variant: Variant & { quantity: number }) {
  store.db.prepare('UPDATE inventory SET available=available+? WHERE variant=?').run(variant.quantity, stockKey(variant.productId, variant.model, variant.color));
}
