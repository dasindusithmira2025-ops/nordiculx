const policySlugs = new Set([
  'shipping',
  'returns-policy',
  'privacy',
  'terms',
  'cookies',
  'authenticity',
]);

export function isPolicyPage(slug: string) {
  return policySlugs.has(slug);
}

export function containsDraftPolicyCopy(body: unknown) {
  return /working draft|placeholder and must be confirmed|not legal advice/i.test(
    JSON.stringify(body),
  );
}

export function policyNeedsReview(page: {
  slug: string;
  requiresLegalReview: boolean;
  body: unknown;
}) {
  return (
    isPolicyPage(page.slug) &&
    (page.requiresLegalReview || containsDraftPolicyCopy(page.body))
  );
}
