import { sql, type SQL } from 'drizzle-orm';

/** Pending orders with elapsed deadlines are no longer stock commitments. */
export const expiredReservation = sql`
  reservation_order.status = 'pending_payment'
  AND reservation_order.payment_status IN ('pending', 'failed')
  AND reservation_order.reservation_expires_at <= statement_timestamp()
`;

export function sellableStock(onHand: SQL, reserved: SQL, variantId: SQL) {
  return sql`GREATEST(COALESCE(${onHand}, 0) - GREATEST(COALESCE(${reserved}, 0) - COALESCE((
    SELECT SUM(reservation_line.quantity)
    FROM order_items reservation_line
    JOIN orders reservation_order ON reservation_order.id = reservation_line.order_id
    WHERE reservation_line.variant_id = ${variantId} AND ${expiredReservation}
      AND NOT EXISTS (
        SELECT 1 FROM payments reservation_payment
        WHERE reservation_payment.order_id = reservation_order.id
          AND reservation_payment.provider = 'stripe'
          AND reservation_payment.provider_payload->>'checkoutSessionId' IS NOT NULL
      )
  ), 0), 0), 0)::int`;
}

export const storefrontSellableStock = sellableStock(
  sql`i.on_hand`,
  sql`i.reserved`,
  sql`i.variant_id`,
);
