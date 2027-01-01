'use client';

import Image, { type ImageProps } from 'next/image';
import { useState } from 'react';
import { validProductImageSource } from '@/lib/product-image-source';
import fineLinesPortrait from '../../../public/media/editorial/concern-fine-lines-aging.webp';
import quietSeasonHero from '../../../public/media/editorial/hero-primary.webp';

// Keep the CMS paths stable while letting Next hash the replacement artwork.
const bundledArtwork = new Map([
  ['/media/editorial/concern-fine-lines-aging.webp', fineLinesPortrait],
  ['/media/editorial/hero-primary.webp', quietSeasonHero],
]);

export function EditorialImage({
  src: source,
  alt,
  ...props
}: Omit<ImageProps, 'src'> & { src?: string | null }) {
  const src = validProductImageSource(source);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  if (!src || failedSrc === src) return null;
  return (
    <Image
      src={bundledArtwork.get(src) ?? src}
      alt={alt}
      {...props}
      onError={() => setFailedSrc(src)}
    />
  );
}
