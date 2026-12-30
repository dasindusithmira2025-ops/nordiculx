import './use-isolated-database';
import { randomUUID } from 'node:crypto';
import { afterAll, expect, it } from 'vitest';

const smtpPort = process.env.NORDICLUX_TEST_SMTP_PORT;
const apiPort = process.env.NORDICLUX_TEST_MAILPIT_PORT;
const configured = Boolean(smtpPort && apiPort);
const fixture = Date.now().toString();
const from = 'order-sender@example.test';
const reply = 'reply@example.test';
const internal = 'warehouse@example.test';

if (configured) {
  Object.assign(process.env, {
    MAIL_DRIVER: 'smtp',
    SMTP_HOST: '127.0.0.1',
    SMTP_PORT: smtpPort,
    SMTP_SECURE: 'false',
    SMTP_USER: '',
    SMTP_PASSWORD: '',
    MAIL_FROM: 'general@example.test',
    MAIL_ORDER_FROM: `Nordic Lux sandbox <${from}>`,
    MAIL_ORDER_REPLY_TO: reply,
    MAIL_INTERNAL_ORDERS_TO: internal,
  });
}

const { db, sql } = await import('@/lib/db');
const { eq } = await import('drizzle-orm');
const { orders, payments } = await import('@/lib/db/schema');
const { confirmPayment } = await import('@/lib/checkout/confirm-payment');
const { dispatchPaidOrderNotifications } =
  await import('@/lib/notifications/paid-order');
const { sendMail } = await import('@/lib/mail');

afterAll(async () => {
  await sql.end();
});

it.skipIf(!configured)(
  'delivers distinct transactional and order identities once through Mailpit',
  async () => {
    const reference = `TEST-MAIL-${randomUUID()}`;
    const customer = `customer-${fixture}@example.test`;
    const [order] = await db
      .insert(orders)
      .values({
        reference,
        email: customer,
        subtotal: 1000,
        grandTotal: 1000,
        shippingAddress: {
          recipientName: 'Synthetic Customer',
          phone: '0770000000',
          line1: 'Synthetic address',
          city: 'Colombo',
          country: 'LK',
        },
      })
      .returning({ id: orders.id });
    try {
      await db
        .insert(payments)
        .values({ orderId: order!.id, provider: 'mock', amount: 1000 });
      const verified = {
        reference,
        provider: 'mock',
        providerReference: 'synthetic-mail-capture',
        status: 'paid' as const,
        amount: 1000,
        currency: 'LKR',
        eventId: reference,
      };
      const callbackResults = await Promise.all([
        confirmPayment(verified),
        confirmPayment(verified),
      ]);
      expect(
        callbackResults.filter((result) => result.ok && result.changed),
      ).toHaveLength(1);

      const workers = await Promise.all([
        dispatchPaidOrderNotifications({ orderReference: reference }),
        dispatchPaidOrderNotifications({ orderReference: reference }),
      ]);
      expect(workers.reduce((total, result) => total + result.sent, 0)).toBe(2);
      expect(
        await dispatchPaidOrderNotifications({ orderReference: reference }),
      ).toMatchObject({ sent: 0 });
      expect(
        await sendMail({
          to: customer,
          subject: `General ${reference}`,
          text: 'Sandbox delivery.',
        }),
      ).toEqual({ sent: true });

      const inbox = `http://127.0.0.1:${apiPort}`;
      const response = await fetch(`${inbox}/api/v1/messages`);
      expect(response.ok).toBe(true);
      const { messages } = (await response.json()) as {
        messages: {
          ID: string;
          Subject: string;
          From: { Address: string };
          To: { Address: string }[];
        }[];
      };
      const ours = messages.filter(({ Subject }) =>
        Subject.includes(reference),
      );
      expect(ours).toHaveLength(3);
      const shipment = ours.find(
        ({ From, To }) =>
          From.Address === from &&
          To.some(({ Address }) => Address === customer),
      );
      expect(shipment).toBeDefined();
      const raw = await (
        await fetch(`${inbox}/api/v1/message/${shipment!.ID}/raw`)
      ).text();
      expect(raw).toMatch(new RegExp(`Reply-To: ${reply}`, 'i'));
      expect(raw).toContain('application/pdf');
      expect(
        ours.some(
          ({ From, To }) =>
            From.Address === from &&
            To.some(({ Address }) => Address === internal),
        ),
      ).toBe(true);
      expect(
        ours.some(
          ({ From, Subject }) =>
            From.Address === 'general@example.test' &&
            Subject.startsWith('General'),
        ),
      ).toBe(true);
    } finally {
      await db.delete(orders).where(eq(orders.id, order!.id));
    }
  },
);
