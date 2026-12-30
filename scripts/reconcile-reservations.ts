import './load-env';
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { sql as query } from 'drizzle-orm';
import { db, sql } from '@/lib/db';
import { cancelExpiredPayment } from '@/lib/checkout/cancel-payment';

const manifestSchema = z.array(
  z.object({
    reference: z.string().trim().min(1).max(80),
    provider: z.string().trim().min(1).max(50),
    outcome: z.literal('verified_unpaid_and_closed'),
    evidence: z
      .string()
      .trim()
      .min(8)
      .max(120)
      .regex(/^[a-zA-Z0-9 ./_:-]+$/),
  }),
);

function printJson(value: unknown) {
  process.stdout.write(JSON.stringify(value, null, 2) + '\n');
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 2 || args[0] !== '--apply')) {
    throw new Error(
      'Usage: reconcile-reservations [--apply verified-manifest.json]',
    );
  }
  const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const candidates = await db.execute<{
    reference: string;
    provider: string;
    payment_status: string;
    provider_reference: string | null;
    checkout_id: string | null;
  }>(query`
    SELECT o.reference, o.created_at, p.provider, p.provider_reference, p.status AS payment_status,
      p.provider_payload->>'checkoutSessionId' AS checkout_id,
      (SELECT SUM(oi.quantity)::int FROM order_items oi WHERE oi.order_id = o.id) AS units,
      (SELECT SUM(im.reserved_delta)::int FROM inventory_movements im
        WHERE im.reference_type = 'order' AND im.reference_id = o.id::text) AS ledger_units
    FROM orders o JOIN payments p ON p.order_id = o.id
    WHERE o.status = 'pending_payment' AND o.payment_status IN ('pending', 'failed')
      AND o.reservation_expires_at IS NULL AND o.created_at <= ${cutoff.toISOString()}::timestamptz
      AND p.status IN ('pending', 'failed') AND p.captured_at IS NULL
    ORDER BY o.created_at, o.id
  `);
  printJson({ cutoff, candidates });
  if (!args[1]) return;

  const manifest = manifestSchema.parse(
    JSON.parse(await readFile(args[1], 'utf8')),
  );
  const candidateByReference = new Map(
    candidates.map((candidate) => [candidate.reference, candidate]),
  );
  for (const item of manifest) {
    const candidate = candidateByReference.get(item.reference);
    if (!candidate || candidate.provider !== item.provider) {
      printJson({
        reference: item.reference,
        result: 'skipped: no matching stale candidate',
      });
      continue;
    }
    const result = await cancelExpiredPayment({
      reference: item.reference,
      provider: item.provider,
      providerReference: null,
      eventId: 'legacy-reservation-reconciliation',
      legacyReview: { evidence: item.evidence, createdBefore: cutoff },
    });
    printJson({ reference: item.reference, result });
    if (!result.ok) process.exitCode = 1;
  }
}

try {
  await main();
} finally {
  await sql.end();
}
