'use client';

import { useActionState } from 'react';
import { confirmNewsletterUnsubscribe } from '@/app/actions/newsletter';
import { Button } from '@/components/ui/button';

export function NewsletterUnsubscribeForm({ token }: { token: string }) {
  const [state, submit, pending] = useActionState(
    confirmNewsletterUnsubscribe,
    null,
  );
  if (state?.ok)
    return <p role="status">You have unsubscribed from the newsletter.</p>;
  return (
    <form action={submit} className="space-y-4">
      <input type="hidden" name="token" value={token} />
      {state?.ok === false ? <p role="alert">{state.error}</p> : null}
      <Button type="submit" loading={pending}>
        Unsubscribe
      </Button>
    </form>
  );
}
