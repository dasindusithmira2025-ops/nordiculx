ALTER TABLE "notification_deliveries" DROP CONSTRAINT "notification_deliveries_channel_valid";--> statement-breakpoint
ALTER TABLE "brands" ADD COLUMN "logo_alt" text;--> statement-breakpoint
ALTER TABLE "brands" ADD COLUMN "logo_hidden" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "product_variants" ADD COLUMN "preorder_only" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "reservation_expires_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "order_items_variant_order_idx" ON "order_items" USING btree ("variant_id","order_id");--> statement-breakpoint
CREATE INDEX "orders_pending_reservation_expiry_idx" ON "orders" USING btree ("reservation_expires_at","id") WHERE "orders"."status" = 'pending_payment' AND "orders"."reservation_expires_at" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_channel_valid" CHECK ("notification_deliveries"."channel" IN ('email', 'whatsapp', 'internal_email'));
--> statement-breakpoint
-- Preserve recorded stock while replacing the former unlimited backorder flag.
UPDATE product_variants v SET preorder_only = true
FROM inventory_items i
WHERE i.variant_id = v.id AND i.allow_backorder AND NOT v.preorder_only;
--> statement-breakpoint
-- Keep the existing IDs and URLs. Supplying no explicit code lets the SKU
-- allocator safely assign one on installations where these nodes are absent.
INSERT INTO categories (slug, name, status, sort_order)
VALUES ('body', 'Body', 'published', 2), ('hair', 'Hair', 'published', 3)
ON CONFLICT (slug) DO NOTHING;
--> statement-breakpoint
UPDATE categories hair SET parent_id = body.id
FROM categories body
WHERE hair.slug = 'hair' AND body.slug = 'body'
  AND hair.parent_id IS NULL AND body.parent_id IS NULL;
--> statement-breakpoint
INSERT INTO categories (slug, name, status, sort_order, parent_id)
SELECT entry.slug, entry.name, 'published', entry.sort_order, hair.id
FROM categories hair CROSS JOIN (VALUES
  ('shampoo', 'Shampoo & Conditioner', 1), ('hair-treatments', 'Hair Treatments', 2)
) AS entry(slug, name, sort_order)
WHERE hair.slug = 'hair'
ON CONFLICT (slug) DO NOTHING;
--> statement-breakpoint
UPDATE categories child SET parent_id = hair.id
FROM categories hair
WHERE hair.slug = 'hair' AND child.slug IN ('shampoo', 'hair-treatments')
  AND child.parent_id IS NULL;
--> statement-breakpoint
-- These eight exact storefront listings identify themselves as shampoo or
-- conditioner. Multifunction Hair Food products stay on the review list.
UPDATE products p SET category_id = target.id, updated_at = now()
FROM categories target, categories original, brands brand
WHERE target.slug = 'shampoo' AND target.status = 'published'
  AND original.slug = 'hair-treatments' AND p.category_id = original.id
  AND brand.slug = 'garnier' AND p.brand_id = brand.id
  AND p.status = 'published' AND p.deleted_at IS NULL
  AND p.slug IN (
    'garnier-hair-food-shampoo-aloe-vera', 'garnier-hair-food-shampoo',
    'garnier-hair-food-shampoo-papaya', 'garnier-hair-food-shampoo-banana',
    'garnier-hair-conditioner-banana', 'garnier-hair-conditioner-papaya',
    'garnier-hair-conditioner-pineapple', 'garnier-hair-conditioner-aloe-vera'
  );
--> statement-breakpoint
UPDATE navigation_items item
SET label = 'Shop All', href = '/shop', badge = NULL, updated_at = now()
WHERE item.location IN ('header', 'mobile') AND item.parent_id IS NULL
  AND (item.href = '/shop' AND lower(item.label) = 'shop all'
       OR item.href = '/shop?sort=newest' AND lower(item.label) IN ('new', 'new arrivals')
          AND NOT EXISTS (
            SELECT 1 FROM navigation_items other
            WHERE other.location = item.location AND other.parent_id IS NULL
              AND other.enabled AND other.href = '/shop'
          ));
--> statement-breakpoint
UPDATE navigation_items item SET enabled = false, updated_at = now()
WHERE item.location IN ('header', 'mobile') AND item.parent_id IS NULL
  AND item.enabled AND item.href = '/shop?sort=newest' AND lower(item.label) IN ('new', 'new arrivals')
  AND EXISTS (
    SELECT 1 FROM navigation_items other
    WHERE other.location = item.location AND other.parent_id IS NULL
      AND other.enabled AND other.href = '/shop'
  );
