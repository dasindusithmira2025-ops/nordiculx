import type { CartView } from '@/lib/cart';
import { hashToken } from '@/lib/tokens';

/** Identifies the items and payment terms the checkout page displayed. */
export function checkoutQuote(
  cart: Pick<CartView, 'id' | 'lines' | 'pricing'>,
) {
  const { pricing } = cart;
  return hashToken(
    JSON.stringify([
      cart.id,
      cart.lines.map((line) => [
        line.variantId,
        line.productId,
        line.sku,
        line.productName,
        line.variantName,
        line.quantity,
        line.unitPrice,
        pricing.lineDiscounts[line.variantId] ?? 0,
      ]),
      pricing.subtotal,
      pricing.discountTotal,
      pricing.shippingTotal,
      pricing.taxTotal,
      pricing.grandTotal,
      pricing.appliedPromotion?.id ?? null,
    ]),
  );
}
