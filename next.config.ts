import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { NextConfig } from 'next';
import {
  retiredConcernSlugs,
  retiredPantryRoutes,
} from './src/lib/seo/retired-routes';
import { productImageRemotePatterns } from './src/lib/product-image-source';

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

const nextConfig: NextConfig = {
  ...(process.env.NODE_ENV === 'development' &&
  process.env.NORDICLUX_ADMIN_PREVIEW === '1'
    ? { distDir: '.next/admin-preview' }
    : {}),
  ...(process.env.NORDICLUX_E2E === '1'
    ? { devIndicators: false as const }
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
    remotePatterns: [...productImageRemotePatterns],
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
