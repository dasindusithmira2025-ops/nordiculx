import { EditorialImage } from '@/components/home/editorial-image';
import { ButtonLink } from '@/components/ui/button';

/** Campaign hero with live, CMS-managed copy and a full-bleed image. */
export function Hero({
  eyebrow,
  title,
  description,
  ctaLabel,
  ctaHref,
  imageUrl,
  imageAlt,
  dark = true,
}: {
  eyebrow?: string | null;
  title: string;
  description?: string | null;
  ctaLabel?: string | null;
  ctaHref?: string | null;
  imageUrl?: string | null;
  imageAlt?: string | null;
  dark?: boolean;
}) {
  // Titles carry an explicit line break from the CMS so merchandising controls
  // where a headline turns, rather than leaving it to the viewport.
  const lines = title.split('\n');
  const quietSeason = dark && imageUrl === '/media/editorial/hero-primary.webp';

  return (
    <section
      data-surface={dark ? 'ink' : 'paper'}
      className={`bg-surface text-fg relative isolate flex overflow-hidden ${
        quietSeason
          ? 'flex-col justify-center lg:min-h-[max(32rem,40vw)]'
          : 'min-h-[34rem] items-end md:min-h-[78dvh]'
      }`}
    >
      {imageUrl ? (
        <div
          className={
            quietSeason
              ? 'relative aspect-[16/9] w-full lg:absolute lg:inset-0 lg:-z-10 lg:aspect-auto'
              : 'absolute inset-0 -z-10'
          }
        >
          <EditorialImage
            src={imageUrl}
            alt={
              quietSeason
                ? 'Amber pump bottle and frosted dropper on a stone tray beside a cream towel'
                : (imageAlt ?? '')
            }
            fill
            preload
            sizes="100vw"
            className={
              quietSeason ? 'object-cover object-[74%_center]' : 'object-cover'
            }
          />
          <div
            aria-hidden
            className={
              quietSeason
                ? 'from-surface lg:from-ink-950/70 absolute inset-0 bg-linear-to-t from-0% to-transparent to-32% lg:bg-linear-to-r lg:to-58%'
                : 'from-ink-950/85 via-ink-950/35 absolute inset-0 bg-linear-to-t to-transparent'
            }
          />
        </div>
      ) : null}

      <div
        className={`page-x mx-auto w-full max-w-(--container-page) ${
          quietSeason ? 'pt-4 pb-12 lg:py-16' : 'pt-32 pb-16 md:pb-24'
        }`}
      >
        <div className={quietSeason ? 'max-w-2xl lg:w-[48%]' : 'max-w-3xl'}>
          {eyebrow ? (
            <p className="eyebrow animate-fade-up text-fg-muted">{eyebrow}</p>
          ) : null}

          <h1
            className={`font-display text-display-xl mt-6 ${
              quietSeason ? 'lg:[font-size:clamp(3.25rem,6.25vw,6.5rem)]' : ''
            }`}
          >
            {lines.map((line, i) => (
              <span key={i} className="animate-fade-up block">
                {line}
              </span>
            ))}
          </h1>

          {description ? (
            <p className="animate-fade-up text-fg-muted mt-7 max-w-xl text-lg">
              {description}
            </p>
          ) : null}

          {ctaLabel && ctaHref ? (
            <div className="animate-fade-up mt-10">
              <ButtonLink href={ctaHref} size="lg">
                {ctaLabel}
              </ButtonLink>
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
}
