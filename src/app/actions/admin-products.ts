'use server';

import { revalidatePath } from 'next/cache';
import { and, eq, inArray, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/lib/db';
import {
  brands,
  categories,
  collections,
  concerns,
  inventoryItems,
  inventoryMovements,
  mediaKindEnum,
  productCollections,
  productConcerns,
  productMedia,
  productVariants,
  products,
  publishStatusEnum,
  routineStepEnum,
  skinTypeEnum,
} from '@/lib/db/schema';
import { requireStaff } from '@/lib/auth';
import { recordAudit } from '@/lib/admin/audit';
import {
  claimSkuCreation,
  finishSkuCreation,
  insertGeneratedVariant,
  lockSkuProduct,
  skuAuditChanges,
  skuDatabaseConstraint,
  skuPayloadFingerprint,
  SkuRequestError,
} from '@/lib/catalogue/sku';
import {
  discardProductImage,
  prepareProductImage,
} from '@/lib/admin/product-image';
import { notifyRestock } from '@/lib/back-in-stock';
import {
  actionError,
  actionOk,
  toFieldErrors,
  uuidSchema,
  type ActionResult,
} from '@/lib/validation';
import { parseMoneyInput } from '@/lib/money';

/**
 * Full product editing.
 *
 * The products TABLE screen edits price, sale price, stock and status across
 * many rows at once; that is a different job from editing one product
 * completely, and mixing them produced a screen where the catalogue's copy,
 * imagery and beauty data were simply not reachable. These actions are the
 * write half of the per-product editor.
 *
 * Authorisation: every export begins with `requireStaff('products.manage')`.
 * That call — not the route, not the component, not a hidden button — is where
 * a non-privileged caller is stopped. A server action is a public HTTP
 * endpoint; anybody who can guess its id can invoke it.
 */

const publishStatusSchema = z.enum(publishStatusEnum.enumValues);

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === '' ? null : v));

const moneySchema = z
  .string()
  .trim()
  .transform((value) => parseMoneyInput(value))
  .refine((value): value is number => Number.isInteger(value) && value! > 0, {
    message: 'Enter a valid LKR price.',
  });

const nullableMoneySchema = z
  .string()
  .trim()
  .transform((value) => (value === '' ? null : parseMoneyInput(value)))
  .refine(
    (value) => value === null || (Number.isInteger(value) && value >= 0),
    {
      message: 'Enter a valid LKR amount.',
    },
  );

const nullableNumber = (max: number) =>
  z
    .string()
    .trim()
    .transform((v) => (v === '' ? null : Number(v)))
    .refine((v) => v === null || (Number.isFinite(v) && v >= 0 && v <= max), {
      message: 'Enter a valid number.',
    });

const slugSchema = z
  .string()
  .trim()
  .min(2)
  .max(140)
  .regex(
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
    'Use lowercase letters, numbers and single hyphens.',
  );

function catalogueRevalidate(slug?: string | null, productId?: string) {
  revalidatePath('/admin/products');
  if (productId) revalidatePath(`/admin/products/${productId}/edit`);
  revalidatePath('/shop');
  revalidatePath('/brands');
  revalidatePath('/');
  revalidatePath('/category/[slug]', 'page');
  revalidatePath('/brands/[slug]', 'page');
  revalidatePath('/concern/[slug]', 'page');
  revalidatePath('/collection/[slug]', 'page');
  if (slug) revalidatePath(`/product/${slug}`);
}

/** Existing row, read before the write so the audit entry records a real diff. */
async function loadProduct(id: string) {
  const rows = await db
    .select({
      id: products.id,
      slug: products.slug,
      name: products.name,
      status: products.status,
      brandId: products.brandId,
      categoryId: products.categoryId,
    })
    .from(products)
    .where(eq(products.id, id))
    .limit(1);
  return rows[0] ?? null;
}

/* --- the product itself --------------------------------------------------- */

const productSchema = z.object({
  id: uuidSchema,
  name: z.string().trim().min(2, 'Enter a product name.').max(180),
  slug: slugSchema,
  status: publishStatusSchema,
  brandId: uuidSchema,
  categoryId: z.union([uuidSchema, z.literal('')]),
  subtitle: optionalText(300),
  excerpt: optionalText(400),
  description: optionalText(8000),
  benefits: z
    .string()
    .max(4000)
    // One benefit per line is how the copy is actually written and pasted.
    // Splitting here keeps the jsonb column a clean string[] with no blanks.
    .transform((v) =>
      v
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .slice(0, 20),
    ),
  howToUse: optionalText(4000),
  ingredientsList: optionalText(8000),
  routineStep: z.union([z.enum(routineStepEnum.enumValues), z.literal('')]),
  featured: z.boolean(),
  bestSeller: z.boolean(),
  newUntil: z
    .string()
    .trim()
    .transform((v) => (v === '' ? null : new Date(v)))
    .refine((v) => v === null || !Number.isNaN(v.getTime()), {
      message: 'Enter a valid date.',
    }),
  seoTitle: optionalText(200),
  seoDescription: optionalText(400),
});

export async function saveProduct(formData: FormData): Promise<ActionResult> {
  const actor = await requireStaff('products.manage');

  const parsed = productSchema.safeParse({
    id: formData.get('id'),
    name: formData.get('name'),
    slug: formData.get('slug'),
    status: formData.get('status'),
    brandId: formData.get('brandId'),
    categoryId: formData.get('categoryId') ?? '',
    subtitle: formData.get('subtitle') ?? '',
    excerpt: formData.get('excerpt') ?? '',
    description: formData.get('description') ?? '',
    benefits: String(formData.get('benefits') ?? ''),
    howToUse: formData.get('howToUse') ?? '',
    ingredientsList: formData.get('ingredientsList') ?? '',
    routineStep: formData.get('routineStep') ?? '',
    featured: formData.get('featured') === 'on',
    bestSeller: formData.get('bestSeller') === 'on',
    newUntil: formData.get('newUntil') ?? '',
    seoTitle: formData.get('seoTitle') ?? '',
    seoDescription: formData.get('seoDescription') ?? '',
  });

  if (!parsed.success) {
    return actionError(
      'Check the fields marked below.',
      toFieldErrors(parsed.error),
    );
  }
  const input = parsed.data;

  const skinTypes = formData
    .getAll('suitableSkinTypes')
    .map(String)
    .filter((v): v is (typeof skinTypeEnum.enumValues)[number] =>
      (skinTypeEnum.enumValues as readonly string[]).includes(v),
    );

  const collectionIds = formData
    .getAll('collectionIds')
    .map(String)
    .filter((id) => uuidSchema.safeParse(id).success);
  const concernIds = formData
    .getAll('concernIds')
    .map(String)
    .filter((id) => uuidSchema.safeParse(id).success);

  const before = await loadProduct(input.id);
  if (!before) return actionError('Product not found.');

  // Referential checks happen here rather than being left to the foreign key:
  // a violated FK surfaces as a 500, and "Choose a valid brand" is the same
  // information without the crash.
  const [brand] = await db
    .select({ id: brands.id })
    .from(brands)
    .where(eq(brands.id, input.brandId))
    .limit(1);
  if (!brand) {
    return actionError('Choose a valid brand.', { brandId: 'Unknown brand.' });
  }

  if (input.categoryId) {
    const [category] = await db
      .select({ id: categories.id })
      .from(categories)
      .where(eq(categories.id, input.categoryId))
      .limit(1);
    if (!category) {
      return actionError('Choose a valid category.', {
        categoryId: 'Unknown category.',
      });
    }
  }

  const slugTaken = await db
    .select({ id: products.id })
    .from(products)
    .where(and(eq(products.slug, input.slug), ne(products.id, input.id)))
    .limit(1);
  if (slugTaken[0]) {
    return actionError('That URL is already in use.', {
      slug: 'Another product already uses this URL.',
    });
  }

  // `inArray`, never a hand-written ANY() over a JS array: drizzle expands an
  // array into a parenthesised parameter list, so ANY() receives a scalar and
  // Postgres rejects it as a malformed array literal. Same trap as the note in
  // src/lib/catalogue/products.ts.
  if (collectionIds.length > 0) {
    const found = await db
      .select({ id: collections.id })
      .from(collections)
      .where(inArray(collections.id, collectionIds));
    if (found.length !== collectionIds.length) {
      return actionError('One of the selected collections no longer exists.');
    }
  }
  if (concernIds.length > 0) {
    const found = await db
      .select({ id: concerns.id })
      .from(concerns)
      .where(inArray(concerns.id, concernIds));
    if (found.length !== concernIds.length) {
      return actionError('One of the selected concerns no longer exists.');
    }
  }

  await db.transaction(async (tx) => {
    await tx
      .update(products)
      .set({
        name: input.name,
        slug: input.slug,
        status: input.status,
        brandId: input.brandId,
        categoryId: input.categoryId || null,
        subtitle: input.subtitle,
        excerpt: input.excerpt,
        description: input.description,
        benefits: input.benefits,
        howToUse: input.howToUse,
        ingredientsList: input.ingredientsList,
        suitableSkinTypes: skinTypes,
        routineStep: input.routineStep || null,
        featured: input.featured,
        bestSeller: input.bestSeller,
        newUntil: input.newUntil,
        seoTitle: input.seoTitle,
        seoDescription: input.seoDescription,
        updatedAt: new Date(),
      })
      .where(eq(products.id, input.id));

    // Membership is replaced wholesale rather than diffed: the form submits the
    // complete intended set, and a delete-then-insert inside the transaction is
    // both shorter and impossible to leave half-applied.
    await tx
      .delete(productCollections)
      .where(eq(productCollections.productId, input.id));
    if (collectionIds.length > 0) {
      await tx.insert(productCollections).values(
        collectionIds.map((collectionId, i) => ({
          productId: input.id,
          collectionId,
          sortOrder: i,
        })),
      );
    }

    // Concern relevance is not exposed in this form, so an existing row's
    // relevance is preserved by re-reading it before the replace.
    const existingRelevance = new Map(
      (
        await tx
          .select({
            concernId: productConcerns.concernId,
            relevance: productConcerns.relevance,
          })
          .from(productConcerns)
          .where(eq(productConcerns.productId, input.id))
      ).map((r) => [r.concernId, r.relevance]),
    );

    await tx
      .delete(productConcerns)
      .where(eq(productConcerns.productId, input.id));
    if (concernIds.length > 0) {
      await tx.insert(productConcerns).values(
        concernIds.map((concernId) => ({
          productId: input.id,
          concernId,
          relevance: existingRelevance.get(concernId) ?? 5,
        })),
      );
    }

    await recordAudit({
      actor,
      action: 'product.updated',
      entityType: 'product',
      entityId: input.id,
      changes: {
        name: { from: before.name, to: input.name },
        slug: { from: before.slug, to: input.slug },
        status: { from: before.status, to: input.status },
        brandId: { from: before.brandId, to: input.brandId },
        categoryId: { from: before.categoryId, to: input.categoryId || null },
      },
      tx,
    });
  });

  // Both slugs: the old URL needs flushing too, or the renamed product keeps
  // serving from its previous path until the cache expires.
  catalogueRevalidate(before.slug, input.id);
  if (before.slug !== input.slug) catalogueRevalidate(input.slug, input.id);
  return actionOk();
}

/* --- variants ------------------------------------------------------------- */

const variantSchema = z.object({
  productId: uuidSchema,
  /** Empty when adding. */
  id: z.union([uuidSchema, z.literal('')]),
  name: z.string().trim().min(1, 'Enter a variant name.').max(80),
  optionLabel: optionalText(80),
  price: moneySchema,
  salePrice: nullableMoneySchema,
  compareAtPrice: nullableMoneySchema,
  weightGrams: nullableNumber(100_000),
  volumeMl: nullableNumber(100_000),
  barcode: optionalText(80),
  imageUrl: optionalText(500),
  status: publishStatusSchema,
  isDefault: z.boolean(),
  sortOrder: z.coerce.number().int().min(0).max(999),
  onHand: z.coerce.number().int().min(0).max(999_999),
  lowStockThreshold: z.coerce.number().int().min(0).max(9999),
  preorderOnly: z.boolean(),
});

export async function saveProductVariant(
  formData: FormData,
): Promise<ActionResult<{ id: string }>> {
  const actor = await requireStaff('products.manage');

  const parsed = variantSchema.safeParse({
    productId: formData.get('productId'),
    id: formData.get('id') ?? '',
    name: formData.get('name'),
    optionLabel: formData.get('optionLabel') ?? '',
    price: String(formData.get('price') ?? ''),
    salePrice: String(formData.get('salePrice') ?? ''),
    compareAtPrice: String(formData.get('compareAtPrice') ?? ''),
    weightGrams: String(formData.get('weightGrams') ?? ''),
    volumeMl: String(formData.get('volumeMl') ?? ''),
    barcode: formData.get('barcode') ?? '',
    imageUrl: formData.get('imageUrl') ?? '',
    status: formData.get('status'),
    isDefault: formData.get('isDefault') === 'on',
    sortOrder: formData.get('sortOrder') || 0,
    onHand: formData.get('onHand') || 0,
    lowStockThreshold: formData.get('lowStockThreshold') || 5,
    preorderOnly: formData.get('preorderOnly') === 'on',
  });

  if (!parsed.success) {
    return actionError(
      'Check the variant fields.',
      toFieldErrors(parsed.error),
    );
  }
  const input = parsed.data;

  if (input.salePrice !== null && input.salePrice >= input.price) {
    return actionError('Sale price must be lower than the regular price.', {
      salePrice: 'Must be lower than the regular price.',
    });
  }

  const token = uuidSchema.safeParse(formData.get('requestToken'));
  if (!input.id && !token.success) {
    return actionError('Reload the editor before adding a variant.');
  }
  const request =
    !input.id && token.success
      ? {
          actorId: actor.id,
          operation: 'variant' as const,
          scopeId: input.productId,
          token: token.data,
        }
      : null;

  let restockedVariantId: string | null = null;
  let result;

  try {
    result = await db.transaction(async (tx) => {
      if (request) {
        const previous = await claimSkuCreation(
          tx,
          request,
          skuPayloadFingerprint(input),
        );
        if (previous) return previous;
      }
      const product = await lockSkuProduct(tx, input.productId);
      let variantId = input.id;
      let created:
        Awaited<ReturnType<typeof insertGeneratedVariant>> | undefined;
      let previousPrice: number | null = null;

      if (variantId) {
        const owned = await tx
          .select({ price: productVariants.price })
          .from(productVariants)
          .where(
            and(
              eq(productVariants.id, variantId),
              eq(productVariants.productId, input.productId),
              sql`${productVariants.deletedAt} IS NULL`,
            ),
          )
          .limit(1);
        // Without this the productId in the form would be advisory and a
        // crafted request could edit any variant in the catalogue.
        if (!owned[0])
          throw new SkuRequestError(
            'That variant is unavailable for this product.',
          );
        previousPrice = owned[0].price;

        await tx
          .update(productVariants)
          .set({
            name: input.name,
            optionLabel: input.optionLabel,
            price: input.price,
            salePrice: input.salePrice,
            compareAtPrice: input.compareAtPrice,
            weightGrams: input.weightGrams,
            volumeMl: input.volumeMl,
            barcode: input.barcode,
            imageUrl: input.imageUrl,
            status: input.status,
            preorderOnly: input.preorderOnly,
            sortOrder: input.sortOrder,
            updatedAt: new Date(),
          })
          .where(eq(productVariants.id, variantId));
      } else {
        created = await insertGeneratedVariant(tx, {
          productId: input.productId,
          name: input.name,
          optionLabel: input.optionLabel,
          price: input.price,
          salePrice: input.salePrice,
          compareAtPrice: input.compareAtPrice,
          weightGrams: input.weightGrams,
          volumeMl: input.volumeMl,
          barcode: input.barcode,
          imageUrl: input.imageUrl,
          status: input.status,
          preorderOnly: input.preorderOnly,
          sortOrder: input.sortOrder,
        });
        variantId = created.id;
        await tx
          .insert(inventoryItems)
          .values({ variantId, onHand: 0, reserved: 0 });
      }

      if (input.isDefault) {
        // Exactly one default per product — the storefront reads
        // `is_default DESC` to pick the variant a quick-add uses, and two
        // defaults make that choice arbitrary.
        await tx
          .update(productVariants)
          .set({ isDefault: false })
          .where(eq(productVariants.productId, input.productId));
        await tx
          .update(productVariants)
          .set({ isDefault: true })
          .where(eq(productVariants.id, variantId));
      }

      const [inventory] = await tx
        .select({
          onHand: inventoryItems.onHand,
          reserved: inventoryItems.reserved,
        })
        .from(inventoryItems)
        .where(eq(inventoryItems.variantId, variantId))
        .for('update');

      const currentOnHand = inventory?.onHand ?? 0;
      const reserved = inventory?.reserved ?? 0;
      const delta = input.onHand - currentOnHand;

      if (input.onHand < reserved && input.onHand < currentOnHand) {
        throw new SkuRequestError(
          `${reserved} unit(s) are reserved by open orders — stock cannot go below that.`,
        );
      }

      await tx
        .update(inventoryItems)
        .set({
          onHand: input.onHand,
          lowStockThreshold: input.lowStockThreshold,
          allowBackorder: false,
          lastCountedAt: delta !== 0 ? new Date() : undefined,
          updatedAt: new Date(),
        })
        .where(eq(inventoryItems.variantId, variantId));

      // The editor sets an absolute figure, but the ledger is append-only and
      // must still explain how stock got there — so the implied delta is
      // written as a stock take rather than silently swallowed.
      if (delta !== 0) {
        await tx.insert(inventoryMovements).values({
          variantId,
          reason: 'stock_take',
          onHandDelta: delta,
          reservedDelta: 0,
          onHandAfter: input.onHand,
          reservedAfter: reserved,
          referenceType: 'admin_product_editor',
          referenceId: input.productId,
          note: 'Set from the product editor',
          actorId: actor.id,
        });
        if (delta > 0 && currentOnHand - reserved <= 0) {
          restockedVariantId = variantId;
        }
      }

      await recordAudit({
        actor,
        action: input.id
          ? 'product_variant.updated'
          : 'product_variant.created',
        entityType: 'product_variant',
        entityId: variantId,
        changes: {
          ...(created ? skuAuditChanges(input.productId, created) : {}),
          ...(previousPrice !== input.price
            ? { price: { from: previousPrice, to: input.price } }
            : {}),
          ...(delta !== 0
            ? { onHand: { from: currentOnHand, to: input.onHand } }
            : {}),
        },
        tx,
      });
      const saved = { id: variantId, slug: product.slug };
      return request ? finishSkuCreation(tx, request, saved) : saved;
    });
  } catch (error) {
    if (error instanceof SkuRequestError) return actionError(error.message);
    const constraint = skuDatabaseConstraint(error);
    if (constraint === 'sku_allocation_limit') {
      return actionError(
        'A free SKU could not be allocated. Contact your administrator.',
      );
    }
    console.error('Could not save product variant', { constraint });
    return actionError('The variant could not be saved. Try submitting again.');
  }

  // Outside the transaction: a rolled-back restock that had already emailed
  // everybody waiting cannot be taken back.
  if (restockedVariantId) await notifyRestock(restockedVariantId);

  catalogueRevalidate(result.slug, input.productId);
  return actionOk({ id: result.id });
}

export async function deleteProductVariant(
  formData: FormData,
): Promise<ActionResult> {
  const actor = await requireStaff('products.manage');
  const id = String(formData.get('id') ?? '');
  const productId = String(formData.get('productId') ?? '');
  if (
    !uuidSchema.safeParse(id).success ||
    !uuidSchema.safeParse(productId).success
  ) {
    return actionError('Invalid variant.');
  }

  let slug: string;
  try {
    slug = await db.transaction(async (tx) => {
      const product = await lockSkuProduct(tx, productId);
      const active = await tx
        .select({
          id: productVariants.id,
          isDefault: productVariants.isDefault,
        })
        .from(productVariants)
        .where(
          and(
            eq(productVariants.productId, productId),
            sql`${productVariants.deletedAt} IS NULL`,
          ),
        )
        .orderBy(productVariants.sortOrder, productVariants.id);
      if (!active.some((variant) => variant.id === id)) {
        throw new SkuRequestError('Variant not found.');
      }
      const remaining = active.filter((variant) => variant.id !== id);
      if (remaining.length === 0)
        throw new SkuRequestError('A product needs at least one variant.');

      const deletedAt = new Date();
      await tx
        .update(productVariants)
        .set({ deletedAt, isDefault: false, updatedAt: deletedAt })
        .where(eq(productVariants.id, id));
      if (!remaining.some((variant) => variant.isDefault)) {
        await tx
          .update(productVariants)
          .set({ isDefault: true })
          .where(eq(productVariants.id, remaining[0]!.id));
      }
      await recordAudit({
        actor,
        action: 'product_variant.deleted',
        entityType: 'product_variant',
        entityId: id,
        changes: { deletedAt: { from: null, to: deletedAt.toISOString() } },
        tx,
      });
      return product.slug;
    });
  } catch (error) {
    if (error instanceof SkuRequestError) return actionError(error.message);
    console.error('Could not retire product variant', {
      constraint: skuDatabaseConstraint(error),
    });
    return actionError('The variant could not be retired. Try again.');
  }

  catalogueRevalidate(slug, productId);
  return actionOk();
}

/* --- media ---------------------------------------------------------------- */

const mediaSchema = z.object({
  productId: uuidSchema,
  id: z.union([uuidSchema, z.literal('')]),
  kind: z.enum(mediaKindEnum.enumValues),
  url: z.string().trim().max(500),
  posterUrl: optionalText(500),
  // Empty is allowed but must be deliberate: a decorative asset has an empty
  // alt, a missing one is a bug. See docs/ACCESSIBILITY.md.
  alt: z.string().trim().max(200),
  sortOrder: z.coerce.number().int().min(0).max(999),
});

function isMediaUrl(value: string) {
  if (/[\s\\\p{Cc}]/u.test(value)) return false;
  if (value.startsWith('/')) return !value.startsWith('//');
  if (!/^https?:\/\//i.test(value) || !URL.canParse(value)) return false;
  const url = new URL(value);
  return !url.username && !url.password;
}

export async function saveProductMedia(
  formData: FormData,
): Promise<ActionResult> {
  const actor = await requireStaff('products.manage');

  const parsed = mediaSchema.safeParse({
    productId: formData.get('productId'),
    id: formData.get('id') ?? '',
    kind: formData.get('kind') || 'image',
    url: formData.get('url') ?? '',
    posterUrl: formData.get('posterUrl') ?? '',
    alt: formData.get('alt') ?? '',
    sortOrder: formData.get('sortOrder') || 0,
  });

  if (!parsed.success) {
    return actionError('Check the media fields.', toFieldErrors(parsed.error));
  }
  const input = parsed.data;

  const product = await loadProduct(input.productId);
  if (!product) return actionError('Product not found.');

  const mediaId = input.id;
  const existing = mediaId
    ? await db.query.productMedia.findFirst({
        columns: { kind: true, url: true, posterUrl: true },
        where: and(
          eq(productMedia.id, mediaId),
          eq(productMedia.productId, product.id),
        ),
      })
    : undefined;
  if (mediaId && !existing) return actionError('Media item not found.');

  const submittedUrl = input.url === existing?.url ? '' : input.url;
  const existingUrl = existing?.kind === input.kind ? existing.url : '';
  if (
    input.posterUrl &&
    input.posterUrl !== existing?.posterUrl &&
    !isMediaUrl(input.posterUrl)
  ) {
    return actionError(
      'Enter a valid poster URL starting with /, http:// or https://.',
    );
  }
  let image;
  try {
    image = await prepareProductImage(formData.get('imageFile'), input.kind);
  } catch (error) {
    return actionError(
      error instanceof Error ? error.message : 'Image upload failed.',
    );
  }
  if (!image && submittedUrl && !isMediaUrl(submittedUrl)) {
    return actionError(
      'Enter a valid media URL starting with /, http:// or https://.',
    );
  }
  const url = image?.url || submittedUrl || existingUrl;
  if (!url) {
    return actionError(
      input.kind === 'video'
        ? 'Enter a video URL.'
        : 'Choose a photo or enter an image URL.',
    );
  }

  const saved = await db
    .transaction(async (tx) => {
      let savedUrl = url;
      if (mediaId) {
        const updated = await tx
          .update(productMedia)
          .set({
            kind: input.kind,
            // Leave the stored URL intact when saving only metadata.
            url: image || submittedUrl ? url : undefined,
            posterUrl: input.posterUrl,
            alt: input.alt,
            sortOrder: input.sortOrder,
          })
          .where(
            and(
              eq(productMedia.id, mediaId),
              eq(productMedia.productId, input.productId),
            ),
          )
          .returning({ url: productMedia.url });
        if (!updated[0]) return false;
        savedUrl = updated[0].url;
      } else {
        await tx.insert(productMedia).values({
          productId: input.productId,
          kind: input.kind,
          url,
          posterUrl: input.posterUrl,
          alt: input.alt,
          sortOrder: input.sortOrder,
        });
      }

      await recordAudit({
        actor,
        action: input.id ? 'product_media.updated' : 'product_media.created',
        entityType: 'product',
        entityId: input.productId,
        changes: { url: { from: existing?.url ?? null, to: savedUrl } },
        tx,
      });
      return true;
    })
    .catch((error) => {
      console.error('Could not save product media', error);
      return false;
    });

  if (!saved) {
    await discardProductImage(image);
    return actionError('The media could not be saved. Please try again.');
  }
  catalogueRevalidate(product.slug, input.productId);
  return actionOk();
}

export async function deleteProductMedia(
  formData: FormData,
): Promise<ActionResult> {
  const actor = await requireStaff('products.manage');
  const id = String(formData.get('id') ?? '');
  const productId = String(formData.get('productId') ?? '');
  if (
    !uuidSchema.safeParse(id).success ||
    !uuidSchema.safeParse(productId).success
  ) {
    return actionError('Invalid asset.');
  }

  const product = await loadProduct(productId);
  if (!product) return actionError('Product not found.');

  await db
    .delete(productMedia)
    .where(and(eq(productMedia.id, id), eq(productMedia.productId, productId)));

  await recordAudit({
    actor,
    action: 'product_media.deleted',
    entityType: 'product',
    entityId: productId,
    changes: { mediaId: { from: id, to: null } },
  });

  catalogueRevalidate(product.slug, productId);
  return actionOk();
}
