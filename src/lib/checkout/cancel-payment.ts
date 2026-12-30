import 'server-only';
import { and, eq, sql } from 'drizzle-orm';
import { db, type Transaction } from '@/lib/db';
import {
  inventoryItems,
  inventoryMovements,
  orderItems,
  orders,
  payments,
  promotions,
  trackingEvents,
} from '@/lib/db/schema';

/**
 * Returns an order's reserved units to sale and writes the ledger rows, inside
 * the caller's transaction. Only call it for an order that still holds its
 * reservation (awaiting payment through packed) — dispatch has already taken
 * the units off the shelf.
 */
export async function releaseOrderReservation(
  tx: Transaction,
  orderId: string,
  note: string,
) {
  const lines = await tx
    .select({
      variantId: orderItems.variantId,
      quantity: sql<number>`SUM(${orderItems.quantity})::int`,
    })
    .from(orderItems)
    .where(eq(orderItems.orderId, orderId))
    .groupBy(orderItems.variantId)
    .orderBy(orderItems.variantId);

  for (const line of lines) {
    if (!line.variantId) continue;
    const released = await tx
      .update(inventoryItems)
      .set({
        reserved: sql`${inventoryItems.reserved} - ${line.quantity}`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(inventoryItems.variantId, line.variantId),
          sql`${inventoryItems.reserved} >= ${line.quantity}`,
        ),
      )
      .returning({
        onHand: inventoryItems.onHand,
        reserved: inventoryItems.reserved,
      });
    const after = released[0];
    if (!after) {
      throw new Error(
        `Reservation invariant failed while releasing ${orderId}`,
      );
    }
    await tx.insert(inventoryMovements).values({
      variantId: line.variantId,
      reason: 'order_released',
      onHandDelta: 0,
      reservedDelta: -line.quantity,
      onHandAfter: after.onHand,
      reservedAfter: after.reserved,
      referenceType: 'order',
      referenceId: orderId,
      note,
    });
  }
}

/** Call after winning the order-state transition that ends an unpaid reservation. */
export async function releasePromotionReservation(
  tx: Transaction,
  promotionId: string | null,
) {
  if (!promotionId) return;
  await tx
    .update(promotions)
    .set({ usageCount: sql`GREATEST(${promotions.usageCount} - 1, 0)` })
    .where(eq(promotions.id, promotionId));
}

type ReservationOrder = {
  id: string;
  reference: string;
  promotionId: string | null;
};

/** The caller holds the order lock and has checked that it is still unpaid. */
export async function endUnpaidReservation(
  tx: Transaction,
  order: ReservationOrder,
  reason:
    | 'checkout_session_expired'
    | 'payment_failed'
    | 'payment_start_failed'
    | 'legacy_reservation_reconciled',
  reviewRef?: string,
) {
  await releaseOrderReservation(
    tx,
    order.id,
    `Released ${order.reference}: ${reason}${reviewRef ? ` (${reviewRef})` : ''}`,
  );
  await releasePromotionReservation(tx, order.promotionId);
  await tx
    .update(orders)
    .set({
      status: 'cancelled',
      paymentStatus: 'failed',
      cancelledAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(orders.id, order.id));
  await tx
    .update(payments)
    .set({
      status: 'failed',
      failureReason: reason,
      updatedAt: new Date(),
    })
    .where(eq(payments.orderId, order.id));
  await tx.insert(trackingEvents).values({
    orderId: order.id,
    status: 'cancelled',
    message:
      reason === 'checkout_session_expired'
        ? 'Payment window expired and the reserved items were released.'
        : 'Payment did not complete and the reserved items were released.',
    source: 'system',
  });
}

export async function cancelExpiredPayment(input: {
  reference: string;
  provider: string;
  providerReference: string | null;
  eventId: string;
  checkoutReference?: string | null;
  requireElapsedDeadline?: boolean;
  legacyReview?: { evidence: string; createdBefore: Date };
}) {
  return db.transaction(async (tx) => {
    const [order] = await tx
      .select({
        id: orders.id,
        reference: orders.reference,
        status: orders.status,
        paymentStatus: orders.paymentStatus,
        promotionId: orders.promotionId,
        provider: payments.provider,
        providerPayload: payments.providerPayload,
        expiresAt: orders.reservationExpiresAt,
        createdAt: orders.createdAt,
        capturedAt: payments.capturedAt,
        paymentRowStatus: payments.status,
      })
      .from(orders)
      .innerJoin(payments, eq(payments.orderId, orders.id))
      .where(eq(orders.reference, input.reference))
      .for('update', { of: orders });

    if (!order) return { ok: false as const, reason: 'not_found' as const };
    if (
      order.status !== 'pending_payment' ||
      !['pending', 'failed'].includes(order.paymentStatus)
    ) {
      return { ok: true as const, orderId: order.id, changed: false };
    }
    if (
      (order.provider !== input.provider && order.provider !== 'pending') ||
      (input.checkoutReference &&
        order.providerPayload?.checkoutSessionId &&
        input.checkoutReference !== order.providerPayload.checkoutSessionId)
    ) {
      return { ok: false as const, reason: 'provider_mismatch' as const };
    }
    if (input.legacyReview) {
      if (
        order.provider !== input.provider ||
        order.expiresAt ||
        order.capturedAt ||
        order.createdAt > input.legacyReview.createdBefore ||
        !['pending', 'failed'].includes(order.paymentRowStatus)
      ) {
        return {
          ok: false as const,
          reason: 'legacy_review_mismatch' as const,
        };
      }
      const [check] = await tx.execute<{ valid: boolean }>(sql`
        WITH lines AS (
          SELECT variant_id, SUM(quantity) AS quantity FROM order_items
          WHERE order_id = ${order.id} GROUP BY variant_id
        ), movements AS (
          SELECT variant_id, SUM(reserved_delta) AS quantity FROM inventory_movements
          WHERE reference_type = 'order' AND reference_id = ${order.id}
          GROUP BY variant_id HAVING SUM(reserved_delta) <> 0
        )
        SELECT EXISTS (SELECT 1 FROM lines) AND NOT EXISTS (
          SELECT 1 FROM lines FULL JOIN movements USING (variant_id)
          WHERE variant_id IS NULL OR lines.quantity IS DISTINCT FROM movements.quantity
        ) AS valid
      `);
      if (!check?.valid)
        return {
          ok: false as const,
          reason: 'legacy_ledger_mismatch' as const,
        };
    }
    if (input.requireElapsedDeadline) {
      const [elapsed] = await tx
        .select({ id: orders.id })
        .from(orders)
        .where(
          and(
            eq(orders.id, order.id),
            sql`${orders.reservationExpiresAt} <= clock_timestamp()`,
          ),
        );
      if (!elapsed)
        return { ok: true as const, orderId: order.id, changed: false };
    }

    const reason = input.legacyReview
      ? 'legacy_reservation_reconciled'
      : input.eventId === 'payment-start-failed'
        ? 'payment_start_failed'
        : 'checkout_session_expired';
    await endUnpaidReservation(tx, order, reason, input.legacyReview?.evidence);
    // Keep captured payment identifiers and session data available for review.
    if (!input.requireElapsedDeadline && !input.legacyReview) {
      await tx
        .update(payments)
        .set({
          provider: input.provider,
          providerReference: input.providerReference ?? undefined,
          providerPayload: {
            ...order.providerPayload,
            lastEventId: input.eventId,
          },
        })
        .where(eq(payments.orderId, order.id));
    }
    return { ok: true as const, orderId: order.id, changed: true };
  });
}
