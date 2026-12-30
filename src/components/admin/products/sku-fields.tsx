'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { adminField } from '@/components/admin/admin-ui';
import { skuPreview, uncategorisedSkuCode } from '@/lib/catalogue/sku-preview';

type TaxonomyOption = { id: string; name: string; skuCode: string };

export function SkuProductFields({
  brands,
  categories,
}: {
  brands: TaxonomyOption[];
  categories: TaxonomyOption[];
}) {
  const [brandId, setBrandId] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const brandCode = brands.find(({ id }) => id === brandId)?.skuCode;
  const categoryCode = categoryId
    ? categories.find(({ id }) => id === categoryId)?.skuCode
    : uncategorisedSkuCode;
  const preview = skuPreview(brandCode, categoryCode);

  return (
    <>
      <label className="text-fg min-w-0 text-sm font-medium">
        Brand
        <select
          name="brandId"
          required
          className={adminField}
          value={brandId}
          onChange={(event) => setBrandId(event.target.value)}
        >
          <option value="">Choose brand</option>
          {brands.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <label className="text-fg min-w-0 text-sm font-medium">
        Category
        <select
          name="categoryId"
          className={adminField}
          value={categoryId}
          onChange={(event) => setCategoryId(event.target.value)}
        >
          <option value="">Uncategorised</option>
          {categories.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <label className="text-fg text-sm font-medium">
        First variant
        <input
          name="variantName"
          defaultValue="Standard"
          maxLength={80}
          required
          className={adminField}
        />
      </label>
      <div className="border-line min-w-0 rounded-md border p-3 text-sm">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
          <span className="text-fg font-medium">SKU</span>
          <span className="text-fg-subtle text-xs">Auto-generated</span>
        </div>
        <output
          aria-label="Provisional SKU"
          className="text-fg mt-1 block font-mono [overflow-wrap:anywhere]"
        >
          {preview ??
            (brandId ? 'Preview pending' : 'Choose a brand to preview')}
        </output>
        <p className="text-fg-subtle mt-1 text-xs">
          Your unique SKU will be assigned automatically when the product is
          saved.
        </p>
      </div>
    </>
  );
}

export function VariantSku({ sku }: { sku: string }) {
  const [feedback, setFeedback] = useState('');
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
      <span className="text-fg-subtle">SKU</span>
      <code
        data-variant-sku
        className="text-fg min-w-0 [overflow-wrap:anywhere]"
      >
        {sku}
      </code>
      <Button
        type="button"
        size="sm"
        variant="secondary"
        aria-label={`Copy SKU ${sku}`}
        onClick={async () => {
          setFeedback('');
          try {
            await navigator.clipboard.writeText(sku);
            setFeedback('SKU copied.');
          } catch {
            setFeedback('Copy unavailable. Select the SKU to copy it.');
          }
        }}
      >
        Copy SKU
      </Button>
      <span role="status" className="text-fg-subtle">
        {feedback}
      </span>
    </div>
  );
}
