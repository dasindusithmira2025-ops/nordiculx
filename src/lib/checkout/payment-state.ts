import 'server-only';
import { and, eq, sql } from 'drizzle-orm';
import { db } from '@/lib/db';
import { orders, payments } from '@/lib/db/schema';

type PaymentPayload = {
  checkoutSessionId?: string;
  lastEventId?: string;
};

export async function recordPaymentStarted(input: {
  orderId: string;
  provider: string;
  providerReference: string | null;
  checkoutSessionId?: string | null;
}) {
  return db.transaction(async (tx) => {
    const [order] = await tx
      .select({ status: orders.status })
      .from(orders)
      .where(eq(orders.id, input.orderId))
      .for('update');
    if (!order || order.status !== 'pending_payment') return false;
    const [active] = await tx
      .select({ id: orders.id })
      .from(orders)
      .where(
        and(
          eq(orders.id, input.orderId),
          sql`(${orders.reservationExpiresAt} IS NULL OR ${orders.reservationExpiresAt} > clock_timestamp())`,
        ),
      );
    if (!active) return false;
    await tx
      .update(payments)
      .set({
        provider: input.provider,
        providerReference: input.providerReference,
        providerPayload: input.checkoutSessionId
          ? sql`COALESCE(${payments.providerPayload}, '{}'::jsonb) || jsonb_build_object('checkoutSessionId', ${input.checkoutSessionId}::text)`
          : undefined,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(payments.orderId, input.orderId),
          eq(payments.status, 'pending'),
        ),
      );
    return true;
  });
}

export async function getStripePaymentContext(reference: string) {
  const rows = await db
    .select({
      orderId: orders.id,
      reference: orders.reference,
      amount: orders.grandTotal,
      currency: orders.currency,
      provider: payments.provider,
      providerPayload: payments.providerPayload,
    })
    .from(orders)
    .innerJoin(payments, eq(payments.orderId, orders.id))
    .where(eq(orders.reference, reference))
    .limit(1);

  const row = rows[0];
  if (!row) return null;
  const payload = (row.providerPayload ?? {}) as PaymentPayload;
  return {
    ...row,
    checkoutSessionId: payload.checkoutSessionId ?? null,
    lastEventId: payload.lastEventId ?? null,
  };
}
