'use server';

import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { getCart, clearCartCookie, reopenCart } from '@/lib/cart';
import { placeOrder } from '@/lib/checkout/place-order';
import { confirmPayment } from '@/lib/checkout/confirm-payment';
import { recordPaymentStarted } from '@/lib/checkout/payment-state';
import { cancelExpiredPayment } from '@/lib/checkout/cancel-payment';
import { trackEvent } from '@/lib/analytics';
import { dispatchPaidOrderNotifications } from '@/lib/notifications/paid-order';
import {
  createPaymentIntent,
  paymentProvider,
  paymentsAreMocked,
} from '@/lib/payments';
import { requireUser } from '@/lib/auth';
import { rateLimit } from '@/lib/rate-limit';
import { publicEnv } from '@/lib/env';
import { DEFAULT_CURRENCY } from '@/lib/money';
import {
  actionError,
  addressSchema,
  emailSchema,
  phoneSchema,
  toFieldErrors,
  type ActionResult,
} from '@/lib/validation';

/**
 * Checkout submission.
 *
 * The browser supplies contact details and an address. It does NOT supply
 * prices, quantities, or which cart to use — those come from the cart cookie and
 * the database, and `placeOrder` re-prices from them. A tampered form can change
 * where an order is delivered (which is the customer's own business) but never
 * what it costs.
 *
 * Only signed-in customers can place orders; guests are sent to sign-in and
 * returned to checkout with their bag intact (the cart cookie is not tied to
 * the session).
 */

const checkoutSchema = z.object({
  email: emailSchema,
  phone: phoneSchema,
  shipping: addressSchema,
  billingSameAsShipping: z.boolean(),
  billing: addressSchema.optional(),
  note: z
    .string()
    .trim()
    .max(500)
    .optional()
    .transform((v) => (v === '' ? undefined : v)),
});

/** Reads the flat `shipping.line1` style keys the form submits. */
function addressFrom(formData: FormData, prefix: string) {
  const get = (field: string) => formData.get(`${prefix}.${field}`) ?? '';
  return {
    recipientName: get('recipientName'),
    phone: get('phone'),
    line1: get('line1'),
    line2: get('line2'),
    city: get('city'),
    district: get('district'),
    postalCode: get('postalCode'),
    country: get('country') || 'LK',
  };
}

export async function submitCheckout(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser('/checkout');

  // Deliberately loose. This limit exists to blunt automated order spam and
  // card testing, not to police customers — and it buckets by IP, so an office,
  // a university or a mobile carrier's NAT shares one budget. Blocking a paying
  // customer at the final step is a far worse outcome than letting a script
  // through a few more times, and the real defences against fraud sit with the
  // payment provider and the stock reservation, not here.
  const limit = await rateLimit('checkout', { limit: 30, windowSeconds: 600 });
  if (!limit.allowed) {
    return actionError('Too many attempts. Please try again in a few minutes.');
  }

  const billingSame = formData.get('billingSameAsShipping') !== null;

  const parsed = checkoutSchema.safeParse({
    email: formData.get('email'),
    phone: formData.get('phone'),
    shipping: addressFrom(formData, 'shipping'),
    billingSameAsShipping: billingSame,
    billing: billingSame ? undefined : addressFrom(formData, 'billing'),
    note: formData.get('note') ?? '',
  });

  if (!parsed.success) {
    return actionError('Please check the form.', toFieldErrors(parsed.error));
  }

  const cart = await getCart();
  if (cart.lines.length === 0) {
    return actionError('Your bag is empty.');
  }
  if (cart.lines.some((line) => line.preorderOnly)) {
    revalidatePath('/checkout');
    return actionError(
      'Remove Pre-order Only items from your bag before checking out.',
    );
  }
  if (cart.hasStockIssues) {
    revalidatePath('/checkout');
    return actionError(
      'Something in your bag is no longer available in that quantity. Please review it before continuing.',
    );
  }

  const placed = await placeOrder({
    cartId: cart.id,
    acknowledgedQuote: String(formData.get('checkoutQuote') ?? ''),
    email: parsed.data.email,
    phone: parsed.data.phone,
    shippingAddress: parsed.data.shipping,
    billingAddress: parsed.data.billing ?? null,
    userId: user.id,
    customerNote: parsed.data.note ?? null,
  });

  if (!placed.ok) {
    if (placed.reason === 'cart_changed') {
      revalidatePath('/checkout');
      return actionError(
        'Your bag or total changed. Review the updated order summary, then place your order again to accept it.',
      );
    }
    if (placed.reason === 'out_of_stock') {
      revalidatePath('/checkout');
      return actionError(
        `Sorry — ${placed.unavailable?.join(', ')} sold out while you were checking out. Your bag has not been charged.`,
      );
    }
    if (placed.reason === 'already_converted') {
      return actionError(
        'This bag has already been ordered. Check your email for the confirmation.',
      );
    }
    return actionError('Your bag is empty.');
  }

  /* --- payment ---------------------------------------------------------- */

  let intent: Awaited<ReturnType<typeof createPaymentIntent>>;
  try {
    intent = await createPaymentIntent({
      orderId: placed.orderId,
      reference: placed.reference,
      reservationExpiresAt: placed.reservationExpiresAt,
      amount: placed.grandTotal,
      currency: DEFAULT_CURRENCY,
      customerEmail: parsed.data.email,
      customerPhone: parsed.data.phone,
      shippingAddress: parsed.data.shipping,
      customerFirstName: parsed.data.shipping.recipientName.split(' ')[0] ?? '',
      customerLastName:
        parsed.data.shipping.recipientName.split(' ').slice(1).join(' ') || '-',
      returnUrl: `${publicEnv.appUrl}/order/${placed.reference}`,
      cancelUrl: `${publicEnv.appUrl}/order/${placed.reference}`,
      notifyUrl:
        paymentProvider === 'payhere'
          ? `${publicEnv.appUrl}/api/payments/notify`
          : `${publicEnv.appUrl}/api/payments/stripe/webhook`,
    });
  } catch {
    // The provider could not be reached, so nobody can pay this order. Cancel
    // it (returning its stock) and reopen the bag, so the customer can simply
    // press the button again instead of finding an "already ordered" bag.
    console.error(`[checkout] payment could not start for ${placed.reference}`);
    const cancelled = await cancelExpiredPayment({
      reference: placed.reference,
      provider: paymentProvider,
      providerReference: null,
      eventId: 'payment-start-failed',
    });
    if (cancelled.ok && cancelled.changed) {
      await reopenCart(cart.id, placed.orderId);
    }
    return actionError(
      'We could not reach the payment provider. Nothing has been charged — please try again in a moment.',
    );
  }

  const started = await recordPaymentStarted({
    orderId: placed.orderId,
    provider: intent.provider,
    providerReference: intent.providerReference,
    checkoutSessionId: intent.checkoutReference,
  });
  if (!started) redirect(`/order/${placed.reference}`);

  if (intent.status === 'authorised') {
    // The mock driver settles immediately. A real provider stays pending until
    // its signed notification arrives — never on the strength of this response.
    const settlement = await confirmPayment({
      reference: placed.reference,
      status: 'paid',
      provider: intent.provider,
      providerReference: intent.providerReference,
      amount: placed.grandTotal,
    });
    if (settlement.ok && settlement.changed) {
      await dispatchPaidOrderNotifications({
        orderReference: placed.reference,
      });
    }
  }

  await clearCartCookie();
  // The bag badge lives in the storefront layout, so the layout has to be
  // re-rendered for it to show the now-empty cart.
  revalidatePath('/', 'layout');

  // Recorded once the order exists, before either redirect — a purchase that
  // routes to a payment provider is still a completed checkout on our side.
  // The reference is deliberately absent: it is in the forbidden-key list
  // because it identifies one customer's order.
  await trackEvent(
    'purchase',
    {
      items: placed.itemCount,
      value: placed.grandTotal,
      currency: DEFAULT_CURRENCY,
      promotion: Boolean(placed.promotionCode),
    },
    { path: '/checkout' },
  );

  // A real provider needs the customer to go and pay; the mock driver is done.
  if (!paymentsAreMocked && intent.redirectUrl) {
    if (intent.provider === 'stripe') redirect(intent.redirectUrl);
    redirect(`/checkout/pay?reference=${placed.reference}`);
  }

  redirect(`/order/${placed.reference}`);
}
