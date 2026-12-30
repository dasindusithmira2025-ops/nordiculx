/**
 * Routes retired with the Pantry range.
 *
 * The taxonomy and its products are ARCHIVED in the database, not deleted, so
 * order history and the products themselves survive and the decision is
 * reversible. Archiving alone would 404 the URLs, which are linked from
 * elsewhere and indexed, so each retired slug is sent to the nearest page that
 * still means something.
 *
 * Deliberately temporary (307), not permanent: a 308 is cached by browsers
 * effectively forever, and un-retiring a range that has been 308'd is a
 * support problem for every customer who visited it once.
 */
export const retiredPantryRoutes = [
  { from: '/category/pantry', to: '/shop' },
  { from: '/category/tea', to: '/category/wellness' },
  { from: '/category/preserves', to: '/category/wellness' },
  { from: '/brands/saga-pantry', to: '/brands' },
  { from: '/product/saga-birch-tea', to: '/category/wellness' },
  { from: '/product/saga-cloudberry-preserve', to: '/category/wellness' },
  { from: '/product/saga-forest-honey', to: '/category/wellness' },
];

/**
 * The nine original skin concerns were replaced by six. The old concern rows
 * are archived (see scripts/concerns-update.ts), so their URLs would 404;
 * each is sent permanently to the concern that now covers it.
 */
export const retiredConcernSlugs = [
  { from: 'dryness', to: 'dryness-dehydration' },
  { from: 'dehydration', to: 'dryness-dehydration' },
  { from: 'barrier-support', to: 'sensitivity-redness' },
  { from: 'sensitivity', to: 'sensitivity-redness' },
  { from: 'redness', to: 'sensitivity-redness' },
  { from: 'blemishes', to: 'acne-blemishes' },
  { from: 'dullness', to: 'dullness-uneven-tone' },
  { from: 'uneven-tone', to: 'dullness-uneven-tone' },
  { from: 'firmness', to: 'fine-lines-aging' },
];

export const retiredStorefrontPaths = new Set([
  ...retiredPantryRoutes.map(({ from }) => from),
  ...retiredConcernSlugs.map(({ from }) => `/concern/${from}`),
]);
