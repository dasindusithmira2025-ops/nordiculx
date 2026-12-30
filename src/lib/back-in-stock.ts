import 'server-only';
import { and, eq, isNull, lte, sql } from 'drizzle-orm';
import { sellableStock } from '@/lib/checkout/stock';
import { db, type Transaction } from '@/lib/db';
import {
  backInStockSubscriptions,
  brands,
  inventoryItems,
  productVariants,
  products,
} from '@/lib/db/schema';
import { sendMail } from '@/lib/mail';
import { backInStockEmail } from '@/lib/mail/templates';
import { generateToken, hashToken } from '@/lib/tokens';

/**
 * Back-in-stock notifications.
 *
 * Subscribing is idempotent per (variant, email) — the unique index enforces
 * it, and a repeat request re-arms an already-notified row rather than adding
 * a second. `notifiedAt` is what stops a restock from mailing the same person
 * twice after a recorded delivery. The worker locks each subscription while
 * handing it off to mail and records the outcome before releasing the lock.
 *
 * Unsubscribing goes through a hashed token. The mailed link cannot be
 * reconstructed from a database dump, and it identifies exactly one row, so no
 * signed-in session is needed to act on it.
 */

const availableUnits = sellableStock(
  sql`${inventoryItems.onHand}`,
  sql`${inventoryItems.reserved}`,
  sql`${productVariants.id}`,
);

export type SubscribeResult =
  | { ok: true; alreadyInStock: boolean }
  | { ok: false; reason: 'unknown_variant' };

export async function subscribeToRestock(input: {
  variantId: string;
  email: string;
  userId: string | null;
}): Promise<SubscribeResult> {
  const rows = await db
    .select({
      variantId: productVariants.id,
      available: sql<number>`${availableUnits}`,
    })
    .from(productVariants)
    .innerJoin(products, eq(products.id, productVariants.productId))
    .leftJoin(inventoryItems, eq(inventoryItems.variantId, productVariants.id))
    .where(and(eq(productVariants.id, input.variantId), visibleVariant))
    .limit(1);

  const variant = rows[0];
  if (!variant) return { ok: false, reason: 'unknown_variant' };

  // Already sellable: no subscription is written, so the list never fills up
  // with requests that will never fire.
  if (variant.available > 0) return { ok: true, alreadyInStock: true };

  const token = generateToken();
  await db
    .insert(backInStockSubscriptions)
    .values({
      variantId: input.variantId,
      email: input.email,
      userId: input.userId,
      unsubscribeTokenHash: hashToken(token),
    })
    .onConflictDoUpdate({
      target: [
        backInStockSubscriptions.variantId,
        backInStockSubscriptions.email,
      ],
      // Re-arming: a customer who asked again after being notified, or after
      // unsubscribing, is waiting again.
      set: {
        notifiedAt: null,
        nextAttemptAt: new Date(),
        unsubscribedAt: null,
        userId: input.userId,
      },
    });

  return { ok: true, alreadyInStock: false };
}

const visibleVariant = and(
  eq(products.status, 'published'),
  eq(productVariants.status, 'published'),
  eq(productVariants.preorderOnly, false),
  isNull(products.deletedAt),
  isNull(productVariants.deletedAt),
);

function dueRestocks(database: typeof db | Transaction) {
  return database
    .select({
      id: backInStockSubscriptions.id,
      email: backInStockSubscriptions.email,
      productName: products.name,
      productSlug: products.slug,
      brandName: brands.name,
      variantName: productVariants.name,
    })
    .from(backInStockSubscriptions)
    .innerJoin(
      productVariants,
      eq(productVariants.id, backInStockSubscriptions.variantId),
    )
    .innerJoin(products, eq(products.id, productVariants.productId))
    .innerJoin(brands, eq(brands.id, products.brandId))
    .innerJoin(
      inventoryItems,
      eq(inventoryItems.variantId, productVariants.id),
    );
}

function dueForDelivery() {
  return and(
    visibleVariant,
    sql`${availableUnits} > 0`,
    isNull(backInStockSubscriptions.notifiedAt),
    isNull(backInStockSubscriptions.unsubscribedAt),
    lte(backInStockSubscriptions.nextAttemptAt, new Date()),
  );
}

async function deliverRestock(id: string) {
  return db.transaction(async (tx) => {
    const [subscription] = await dueRestocks(tx)
      .where(and(dueForDelivery(), eq(backInStockSubscriptions.id, id)))
      .for('update', { of: backInStockSubscriptions, skipLocked: true });
    if (!subscription) return null;

    const token = generateToken();
    const result = await sendMail(
      backInStockEmail({
        to: subscription.email,
        productName: subscription.productName,
        brandName: subscription.brandName,
        variantName: subscription.variantName,
        productSlug: subscription.productSlug,
        unsubscribeToken: token,
      }),
    );

    await tx
      .update(backInStockSubscriptions)
      .set(
        result.sent
          ? { notifiedAt: new Date(), unsubscribeTokenHash: hashToken(token) }
          : { nextAttemptAt: new Date(Date.now() + 5 * 60_000) },
      )
      .where(eq(backInStockSubscriptions.id, id));
    return result.sent;
  });
}

export async function dispatchRestockNotifications(variantId?: string) {
  const candidates = await dueRestocks(db)
    .where(
      and(
        dueForDelivery(),
        variantId
          ? eq(backInStockSubscriptions.variantId, variantId)
          : undefined,
      ),
    )
    .orderBy(
      backInStockSubscriptions.nextAttemptAt,
      backInStockSubscriptions.id,
    )
    .limit(25);

  let sent = 0;
  let failed = 0;
  for (let offset = 0; offset < candidates.length; offset += 5) {
    const outcomes = await Promise.all(
      candidates.slice(offset, offset + 5).map(({ id }) => deliverRestock(id)),
    );
    sent += outcomes.filter((outcome) => outcome === true).length;
    failed += outcomes.filter((outcome) => outcome === false).length;
  }
  return { sent, failed };
}

export async function notifyRestock(variantId: string) {
  return (await dispatchRestockNotifications(variantId)).sent;
}

/** Marks a subscription as unsubscribed. Returns false for an unknown token. */
export async function unsubscribeFromRestock(token: string): Promise<boolean> {
  const updated = await db
    .update(backInStockSubscriptions)
    .set({ unsubscribedAt: new Date() })
    .where(eq(backInStockSubscriptions.unsubscribeTokenHash, hashToken(token)))
    .returning({ id: backInStockSubscriptions.id });

  return updated.length > 0;
}

/** How many people are waiting on a variant. Shown on the admin product list. */
export async function waitingCount(variantId: string): Promise<number> {
  const rows = await db
    .select({ count: sql<number>`COUNT(*)::int` })
    .from(backInStockSubscriptions)
    .where(
      and(
        eq(backInStockSubscriptions.variantId, variantId),
        isNull(backInStockSubscriptions.notifiedAt),
        isNull(backInStockSubscriptions.unsubscribedAt),
      ),
    );
  return rows[0]?.count ?? 0;
}
