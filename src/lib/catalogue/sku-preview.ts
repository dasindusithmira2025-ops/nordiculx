export const uncategorisedSkuCode = 'UNC';

export function skuPreview(brandCode?: string, categoryCode?: string) {
  const code = /^[A-Z0-9]{1,12}$/;
  if (
    !brandCode ||
    !categoryCode ||
    !code.test(brandCode) ||
    !code.test(categoryCode)
  ) {
    return null;
  }
  return `${brandCode}-${categoryCode}-XXXX-01`;
}
