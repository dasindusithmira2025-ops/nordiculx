import 'server-only';

import { createHash } from 'node:crypto';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { Transaction } from '@/lib/db';
import {
  products,
  productVariants,
  skuCreationRequests,
} from '@/lib/db/schema';

export class SkuRequestError extends Error {}

export function skuPayloadFingerprint(payload: object) {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

export type SkuCreationRequest = {
  actorId: string;
  operation: 'product' | 'variant';
  scopeId: string;
  token: string;
};

function requestWhere(request: SkuCreationRequest) {
  return and(
    eq(skuCreationRequests.actorId, request.actorId),
    eq(skuCreationRequests.operation, request.operation),
    eq(skuCreationRequests.scopeId, request.scopeId),
    eq(skuCreationRequests.token, request.token),
  );
}

/** Claim and finish in the same transaction as the catalogue and audit writes. */
export async function claimSkuCreation(
  tx: Transaction,
  request: SkuCreationRequest,
  fingerprint: string,
) {
  const [claim] = await tx
    .insert(skuCreationRequests)
    .values({ ...request, fingerprint })
    .onConflictDoNothing()
    .returning({ token: skuCreationRequests.token });
  if (claim) return null;

  // INSERT waits for an in-flight request. This new statement sees its
  // committed result under PostgreSQL's default READ COMMITTED isolation.
  const [previous] = await tx
    .select()
    .from(skuCreationRequests)
    .where(requestWhere(request));
  if (previous?.fingerprint !== fingerprint) {
    throw new SkuRequestError(
      'This form already saved different details. Reload it before starting a new entry.',
    );
  }
  if (!previous.result) throw new Error('Incomplete SKU creation receipt.');
  return previous.result;
}

export async function finishSkuCreation(
  tx: Transaction,
  request: SkuCreationRequest,
  result: { id: string; slug?: string },
) {
  await tx
    .update(skuCreationRequests)
    .set({ result })
    .where(requestWhere(request));
  return result;
}

export async function lockSkuProduct(tx: Transaction, id: string) {
  const [product] = await tx
    .select({ slug: products.slug })
    .from(products)
    .where(and(eq(products.id, id), isNull(products.deletedAt)))
    .for('no key update');
  if (!product) throw new SkuRequestError('Product not found.');
  return product;
}

type GeneratedVariantInput = Omit<
  typeof productVariants.$inferInsert,
  'sku' | 'skuVariantNumber'
>;

export async function insertGeneratedVariant(
  tx: Transaction,
  input: GeneratedVariantInput,
) {
  // NULL requests allocation in the BEFORE INSERT trigger. The persisted
  // column remains NOT NULL, and an explicit supplier string never requests
  // generation. RETURNING includes the actual value assigned by PostgreSQL.
  const [variant] = await tx
    .insert(productVariants)
    .values({ ...input, sku: sql`NULL` })
    .returning({
      id: productVariants.id,
      sku: productVariants.sku,
      number: productVariants.skuVariantNumber,
    });
  if (!variant || variant.number === null)
    throw new Error('Generated SKU allocation is missing.');
  return variant;
}

export function skuAuditChanges(
  productId: string,
  variant: Awaited<ReturnType<typeof insertGeneratedVariant>>,
) {
  return {
    sku: { from: null, to: variant.sku },
    skuAllocation: {
      from: null,
      to: {
        productId,
        variantId: variant.id,
        variantNumber: variant.number!.toString(),
        source: 'automatic',
      },
    },
  };
}

export function skuDatabaseConstraint(error: unknown): string | undefined {
  // Drizzle wraps postgres-js errors as a cause.
  for (
    let depth = 0;
    depth < 4 && error && typeof error === 'object';
    depth++
  ) {
    if (
      'constraint_name' in error &&
      typeof error.constraint_name === 'string'
    ) {
      return error.constraint_name;
    }
    error = 'cause' in error ? error.cause : undefined;
  }
}
