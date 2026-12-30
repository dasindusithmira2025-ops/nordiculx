-- Drizzle runs these statements in one transaction. Prevent catalogue and
-- order writers from slipping between the backfill and trigger installation.
LOCK TABLE brands, categories, products, product_variants, order_items IN SHARE ROW EXCLUSIVE MODE;
--> statement-breakpoint
CREATE SEQUENCE "public"."sku_product_number" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1;--> statement-breakpoint
CREATE TABLE "sku_creation_requests" (
	"actor_id" uuid NOT NULL,
	"operation" text NOT NULL,
	"scope_id" uuid NOT NULL,
	"token" uuid NOT NULL,
	"fingerprint" text NOT NULL,
	"result" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sku_creation_requests_actor_id_operation_scope_id_token_pk" PRIMARY KEY("actor_id","operation","scope_id","token")
);
--> statement-breakpoint
CREATE TABLE "sku_product_allocations" (
	"product_id" uuid PRIMARY KEY NOT NULL,
	"product_number" bigint DEFAULT nextval('sku_product_number') NOT NULL,
	"brand_code" text NOT NULL,
	"category_code" text NOT NULL,
	"sku_base" text NOT NULL,
	"last_variant_number" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "sku_product_allocations_numbers_valid" CHECK ("sku_product_allocations"."product_number" > 0 AND "sku_product_allocations"."last_variant_number" >= 0)
);
--> statement-breakpoint
CREATE TABLE "sku_reservations" (
	"key" text PRIMARY KEY NOT NULL,
	"canonical_sku" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "brands" ADD COLUMN "sku_code" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "categories" ADD COLUMN "sku_code" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "product_variants" ADD COLUMN "sku_variant_number" bigint;--> statement-breakpoint
CREATE UNIQUE INDEX "sku_product_allocations_number_unique" ON "sku_product_allocations" USING btree ("product_number");--> statement-breakpoint
CREATE UNIQUE INDEX "sku_product_allocations_base_unique" ON "sku_product_allocations" USING btree ("sku_base");--> statement-breakpoint
CREATE UNIQUE INDEX "product_variants_sku_number_unique" ON "product_variants" USING btree ("product_id","sku_variant_number");--> statement-breakpoint
CREATE FUNCTION sku_taxonomy_preferred(name text, kind text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog, public AS $$
  SELECT CASE
    WHEN kind = 'brands' THEN CASE key
      WHEN 'CERAVE' THEN 'CER' WHEN 'COSRX' THEN 'CSX' WHEN 'THEORDINARY' THEN 'ORD'
    END
    WHEN kind = 'categories' THEN CASE key
      WHEN 'CLEANSERS' THEN 'CLN' WHEN 'MOISTURIZERS' THEN 'MST'
      WHEN 'MOISTURISERS' THEN 'MST' WHEN 'SERUMS' THEN 'SRM'
    END
  END
  FROM (SELECT upper(regexp_replace(normalize(name, NFKD) COLLATE "C", '[^A-Za-z0-9]', '', 'g')) AS key) n;
$$;
--> statement-breakpoint
CREATE FUNCTION sku_assign_taxonomy_code() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  base text;
  candidate text;
  occupied boolean;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.sku_code <> '' AND NEW.sku_code IS DISTINCT FROM OLD.sku_code THEN
      RAISE EXCEPTION 'Assigned taxonomy codes are immutable' USING ERRCODE = '23514';
    END IF;
    IF OLD.sku_code <> '' THEN RETURN NEW; END IF;
  END IF;

  -- Serialize assignments (including explicit trusted assignments) by type.
  PERFORM pg_advisory_xact_lock(1936880945, CASE TG_TABLE_NAME WHEN 'brands' THEN 1 ELSE 2 END);
  IF NEW.sku_code <> '' THEN RETURN NEW; END IF;
  base := coalesce(sku_taxonomy_preferred(NEW.name, TG_TABLE_NAME),
    nullif(left(upper(regexp_replace(normalize(NEW.name, NFKD) COLLATE "C", '[^A-Za-z0-9]', '', 'g')), 3), ''),
    'XXX');
  FOR i IN 1..100000 LOOP
    candidate := base || CASE WHEN i = 1 THEN '' ELSE i::text END;
    CONTINUE WHEN TG_TABLE_NAME = 'categories' AND candidate = 'UNC';
    EXECUTE format('SELECT EXISTS (SELECT FROM public.%I WHERE sku_code = $1)', TG_TABLE_NAME)
      INTO occupied USING candidate;
    IF NOT occupied THEN
      NEW.sku_code := candidate;
      RETURN NEW;
    END IF;
  END LOOP;
  RAISE EXCEPTION 'Taxonomy SKU code space exhausted';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER brands_assign_sku_code BEFORE INSERT OR UPDATE OF sku_code ON brands
FOR EACH ROW EXECUTE FUNCTION sku_assign_taxonomy_code();
--> statement-breakpoint
CREATE TRIGGER categories_assign_sku_code BEFORE INSERT OR UPDATE OF sku_code ON categories
FOR EACH ROW EXECUTE FUNCTION sku_assign_taxonomy_code();
--> statement-breakpoint
-- A reviewed mapping can be supplied by scripts/migrate.ts. Unmapped rows
-- use the same assignment logic as future seed, import and admin inserts.
DO $$
DECLARE
  approved jsonb := coalesce(nullif(current_setting('nordiclux.sku_approved_codes', true), ''), '{}')::jsonb;
  row record;
BEGIN
  IF jsonb_typeof(approved) <> 'object' OR approved - 'brands' - 'categories' <> '{}'::jsonb THEN
    RAISE EXCEPTION 'Invalid approved SKU mapping';
  END IF;
  FOR row IN SELECT key::uuid AS id, value AS code FROM jsonb_each_text(coalesce(approved->'brands', '{}')) LOOP
    UPDATE brands SET sku_code = row.code WHERE id = row.id AND sku_code = '';
    IF NOT FOUND OR row.code IS NULL OR row.code COLLATE "C" !~ '^[A-Z0-9]{1,12}$' THEN RAISE EXCEPTION 'Invalid approved brand SKU mapping for %', row.id; END IF;
  END LOOP;
  FOR row IN SELECT key::uuid AS id, value AS code FROM jsonb_each_text(coalesce(approved->'categories', '{}')) LOOP
    UPDATE categories SET sku_code = row.code WHERE id = row.id AND sku_code = '';
    IF NOT FOUND OR row.code IS NULL OR row.code COLLATE "C" !~ '^[A-Z0-9]{1,12}$' OR row.code = 'UNC' THEN RAISE EXCEPTION 'Invalid approved category SKU mapping for %', row.id; END IF;
  END LOOP;
  FOR row IN SELECT id FROM brands WHERE sku_code = '' ORDER BY sku_taxonomy_preferred(name, 'brands') IS NULL, id LOOP
    UPDATE brands SET sku_code = '' WHERE id = row.id;
  END LOOP;
  FOR row IN SELECT id FROM categories WHERE sku_code = '' ORDER BY sku_taxonomy_preferred(name, 'categories') IS NULL, id LOOP
    UPDATE categories SET sku_code = '' WHERE id = row.id;
  END LOOP;
END;
$$;
--> statement-breakpoint
CREATE UNIQUE INDEX "brands_sku_code_unique" ON "brands" USING btree ("sku_code");--> statement-breakpoint
CREATE UNIQUE INDEX "categories_sku_code_unique" ON "categories" USING btree ("sku_code");--> statement-breakpoint
ALTER TABLE "brands" ADD CONSTRAINT "brands_sku_code_valid" CHECK ("brands"."sku_code" COLLATE "C" ~ '^[A-Z0-9]{1,12}$');--> statement-breakpoint
ALTER TABLE "categories" ADD CONSTRAINT "categories_sku_code_valid" CHECK ("categories"."sku_code" COLLATE "C" ~ '^[A-Z0-9]{1,12}$' AND "categories"."sku_code" <> 'UNC');--> statement-breakpoint
ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_sku_number_valid" CHECK ("product_variants"."sku_variant_number" IS NULL OR "product_variants"."sku_variant_number" > 0);
--> statement-breakpoint
-- Use a fixed ICU root locale for lowercasing, irrespective of database locale.
-- Collapse Unicode White_Space, then trim the resulting ASCII spaces.
CREATE FUNCTION sku_canonical(value text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog, public AS $$
  SELECT lower(btrim(regexp_replace(value COLLATE "C",
    U&'[\0009-\000D\0020\0085\00A0\1680\2000-\200A\2028\2029\202F\205F\3000]+',
    ' ', 'g')) COLLATE "und-x-icu");
$$;
--> statement-breakpoint
CREATE FUNCTION sku_reservation_key(canonical text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog, public AS $$
  SELECT encode(sha256(convert_to(canonical, 'UTF8')), 'hex');
$$;
--> statement-breakpoint
INSERT INTO sku_reservations (key, canonical_sku)
SELECT sku_reservation_key(canonical), canonical FROM (
  SELECT sku_canonical(sku) COLLATE "C" AS canonical FROM product_variants
  UNION
  SELECT sku_canonical(sku) COLLATE "C" FROM order_items
) AS legacy;
--> statement-breakpoint
CREATE FUNCTION sku_protect_history() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  RAISE EXCEPTION 'SKU history cannot be %', TG_OP USING ERRCODE = '23514';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER sku_reservations_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON sku_reservations
FOR EACH STATEMENT EXECUTE FUNCTION sku_protect_history();
--> statement-breakpoint
CREATE TRIGGER sku_allocations_keep_history BEFORE DELETE OR TRUNCATE ON sku_product_allocations
FOR EACH STATEMENT EXECUTE FUNCTION sku_protect_history();
--> statement-breakpoint
CREATE FUNCTION sku_guard_allocation_update() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF ROW(NEW.product_id, NEW.product_number, NEW.brand_code, NEW.category_code, NEW.sku_base)
    IS DISTINCT FROM ROW(OLD.product_id, OLD.product_number, OLD.brand_code, OLD.category_code, OLD.sku_base)
    OR NEW.last_variant_number <= OLD.last_variant_number THEN
    RAISE EXCEPTION 'Product SKU allocation is immutable and its counter must increase' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER sku_allocations_monotonic BEFORE UPDATE ON sku_product_allocations
FOR EACH ROW EXECUTE FUNCTION sku_guard_allocation_update();
--> statement-breakpoint
CREATE FUNCTION sku_reserve(value text) RETURNS boolean
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE canonical text := sku_canonical(value);
BEGIN
  INSERT INTO sku_reservations (key, canonical_sku) VALUES (sku_reservation_key(canonical), canonical)
  ON CONFLICT (key) DO NOTHING;
  RETURN FOUND;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION sku_pad(number bigint, minimum integer) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog, public AS $$
  SELECT lpad(number::text, greatest(length(number::text), minimum), '0');
$$;
--> statement-breakpoint
CREATE FUNCTION sku_assign_variant() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  allocation sku_product_allocations%ROWTYPE;
  taxonomy record;
  allocated_number bigint;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF ROW(NEW.id, NEW.product_id, NEW.sku, NEW.sku_variant_number)
        IS DISTINCT FROM ROW(OLD.id, OLD.product_id, OLD.sku, OLD.sku_variant_number) THEN
      RAISE EXCEPTION 'Variant SKU, allocation and ownership are immutable' USING ERRCODE = '23514', CONSTRAINT = 'sku_variant_immutable';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.sku_variant_number IS NOT NULL THEN
    RAISE EXCEPTION 'Variant allocation metadata is assigned by the database' USING ERRCODE = '23514';
  END IF;

  -- Exact supplier/fixture identifiers from trusted database writers.
  IF NEW.sku IS NOT NULL THEN
    IF length(NEW.sku) > 80 OR length(sku_canonical(NEW.sku)) < 2 OR NEW.sku COLLATE "C" ~ '[[:cntrl:]]' THEN
      RAISE EXCEPTION 'Invalid legacy SKU' USING ERRCODE = '23514', CONSTRAINT = 'sku_legacy_valid';
    END IF;
    IF NOT sku_reserve(NEW.sku) THEN
      RAISE EXCEPTION 'SKU already reserved' USING ERRCODE = '23505', CONSTRAINT = 'sku_reserved';
    END IF;
    RETURN NEW;
  END IF;

  -- Serialize first allocation and all generated variant inserts for this
  -- product. NO KEY UPDATE avoids lock upgrades from foreign-key readers.
  PERFORM id FROM products WHERE id = NEW.product_id AND deleted_at IS NULL FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Product not found' USING ERRCODE = '23503', CONSTRAINT = 'sku_product_missing';
  END IF;
  SELECT * INTO allocation FROM sku_product_allocations WHERE product_id = NEW.product_id;
  IF NOT FOUND THEN
    SELECT b.sku_code AS brand_code, coalesce(c.sku_code, 'UNC') AS category_code
      INTO STRICT taxonomy
      FROM products p JOIN brands b ON b.id = p.brand_id
      LEFT JOIN categories c ON c.id = p.category_id WHERE p.id = NEW.product_id;
    allocated_number := nextval('sku_product_number');
    INSERT INTO sku_product_allocations (product_id, product_number, brand_code, category_code, sku_base)
      VALUES (NEW.product_id, allocated_number, taxonomy.brand_code, taxonomy.category_code,
        taxonomy.brand_code || '-' || taxonomy.category_code || '-' || sku_pad(allocated_number, 4));
  END IF;
  FOR attempt IN 1..128 LOOP
    UPDATE sku_product_allocations SET last_variant_number = last_variant_number + 1
      WHERE product_id = NEW.product_id RETURNING * INTO STRICT allocation;
    NEW.sku_variant_number := allocation.last_variant_number;
    NEW.sku := allocation.sku_base || '-' || sku_pad(NEW.sku_variant_number, 2);
    IF length(NEW.sku) > 80 THEN
      RAISE EXCEPTION 'Generated SKU exceeds 80 characters' USING ERRCODE = '23514';
    END IF;
    IF sku_reserve(NEW.sku) THEN RETURN NEW; END IF;
  END LOOP;
  RAISE EXCEPTION 'Available SKU could not be allocated' USING ERRCODE = '23514', CONSTRAINT = 'sku_allocation_limit';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER product_variants_assign_sku
BEFORE INSERT OR UPDATE OF id, product_id, sku, sku_variant_number ON product_variants
FOR EACH ROW EXECUTE FUNCTION sku_assign_variant();
--> statement-breakpoint
CREATE FUNCTION sku_reserve_order_snapshot() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.sku IS DISTINCT FROM OLD.sku THEN
      RAISE EXCEPTION 'Purchase-time SKU is immutable' USING ERRCODE = '23514';
    END IF;
  ELSE
    PERFORM sku_reserve(NEW.sku);
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER order_items_reserve_sku AFTER INSERT OR UPDATE OF sku ON order_items
FOR EACH ROW EXECUTE FUNCTION sku_reserve_order_snapshot();
