/**
 * Read-only inventory for planning the SKU migration. This script deliberately
 * does not load .env or use DATABASE_URL. Set SKU_PREFLIGHT_DATABASE_URL
 * explicitly to a read-only database account and review its target first.
 *
 * npx tsx scripts/sku-preflight.ts
 */
import postgres from 'postgres';
import { suggestTaxonomyCodes } from '../src/lib/catalogue/sku-taxonomy-suggestions';
import { readApprovedSkuCodes } from './sku-approved-codes';

// Matches sku_canonical in 0007. The preflight also works before that
// function is installed, using the same explicit Unicode whitespace set.
const canonical = String.raw`lower(btrim(regexp_replace(sku COLLATE "C",
  U&'[\0009-\000D\0020\0085\00A0\1680\2000-\200A\2028\2029\202F\205F\3000]+',
  ' ', 'g')) COLLATE "und-x-icu")`;

const url = process.env.SKU_PREFLIGHT_DATABASE_URL;
if (
  !url ||
  !URL.canParse(url) ||
  !['postgres:', 'postgresql:'].includes(new URL(url).protocol)
) {
  throw new Error(
    'Set SKU_PREFLIGHT_DATABASE_URL explicitly to the intended read-only PostgreSQL database.',
  );
}

const client = postgres(url, { max: 1, connect_timeout: 5 });
const approved = readApprovedSkuCodes();
try {
  const report = await client.begin(
    'isolation level repeatable read read only',
    async (tx) => {
      const [database] = await tx`
        SELECT current_database() AS name, current_setting('server_encoding') AS encoding, version()
      `;
      const [migrationTable] = await tx`
        SELECT to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS present
      `;
      const migrations = migrationTable?.present
        ? await tx`SELECT id, hash, created_at FROM drizzle.__drizzle_migrations ORDER BY id`
        : [];
      const exact =
        await tx`select sku, count(*)::int as count from product_variants group by sku having count(*) > 1 order by sku`;
      const caseCollisions = await tx`
      with identifiers as (select sku from product_variants union select sku from order_items)
      select lower(sku collate "und-x-icu") as canonical, array_agg(sku order by sku) as values
      from identifiers group by 1 having count(*) > 1 order by canonical`;
      const whitespaceCollisions = await tx`
      with identifiers as (select sku from product_variants union select sku from order_items)
      select ${tx.unsafe(canonical)} collate "C" as canonical, array_agg(sku order by sku) as values
      from identifiers group by 1 having count(*) > 1 order by canonical`;
      const generatedLike = await tx`
          with identifiers as (select sku from product_variants union select sku from order_items)
          select sku from identifiers
          where ${tx.unsafe(canonical)} collate "C" ~ '^[a-z0-9]+-[a-z0-9]+-[0-9]{4,}-[0-9]{2,}$' order by sku`;
      const unusual = await tx`
          with identifiers as (select sku from product_variants union select sku from order_items)
          select sku, length(sku)::int as length from identifiers
          where length(${tx.unsafe(canonical)}) < 2 or length(sku) > 80 or sku <> btrim(sku)
            or sku collate "C" ~ '[[:cntrl:]]' order by sku`;
      const uncategorised =
        await tx`select count(*)::int as count from products where category_id is null`;
      const historicalOnly = await tx`
      select oi.sku, count(*)::int as order_item_count from order_items oi
      where not exists (select 1 from product_variants pv where pv.sku = oi.sku)
      group by oi.sku order by oi.sku`;
      const brands = await tx<
        { id: string; name: string }[]
      >`select id, name from brands order by id`;
      const categories = await tx<
        { id: string; name: string }[]
      >`select id, name from categories order by id`;
      return {
        database,
        migrations,
        note: 'Read-only report. Suggestions show assignments for migration 0007 on a pre-feature database.',
        canonicalization:
          'PostgreSQL lower with the ICU root locale after collapsing Unicode White_Space to ASCII spaces and trimming.',
        exactDuplicates: exact,
        caseCollisions,
        whitespaceNormalizedCollisions: whitespaceCollisions,
        generatedFormatLookalikes: generatedLike,
        unusualLegacyValues: unusual,
        productsWithoutCategory: uncategorised[0]?.count ?? 0,
        historicalSkusWithoutExactCurrentVariant: historicalOnly,
        brandSuggestions: suggestTaxonomyCodes(
          brands,
          'brand',
          approved.brands,
        ),
        categorySuggestions: suggestTaxonomyCodes(
          categories,
          'category',
          approved.categories,
        ),
      };
    },
  );
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
} finally {
  await client.end();
}
