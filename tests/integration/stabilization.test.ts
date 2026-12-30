import './use-isolated-database';
import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { db, sql } from '@/lib/db';
import * as schema from '@/lib/db/schema';
import { readCart } from '@/lib/cart';
import { placeOrder } from '@/lib/checkout/place-order';
import { checkoutQuote } from '@/lib/checkout/quote';
import { confirmPayment } from '@/lib/checkout/confirm-payment';
import { inspectExpiredStripeCheckout } from '@/lib/payments/stripe';
import { expireStaleUnpaidOrders } from '@/lib/checkout/expire-reservations';
import { cancelExpiredPayment } from '@/lib/checkout/cancel-payment';
import { getProductBySlug, listProducts } from '@/lib/catalogue/products';
import {
  dispatchRestockNotifications,
  subscribeToRestock,
} from '@/lib/back-in-stock';
import { sendMail } from '@/lib/mail';
import { getAdminOverview } from '@/lib/admin/queries';
import {
  subscribeToNewsletter,
  confirmNewsletterUnsubscribe,
} from '@/app/actions/newsletter';

vi.mock('@/lib/payments/stripe', async (original) => ({
  ...(await original<typeof import('@/lib/payments/stripe')>()),
  inspectExpiredStripeCheckout: vi.fn(),
}));
vi.mock('@/lib/mail', () => ({ sendMail: vi.fn() }));
vi.mock('@/lib/rate-limit', () => ({
  rateLimit: vi.fn(async () => ({ allowed: true })),
}));

let fixture: {
  brandId: string;
  productId: string;
  variantId: string;
  slug: string;
};
const cartIds: string[] = [];
const orderIds: string[] = [];
const promotionIds: string[] = [];

beforeEach(async () => {
  const slug = `stabilization-${randomUUID()}`;
  fixture = await db.transaction(async (tx) => {
    const [brand] = await tx
      .insert(schema.brands)
      .values({ name: 'Synthetic test brand', slug, status: 'published' })
      .returning();
    const [product] = await tx
      .insert(schema.products)
      .values({
        name: 'Synthetic test product',
        slug,
        brandId: brand!.id,
        status: 'published',
      })
      .returning();
    const [variant] = await tx
      .insert(schema.productVariants)
      .values({
        productId: product!.id,
        sku: slug,
        name: 'Standard',
        price: 100_000,
      })
      .returning();
    await tx
      .insert(schema.inventoryItems)
      .values({ variantId: variant!.id, onHand: 2, lowStockThreshold: 2 });
    return {
      brandId: brand!.id,
      productId: product!.id,
      variantId: variant!.id,
      slug,
    };
  });
});

afterEach(async () => {
  if (cartIds.length)
    await db
      .delete(schema.carts)
      .where(inArray(schema.carts.id, cartIds.splice(0)));
  if (orderIds.length)
    await db
      .delete(schema.orders)
      .where(inArray(schema.orders.id, orderIds.splice(0)));
  if (promotionIds.length)
    await db
      .delete(schema.promotions)
      .where(inArray(schema.promotions.id, promotionIds.splice(0)));
  if (fixture) {
    await db
      .delete(schema.products)
      .where(eq(schema.products.id, fixture.productId));
    await db.delete(schema.brands).where(eq(schema.brands.id, fixture.brandId));
  }
  vi.clearAllMocks();
});

afterAll(async () => {
  await sql.end();
});

const address = {
  recipientName: 'Synthetic Customer',
  phone: '0770000000',
  line1: 'Synthetic delivery address',
  city: 'Colombo',
  country: 'LK',
};

async function checkoutInput(promotionCode: string | null = null) {
  const [cart] = await db
    .insert(schema.carts)
    .values({
      tokenHash: randomUUID(),
      promotionCode,
      expiresAt: new Date(Date.now() + 60_000),
    })
    .returning();
  cartIds.push(cart!.id);
  await db
    .insert(schema.cartItems)
    .values({ cartId: cart!.id, variantId: fixture.variantId, quantity: 1 });
  return {
    cartId: cart!.id,
    acknowledgedQuote: checkoutQuote(await readCart(cart!)),
    email: 'checkout@example.test',
    phone: null,
    shippingAddress: address,
    userId: null,
  };
}

async function place(input: Awaited<ReturnType<typeof checkoutInput>>) {
  const result = await placeOrder(input);
  if (result.ok) orderIds.push(result.orderId);
  return result;
}

describe('transactional checkout', () => {
  it('requires a fresh quote after a price change and retains the approved snapshot', async () => {
    const input = await checkoutInput();
    await db
      .update(schema.productVariants)
      .set({ price: 125_000 })
      .where(eq(schema.productVariants.id, fixture.variantId));
    expect(await place(input)).toMatchObject({
      ok: false,
      reason: 'cart_changed',
    });
    const current = await readCart({ id: input.cartId, promotionCode: null });
    expect(current.lines[0]?.available).toBe(2);
    const updated = await place({
      ...input,
      acknowledgedQuote: checkoutQuote(current),
    });
    expect(updated).toMatchObject({ ok: true, grandTotal: 170_000 });
    const [line] = await db
      .select()
      .from(schema.orderItems)
      .where(eq(schema.orderItems.orderId, orderIds[0]!));
    expect(line).toMatchObject({ unitPrice: 125_000, quantity: 1 });
  });

  it('rejects an unpublished variant with a previously valid quote', async () => {
    const input = await checkoutInput();
    await db
      .update(schema.productVariants)
      .set({ status: 'draft' })
      .where(eq(schema.productVariants.id, fixture.variantId));
    expect(await place(input)).toMatchObject({
      ok: false,
      reason: 'out_of_stock',
    });
  });

  it('lets only one checkout reserve the last unit', async () => {
    await db
      .update(schema.inventoryItems)
      .set({ onHand: 1 })
      .where(eq(schema.inventoryItems.variantId, fixture.variantId));
    const inputs = await Promise.all([checkoutInput(), checkoutInput()]);
    const results = await Promise.all(inputs.map(place));
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results).toContainEqual(
      expect.objectContaining({ ok: false, reason: 'out_of_stock' }),
    );
  });

  it('converts a cart once across concurrent submissions', async () => {
    const input = await checkoutInput();
    const results = await Promise.all([place(input), place(input)]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results).toContainEqual(
      expect.objectContaining({ ok: false, reason: 'already_converted' }),
    );
  });

  it('reserves the final promotion redemption once and releases it once on expiry', async () => {
    const code = `TEST-${randomUUID().toUpperCase()}`;
    const [campaign] = await db
      .insert(schema.promotions)
      .values({
        code,
        name: 'Synthetic promotion',
        type: 'fixed_amount',
        value: 500,
        usageLimit: 1,
        enabled: true,
      })
      .returning();
    promotionIds.push(campaign!.id);
    const inputs = await Promise.all([
      checkoutInput(code),
      checkoutInput(code),
    ]);
    const results = await Promise.all(inputs.map(place));
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results).toContainEqual(
      expect.objectContaining({ ok: false, reason: 'cart_changed' }),
    );
    const winner = results.find((result) => result.ok)!;
    const expiry = {
      reference: winner.reference,
      provider: 'pending',
      providerReference: null,
      eventId: 'synthetic-expiry',
    };
    const outcomes = await Promise.all([
      cancelExpiredPayment(expiry),
      cancelExpiredPayment(expiry),
    ]);
    expect(
      outcomes.filter((outcome) => outcome.ok && outcome.changed),
    ).toHaveLength(1);
    expect(
      await db
        .select()
        .from(schema.promotions)
        .where(eq(schema.promotions.id, campaign!.id)),
    ).toMatchObject([{ usageCount: 0 }]);
  });
});

it('uses per-variant thresholds, reservations and pre-order modes on both catalogue views', async () => {
  const listing = async () =>
    (
      await listProducts({
        filters: { brandSlugs: [fixture.slug] },
        page: 2000,
      })
    ).items[0];
  expect(await listing()).toMatchObject({ inStock: true, lowStock: true });
  expect(await getProductBySlug(fixture.slug)).toMatchObject({
    variants: [{ inStock: true, lowStock: true }],
  });
  await db
    .update(schema.inventoryItems)
    .set({ reserved: 2 })
    .where(eq(schema.inventoryItems.variantId, fixture.variantId));
  expect(await listing()).toMatchObject({ inStock: false, lowStock: false });
  await db
    .update(schema.productVariants)
    .set({ preorderOnly: true })
    .where(eq(schema.productVariants.id, fixture.variantId));
  expect(await listing()).toMatchObject({
    inStock: false,
    preorder: 'only',
    lowStock: false,
  });
  const [second] = await db
    .insert(schema.productVariants)
    .values({
      productId: fixture.productId,
      sku: `${fixture.slug}-second`,
      name: 'Second',
      price: 100_000,
    })
    .returning();
  await db
    .insert(schema.inventoryItems)
    .values({ variantId: second!.id, onHand: 1, lowStockThreshold: 1 });
  expect(await listing()).toMatchObject({
    inStock: true,
    preorder: 'some',
    lowStock: true,
  });
});

it('retries an unsuccessful stock notification and prevents concurrent sends', async () => {
  const variantId = fixture.variantId;
  await db
    .update(schema.inventoryItems)
    .set({ onHand: 0 })
    .where(eq(schema.inventoryItems.variantId, variantId));
  await subscribeToRestock({
    variantId,
    email: 'restock@example.test',
    userId: null,
  });
  await db
    .update(schema.inventoryItems)
    .set({ onHand: 2 })
    .where(eq(schema.inventoryItems.variantId, variantId));
  vi.mocked(sendMail)
    .mockResolvedValueOnce({ sent: false })
    .mockResolvedValueOnce({ sent: true });
  expect(await dispatchRestockNotifications(variantId)).toEqual({
    sent: 0,
    failed: 1,
  });
  expect(await dispatchRestockNotifications(variantId)).toEqual({
    sent: 0,
    failed: 0,
  });
  await db
    .update(schema.backInStockSubscriptions)
    .set({ nextAttemptAt: new Date(0) })
    .where(eq(schema.backInStockSubscriptions.variantId, variantId));
  const outcomes = await Promise.all([
    dispatchRestockNotifications(variantId),
    dispatchRestockNotifications(variantId),
  ]);
  expect(outcomes.reduce((total, row) => total + row.sent, 0)).toBe(1);
  expect(sendMail).toHaveBeenCalledTimes(2);
  expect(
    await db
      .select()
      .from(schema.backInStockSubscriptions)
      .where(eq(schema.backInStockSubscriptions.variantId, variantId)),
  ).toMatchObject([{ notifiedAt: expect.any(Date) }]);
});

it('groups captured payments by currency and subtracts recorded refunds', async () => {
  const options = {
    orders: false,
    revenue: true,
    reviews: false,
    support: false,
    inventory: false,
  };
  const baseline = await getAdminOverview(options);
  for (const currency of ['USD', 'LKR']) {
    const [order] = await db
      .insert(schema.orders)
      .values({
        reference: `TEST-${randomUUID()}`,
        email: 'report@example.test',
        status: 'confirmed',
        paymentStatus: 'partially_refunded',
        currency,
        subtotal: 3000,
        grandTotal: 3000,
        shippingAddress: address,
      })
      .returning();
    orderIds.push(order!.id);
    await db.insert(schema.payments).values({
      orderId: order!.id,
      provider: 'mock',
      currency,
      amount: 3000,
      refundedAmount: 700,
      status: 'partially_refunded',
      capturedAt: new Date(),
    });
  }
  const result = await getAdminOverview(options);
  for (const currency of ['USD', 'LKR']) {
    const previous =
      baseline.revenue7d.find((row) => row.currency === currency)?.amount ?? 0;
    expect(result.revenue7d).toContainEqual({
      currency,
      amount: previous + 2300,
    });
  }
});

it('preserves active newsletter consent and makes unsubscription durable and idempotent', async () => {
  const email = `newsletter-${randomUUID()}@example.test`;
  const form = new FormData();
  form.set('email', email.toUpperCase());
  form.set('consent', 'on');
  form.set('source', 'synthetic');
  vi.mocked(sendMail).mockResolvedValue({ sent: true });
  const rows = () =>
    db
      .select()
      .from(schema.newsletterSubscribers)
      .where(eq(schema.newsletterSubscribers.email, email));
  try {
    expect(await subscribeToNewsletter(null, form)).toMatchObject({ ok: true });
    const [initial] = await rows();
    expect(initial?.email).toBe(email);
    form.set('source', 'repeat');
    expect(await subscribeToNewsletter(null, form)).toMatchObject({ ok: true });
    expect(await rows()).toMatchObject([
      { source: 'synthetic', consentedAt: initial?.consentedAt },
    ]);
    const lastMessage = vi.mocked(sendMail).mock.lastCall![0];
    const token = new URL(
      lastMessage.text.trim().split('\n').at(-1)!,
    ).searchParams.get('token')!;
    const unsubscribe = new FormData();
    unsubscribe.set('token', token);
    expect(await confirmNewsletterUnsubscribe(null, unsubscribe)).toMatchObject(
      { ok: true },
    );
    const [removed] = await rows();
    expect(removed?.unsubscribedAt).toBeInstanceOf(Date);
    expect(await confirmNewsletterUnsubscribe(null, unsubscribe)).toMatchObject(
      { ok: true },
    );
    expect(await rows()).toMatchObject([
      { unsubscribedAt: removed?.unsubscribedAt },
    ]);
  } finally {
    await db
      .delete(schema.newsletterSubscribers)
      .where(eq(schema.newsletterSubscribers.email, email));
  }
});

async function holdings() {
  const [inventory] = await db
    .select()
    .from(schema.inventoryItems)
    .where(eq(schema.inventoryItems.variantId, fixture.variantId));
  return { onHand: inventory!.onHand, reserved: inventory!.reserved };
}

async function pastDeadline(orderId: string) {
  await db
    .update(schema.orders)
    .set({ reservationExpiresAt: new Date(0) })
    .where(eq(schema.orders.id, orderId));
}

async function reserve(input?: Awaited<ReturnType<typeof checkoutInput>>) {
  const order = await place(input ?? (await checkoutInput()));
  if (!order.ok) throw new Error(order.reason);
  return order;
}

describe('reservation lifecycle on PostgreSQL', () => {
  it('expires an abandoned hold for reads and reallocates stock before the scheduled sweep', async () => {
    const original = await checkoutInput();
    const placed = await reserve(original);
    expect(placed.reservationExpiresAt.getTime() - Date.now()).toBeGreaterThan(
      14 * 60_000,
    );
    expect(await holdings()).toEqual({ onHand: 2, reserved: 1 });
    await pastDeadline(placed.orderId);

    const view = await getProductBySlug(fixture.slug);
    expect(view?.variants[0]?.available).toBe(2);
    const retry = await checkoutInput();
    await db
      .update(schema.cartItems)
      .set({ quantity: 2 })
      .where(eq(schema.cartItems.cartId, retry.cartId));
    const quote = checkoutQuote(
      await readCart({ id: retry.cartId, promotionCode: null }),
    );
    await reserve({ ...retry, acknowledgedQuote: quote });
    expect(await holdings()).toEqual({ onHand: 2, reserved: 2 });
    expect(await place(original)).toMatchObject({
      ok: false,
      reason: 'already_converted',
    });
    expect(await expireStaleUnpaidOrders()).toMatchObject({
      cancelled: 0,
      failed: 0,
    });
  });

  it('holds only the two available units across four simultaneous reservations', async () => {
    const inputs = await Promise.all(
      Array.from({ length: 4 }, () => checkoutInput()),
    );
    const attempts = await Promise.all(inputs.map(place));
    expect(attempts.filter(({ ok }) => ok)).toHaveLength(2);
    expect(await holdings()).toEqual({ onHand: 2, reserved: 2 });
  });

  it('releases terminal failures and ignores duplicate callbacks', async () => {
    const order = await reserve();
    const failed = {
      reference: order.reference,
      provider: 'payhere',
      status: 'failed' as const,
      providerReference: 'synthetic-failure',
      eventId: 'failed-once',
    };
    const results = await Promise.all([
      confirmPayment(failed),
      confirmPayment(failed),
    ]);
    expect(
      results.filter((result) => result.ok && result.changed),
    ).toHaveLength(1);
    expect(await holdings()).toEqual({ onHand: 2, reserved: 0 });
    expect(await reserve()).toMatchObject({ ok: true });
  });

  it('keeps a verified in-window order committed despite repeated cleanup and callbacks', async () => {
    const order = await reserve();
    const paid = {
      reference: order.reference,
      provider: 'mock',
      status: 'paid' as const,
      providerReference: 'synthetic-capture',
      amount: order.grandTotal,
      currency: 'LKR',
      eventId: 'paid-once',
    };
    const outcomes = await Promise.all([
      confirmPayment(paid),
      confirmPayment(paid),
      expireStaleUnpaidOrders(),
    ]);
    expect(outcomes.slice(0, 2)).toContainEqual(
      expect.objectContaining({ changed: true }),
    );
    await pastDeadline(order.orderId);
    await Promise.all([expireStaleUnpaidOrders(), expireStaleUnpaidOrders()]);
    expect(await holdings()).toEqual({ onHand: 2, reserved: 1 });
    const deliveries = await db
      .select()
      .from(schema.notificationDeliveries)
      .where(eq(schema.notificationDeliveries.orderId, order.orderId));
    expect(deliveries).toHaveLength(1);
  });

  it('records a late capture during cleanup without confirming an expired order', async () => {
    const order = await reserve();
    await pastDeadline(order.orderId);
    const late = {
      reference: order.reference,
      provider: 'payhere',
      status: 'paid' as const,
      providerReference: 'synthetic-late',
      amount: order.grandTotal,
      currency: 'LKR',
      eventId: 'late-once',
    };
    await Promise.all([
      expireStaleUnpaidOrders(),
      confirmPayment(late),
      confirmPayment(late),
    ]);
    const [saved] = await db
      .select()
      .from(schema.orders)
      .where(eq(schema.orders.id, order.orderId));
    expect(saved).toMatchObject({ status: 'cancelled', paymentStatus: 'paid' });
    expect(await holdings()).toEqual({ onHand: 2, reserved: 0 });
    expect(
      await db
        .select()
        .from(schema.notificationDeliveries)
        .where(eq(schema.notificationDeliveries.orderId, order.orderId)),
    ).toEqual([]);
    const movements = await db
      .select()
      .from(schema.inventoryMovements)
      .where(eq(schema.inventoryMovements.referenceId, order.orderId));
    expect(
      movements.filter(({ reason }) => reason === 'order_released'),
    ).toHaveLength(1);
  });

  it('checks Stripe before releasing a hosted hold and reconciles a capture when its webhook is late', async () => {
    const order = await reserve();
    const sessionId = 'cs_test_synthetic';
    await db
      .update(schema.payments)
      .set({
        provider: 'stripe',
        providerPayload: { checkoutSessionId: sessionId },
      })
      .where(eq(schema.payments.orderId, order.orderId));
    await pastDeadline(order.orderId);
    const inspect = vi.mocked(inspectExpiredStripeCheckout);
    inspect.mockRejectedValueOnce(new Error('Synthetic provider outage'));
    expect(await expireStaleUnpaidOrders()).toMatchObject({
      failed: 1,
      cancelled: 0,
    });
    expect(await holdings()).toEqual({ onHand: 2, reserved: 1 });

    const stripeSession = {
      id: sessionId,
      status: 'complete',
      payment_status: 'unpaid',
      amount_total: order.grandTotal,
      currency: 'lkr',
      payment_intent: 'pi_synthetic',
      metadata: { orderId: order.orderId, orderReference: order.reference },
    } as Awaited<ReturnType<typeof inspectExpiredStripeCheckout>>;
    inspect.mockResolvedValueOnce(stripeSession);
    expect(await expireStaleUnpaidOrders()).toMatchObject({
      processing: 1,
      cancelled: 0,
    });
    expect(await holdings()).toEqual({ onHand: 2, reserved: 1 });

    await pastDeadline(order.orderId);
    inspect.mockResolvedValueOnce({ ...stripeSession, payment_status: 'paid' });
    await expireStaleUnpaidOrders();
    const [saved] = await db
      .select()
      .from(schema.orders)
      .where(eq(schema.orders.id, order.orderId));
    expect(saved).toMatchObject({ status: 'confirmed', paymentStatus: 'paid' });
    expect(await holdings()).toEqual({ onHand: 2, reserved: 1 });
  });

  it('requires provider review for legacy reservations, rejects ledger drift and reconciles once', async () => {
    const order = await reserve();
    const createdAt = new Date(0);
    await db
      .update(schema.orders)
      .set({ createdAt, reservationExpiresAt: null })
      .where(eq(schema.orders.id, order.orderId));
    await expireStaleUnpaidOrders();
    expect(await holdings()).toEqual({ onHand: 2, reserved: 1 });

    const resolution = {
      reference: order.reference,
      provider: 'pending',
      providerReference: null,
      eventId: 'legacy-test',
      legacyReview: {
        evidence: 'Synthetic provider report',
        createdBefore: new Date(),
      },
    };
    await db
      .update(schema.orderItems)
      .set({ quantity: 2 })
      .where(eq(schema.orderItems.orderId, order.orderId));
    expect(await cancelExpiredPayment(resolution)).toEqual({
      ok: false,
      reason: 'legacy_ledger_mismatch',
    });
    await db
      .update(schema.orderItems)
      .set({ quantity: 1 })
      .where(eq(schema.orderItems.orderId, order.orderId));
    const runs = await Promise.all([
      cancelExpiredPayment(resolution),
      cancelExpiredPayment(resolution),
    ]);
    expect(runs.filter((result) => result.ok && result.changed)).toHaveLength(
      1,
    );
    expect(await holdings()).toEqual({ onHand: 2, reserved: 0 });
  });

  it('rejects cart quantity changes until reviewed and prevents a pre-order from consuming physical units', async () => {
    const input = await checkoutInput();
    await db
      .update(schema.cartItems)
      .set({ quantity: 2 })
      .where(eq(schema.cartItems.cartId, input.cartId));
    expect(await place(input)).toMatchObject({
      ok: false,
      reason: 'cart_changed',
    });

    await db
      .update(schema.productVariants)
      .set({ preorderOnly: true })
      .where(eq(schema.productVariants.id, fixture.variantId));
    const view = await readCart({ id: input.cartId, promotionCode: null });
    expect(view.lines[0]).toMatchObject({
      preorderOnly: true,
      maxQuantity: 0,
      inStock: false,
    });
    expect(
      await place({ ...input, acknowledgedQuote: checkoutQuote(view) }),
    ).toMatchObject({ ok: false, reason: 'out_of_stock' });
    expect(await holdings()).toEqual({ onHand: 2, reserved: 0 });
  });
});
