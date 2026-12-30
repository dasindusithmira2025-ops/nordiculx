'use client';

import { useCallback, useState } from 'react';
import { cn } from '@/lib/cn';
import { brandLogo } from '@/lib/catalogue/brand-logos';

type Props = {
  slug: string;
  name: string;
  logoUrl?: string | null;
  logoAlt?: string | null;
  logoHidden?: boolean;
  stage?: number;
  className?: string;
};

export function BrandLogo(props: Props) {
  return (
    <BrandLogoImage
      key={JSON.stringify([props.slug, props.logoUrl, props.logoHidden])}
      {...props}
    />
  );
}

function BrandLogoImage({
  slug,
  name,
  logoUrl,
  logoAlt,
  logoHidden,
  stage = 40,
  className,
}: Props) {
  const held = logoHidden ? null : brandLogo(slug);
  const primary = logoHidden ? null : logoUrl?.trim() || null;
  const [failed, setFailed] = useState<string[]>([]);
  const src = [primary, held?.src].find(
    (source) => source && !failed.includes(source),
  );
  const matchingAsset = src && held?.src === src ? held : null;
  const markFailed = useCallback(
    (source: string) => {
      setFailed((sources) =>
        sources.includes(source) ? sources : [...sources, source],
      );
    },
    [setFailed],
  );
  const observeImage = useCallback(
    (image: HTMLImageElement | null) => {
      // A broken server-rendered URL can finish before React hydrates onError.
      if (image?.complete && image.naturalWidth === 0 && src) markFailed(src);
    },
    [markFailed, src],
  );

  return (
    <span
      className={cn('flex items-center', className)}
      style={{ height: stage }}
    >
      {src ? (
        // Browser loading supports existing remote URLs and local SVG wordmarks.
        // eslint-disable-next-line @next/next/no-img-element
        <img
          key={src}
          ref={observeImage}
          src={src}
          alt={src === primary ? logoAlt || name : name}
          width={matchingAsset?.width}
          height={matchingAsset?.height}
          decoding="async"
          className="w-auto max-w-full object-contain object-left"
          style={{ maxHeight: stage * (matchingAsset?.opticalScale ?? 1) }}
          onError={() => markFailed(src)}
        />
      ) : (
        <span className="font-display text-fg text-xl">{name}</span>
      )}
    </span>
  );
}
