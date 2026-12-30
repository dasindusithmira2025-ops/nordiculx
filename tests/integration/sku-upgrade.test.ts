import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import { expect, it } from 'vitest';
import { isolatedDatabaseUrl } from '../../scripts/test-services';

const upgradeUrl = process.env.NORDICLUX_SKU_UPGRADE_DATABASE_URL;
const directory = './src/lib/db/migrations';
const brandId = '00000000-0000-4000-8000-000000000001';
const categoryId = '00000000-0000-4000-8000-000000000002';
const productId = '00000000-0000-4000-8000-000000000003';
const modernBrandId = '00000000-0000-4000-8000-000000000004';

it.skipIf(!upgradeUrl)(
  'upgrades populated 0006: reserves historical and colliding SKU strings without rewriting rows',
  async () => {
    const url = isolatedDatabaseUrl(upgradeUrl, 'nordiclux_upgrade');
    const client = postgres(url.toString(), { max: 1 });
    const writer = postgres(url.toString(), { max: 1 });
    const observer = postgres(url.toString(), { max: 1 });
    const oldMigrations = await mkdtemp(join(tmpdir(), 'nordiclux-pre-sku-'));
    try {
      const [target] =
        await client`SELECT current_database() AS name, to_regclass('public.products') AS products`;
      if (target?.name !== 'nordiclux_upgrade' || target.products) {
        throw new Error(
          'The upgrade test requires a fresh disposable nordiclux_upgrade database.',
        );
      }
      await mkdir(join(oldMigrations, 'meta'));
      const journal = JSON.parse(
        await readFile(join(directory, 'meta', '_journal.json'), 'utf8'),
      );
      journal.entries = journal.entries.filter(
        (entry: { idx: number }) => entry.idx <= 6,
      );
      const priorHashes: string[] = [];
      await writeFile(
        join(oldMigrations, 'meta', '_journal.json'),
        JSON.stringify(journal),
      );
      for (const { tag } of journal.entries) {
        priorHashes.push(
          createHash('sha256')
            .update(await readFile(join(directory, `${tag}.sql`)))
            .digest('hex'),
        );
        await copyFile(
          join(directory, `${tag}.sql`),
          join(oldMigrations, `${tag}.sql`),
        );
      }
      await migrate(drizzle(client), { migrationsFolder: oldMigrations });
      await client`INSERT INTO brands(id, name, slug) VALUES
      (${brandId}, 'CeraVe', 'cerave'), (${modernBrandId}, 'CeraVie', 'ceravie')`;
      await client`INSERT INTO categories(id, name, slug) VALUES (${categoryId}, 'Cleansers', 'cleansers')`;
      await client`INSERT INTO products(id, brand_id, category_id, name, slug)
      VALUES (${productId}, ${brandId}, ${categoryId}, 'Legacy wash', 'legacy-wash')`;
      for (const sku of [
        'CER-CLN-0001-01',
        'cer-cln-0001-01',
        '\tCER-CLN-0001-01\u00a0',
        'Å-05',
        'X'.repeat(90),
      ]) {
        await client`INSERT INTO product_variants(product_id, sku, name, price) VALUES (${productId}, ${sku}, 'Legacy', 100)`;
      }
      const [order] =
        await client`INSERT INTO orders(reference, email, subtotal, grand_total, shipping_address)
      VALUES ('UPGRADE-FIXTURE', 'snapshot@example.test', 100, 100, '{}'::jsonb) RETURNING id`;
      await client`INSERT INTO order_items(order_id, product_id, product_name, variant_name, brand_name, sku, unit_price, quantity, line_total)
      VALUES (${order!.id}, ${productId}, 'Old wash', 'Old pack', 'CeraVe', 'cer-cln-0001-02', 100, 1, 100)`;
      const [oldHair] = await client`INSERT INTO categories(name, slug, status)
        VALUES ('Hair Care', 'hair-treatments', 'published') RETURNING id`;
      const [garnier] = await client`INSERT INTO brands(name, slug, status)
        VALUES ('Garnier', 'garnier', 'published') RETURNING id`;
      await client`INSERT INTO products(brand_id, category_id, name, slug, status) VALUES
        (${garnier!.id}, ${oldHair!.id}, 'Garnier Hair Food Shampoo Banana', 'garnier-hair-food-shampoo-banana', 'published'),
        (${garnier!.id}, ${oldHair!.id}, 'Garnier Hair Food Banana', 'garnier-hair-food-banana', 'published')`;
      await client`INSERT INTO navigation_items(location, label, href, badge) VALUES
        ('header', 'New', '/shop?sort=newest', 'New'), ('mobile', 'New', '/shop?sort=newest', 'New')`;
      await client`INSERT INTO inventory_items(variant_id, on_hand, reserved, allow_backorder)
        SELECT id, 2, 1, true FROM product_variants WHERE sku = 'CER-CLN-0001-01'`;
      const catalogueBefore =
        await client`SELECT id, product_id, sku FROM product_variants ORDER BY id`;
      const snapshotsBefore =
        await client`SELECT * FROM order_items ORDER BY id`;
      const reportText = execFileSync(
        process.execPath,
        ['--import', 'tsx', 'scripts/sku-preflight.ts'],
        {
          encoding: 'utf8',
          env: {
            ...process.env,
            SKU_PREFLIGHT_DATABASE_URL: url.toString(),
            SKU_APPROVED_CODES_FILE: '',
          },
        },
      );
      const report = JSON.parse(reportText);
      expect(report.database.name).toBe('nordiclux_upgrade');
      expect(report.migrations).toHaveLength(7);
      expect(
        report.migrations.map(({ hash }: { hash: string }) => hash),
      ).toEqual(priorHashes);
      expect(report.database.encoding).toBe('UTF8');
      const [icu] =
        await client`SELECT collprovider FROM pg_collation WHERE collname = 'und-x-icu' AND collnamespace = 'pg_catalog'::regnamespace`;
      expect(icu?.collprovider).toBe('i');
      expect(report.caseCollisions).toHaveLength(1);
      expect(report.whitespaceNormalizedCollisions[0].values).toHaveLength(3);
      expect(report.unusualLegacyValues).toHaveLength(2);
      expect(report.historicalSkusWithoutExactCurrentVariant).toEqual([
        { sku: 'cer-cln-0001-02', order_item_count: 1 },
      ]);
      expect(
        report.brandSuggestions.map((row: { code: string }) => row.code),
      ).toEqual(['CER', 'CER2', 'GAR']);

      // A failed upgrade must leave no partial schema, history or journal row.
      await client`SELECT set_config('nordiclux.sku_approved_codes', ${JSON.stringify({ categories: { [categoryId]: 'UNC' } })}, false)`;
      await expect(
        migrate(drizzle(client), { migrationsFolder: directory }),
      ).rejects.toMatchObject({
        cause: {
          message: expect.stringContaining(
            'Invalid approved category SKU mapping',
          ),
        },
      });
      expect(
        await client`SELECT to_regclass('public.sku_reservations') AS registry`,
      ).toEqual([{ registry: null }]);
      expect(
        await client`SELECT hash FROM drizzle.__drizzle_migrations ORDER BY id`,
      ).toEqual(priorHashes.map((hash) => ({ hash })));
      expect(await client`SELECT * FROM order_items ORDER BY id`).toEqual(
        snapshotsBefore,
      );

      const approved = { brands: { [modernBrandId]: 'CRV' } };
      await client`SELECT set_config('nordiclux.sku_approved_codes', ${JSON.stringify(approved)}, false)`;
      const [migratorPid] = await client`SELECT pg_backend_pid() AS pid`;
      const [writerPid] = await writer`SELECT pg_backend_pid() AS pid`;
      let release!: () => void;
      let signal!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const inserted = new Promise<void>((resolve) => {
        signal = resolve;
      });
      const oldWrite = writer.begin(async (tx) => {
        const [variant] =
          await tx`INSERT INTO product_variants(product_id, sku, name, price)
          VALUES (${productId}, 'Prior-To-Cutover', 'Old writer', 100) RETURNING id, product_id, sku`;
        signal();
        await held;
        return variant!;
      });
      await Promise.race([inserted, oldWrite]);
      const upgrade = migrate(drizzle(client), { migrationsFolder: directory });
      try {
        let blockers: number[] = [];
        for (let i = 0; i < 50 && !blockers.length; i++) {
          const [state] =
            await observer`SELECT pg_blocking_pids(${migratorPid!.pid}) AS blockers`;
          blockers = state?.blockers;
          if (!blockers.length) await delay(20);
        }
        expect(blockers).toContain(writerPid?.pid);
      } finally {
        release();
        await Promise.allSettled([oldWrite, upgrade]);
      }
      const [preCutoverVariant] = await Promise.all([oldWrite, upgrade]);
      const upgradeHash = createHash('sha256')
        .update(await readFile(join(directory, '0007_automatic_sku.sql')))
        .digest('hex');
      expect(
        await client`SELECT hash FROM drizzle.__drizzle_migrations ORDER BY id`,
      ).toEqual(
        [
          ...priorHashes,
          upgradeHash,
          createHash('sha256')
            .update(await readFile(join(directory, '0008_client_revision.sql')))
            .digest('hex'),
        ].map((hash) => ({ hash })),
      );
      expect(
        await client`SELECT p.slug, c.slug AS category FROM products p JOIN categories c ON c.id = p.category_id
        WHERE p.brand_id = ${garnier!.id} ORDER BY p.slug`,
      ).toEqual([
        { slug: 'garnier-hair-food-banana', category: 'hair-treatments' },
        { slug: 'garnier-hair-food-shampoo-banana', category: 'shampoo' },
      ]);
      expect(
        await client`SELECT label, href, badge FROM navigation_items ORDER BY location`,
      ).toEqual([
        { label: 'Shop All', href: '/shop', badge: null },
        { label: 'Shop All', href: '/shop', badge: null },
      ]);
      expect(
        await client`SELECT v.preorder_only, i.on_hand, i.reserved FROM product_variants v
        JOIN inventory_items i ON i.variant_id = v.id WHERE v.sku = 'CER-CLN-0001-01'`,
      ).toEqual([{ preorder_only: true, on_hand: 2, reserved: 1 }]);
      expect(
        await client`SELECT reservation_expires_at FROM orders WHERE id = ${order!.id}`,
      ).toEqual([{ reservation_expires_at: null }]);
      expect(
        await client`SELECT id, product_id, sku FROM product_variants ORDER BY id`,
      ).toEqual(
        [...catalogueBefore, preCutoverVariant].sort((a, b) =>
          a.id.localeCompare(b.id),
        ),
      );
      expect(await client`SELECT * FROM order_items ORDER BY id`).toEqual(
        snapshotsBefore,
      );
      expect(await client`SELECT sku_code FROM brands ORDER BY id`).toEqual([
        { sku_code: 'CER' },
        { sku_code: 'CRV' },
        { sku_code: 'GAR' },
      ]);
      await client`UPDATE brands SET name = 'Renamed brand' WHERE id = ${brandId}`;
      await client`UPDATE categories SET name = 'Renamed category' WHERE id = ${categoryId}`;
      await expect(
        client`UPDATE brands SET sku_code = 'NEW' WHERE id = ${brandId}`,
      ).rejects.toMatchObject({ code: '23514' });
      await expect(
        client`UPDATE categories SET sku_code = 'NEW' WHERE id = ${categoryId}`,
      ).rejects.toMatchObject({ code: '23514' });
      expect(
        await client`SELECT canonical_sku FROM sku_reservations ORDER BY canonical_sku COLLATE "C"`,
      ).toEqual(
        [
          'cer-cln-0001-01',
          'cer-cln-0001-02',
          'prior-to-cutover',
          'x'.repeat(90),
          'å-05',
        ].map((canonical_sku) => ({ canonical_sku })),
      );

      const create = (
        id = productId,
      ) => client`INSERT INTO product_variants (product_id, sku, name, price)
      VALUES (${id}, NULL, 'Auto', 100) RETURNING sku, sku_variant_number`;
      expect(await create()).toEqual([
        { sku: 'CER-CLN-0001-03', sku_variant_number: '3' },
      ]);
      await client`DELETE FROM categories WHERE id = ${categoryId}`;
      expect(await create()).toEqual([
        { sku: 'CER-CLN-0001-04', sku_variant_number: '4' },
      ]);
      await client`DELETE FROM orders WHERE id = ${order!.id}`;
      for (const sku of ['CER-CLN-0001-02', 'å-05', ' CER-CLN-0001-03 ']) {
        await expect(client`INSERT INTO product_variants(product_id, sku, name, price)
        VALUES (${productId}, ${sku}, 'Duplicate', 100)`).rejects.toMatchObject(
          { constraint_name: 'sku_reserved' },
        );
      }
      await expect(
        client`UPDATE product_variants SET sku = 'RENAMED' WHERE sku = 'CER-CLN-0001-03'`,
      ).rejects.toMatchObject({ constraint_name: 'sku_variant_immutable' });
      // Exercise allocator widths without inserting 10,000 fixture rows.
      await client`SELECT setval('sku_product_number', 9999)`;
      const [other] = await client`INSERT INTO products(brand_id, name, slug)
      VALUES (${modernBrandId}, 'Wide number fixture', 'wide-number-fixture') RETURNING id`;
      expect(await create(other!.id)).toEqual([
        { sku: 'CRV-UNC-10000-01', sku_variant_number: '1' },
      ]);
      await client`UPDATE sku_product_allocations SET last_variant_number = 99 WHERE product_id = ${other!.id}`;
      expect(await create(other!.id)).toEqual([
        { sku: 'CRV-UNC-10000-100', sku_variant_number: '100' },
      ]);
      expect(
        await client`SELECT sku_pad(9223372036854775807, 2) AS wide`,
      ).toEqual([{ wide: '9223372036854775807' }]);
      // Application rollback uses the old projection with migrated data. The
      // trigger still rejects a manual writer trying to rename a generated SKU.
      expect(
        await client`SELECT sku, name FROM product_variants WHERE product_id = ${other!.id} ORDER BY sku`,
      ).toEqual([
        { sku: 'CRV-UNC-10000-01', name: 'Auto' },
        { sku: 'CRV-UNC-10000-100', name: 'Auto' },
      ]);
      await client`UPDATE sku_product_allocations SET last_variant_number = 9223372036854775806 WHERE product_id = ${other!.id}`;
      expect(await create(other!.id)).toEqual([
        {
          sku: 'CRV-UNC-10000-9223372036854775807',
          sku_variant_number: '9223372036854775807',
        },
      ]);
      await expect(create(other!.id)).rejects.toMatchObject({ code: '22003' });
      await client`SELECT setval('sku_product_number', 9223372036854775807)`;
      const [unallocated] =
        await client`INSERT INTO products(brand_id, name, slug)
        VALUES (${modernBrandId}, 'Exhaustion fixture', 'exhaustion-fixture') RETURNING id`;
      await expect(create(unallocated!.id)).rejects.toMatchObject({
        code: '2200H',
      });
      expect(
        await client`SELECT product_id FROM sku_product_allocations WHERE product_id = ${unallocated!.id}`,
      ).toHaveLength(0);
      expect(
        await client`SELECT id FROM product_variants WHERE product_id = ${unallocated!.id}`,
      ).toHaveLength(0);
      const reportPath = process.env.SKU_PREFLIGHT_REPORT_FILE;
      if (reportPath) await writeFile(reportPath, reportText);
    } finally {
      await Promise.all([client.end(), writer.end(), observer.end()]);
      await rm(oldMigrations, { recursive: true, force: true });
    }
  },
  30_000,
);
