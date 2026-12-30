export const productImageRemotePatterns = [
  { protocol: 'https', hostname: 'images.unsplash.com' },
  { protocol: 'http', hostname: 'localhost' },
  { protocol: 'http', hostname: 'minio' },
] as const;

export function validProductImageSource(source?: string | null): string | null {
  if (!source || /[\s\\]/.test(source)) return null;
  if (source.startsWith('/') && !source.startsWith('//')) return source;
  if (!URL.canParse(source)) return null;
  const url = new URL(source);
  return !url.username &&
    !url.password &&
    productImageRemotePatterns.some(
      ({ protocol, hostname }) =>
        url.protocol === `${protocol}:` && url.hostname === hostname,
    )
    ? source
    : null;
}
