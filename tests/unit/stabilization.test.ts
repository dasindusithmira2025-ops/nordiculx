import { describe, expect, it } from 'vitest';
import { isolatedDatabaseUrl } from '../../scripts/test-services';
import { parseListing } from '@/lib/catalogue/query';
import { policyNeedsReview } from '@/lib/content/policies';
import { validProductImageSource } from '@/lib/product-image-source';
import { newsletterSchema } from '@/lib/validation';

describe('isolated test database', () => {
  it.each([
    undefined,
    'postgres://db.example.test/nordiclux_e2e',
    'postgres://127.0.0.1/nordiclux',
    'postgres://127.0.0.1/nordiclux_e2e?host=db.example.test',
    'https://127.0.0.1/nordiclux_e2e',
  ])('rejects an absent or mismatched URL (%s)', (value) => {
    expect(() => isolatedDatabaseUrl(value, 'nordiclux_e2e')).toThrow(
      'explicit loopback',
    );
  });

  it('accepts the named synthetic database on loopback', () => {
    expect(
      isolatedDatabaseUrl(
        'postgres://127.0.0.1:55432/nordiclux_e2e',
        'nordiclux_e2e',
      ).port,
    ).toBe('55432');
  });
});

it.each(['0', '-1', '2.5', '1e3', '9007199254740992'])(
  'normalizes invalid page %s',
  (page) => {
    expect(parseListing({ page }).page).toBe(1);
  },
);

it('recognizes flagged policies and legacy draft wording', () => {
  expect(
    policyNeedsReview({
      slug: 'shipping',
      requiresLegalReview: true,
      body: [],
    }),
  ).toBe(true);
  expect(
    policyNeedsReview({
      slug: 'cookies',
      requiresLegalReview: false,
      body: [{ text: 'This page is a working draft.' }],
    }),
  ).toBe(true);
  expect(
    policyNeedsReview({ slug: 'about', requiresLegalReview: false, body: [] }),
  ).toBe(false);
});

it('rejects absent or unsupported media without reaching the image optimizer', () => {
  expect(validProductImageSource(null)).toBeNull();
  expect(validProductImageSource('bad url')).toBeNull();
  expect(validProductImageSource('//other.example.test/photo.webp')).toBeNull();
  expect(validProductImageSource('/media/catalogue/photo.webp')).toBe(
    '/media/catalogue/photo.webp',
  );
});

it('requires affirmative newsletter consent', () => {
  const email = 'synthetic@example.test';
  for (const consent of [undefined, null, false, 'false']) {
    expect(newsletterSchema.safeParse({ email, consent }).success).toBe(false);
  }
  expect(newsletterSchema.safeParse({ email, consent: 'on' }).success).toBe(
    true,
  );
});
