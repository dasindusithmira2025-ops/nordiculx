import Link from 'next/link';
import { saveCategorySkuCode } from '@/app/actions/admin-categories';
import { adminField, Cell } from '@/components/admin/admin-ui';
import { RowForm } from '@/components/admin/row-form';
import { getAdminProductReferences } from '@/lib/admin/queries';
import { requireStaff } from '@/lib/auth';

export default async function CategorySkuCodesPage() {
  await requireStaff('products.manage');
  const { categories } = await getAdminProductReferences();

  return (
    <div className="max-w-2xl space-y-6">
      <Link href="/admin/products" className="link-underline text-sm">
        Back to products
      </Link>
      <h1 className="font-display text-display-sm">Category SKU codes</h1>
      <p className="text-fg-muted text-sm">
        Codes apply to future allocations. Previously issued SKUs stay the same.
      </p>
      {categories.length ? (
        categories.map((category) => (
          <RowForm
            key={category.id}
            id={category.id}
            action={saveCategorySkuCode}
            className="border-line border-b pb-4"
          >
            <Cell label={category.name}>
              <input
                name="skuCode"
                required
                maxLength={12}
                defaultValue={category.skuCode}
                className={adminField}
              />
            </Cell>
          </RowForm>
        ))
      ) : (
        <p className="text-fg-muted text-sm">No published categories.</p>
      )}
    </div>
  );
}
