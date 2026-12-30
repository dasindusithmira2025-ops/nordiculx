import 'server-only';
import { and, eq, sql } from 'drizzle-orm';
import { db } from '@/lib/db';
import { orders } from '@/lib/db/schema';
import { inspectExpiredStripeCheckout } from '@/lib/payments/stripe';
import { cancelExpiredPayment } from './cancel-payment';
import { confirmPayment } from './confirm-payment';
import { expiredReservation } from './stock';

/** Called by both checkout and cron. Each order commits independently. */
export async function expireStaleUnpaidOrders(limit = 50, cartId?: string) {
  const matchingCart = cartId
    ? sql`AND EXISTS (
    SELECT 1 FROM order_items oi JOIN cart_items ci ON ci.variant_id = oi.variant_id
    WHERE oi.order_id = reservation_order.id AND ci.cart_id = ${cartId}
  )`
    : sql``;
  const stale = await db.execute<{
    id: string;
    reference: string;
    provider: string;
    checkout_id: string | null;
  }>(sql`
    SELECT reservation_order.id, reservation_order.reference, payments.provider,
      payments.provider_payload->>'checkoutSessionId' AS checkout_id
    FROM orders reservation_order JOIN payments ON payments.order_id = reservation_order.id
    WHERE ${expiredReservation} ${matchingCart}
    ORDER BY (payments.provider = 'stripe' AND payments.provider_payload->>'checkoutSessionId' IS NOT NULL),
      reservation_order.reservation_expires_at, reservation_order.id
    ${cartId ? sql`` : sql`LIMIT ${limit}`}
  `);

  let cancelled = 0;
  let failed = 0;
  let processing = 0;
  for (const order of stale) {
    try {
      if (order.provider === 'stripe' && order.checkout_id) {
        const session = await inspectExpiredStripeCheckout(order.checkout_id);
        if (
          session.id !== order.checkout_id ||
          session.metadata?.orderId !== order.id ||
          session.metadata?.orderReference !== order.reference
        ) {
          throw new Error('Stripe checkout identity mismatch');
        }
        if (session.payment_status === 'paid') {
          if (!session.currency)
            throw new Error('Stripe checkout currency is missing');
          const settled = await confirmPayment({
            orderId: order.id,
            reference: order.reference,
            status: 'paid',
            provider: 'stripe',
            providerReference:
              typeof session.payment_intent === 'string'
                ? session.payment_intent
                : (session.payment_intent?.id ?? null),
            checkoutReference: session.id,
            amount: session.amount_total,
            currency: session.currency,
            verifiedStripeCapture: true,
          });
          if (!settled.ok) throw new Error(settled.reason);
          // Confirmation was enqueued transactionally. The cron dispatches it.
          continue;
        }
        // A completed Session with pending funds still belongs to the buyer.
        // Its signed async success or failure owns the terminal transition.
        if (session.status !== 'expired') {
          await db
            .update(orders)
            .set({
              reservationExpiresAt: sql`statement_timestamp() + interval '10 minutes'`,
            })
            .where(
              and(
                eq(orders.id, order.id),
                eq(orders.status, 'pending_payment'),
                sql`${orders.reservationExpiresAt} <= statement_timestamp()`,
              ),
            );
          processing += 1;
          continue;
        }
      }
      const result = await cancelExpiredPayment({
        ...order,
        providerReference: null,
        eventId: 'unpaid-order-expiry',
        requireElapsedDeadline: true,
      });
      if (result.ok && result.changed) cancelled += 1;
    } catch (error) {
      failed += 1;
      console.error(
        `[inventory] Could not release reservation ${order.reference}`,
        error,
      );
    }
  }
  return { cancelled, failed, processing };
}
