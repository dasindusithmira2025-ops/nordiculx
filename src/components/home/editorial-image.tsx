'use client';

import Image, { type ImageProps } from 'next/image';
import { useState } from 'react';
import { validProductImageSource } from '@/lib/product-image-source';

export function EditorialImage({
  src: source,
  alt,
  ...props
}: Omit<ImageProps, 'src'> & { src?: string | null }) {
  const src = validProductImageSource(source);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  if (!src || failedSrc === src) return null;
  return (
    <Image src={src} alt={alt} {...props} onError={() => setFailedSrc(src)} />
  );
}
