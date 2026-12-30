import type { Metadata } from 'next';
import { PageHeader } from '@/components/layout/page-header';
import { NewsletterUnsubscribeForm } from '@/components/marketing/newsletter-unsubscribe-form';

export const metadata: Metadata = {
  title: 'Unsubscribe from the Nordic Lux newsletter',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default async function NewsletterUnsubscribePage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string | string[] }>;
}) {
  const { token } = await searchParams;
  return (
    <>
      <PageHeader title="Newsletter preferences" />
      <div className="page-x mx-auto max-w-(--container-page) pb-20">
        {typeof token === 'string' && /^[A-Za-z0-9_-]{43}$/.test(token) ? (
          <NewsletterUnsubscribeForm token={token} />
        ) : (
          <p>This unsubscribe link is invalid.</p>
        )}
      </div>
    </>
  );
}
