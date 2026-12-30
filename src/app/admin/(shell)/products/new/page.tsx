import { randomUUID } from 'node:crypto';
import Link from 'next/link';
import { requireStaff } from '@/lib/auth';
import { getAdminProductReferences } from '@/lib/admin/queries';
import { PhotoInput } from '@/components/admin/photo-input';
import { CreateProductForm } from '@/components/admin/products/product-action-forms';

import { SkuProductFields } from '@/components/admin/products/sku-fields';

const statusOptions = [
  { value: 'draft', label: 'Draft' },
  { value: 'published', label: 'Published' },
  { value: 'archived', label: 'Archived' },
];

export default async function NewProductPage() {
  await requireStaff('products.manage');
  const refs = await getAdminProductReferences();

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <Link href="/admin/products" className="text-fg link-underline text-sm">
        Back to products
      </Link>
      <header>
        <h1 className="font-display text-display-sm text-fg">Add product</h1>
        <p className="text-fg-muted mt-2 text-sm">
          Start with the product details and its first variant. Choose Draft to
          keep the product hidden while you finish adding photos and
          information.
        </p>
      </header>
      <section
        aria-label="Product details"
        className="border-line bg-surface rounded-xl border p-4 sm:p-6"
      >
        <CreateProductForm requestToken={randomUUID()}>
          <label>
            <span className="text-fg text-sm font-medium">Name</span>
            <input
              name="name"
              maxLength={180}
              required
              className="border-line-strong bg-surface text-fg focus:border-fg mt-1.5 w-full rounded-md border px-3 py-2 text-sm"
            />
          </label>
          <SkuProductFields brands={refs.brands} categories={refs.categories} />
          <label>
            <span className="text-fg text-sm font-medium">LKR price</span>
            <input
              name="price"
              placeholder="e.g. 6490.00"
              inputMode="decimal"
              required
              className="border-line-strong bg-surface text-fg focus:border-fg mt-1.5 w-full rounded-md border px-3 py-2 text-sm"
            />
          </label>
          <label>
            <span className="text-fg text-sm font-medium">Opening stock</span>
            <input
              name="stock"
              max={9999}
              type="number"
              min={0}
              defaultValue={0}
              required
              className="border-line-strong bg-surface text-fg focus:border-fg mt-1.5 w-full rounded-md border px-3 py-2 text-sm"
            />
          </label>
          <label>
            <span className="text-fg text-sm font-medium">Status</span>
            <select
              name="status"
              defaultValue="draft"
              className="border-line-strong bg-surface text-fg focus:border-fg mt-1.5 w-full rounded-md border px-3 py-2 text-sm"
            >
              {statusOptions.map((status) => (
                <option key={status.value} value={status.value}>
                  {status.label}
                </option>
              ))}
            </select>
          </label>
          <label className="text-fg flex items-center gap-2 text-sm">
            <input type="checkbox" name="preorderOnly" />
            Pre-order Only (online ordering unavailable)
          </label>
          <label className="md:col-span-2">
            <span className="text-fg text-sm font-medium">Product photo</span>
            <PhotoInput
              name="imageFile"
              accept="image/jpeg,image/png,image/webp"
              className="text-fg mt-2 block w-full text-sm"
            />
            <span className="text-fg-subtle mt-1 block text-xs">
              JPEG, PNG or WebP, up to 8 MB.
            </span>
          </label>
          <label className="md:col-span-2">
            <span className="text-fg text-sm font-medium">
              Image URL (optional)
            </span>
            <input
              name="imageUrl"
              placeholder="/media/products/example.webp"
              className="border-line-strong bg-surface text-fg focus:border-fg mt-1.5 w-full rounded-md border px-3 py-2 text-sm"
            />
          </label>
          <label className="md:col-span-2">
            <span className="text-fg text-sm font-medium">Description</span>
            <textarea
              name="description"
              rows={4}
              maxLength={4000}
              className="border-line-strong focus:border-fg text-fg mt-2 w-full resize-y border-0 border-b bg-transparent py-2 text-sm outline-none"
            />
          </label>
        </CreateProductForm>
      </section>
    </div>
  );
}
