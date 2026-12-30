'use server';

import { eq, sql } from 'drizzle-orm';
import { db } from '@/lib/db';
import { newsletterSubscribers } from '@/lib/db/schema';
import { generateToken, hashToken } from '@/lib/tokens';
import {
  newsletterSchema,
  actionError,
  actionOk,
  toFieldErrors,
  type ActionResult,
} from '@/lib/validation';
import { rateLimit } from '@/lib/rate-limit';
import { sendMail } from '@/lib/mail';
import { publicEnv } from '@/lib/env';

/**
 * Newsletter subscription.
 *
 * Deliberately idempotent and deliberately vague on success: re-subscribing an
 * existing address updates the same row and returns the same message as a new
 * subscription. Telling an anonymous visitor "that address is already
 * subscribed" would turn the form into an address-membership oracle.
 */
export async function subscribeToNewsletter(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const limit = await rateLimit('newsletter', { limit: 5, windowSeconds: 300 });
  if (!limit.allowed) {
    return actionError('Too many attempts. Please try again in a few minutes.');
  }

  const parsed = newsletterSchema.safeParse({
    email: formData.get('email'),
    source: formData.get('source') ?? 'footer',
    consent: formData.get('consent'),
  });

  if (!parsed.success) {
    return actionError('Please check the form.', toFieldErrors(parsed.error));
  }

  const { email, source } = parsed.data;
  const token = generateToken();

  await db.transaction(async (tx) => {
    const [subscription] = await tx
      .insert(newsletterSubscribers)
      .values({
        email,
        source,
        unsubscribeTokenHash: hashToken(token),
        consentedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: newsletterSubscribers.email,
        set: {
          // Re-subscribing clears a previous unsubscribe and re-records consent.
          unsubscribedAt: null,
          consentedAt: sql`CASE WHEN ${newsletterSubscribers.unsubscribedAt} IS NULL THEN ${newsletterSubscribers.consentedAt} ELSE NOW() END`,
          source: sql`CASE WHEN ${newsletterSubscribers.unsubscribedAt} IS NULL THEN ${newsletterSubscribers.source} ELSE ${source} END`,
        },
      })
      .returning({ id: newsletterSubscribers.id });

    const unsubscribe = new URL('/newsletter/unsubscribe', publicEnv.appUrl);
    unsubscribe.searchParams.set('token', token);
    const delivery = await sendMail({
      to: email,
      subject: 'Your Nordic Lux newsletter preferences',
      text: `You requested the Nordic Lux newsletter. To stop receiving it, confirm your unsubscribe request here:\n\n${unsubscribe.href}`,
    });
    if (delivery.sent && subscription) {
      await tx
        .update(newsletterSubscribers)
        .set({ unsubscribeTokenHash: hashToken(token) })
        .where(eq(newsletterSubscribers.id, subscription.id));
    }
  });

  return actionOk();
}

/** Unsubscribe by token. Idempotent, and safe to call on an unknown token. */
export async function unsubscribeFromNewsletter(
  token: string,
): Promise<ActionResult> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token))
    return actionError('This unsubscribe link is not valid.');

  const result = await db
    .update(newsletterSubscribers)
    .set({
      unsubscribedAt: sql`COALESCE(${newsletterSubscribers.unsubscribedAt}, NOW())`,
    })
    .where(eq(newsletterSubscribers.unsubscribeTokenHash, hashToken(token)))
    .returning({ id: newsletterSubscribers.id });

  if (result.length === 0) {
    return actionError('This unsubscribe link is not valid or has expired.');
  }
  return actionOk();
}

export async function confirmNewsletterUnsubscribe(
  _previous: ActionResult | null,
  data: FormData,
): Promise<ActionResult> {
  const limit = await rateLimit('newsletter-unsubscribe', {
    limit: 20,
    windowSeconds: 300,
  });
  if (!limit.allowed) return actionError('Please try again in a few minutes.');
  return unsubscribeFromNewsletter(String(data.get('token') ?? ''));
}
