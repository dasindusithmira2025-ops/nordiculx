import 'server-only';
import { and, eq, sql } from 'drizzle-orm';
import { db } from '@/lib/db';
import { env } from '@/lib/env';
import { endUnpaidReservation } from './cancel-payment';
import {
  notificationDeliveries,
  orders,
  payments,
  trackingEvents,
} from '@/lib/db/schema';

/**
 * Marks an order paid (or failed) from an authoritative payment result.
 *
 * "Authoritative" means the mock driver, which is only permitted outside
 * production, or a signature-verified provider notification. Nothing that
 * arrives on a browser redirect reaches this function — anybody can request a
 * return URL with any query string, so treating one as proof of payment would
 * hand out free orders.
 *
 * Idempotent by design. Providers retry notifications, sometimes for hours, and
 * a retry must not append a second tracking event or double-count a promotion.
 * The status transition is guarded in the WHERE clause, so a repeat updates zero
 * rows and does nothing else.
 */

export type ConfirmPaymentInput = {
  orderId?: string;
  reference: string;
  status: 'paid' | 'failed' | 'pending';
  provider: string;
  providerReference: string | null;
  method?: string | null;
  /** Cents, as the provider reported it. Compared against the order total. */
  amount?: number | null;
  currency?: string | null;
  checkoutReference?: string | null;
  eventId?: string | null;
  /** Set only after Stripe itself confirms capture for this hosted checkout. */
  verifiedStripeCapture?: boolean;
};

export type ConfirmPaymentResult =
  | { ok: true; orderId: string; changed: boolean }
  | {
      ok: false;
      reason:
        | 'not_found'
        | 'order_mismatch'
        | 'amount_mismatch'
        | 'currency_mismatch'
        | 'provider_mismatch'
        | 'checkout_mismatch';
    };

export async function confirmPayment(
  input: ConfirmPaymentInput,
): Promise<ConfirmPaymentResult> {
  return db.transaction(async (tx) => {
    const rows = await tx
      .select({
        id: orders.id,
        reference: orders.reference,
        promotionId: orders.promotionId,
        paymentReference: payments.providerReference,
        grandTotal: orders.grandTotal,
        status: orders.status,
        paymentStatus: orders.paymentStatus,
        currency: orders.currency,
        provider: payments.provider,
        providerPayload: payments.providerPayload,
      })
      .from(orders)
      .innerJoin(payments, eq(payments.orderId, orders.id))
      .where(eq(orders.reference, input.reference))
      .for('update', { of: orders })
      .limit(1);

    const order = rows[0];
    if (!order) return { ok: false as const, reason: 'not_found' as const };
    if (input.orderId && input.orderId !== order.id) {
      return { ok: false as const, reason: 'order_mismatch' as const };
    }
    if (
      input.currency &&
      input.currency.toUpperCase() !== order.currency.toUpperCase()
    ) {
      return { ok: false as const, reason: 'currency_mismatch' as const };
    }
    if (order.provider !== 'pending' && order.provider !== input.provider) {
      return { ok: false as const, reason: 'provider_mismatch' as const };
    }
    const payload = order.providerPayload ?? {};
    if (
      input.checkoutReference &&
      payload.checkoutSessionId &&
      input.checkoutReference !== payload.checkoutSessionId
    ) {
      return { ok: false as const, reason: 'checkout_mismatch' as const };
    }
    if (input.eventId && payload.lastEventId === input.eventId) {
      return { ok: true as const, orderId: order.id, changed: false };
    }

    // An underpaid order must never be marked paid. Providers can be told the
    // wrong amount by a tampered checkout form, so the order's own total — which
    // was computed server-side — is the number that counts.
    if (input.status === 'paid' && input.amount !== order.grandTotal) {
      return { ok: false as const, reason: 'amount_mismatch' as const };
    }

    // Already settled: a retry, so there is nothing to do and nothing to log.
    if (
      order.paymentStatus === 'paid' ||
      order.paymentStatus === 'refunded' ||
      (order.status !== 'pending_payment' &&
        order.paymentStatus === 'failed' &&
        input.status === 'failed')
    ) {
      return { ok: true as const, orderId: order.id, changed: false };
    }

    // Recheck wall time after obtaining the order lock. Cleanup and settlement
    // arbitrate on this same lock, and an elapsed hold cannot be revived.
    if (
      order.status === 'pending_payment' &&
      ['pending', 'failed'].includes(order.paymentStatus)
    ) {
      const [elapsed] = await tx
        .select({ id: orders.id })
        .from(orders)
        .where(
          and(
            eq(orders.id, order.id),
            sql`${orders.reservationExpiresAt} <= clock_timestamp()`,
          ),
        );
      const stripeCapture =
        input.provider === 'stripe' &&
        input.status === 'paid' &&
        input.verifiedStripeCapture;
      if ((elapsed && !stripeCapture) || input.status === 'failed') {
        await endUnpaidReservation(
          tx,
          order,
          elapsed ? 'checkout_session_expired' : 'payment_failed',
        );
        order.status = 'cancelled';
        if (input.status === 'failed') {
          await tx
            .update(payments)
            .set({
              provider: input.provider,
              providerReference:
                input.providerReference ?? order.paymentReference,
              providerPayload: input.eventId
                ? { ...payload, lastEventId: input.eventId }
                : payload,
            })
            .where(eq(payments.orderId, order.id));
          return { ok: true as const, orderId: order.id, changed: true };
        }
      }
    }
    if (order.status === 'cancelled' && input.status !== 'paid') {
      return { ok: true as const, orderId: order.id, changed: false };
    }

    // Money arriving for an order that was already cancelled — its payment
    // window lapsed and its stock went back on sale. Confirming it would ship
    // units that may already be sold to somebody else, so the payment is
    // recorded, the order stays cancelled, and staff refund or re-fulfil it.
    if (input.status === 'paid' && order.status === 'cancelled') {
      await tx
        .update(payments)
        .set({
          provider: input.provider,
          providerReference: input.providerReference,
          status: 'paid',
          method: input.method ?? null,
          providerPayload: input.eventId
            ? { ...payload, lastEventId: input.eventId }
            : payload,
          capturedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(payments.orderId, order.id));
      await tx
        .update(orders)
        .set({ paymentStatus: 'paid', updatedAt: new Date() })
        .where(eq(orders.id, order.id));
      await tx.insert(trackingEvents).values({
        orderId: order.id,
        status: 'cancelled',
        message:
          'Payment received after this order was cancelled. Refund the customer or re-fulfil manually.',
        source: 'system',
      });
      console.error(
        `[payments] ${input.reference} was paid after cancellation — refund required`,
      );
      return { ok: true as const, orderId: order.id, changed: false };
    }

    await tx
      .update(payments)
      .set({
        provider: input.provider,
        providerReference: input.providerReference,
        status:
          input.status === 'paid'
            ? 'paid'
            : input.status === 'failed'
              ? 'failed'
              : 'pending',
        method: input.method ?? null,
        providerPayload: input.eventId
          ? { ...payload, lastEventId: input.eventId }
          : payload,
        // Authorised and captured together: this provider settles in one step,
        // so there is no window where money is held but not taken.
        authorisedAt: input.status === 'paid' ? new Date() : null,
        capturedAt: input.status === 'paid' ? new Date() : null,
        updatedAt: new Date(),
      })
      .where(eq(payments.orderId, order.id));

    if (input.status === 'pending') {
      return { ok: true as const, orderId: order.id, changed: false };
    }

    if (input.status === 'failed') {
      return { ok: true as const, orderId: order.id, changed: false };
    }

    // Paid. The status guard in the WHERE clause is what makes a concurrent
    // duplicate notification a no-op rather than a second confirmation.
    const updated = await tx
      .update(orders)
      .set({
        paymentStatus: 'paid',
        status: 'confirmed',
        placedAt: sql`COALESCE(${orders.placedAt}, NOW())`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(orders.id, order.id),
          sql`${orders.paymentStatus} IN ('pending', 'failed')`,
        ),
      )
      .returning({ id: orders.id });

    if (!updated[0]) {
      return { ok: true as const, orderId: order.id, changed: false };
    }

    await tx.insert(trackingEvents).values({
      orderId: order.id,
      status: 'confirmed',
      message: 'Order confirmed and payment received.',
      source: 'system',
    });

    await tx
      .insert(notificationDeliveries)
      .values({
        orderId: order.id,
        orderReference: input.reference,
        channel: 'email',
      })
      .onConflictDoNothing();

    if (env.MAIL_INTERNAL_ORDERS_TO) {
      await tx
        .insert(notificationDeliveries)
        .values({
          orderId: order.id,
          orderReference: input.reference,
          channel: 'internal_email',
        })
        .onConflictDoNothing();
    }

    return { ok: true as const, orderId: order.id, changed: true };
  });
}
