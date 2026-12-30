import './use-isolated-database';
import { randomUUID } from 'node:crypto';
import { readFile, unlink } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import postgres from 'postgres';
import { headers } from 'next/headers';
import sharp from 'sharp';
import PDFDocument from 'pdfkit';
import { createProduct } from '@/app/actions/admin';
import {
  deleteProductVariant,
  saveProductVariant,
} from '@/app/actions/admin-products';
import { getSession, type SessionUser } from '@/lib/auth/session';
import { db, sql as pool } from '@/lib/db';
import { insertGeneratedVariant } from '@/lib/catalogue/sku';
import { search } from '@/lib/catalogue/search';
import { readCart } from '@/lib/cart';
import { checkoutQuote } from '@/lib/checkout/quote';
import { placeOrder } from '@/lib/checkout/place-order';
import { getOrderByReference } from '@/lib/orders';
import { getOrdersForUser } from '@/lib/account';
import { createOrderInvoicePdf } from '@/lib/invoices/order-invoice';
import { productImagePath } from '@/lib/admin/product-image-path';
import { discardProductImage } from '@/lib/admin/product-image';
import { importCatalogue } from '../../migration/legacy-nordic-lux/scripts/import';
import { mapProduct } from '../../migration/legacy-nordic-lux/scripts/map';
import { approveCataloguePrices } from '../../migration/legacy-nordic-lux/scripts/price-approvals';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/headers', () => ({ headers: vi.fn(async () => new Headers()) }));
vi.mock('next/navigation', () => ({
  redirect: (path: string) => {
    throw new Error(path);
  },
  forbidden: () => {
    throw new Error('Forbidden');
  },
}));
vi.mock('@/lib/auth/session', async (original) => ({
  ...(await original<typeof import('@/lib/auth/session')>()),
  getSession: vi.fn(),
}));
vi.mock('@/lib/back-in-stock', () => ({ notifyRestock: vi.fn() }));
vi.mock('@/lib/admin/product-image', async (original) => {
  const actual = await original<typeof import('@/lib/admin/product-image')>();
  return { ...actual, discardProductImage: vi.fn(actual.discardProductImage) };
});

const direct = postgres(process.env.DATABASE_URL!, { max: 5 });
const left = postgres(process.env.DATABASE_URL!, { max: 1 });
const right = postgres(process.env.DATABASE_URL!, { max: 1 });
const suffix = randomUUID();
const brandId = randomUUID();
const categoryId = randomUUID();
const checkoutEmail = `sku-checkout-${suffix}@example.test`;
const cartIds: string[] = [];
const actor: SessionUser = {
  id: randomUUID(),
  email: `sku-${suffix}@example.test`,
  firstName: null,
  lastName: null,
  staffRole: 'product_manager',
  emailVerifiedAt: null,
  mfaEnabledAt: null,
};

function session(user: SessionUser | null) {
  vi.mocked(getSession).mockResolvedValue(
    user ? { user, isStaff: true, sessionId: randomUUID() } : null,
  );
}

beforeAll(async () => {
  await direct`INSERT INTO users(id, email, staff_role, password_hash) VALUES
    (${actor.id}, ${actor.email}, ${actor.staffRole}, 'fixture-never-used-for-login')`;
  await direct`INSERT INTO brands(id, name, slug) VALUES (${brandId}, 'SKU Test Brand', ${`sku-${suffix}`})`;
  await direct`INSERT INTO categories(id, name, slug) VALUES (${categoryId}, 'SKU Test Category', ${`sku-${suffix}`})`;
  session(actor);
});

afterAll(async () => {
  try {
    await direct`DELETE FROM orders WHERE email = ${checkoutEmail}`;
    if (cartIds.length)
      await direct`DELETE FROM carts WHERE id IN ${direct(cartIds)}`;
    await direct`DELETE FROM products WHERE brand_id = ${brandId}`;
    await direct`DELETE FROM brands WHERE id = ${brandId}`;
    await direct`DELETE FROM categories WHERE id = ${categoryId}`;
    await direct`DELETE FROM users WHERE id = ${actor.id}`;
  } finally {
    await Promise.all([direct.end(), left.end(), right.end(), pool.end()]);
  }
});

function form(entries: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.set(key, value);
  return data;
}

function productForm(overrides: Record<string, string> = {}) {
  return form({
    name: `SKU action fixture ${suffix}`,
    brandId,
    categoryId,
    price: '1234',
    stock: '7',
    requestToken: randomUUID(),
    sku: 'IGNORE-CLIENT-INPUT',
    ...overrides,
  });
}

async function saveProductAndGetId(data: FormData) {
  try {
    const result = await createProduct(data);
    throw new Error(JSON.stringify(result));
  } catch (error) {
    const match = /\/admin\/products\/([\da-f-]+)\/edit/.exec(String(error));
    if (!match?.[1]) throw error;
    return match[1];
  }
}

describe('automatic SKU admin actions with PostgreSQL', () => {
  it('creates one draft, inventory movement, and SKU audit across concurrent retries', async () => {
    const data = productForm();
    const ids = await Promise.all([
      saveProductAndGetId(data),
      saveProductAndGetId(data),
    ]);
    expect(ids[0]).toBe(ids[1]);
    const [row] = await direct`
      SELECT p.status, v.id, v.sku, i.on_hand, a.changes,
        (SELECT count(*)::int FROM inventory_movements WHERE variant_id = v.id) AS movements
      FROM products p JOIN product_variants v ON v.product_id = p.id
      JOIN inventory_items i ON i.variant_id = v.id
      JOIN audit_logs a ON a.entity_id = p.id::text AND a.action = 'product.created'
      WHERE p.id = ${ids[0]!}`;
    expect(row).toMatchObject({ status: 'draft', on_hand: 7, movements: 1 });
    expect(row?.sku).toMatch(/^SKU\d*-SKU\d*-[0-9]{4,}-01$/);
    expect(row?.changes).toMatchObject({
      sku: { from: null, to: row?.sku },
      skuAllocation: {
        to: {
          productId: ids[0],
          variantId: row?.id,
          variantNumber: '1',
          source: 'automatic',
        },
      },
    });
    expect(
      await direct`SELECT id FROM audit_logs WHERE entity_id = ${ids[0]!}`,
    ).toHaveLength(1);
    data.set('stock', '8');
    expect(await createProduct(data)).toMatchObject({
      ok: false,
      error: expect.stringContaining('different details'),
    });
  });

  it('keeps one attached upload on a concurrent retry and cleans up after audit rollback', async () => {
    const photo = await sharp({
      create: { width: 8, height: 8, channels: 3, background: '#987654' },
    })
      .png()
      .toBuffer();
    const data = productForm({ name: `SKU upload ${suffix}` });
    data.set(
      'imageFile',
      new File([new Uint8Array(photo)], 'sku-fixture.png', {
        type: 'image/png',
      }),
    );

    vi.mocked(headers).mockRejectedValueOnce(
      new Error('Simulated audit failure'),
    );
    expect(await createProduct(data)).toMatchObject({
      ok: false,
      error: expect.stringContaining('could not be saved'),
    });
    expect(
      await direct`SELECT id FROM products WHERE name = ${String(data.get('name'))}`,
    ).toHaveLength(0);
    expect(
      await direct`SELECT token FROM sku_creation_requests WHERE token = ${String(data.get('requestToken'))}`,
    ).toHaveLength(0);
    const discarded = vi.mocked(discardProductImage).mock.lastCall?.[0];
    expect(discarded?.path).toBeTruthy();
    await expect(readFile(discarded!.path)).rejects.toMatchObject({
      code: 'ENOENT',
    });

    const [id, replayId] = await Promise.all([
      saveProductAndGetId(data),
      saveProductAndGetId(data),
    ]);
    expect(replayId).toBe(id);
    const media =
      await direct`SELECT url FROM product_media WHERE product_id = ${id}`;
    expect(media).toHaveLength(1);
    const path = productImagePath(media[0]!.url.split('/').pop());
    try {
      expect((await readFile(path)).length).toBeGreaterThan(0);
    } finally {
      await unlink(path);
    }
  });

  it('assigns distinct numbers and slugs for concurrent same-name products', async () => {
    const ids = await Promise.all([
      saveProductAndGetId(productForm()),
      saveProductAndGetId(productForm()),
    ]);
    const rows = await direct`
      SELECT p.slug, a.product_number, v.sku FROM products p
      JOIN sku_product_allocations a ON a.product_id = p.id
      JOIN product_variants v ON v.product_id = p.id WHERE p.id IN ${direct(ids)}`;
    expect(new Set(rows.map((row) => row.sku)).size).toBe(2);
    expect(new Set(rows.map((row) => row.product_number)).size).toBe(2);
    expect(new Set(rows.map((row) => row.slug)).size).toBe(2);
  });

  it('serializes reclassification against allocation on a separate connection', async () => {
    const existing = await saveProductAndGetId(productForm());
    const legacy = randomUUID();
    await direct`INSERT INTO products(id, brand_id, category_id, name, slug)
      VALUES (${legacy}, ${brandId}, ${categoryId}, 'Awaiting first allocation', ${legacy})`;
    const [base] =
      await direct`SELECT sku_base FROM sku_product_allocations WHERE product_id = ${existing}`;
    const [writer] = await left`SELECT pg_backend_pid() AS pid`;
    const [allocator] = await right`SELECT pg_backend_pid() AS pid`;
    let release!: () => void;
    let signal!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const locked = new Promise<void>((resolve) => {
      signal = resolve;
    });
    const reclassify = left.begin(async (tx) => {
      await tx`UPDATE products SET category_id = NULL WHERE id IN (${existing}, ${legacy})`;
      signal();
      await held;
    });
    await Promise.race([locked, reclassify]);
    const allocate = right.begin(async (tx) => {
      const [old] =
        await tx`INSERT INTO product_variants(product_id, sku, name, price)
        VALUES (${existing}, NULL, 'Reclassified existing', 100) RETURNING sku`;
      const [fresh] =
        await tx`INSERT INTO product_variants(product_id, sku, name, price)
        VALUES (${legacy}, NULL, 'Reclassified first', 100) RETURNING sku`;
      return { old: old!.sku, fresh: fresh!.sku };
    });
    try {
      let blocking: number[] = [];
      for (let attempt = 0; attempt < 50 && !blocking.length; attempt++) {
        const [state] =
          await direct`SELECT pg_blocking_pids(${allocator!.pid}) AS blocking`;
        blocking = state?.blocking;
        if (!blocking.length) await delay(20);
      }
      expect(blocking).toContain(writer?.pid);
    } finally {
      release();
      await Promise.allSettled([reclassify, allocate]);
    }
    const result = await allocate;
    expect(result.old).toBe(base!.sku_base + '-02');
    expect(result.fresh).toMatch(/-UNC-[0-9]{4,}-01$/);
  });

  it('fails after exactly 128 reserved candidates without advancing or writing partial records', async () => {
    const productId = await saveProductAndGetId(productForm());
    const [allocation] =
      await direct`SELECT sku_base, last_variant_number FROM sku_product_allocations WHERE product_id = ${productId}`;
    const base = allocation!.sku_base;
    // Populate the real canonical registry through its trusted writer path.
    await direct`INSERT INTO product_variants(product_id, sku, name, price)
      SELECT ${productId}, lower(${base} || '-' || sku_pad(n, 2)), 'Reserved import fixture', 100
      FROM generate_series(2, 129) AS n`;
    const token = randomUUID();
    const before =
      await direct`SELECT sku, sku_variant_number FROM product_variants WHERE product_id = ${productId} ORDER BY sku`;
    expect(
      await saveProductVariant(
        form({
          productId,
          requestToken: token,
          name: 'Cannot fit',
          price: '100',
          status: 'published',
          onHand: '10',
        }),
      ),
    ).toMatchObject({
      ok: false,
      error: expect.stringMatching(/free SKU.*administrator/i),
    });
    expect(
      await direct`SELECT sku, sku_variant_number FROM product_variants WHERE product_id = ${productId} ORDER BY sku`,
    ).toEqual(before);
    expect(
      await direct`SELECT sku_base, last_variant_number FROM sku_product_allocations WHERE product_id = ${productId}`,
    ).toEqual([allocation]);
    expect(
      await direct`SELECT token FROM sku_creation_requests WHERE token = ${token}`,
    ).toHaveLength(0);
    expect(
      await direct`SELECT key FROM sku_reservations WHERE key = sku_reservation_key(sku_canonical(${base + '-130'}))`,
    ).toHaveLength(0);
    expect(
      await direct`SELECT i.variant_id FROM inventory_items i JOIN product_variants v ON v.id = i.variant_id WHERE v.product_id = ${productId}`,
    ).toHaveLength(1);
    expect(
      await direct`SELECT id FROM audit_logs WHERE actor_id = ${actor.id} AND action = 'product_variant.created' AND changes->'skuAllocation'->'to'->>'productId' = ${productId}`,
    ).toHaveLength(0);
  });

  it('imports an approved supplier SKU without changing its bytes and reruns by exact identity', async () => {
    const sku = `Supplier-${suffix}`;
    const brand = 'SKU Test Brand';
    const mapped = mapProduct(
      {
        id: suffix,
        sku,
        name: `${brand} Imported ${suffix}`,
        brand,
        category: 'Serums',
        type: '30ml',
        price: 10,
        stock: 4,
        image: '/products/x.jpg',
        rating: 0,
        reviews: 0,
        country: 'UK',
        description: 'Fixture serum',
        overview: 'Fixture',
        benefits: ['Fixture benefit'],
        sourceFile: 'fixture.ts',
      },
      { slugTaken: () => false },
    );
    const approve = (product: typeof mapped, price: number) =>
      approveCataloguePrices(
        [product],
        [
          {
            sku: product.variant.sku,
            approvedProductName: product.product.name,
            approvedVariantName: product.variant.name,
            sourceCurrency: 'USD',
            sellingCurrency: 'LKR',
            approvalReference: 'SKU fixture approval',
            approvedPriceMinor: price,
            approvedSalePriceMinor: null,
          },
        ],
      );
    expect(
      await db.transaction((tx) => importCatalogue(tx, approve(mapped, 1999))),
    ).toMatchObject({ variantsInserted: 1 });
    const [before] =
      await direct`SELECT id, product_id, sku, sku_variant_number, price FROM product_variants WHERE sku = ${sku}`;
    expect(before).toMatchObject({
      sku,
      sku_variant_number: null,
      price: 1999,
    });
    expect(
      await db.transaction((tx) => importCatalogue(tx, approve(mapped, 2499))),
    ).toMatchObject({ variantsUpdated: 1, variantsInserted: 0 });
    expect(
      await direct`SELECT id, product_id, sku, sku_variant_number, price FROM product_variants WHERE sku = ${sku}`,
    ).toEqual([{ ...before, price: 2499 }]);
    const colliding = {
      ...mapped,
      legacySku: sku.toLowerCase(),
      product: { ...mapped.product, slug: mapped.product.slug + '-collision' },
      variant: { ...mapped.variant, sku: sku.toLowerCase() },
    };
    await expect(
      db.transaction((tx) => importCatalogue(tx, approve(colliding, 2499))),
    ).rejects.toMatchObject({
      cause: { constraint_name: 'sku_reserved' },
    });
    expect(
      await direct`SELECT id FROM products WHERE slug = ${colliding.product.slug}`,
    ).toHaveLength(0);
  });

  it('serializes same-product allocations across independently connected transactions', async () => {
    const productId = randomUUID();
    await direct`INSERT INTO products(id, brand_id, name, slug) VALUES (${productId}, ${brandId}, 'Concurrent variants', ${productId})`;
    const [legacy] =
      await direct`INSERT INTO product_variants(product_id, name, sku, price)
      VALUES (${productId}, 'Legacy', ${`Legacy-${productId}`}, 100) RETURNING sku`;
    const [leftBackend] = await left`SELECT pg_backend_pid() AS pid`;
    const [rightBackend] = await right`SELECT pg_backend_pid() AS pid`;
    expect(leftBackend?.pid).not.toBe(rightBackend?.pid);
    const insert = (
      client: postgres.TransactionSql,
    ) => client`INSERT INTO product_variants(product_id, name, sku, price)
      VALUES (${productId}, 'Generated', NULL, 100) RETURNING sku, sku_variant_number`;
    let release!: () => void;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    let signal!: () => void;
    const locked = new Promise<void>((resolve) => {
      signal = resolve;
    });
    const first = left.begin(async (tx) => {
      const rows = await insert(tx);
      signal();
      await hold;
      return rows;
    });
    await Promise.race([locked, first]);
    const second = right.begin((tx) => insert(tx));
    try {
      let blocking: number[] = [];
      for (let attempt = 0; attempt < 50 && !blocking.length; attempt++) {
        const [status] =
          await direct`SELECT pg_blocking_pids(${rightBackend!.pid}) AS blocking`;
        blocking = status?.blocking;
        if (!blocking.length) await delay(20);
      }
      expect(blocking).toContain(leftBackend?.pid);
    } finally {
      release();
      await Promise.allSettled([first, second]);
    }
    const [[one], [two]] = await Promise.all([first, second]);
    expect(one?.sku_variant_number).toBe('1');
    expect(two?.sku).toBe(one?.sku.replace(/01$/, '02'));
    expect(
      await direct`SELECT sku FROM product_variants WHERE product_id = ${productId} AND sku_variant_number IS NULL`,
    ).toEqual([legacy]);
  });

  it('replays variant creation, preserves SKU on edits and retirement, and keeps the original base', async () => {
    const productId = await saveProductAndGetId(productForm());
    const add = form({
      productId,
      requestToken: randomUUID(),
      name: 'Large',
      price: '1400',
      status: 'published',
      onHand: '3',
    });
    const [first, retry] = await Promise.all([
      saveProductVariant(add),
      saveProductVariant(add),
    ]);
    expect(first).toEqual(retry);
    if (!first.ok) throw new Error(first.error);
    const id = first.data.id;
    add.set('price', '1500');
    expect(await saveProductVariant(add)).toMatchObject({
      ok: false,
      error: expect.stringContaining('different details'),
    });
    const [before] =
      await direct`SELECT sku FROM product_variants WHERE id = ${id}`;
    expect(before?.sku).toMatch(/-02$/);
    add.set('id', id);
    add.set('sku', 'FORGED');
    expect(await saveProductVariant(add)).toMatchObject({ ok: true });
    expect(
      await direct`SELECT sku FROM product_variants WHERE id = ${id}`,
    ).toEqual([before]);
    const audit =
      await direct`SELECT action, changes FROM audit_logs WHERE entity_id = ${id} ORDER BY created_at`;
    expect(audit).toHaveLength(2);
    expect(audit[0]?.changes.sku.to).toBe(before?.sku);
    expect(audit[1]?.changes).not.toHaveProperty('sku');

    expect(await deleteProductVariant(form({ productId, id }))).toMatchObject({
      ok: true,
    });
    await expect(
      direct`INSERT INTO product_variants(product_id, name, sku, price) VALUES (${productId}, 'Duplicate', ${before!.sku}, 100)`,
    ).rejects.toMatchObject({ constraint_name: 'sku_reserved' });
    await direct`DELETE FROM product_variants WHERE id = ${id}`;
    await direct`UPDATE products SET category_id = NULL WHERE id = ${productId}`;
    await direct`UPDATE brands SET name = 'Renamed brand' WHERE id = ${brandId}`;
    const next = await db.transaction((tx) =>
      insertGeneratedVariant(tx, { productId, name: 'New Large', price: 100 }),
    );
    expect(next.sku).toBe(before?.sku.replace(/02$/, '03'));
    await direct`DELETE FROM products WHERE id = ${productId}`;
    const anotherProduct = await saveProductAndGetId(
      productForm({ categoryId: '' }),
    );
    await expect(direct`INSERT INTO product_variants(product_id, name, sku, price)
      VALUES (${anotherProduct}, 'Duplicate', ${before!.sku.toLowerCase()}, 100)`).rejects.toMatchObject(
      { constraint_name: 'sku_reserved' },
    );
  });

  it('rolls back allocation and catalogue changes on failures, and checks permissions', async () => {
    const data = productForm();
    data.set(
      'imageFile',
      new File(['invalid image'], 'invalid.png', { type: 'image/png' }),
    );
    expect(await createProduct(data)).toMatchObject({
      ok: false,
      error: expect.stringMatching(/valid JPEG/),
    });
    expect(
      await direct`SELECT token FROM sku_creation_requests WHERE token = ${String(data.get('requestToken'))}`,
    ).toHaveLength(0);
    data.delete('imageFile');
    const productId = await saveProductAndGetId(data);
    const [counter] =
      await direct`SELECT last_variant_number FROM sku_product_allocations WHERE product_id = ${productId}`;
    let rolledBackSku = '';
    await expect(
      db.transaction(async (tx) => {
        rolledBackSku = (
          await insertGeneratedVariant(tx, {
            productId,
            name: 'Will roll back',
            price: 100,
          })
        ).sku;
        throw new Error('Rollback fixture');
      }),
    ).rejects.toThrow('Rollback fixture');
    expect(
      await direct`SELECT last_variant_number FROM sku_product_allocations WHERE product_id = ${productId}`,
    ).toEqual([counter]);
    expect(
      await direct`SELECT key FROM sku_reservations WHERE key = sku_reservation_key(sku_canonical(${rolledBackSku}))`,
    ).toHaveLength(0);
    session(null);
    try {
      await expect(createProduct(productForm())).rejects.toThrow(
        '/admin/login',
      );
      session({ ...actor, staffRole: 'content_editor' });
      await expect(createProduct(productForm())).rejects.toThrow('Forbidden');
      await expect(saveProductVariant(form({ productId }))).rejects.toThrow(
        'Forbidden',
      );
    } finally {
      session(actor);
    }
  });

  it('finds a generated SKU and preserves it through cart, checkout, order and invoice', async () => {
    const productId = await saveProductAndGetId(
      productForm({ status: 'published', categoryId: '' }),
    );
    const [variant] =
      await direct`SELECT id, sku FROM product_variants WHERE product_id = ${productId}`;
    expect(variant?.sku).toMatch(/-UNC-[0-9]{4,}-01$/);
    expect((await search(variant!.sku)).products.map(({ id }) => id)).toContain(
      productId,
    );
    const [cart] =
      await direct`INSERT INTO carts(token_hash, expires_at) VALUES (${randomUUID()}, now() + interval '1 hour') RETURNING id`;
    cartIds.push(cart!.id);
    await direct`INSERT INTO cart_items(cart_id, variant_id, quantity) VALUES (${cart!.id}, ${variant!.id}, 1)`;
    const current = await readCart({ id: cart!.id, promotionCode: null });
    expect(current.lines[0]).toMatchObject({
      sku: variant!.sku,
      variantId: variant!.id,
    });
    const order = await placeOrder({
      cartId: current.id,
      acknowledgedQuote: checkoutQuote(current),
      email: checkoutEmail,
      phone: null,
      userId: actor.id,
      shippingAddress: {
        recipientName: 'Test Customer',
        phone: '0770000000',
        line1: 'Test street',
        city: 'Colombo',
        country: 'LK',
      },
    });
    expect(order).toMatchObject({ ok: true });
    if (!order.ok) throw new Error(order.reason);
    await direct`UPDATE product_variants SET name = 'Renamed' WHERE id = ${variant!.id}`;
    const [saved] =
      await direct`SELECT reference FROM orders WHERE id = ${order.orderId}`;
    const details = await getOrderByReference(saved!.reference);
    expect(details?.items[0]).toMatchObject({
      sku: variant!.sku,
      variantName: 'Standard',
    });
    expect(
      (await getOrdersForUser(actor.id)).find(({ id }) => id === order.orderId)
        ?.thumbnails,
    ).toEqual([]);
    const text = vi.spyOn(PDFDocument.prototype, 'text');
    try {
      expect(
        (await createOrderInvoicePdf(details!)).subarray(0, 4).toString(),
      ).toBe('%PDF');
      expect(
        text.mock.calls.some(([value]) =>
          String(value).includes(`SKU ${variant!.sku}`),
        ),
      ).toBe(true);
    } finally {
      text.mockRestore();
    }
    expect(
      await direct`SELECT reserved FROM inventory_items WHERE variant_id = ${variant!.id}`,
    ).toEqual([{ reserved: 1 }]);
  });
});
