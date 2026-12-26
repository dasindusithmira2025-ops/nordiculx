import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { NextConfig } from 'next';

/** False on CPUs too old for both the native and WebAssembly builds. */
function sharpLoads() {
  try {
    createRequire(join(process.cwd(), 'package.json'))('sharp');
    return true;
  } catch {
    return false;
  }
}

/**
 * Security headers applied to every response. See docs/SECURITY.md.
 *
 * The CSP restricts only what cannot break rendering: framing, <base>
 * hijacking, plugins, and where forms may post — this site plus the two payment
 * providers' hosted pages. Script and style sources are not yet restricted.
 */
const contentSecurityPolicy = [
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "object-src 'none'",
  "form-action 'self' https://*.payhere.lk https://checkout.stripe.com",
].join('; ');

const securityHeaders = [
  { key: 'Content-Security-Policy', value: contentSecurityPolicy },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  {
    key: 'Permissions-Policy',
    value: 'camera=(), microphone=(), geolocation=(), interest-cohort=()',
  },
  {
    key: 'Strict-Transport-Security',
    value: 'max-age=63072000; includeSubDomains; preload',
  },
];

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
const retiredPantryRoutes = [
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
const retiredConcernSlugs = [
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

const nextConfig: NextConfig = {
  ...(process.env.NODE_ENV === 'development' &&
  process.env.NORDICLUX_ADMIN_PREVIEW === '1'
    ? { distDir: '.next/admin-preview' }
    : {}),
  reactStrictMode: true,
  poweredByHeader: false,
  output: 'standalone',
  // The fallback loads its WASM binary and worker dynamically, including when
  // the built-in Next.js image optimizer uses Sharp from a standalone bundle.
  outputFileTracingIncludes: {
    '/*': [
      'node_modules/@img/sharp-wasm32/**/*',
      'node_modules/@emnapi/runtime/**/*',
      'node_modules/sharp/src/build/Release/*.node',
    ],
  },
  images: {
    // Without Sharp the optimizer cannot run, so serve the originals.
    unoptimized: !sharpLoads(),
    formats: ['image/avif', 'image/webp'],
    remotePatterns: [
      { protocol: 'https', hostname: 'images.unsplash.com' },
      { protocol: 'http', hostname: 'localhost' },
      { protocol: 'http', hostname: 'minio' },
    ],
  },
  experimental: {
    authInterrupts: true,
    serverActions: { bodySizeLimit: '9mb' },
    optimizePackageImports: ['@/components/ui'],
  },
  async headers() {
    return [{ source: '/:path*', headers: securityHeaders }];
  },
  async redirects() {
    return [
      ...retiredPantryRoutes.map(({ from, to }) => ({
        source: from,
        destination: to,
        permanent: false,
      })),
      ...retiredConcernSlugs.map(({ from, to }) => ({
        source: `/concern/${from}`,
        destination: `/concern/${to}`,
        permanent: true,
      })),
    ];
  },
};

export default nextConfig;
