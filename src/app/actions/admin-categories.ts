'use server';

import { eq } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { requireStaff } from '@/lib/auth';
import { db } from '@/lib/db';
import { categories } from '@/lib/db/schema';
import { recordAudit } from '@/lib/admin/audit';
import { skuDatabaseConstraint } from '@/lib/catalogue/sku';
import {
  actionError,
  actionOk,
  toFieldErrors,
  uuidSchema,
  type ActionResult,
} from '@/lib/validation';

export async function saveCategorySkuCode(
  form: FormData,
): Promise<ActionResult> {
  const actor = await requireStaff('products.manage');
  const parsed = z
    .object({
      id: uuidSchema,
      skuCode: z
        .string()
        .trim()
        .toUpperCase()
        .regex(/^[A-Z0-9]{1,12}$/, 'Use 1 to 12 letters or digits.')
        .refine(
          (code) => code !== 'UNC',
          'UNC is reserved for uncategorized products.',
        ),
    })
    .safeParse({ id: form.get('id'), skuCode: form.get('skuCode') });
  if (!parsed.success)
    return actionError(
      'Check the category SKU code.',
      toFieldErrors(parsed.error),
    );
  const { id, skuCode } = parsed.data;

  try {
    const updated = await db.transaction(async (tx) => {
      const [category] = await tx
        .select({ skuCode: categories.skuCode })
        .from(categories)
        .where(eq(categories.id, id))
        .for('update');
      if (!category) return false;
      if (category.skuCode !== skuCode) {
        await tx
          .update(categories)
          .set({ skuCode, updatedAt: new Date() })
          .where(eq(categories.id, id));
        await recordAudit({
          actor,
          action: 'category.sku_code_updated',
          entityType: 'category',
          entityId: id,
          changes: { skuCode: { from: category.skuCode, to: skuCode } },
          tx,
        });
      }
      return true;
    });
    if (!updated) return actionError('Category not found.');
  } catch (error) {
    if (skuDatabaseConstraint(error) === 'categories_sku_code_unique') {
      return actionError('That category SKU code is in use.', {
        skuCode: 'Choose a unique category SKU code.',
      });
    }
    throw error;
  }
  revalidatePath('/admin/products/categories');
  revalidatePath('/admin/products/new');
  return actionOk();
}
