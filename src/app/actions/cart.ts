'use server';

import { storefrontSellableStock } from '@/lib/checkout/stock';
import { revalidatePath } from 'next/cache';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db, type Transaction } from '@/lib/db';
import { cartItems, carts, promotions } from '@/lib/db/schema';
import { ensureCart, getCart, readCart } from '@/lib/cart';
import { checkPromotion, promotionRejectionMessage } from '@/lib/cart/pricing';
import {
  quantitySchema,
  uuidSchema,
  actionError,
  actionOk,
  type ActionResult,
} from '@/lib/validation';
import { rateLimit } from '@/lib/rate-limit';
import { trackEvent } from '@/lib/analytics';

/**
 * Cart mutations.
 *
 * Every action re-reads stock from the database before writing. Availability
 * checked here is advisory — it produces a good error message — and is checked
 * again authoritatively inside the order transaction, because between adding
 * to a bag and paying, somebody else may take the last unit.
 */

const addSchema = z.object({
  variantId: uuidSchema,
  quantity: quantitySchema.default(1),
});

async function editCart<T>(
  cartId: string,
  edit: (
    tx: Transaction,
    cart: { id: string; promotionCode: string | null },
  ) => Promise<ActionResult<T>>,
): Promise<ActionResult<T>> {
  return db.transaction(async (tx) => {
    const [cart] = await tx
      .select({ id: carts.id, promotionCode: carts.promotionCode })
      .from(carts)
      .where(
        and(
          eq(carts.id, cartId),
          sql`${carts.convertedOrderId} IS NULL AND ${carts.expiresAt} > NOW()`,
        ),
      )
      .for('update');
    if (!cart)
      return actionError(
        'This bag is no longer active. Please reopen your bag.',
      );
    return edit(tx, cart);
  });
}

/** Sellable units for a variant right now. */
async function availableFor(
  tx: Transaction,
  variantId: string,
): Promise<{
  available: number;
  preorderOnly: boolean;
  exists: boolean;
}> {
  const rows = (await tx.execute(sql`
    SELECT
      ${storefrontSellableStock}::int AS available,
      pv.preorder_only
    FROM product_variants pv
    JOIN products p ON p.id = pv.product_id
    LEFT JOIN inventory_items i ON i.variant_id = pv.id
    WHERE pv.id = ${variantId}
      AND pv.status = 'published' AND pv.deleted_at IS NULL
      AND p.status = 'published' AND p.deleted_at IS NULL
    LIMIT 1
  `)) as unknown as { available: number; preorder_only: boolean }[];

  const row = rows[0];
  if (!row) return { available: 0, preorderOnly: false, exists: false };
  return {
    available: row.available,
    preorderOnly: row.preorder_only,
    exists: true,
  };
}

export async function addToCart(input: {
  variantId: string;
  quantity?: number;
}): Promise<ActionResult<{ itemCount: number }>> {
  const limit = await rateLimit('cart-add', { limit: 60, windowSeconds: 60 });
  if (!limit.allowed) {
    return actionError('Too many requests. Please slow down for a moment.');
  }

  const parsed = addSchema.safeParse(input);
  if (!parsed.success) return actionError('That item could not be added.');
  const { variantId, quantity } = parsed.data;

  const cartId = await ensureCart();
  const edited = await editCart(cartId, async (tx) => {
    const stock = await availableFor(tx, variantId);
    if (!stock.exists) {
      return actionError('That product is no longer available.');
    }

    // How many of this variant are already in the bag, so the check applies to
    // the resulting total rather than to this request in isolation.
    const existingRows = await tx
      .select({ quantity: cartItems.quantity })
      .from(cartItems)
      .where(
        and(eq(cartItems.cartId, cartId), eq(cartItems.variantId, variantId)),
      )
      .limit(1);

    const desired = (existingRows[0]?.quantity ?? 0) + quantity;

    if (desired > 99)
      return actionError('You can add up to 99 units of this item.');
    if (stock.preorderOnly)
      return actionError(
        'Pre-order Only items are currently unavailable for checkout.',
      );
    if (desired > stock.available) {
      return actionError(
        stock.available === 0
          ? 'That size is out of stock.'
          : `Only ${stock.available} left — your bag already has ${existingRows[0]?.quantity ?? 0}.`,
      );
    }

    await tx
      .insert(cartItems)
      .values({ cartId, variantId, quantity })
      .onConflictDoUpdate({
        target: [cartItems.cartId, cartItems.variantId],
        set: {
          quantity: sql`${cartItems.quantity} + ${quantity}`,
          updatedAt: new Date(),
        },
      });
    return actionOk();
  });
  if (!edited.ok) return actionError(edited.error);

  await trackEvent('add_to_cart', { variantId, quantity });

  revalidatePath('/cart');
  const cart = await getCart();
  return actionOk({ itemCount: cart.itemCount });
}

export async function updateCartItemQuantity(input: {
  itemId: string;
  quantity: number;
}): Promise<ActionResult> {
  const parsed = z
    .object({
      itemId: uuidSchema,
      quantity: z.coerce.number().int().min(0).max(99),
    })
    .safeParse(input);
  if (!parsed.success) return actionError('That quantity is not valid.');

  const { itemId, quantity } = parsed.data;
  const cart = await getCart();
  // Ownership check: the line must belong to THIS visitor's cart. Without it,
  // knowing any cart item id would let anyone edit a stranger's bag.
  const line = cart.lines.find((l) => l.id === itemId);
  if (!line) return actionError('That item is no longer in your bag.');

  const edited = await editCart(cart.id, async (tx) => {
    if (quantity === 0) {
      await tx.delete(cartItems).where(eq(cartItems.id, itemId));
      return actionOk();
    }

    const stock = await availableFor(tx, line.variantId);
    if (stock.preorderOnly)
      return actionError(
        'Pre-order Only items are currently unavailable for checkout.',
      );
    if (quantity > stock.available) {
      return actionError(
        stock.available === 0
          ? 'That size is now out of stock.'
          : `Only ${stock.available} available.`,
      );
    }

    await tx
      .update(cartItems)
      .set({ quantity, updatedAt: new Date() })
      .where(eq(cartItems.id, itemId));

    return actionOk();
  });
  revalidatePath('/cart');
  return edited;
}

export async function removeCartItem(itemId: string): Promise<ActionResult> {
  if (!uuidSchema.safeParse(itemId).success) {
    return actionError('That item could not be removed.');
  }

  const cart = await getCart();
  const line = cart.lines.find((l) => l.id === itemId);
  if (!line) return actionOk();

  const edited = await editCart(cart.id, async (tx) => {
    await tx.delete(cartItems).where(eq(cartItems.id, itemId));
    return actionOk();
  });
  if (!edited.ok) return edited;
  await trackEvent('remove_from_cart', { variantId: line.variantId });

  revalidatePath('/cart');
  return actionOk();
}

export async function applyPromotionCode(code: string): Promise<ActionResult> {
  const limit = await rateLimit('promo-code', {
    limit: 15,
    windowSeconds: 300,
  });
  if (!limit.allowed) {
    return actionError('Too many attempts. Please try again shortly.');
  }

  const normalised = code.trim().toUpperCase();
  if (!normalised) return actionError('Enter a code.');

  const cart = await getCart();
  if (cart.lines.length === 0) {
    return actionError('Add something to your bag before applying a code.');
  }

  const edited = await editCart(cart.id, async (tx, lockedCart) => {
    const current = await readCart(lockedCart, tx);
    if (current.lines.length === 0)
      return actionError('Add something to your bag before applying a code.');
    const [promotion] = await tx
      .select()
      .from(promotions)
      .where(eq(promotions.code, normalised));
    const check = checkPromotion(promotion ?? null, current.pricedLines);
    if (!check.valid)
      return actionError(promotionRejectionMessage(check.reason));
    await tx
      .update(carts)
      .set({ promotionCode: normalised, updatedAt: new Date() })
      .where(eq(carts.id, cart.id));
    return actionOk();
  });
  if (!edited.ok) return edited;

  revalidatePath('/cart');
  revalidatePath('/checkout');
  return actionOk();
}

export async function removePromotionCode(): Promise<ActionResult> {
  const cart = await getCart();
  if (!cart.id) return actionOk();

  const edited = await editCart(cart.id, async (tx) => {
    await tx
      .update(carts)
      .set({ promotionCode: null, updatedAt: new Date() })
      .where(eq(carts.id, cart.id));
    return actionOk();
  });
  if (!edited.ok) return edited;

  revalidatePath('/cart');
  revalidatePath('/checkout');
  return actionOk();
}
