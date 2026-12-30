import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { DEFAULT_CURRENCY } from '@/lib/money';
import type { MappedProduct } from './map';

const minorUnits = z.number().int().min(1).max(2_147_483_647);
const approval = z.object({
  sku: z.string().min(1),
  sourceCurrency: z.string().regex(/^[A-Z]{3}$/),
  approvalReference: z.string().trim().min(1),
  approvedProductName: z.string().trim().min(1),
  approvedVariantName: z.string().trim().min(1),
  sellingCurrency: z.literal(DEFAULT_CURRENCY),
  approvedPriceMinor: minorUnits,
  approvedSalePriceMinor: minorUnits.nullable(),
});

/** The manifest records final prices in minor LKR units. Import performs no conversion. */
export function approveCataloguePrices(
  products: MappedProduct[],
  records: unknown,
): MappedProduct[] {
  const entries = z.array(approval).parse(records);
  const approvals = new Map(entries.map((entry) => [entry.sku, entry]));
  if (approvals.size !== entries.length)
    throw new Error('Duplicate approved SKU.');
  return products.map((product) => {
    if (product.state === 'INVALID') return product;
    const price = approvals.get(product.variant.sku);
    if (!price)
      throw new Error(
        `Commercial price approval required for ${product.variant.sku}.`,
      );
    if (
      price.approvedProductName !== product.product.name ||
      price.approvedVariantName !== product.variant.name
    ) {
      throw new Error(
        `Approved product identity differs for ${product.variant.sku}.`,
      );
    }
    if (
      price.approvedSalePriceMinor !== null &&
      price.approvedSalePriceMinor >= price.approvedPriceMinor
    ) {
      throw new Error(
        `Approved sale price must be below list price for ${product.variant.sku}.`,
      );
    }
    return {
      ...product,
      variant: {
        ...product.variant,
        price: price.approvedPriceMinor,
        salePrice: price.approvedSalePriceMinor,
      },
    };
  });
}

export function loadPriceApprovals(products: MappedProduct[], args: string[]) {
  const flag = args.find((arg) => arg.startsWith('--price-approvals='));
  const path = flag?.slice('--price-approvals='.length);
  if (!path)
    throw new Error(
      'Use --price-approvals=<owner-approved manifest> for catalogue writes.',
    );
  return approveCataloguePrices(
    products,
    JSON.parse(readFileSync(path, 'utf8')),
  );
}
