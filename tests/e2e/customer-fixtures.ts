import { randomUUID } from 'node:crypto';
import { expect, type Page } from '@playwright/test';
import postgres from 'postgres';
import { e2eDatabaseUrl } from '../../scripts/e2e-db';
import { hashPassword } from '../../src/lib/auth/password';
import { RETURN_WINDOW_DAYS } from '../../src/lib/returns/model';
import { generateReference } from '../../src/lib/tokens';

const password = 'E2E-synthetic-shopper-2026';
let passwordHash: Promise<string> | undefined;

export async function createCustomerFixture() {
  const customer = {
    id: randomUUID(),
    password,
    email: `shopper-${randomUUID()}@example.test`,
  };
  const sql = postgres(e2eDatabaseUrl(), { max: 1 });
  try {
    passwordHash ??= hashPassword(password);
    await sql`INSERT INTO users (id, email, password_hash, first_name, last_name)
      VALUES (${customer.id}, ${customer.email}, ${await passwordHash}, 'Amaya', 'Perera')`;
    return customer;
  } finally {
    await sql.end();
  }
}

type CustomerFixture = Awaited<ReturnType<typeof createCustomerFixture>>;

export async function signInCustomer(page: Page, customer: CustomerFixture) {
  await page.goto('/account/login');
  await page.getByLabel('Email address').fill(customer.email);
  await page.getByLabel('Password').fill(customer.password);
  await page.getByRole('button', { name: /^sign in$/i }).click();
  await expect(page).toHaveURL(/\/account$/);
}

/** Each test owns its order and its one purchased unit. */
export async function createCustomerOrderFixture(
  customer: CustomerFixture,
  delivery: 'delivered' | 'pending' | 'expired',
) {
  const sql = postgres(e2eDatabaseUrl(), { max: 1 });
  try {
    return await sql.begin(async (tx) => {
      const [variant] = await tx`
        SELECT v.id, v.sku, v.price, v.name AS variant_name, p.id AS product_id, p.slug,
               p.name AS product_name, b.name AS brand_name
        FROM product_variants v JOIN products p ON p.id = v.product_id
        JOIN brands b ON b.id = p.brand_id
        WHERE v.status = 'published' AND v.deleted_at IS NULL
          AND p.status = 'published' AND p.deleted_at IS NULL
        ORDER BY v.sku COLLATE "C" LIMIT 1`;
      if (!variant)
        throw new Error('Return fixture needs a published seed variant.');
      const reference = generateReference();
      const delivered = delivery !== 'pending';
      const deliveredAt = delivered
        ? new Date(
            Date.now() -
              (delivery === 'expired' ? RETURN_WINDOW_DAYS + 1 : 1) *
                86_400_000,
          )
        : null;
      const dispatchedAt = deliveredAt
        ? new Date(deliveredAt.getTime() - 86_400_000)
        : null;
      const placedAt = dispatchedAt
        ? new Date(dispatchedAt.getTime() - 86_400_000)
        : new Date();
      const address = tx.json({
        recipientName: 'Amaya Perera',
        phone: '0771234567',
        line1: '42 Test Road',
        city: 'Colombo',
        country: 'LK',
      });
      const [order] = await tx`INSERT INTO orders
        (reference, user_id, email, payment_status, status, subtotal, grand_total,
         shipping_address, placed_at, created_at, delivered_at)
        VALUES (${reference}, ${customer.id}, ${customer.email}, 'paid',
          ${delivered ? 'delivered' : 'confirmed'}, ${variant.price}, ${variant.price},
          ${address}, ${placedAt}, ${placedAt}, ${deliveredAt}) RETURNING id`;
      const id = order!.id;
      await tx`INSERT INTO order_items
        (order_id, variant_id, product_id, sku, product_name, variant_name, brand_name,
         unit_price, quantity, line_total)
        VALUES (${id}, ${variant.id}, ${variant.product_id}, ${variant.sku},
          ${variant.product_name}, ${variant.variant_name}, ${variant.brand_name},
          ${variant.price}, 1, ${variant.price})`;
      await tx`INSERT INTO payments (order_id, provider, provider_reference, status, amount, captured_at)
        VALUES (${id}, 'mock', ${reference}, 'paid', ${variant.price}, ${placedAt})`;
      await tx`INSERT INTO tracking_events (order_id, status, occurred_at)
        VALUES (${id}, 'confirmed', ${placedAt})`;
      if (delivered) {
        const [shipment] =
          await tx`INSERT INTO shipments (order_id, carrier, tracking_number, dispatched_at, delivered_at)
          VALUES (${id}, 'mock', ${reference}, ${dispatchedAt}, ${deliveredAt}) RETURNING id`;
        await tx`INSERT INTO tracking_events (order_id, shipment_id, status, occurred_at)
          VALUES (${id}, ${shipment!.id}, 'dispatched', ${dispatchedAt}),
                 (${id}, ${shipment!.id}, 'delivered', ${deliveredAt})`;
      }
      return { reference, productHref: `/product/${variant.slug}` };
    });
  } finally {
    await sql.end();
  }
}
