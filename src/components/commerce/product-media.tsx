'use client';

import { useState } from 'react';
import Image from 'next/image';
import { cn } from '@/lib/cn';
import { validProductImageSource } from '@/lib/product-image-source';

/**
 * The product-media stage.
 *
 * One frame for every place a product photograph appears — card, gallery,
 * cart line, search result — so a product cannot look like one size in the
 * grid and another in the drawer. Before this existed the frame was retyped at
 * each call site and had drifted: cards contained the image, while the cart,
 * the search results and the wishlist covered it, which cropped the packaging
 * and cut off label text.
 *
 * The rules, in one place:
 *
 *   - 3:4 portrait, square corners, no shadow
 *   - `object-contain`, so packaging is never cropped and never stretched
 *   - centred, so a tall bottle and a wide box share an optical centre
 *   - a percentage safe area, so the margin scales with the frame: a fixed
 *     `p-4` is a quarter of a 64px cart thumbnail and invisible on a 700px
 *     gallery
 *
 * What this component deliberately does NOT do is make the products
 * themselves the same size. Source photographs are framed differently by every
 * brand, and no amount of CSS can tell how much white space sits around the
 * bottle in a JPEG. That is normalised once, in the asset itself, by
 * `scripts/normalize-product-media.ts`. This component is the other half of
 * that contract: a fixed stage for an asset with a known safe area.
 */
type ProductMediaProps = {
  src: string | null | undefined;
  alt: string;
  /** Second shot, cross-faded in on hover of the enclosing `group`. */
  hoverSrc?: string | null;
  sizes: string;
  priority?: boolean;
  loading?: 'eager' | 'lazy';
  className?: string;
  /** Extra classes for the primary image only — opacity states, transitions. */
  imageClassName?: string;
  /** Badges and controls positioned over the stage. */
  children?: React.ReactNode;
};

export function ProductMedia(props: ProductMediaProps) {
  return (
    <MediaFrame key={JSON.stringify([props.src, props.hoverSrc])} {...props} />
  );
}

function MediaFrame({
  src,
  alt,
  hoverSrc,
  sizes,
  priority = false,
  loading,
  className,
  imageClassName,
  children,
}: ProductMediaProps) {
  const primary = validProductImageSource(src);
  const hover = validProductImageSource(hoverSrc);
  const [state, setState] = useState<'loading' | 'loaded' | 'error'>('loading');
  const [hoverRequested, setHoverRequested] = useState(false);
  const [hoverReady, setHoverReady] = useState(false);
  const missing = !primary || state === 'error';

  return (
    <span
      className={cn(
        'group/media bg-surface-sunken relative block aspect-3/4 overflow-hidden',
        className,
      )}
      onPointerEnter={(event) => {
        if (event.pointerType === 'mouse' && hover !== primary)
          setHoverRequested(true);
      }}
    >
      {!missing && state === 'loading' ? (
        <span
          aria-hidden
          className="bg-surface-raised absolute inset-0 animate-pulse motion-reduce:animate-none"
        />
      ) : null}
      {missing ? (
        <span className="text-fg-subtle absolute inset-0 grid place-items-center text-xs">
          No image
        </span>
      ) : (
        <Image
          src={primary}
          alt={alt}
          fill
          sizes={sizes}
          preload={priority}
          loading={priority ? undefined : (loading ?? 'lazy')}
          onLoad={() => setState('loaded')}
          onError={() => setState('error')}
          className={cn(
            'object-contain object-center p-[3%]',
            imageClassName,
            state === 'loading' && 'opacity-0',
            hoverReady &&
              'group-hover/media:opacity-0 motion-safe:transition-opacity',
          )}
        />
      )}
      {!missing && hover && hoverRequested ? (
        <Image
          src={hover}
          alt=""
          aria-hidden
          fill
          sizes={sizes}
          onLoad={() => setHoverReady(true)}
          onError={() => setHoverReady(false)}
          className={cn(
            'object-contain object-center p-[3%] opacity-0 motion-safe:transition-opacity',
            hoverReady && 'group-hover/media:opacity-100',
          )}
        />
      ) : null}
      {children}
    </span>
  );
}
