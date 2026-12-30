import Link from 'next/link';
import { requireStaff, staffCan } from '@/lib/auth';
import { getAdminOverview, listOrders } from '@/lib/admin/queries';
import { ORDER_STATUS_LABELS } from '@/lib/account';
import { formatMoney } from '@/lib/money';
import { paymentsAreMocked } from '@/lib/payments';
import { mailIsDeliverable } from '@/lib/mail';
import { rateLimitIsDurable } from '@/lib/rate-limit';

const dateFormat = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
});

/**
 * Admin overview.
 *
 * Leads with the things that need somebody to act: orders in motion, reviews
 * waiting, tickets open. Revenue is present but not the headline — a dashboard
 * that opens with a number nobody can act on trains people to ignore it.
 */
export default async function AdminDashboard() {
  const user = await requireStaff();
  const [
    canSeeOrders,
    canManageOrders,
    canModerateReviews,
    canSeeSupport,
    canSeeProducts,
    canManageProducts,
  ] = await Promise.all([
    staffCan('orders.view'),
    staffCan('orders.manage'),
    staffCan('reviews.moderate'),
    staffCan('support.view'),
    staffCan('products.view'),
    staffCan('products.manage'),
  ]);

  const [overview, recent] = await Promise.all([
    getAdminOverview({
      orders: canSeeOrders,
      revenue: canManageOrders,
      reviews: canModerateReviews,
      support: canSeeSupport,
      inventory: canSeeProducts,
    }),
    canSeeOrders ? listOrders({ limit: 8 }) : Promise.resolve([]),
  ]);

  const stats: { label: string; value: string | number; href: string }[] = [];
  if (canSeeOrders) {
    stats.push(
      {
        label: 'Open orders',
        value: overview.openOrders ?? 0,
        href: '/admin/orders',
      },
      {
        label: 'Orders, 7 days',
        value: overview.orders7d ?? 0,
        href: '/admin/orders',
      },
    );
  }
  if (canManageOrders && overview.revenue7d.length === 0) {
    stats.push({
      label: 'Net payments, 7 days',
      value: '—',
      href: '/admin/orders',
    });
  }
  if (canManageOrders) {
    for (const { amount, currency } of overview.revenue7d) {
      stats.push({
        label: `Net payments, 7 days (${currency})`,
        value: formatMoney(amount, currency),
        href: '/admin/orders',
      });
    }
  }
  if (canModerateReviews) {
    stats.push({
      label: 'Reviews waiting',
      value: overview.pendingReviews ?? 0,
      href: '/admin/reviews',
    });
  }
  if (canSeeSupport) {
    stats.push({
      label: 'Open tickets',
      value: overview.openTickets ?? 0,
      href: '/admin/support',
    });
  }
  if (canSeeProducts) {
    stats.push({
      label: 'Low stock',
      value: overview.lowStock ?? 0,
      href: '/admin/products?stock=low',
    });
  }

  // Configuration that is fine locally and must not reach production. Surfaced
  // here because a warning nobody sees is not a warning.
  const warnings = [
    paymentsAreMocked ? 'Payments are simulated (PAYMENT_DRIVER=mock).' : null,
    mailIsDeliverable
      ? null
      : 'Email is not being delivered (MAIL_DRIVER=log).',
    rateLimitIsDurable
      ? null
      : 'Rate limits are in-process only — not safe across multiple instances.',
  ].filter(Boolean);
  const tasks = [
    canManageProducts && {
      title: 'Add a product',
      description: 'Enter the price, stock and first photo.',
      href: '/admin/products/new',
    },
    canSeeProducts && {
      title: 'Browse products',
      description: 'Find an item by name or SKU.',
      href: '/admin/products',
    },
    canSeeOrders && {
      title: 'Find an order',
      description: 'Check payment and fulfilment status.',
      href: '/admin/orders',
    },
    canSeeSupport && {
      title: 'Open support inbox',
      description: 'Review and respond to customer requests.',
      href: '/admin/support',
    },
  ];

  return (
    <div>
      <header className="border-line border-b pb-6">
        <p className="eyebrow text-fg-subtle">Overview</p>
        <h1 className="font-display text-display-sm text-fg mt-3">
          Good to see you, {user.firstName ?? 'there'}
        </h1>
      </header>

      <section aria-labelledby="admin-tasks" className="mt-7">
        <h2 id="admin-tasks" className="text-fg text-base font-semibold">
          Common tasks
        </h2>
        <ul className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {tasks.map(
            (task) =>
              task && (
                <li key={task.href}>
                  <Link
                    href={task.href}
                    className="border-line bg-surface hover:bg-accent-soft block h-full rounded-lg border p-4"
                  >
                    <span className="text-fg block text-sm font-semibold">
                      {task.title}
                    </span>
                    <span className="text-fg-muted mt-1 block text-sm">
                      {task.description}
                    </span>
                  </Link>
                </li>
              ),
          )}
        </ul>
      </section>

      {warnings.length > 0 ? (
        <div className="border-signal-warning mt-8 border-l px-4 py-3">
          <p className="eyebrow text-fg-subtle mb-2">Environment</p>
          <ul className="text-fg-muted space-y-1 text-sm">
            {warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </div>
      ) : null}

      <dl className="border-line mt-10 grid grid-cols-2 gap-px border md:grid-cols-3">
        {stats.map((stat) => (
          <div key={stat.label} className="bg-surface p-6">
            <dt className="eyebrow text-fg-subtle">{stat.label}</dt>
            <dd className="font-display text-fg mt-3 text-2xl tabular-nums">
              <Link href={stat.href} className="link-retract">
                {stat.value}
              </Link>
            </dd>
          </div>
        ))}
      </dl>

      {canSeeOrders ? (
        <section className="mt-14">
          <div className="mb-5 flex items-baseline justify-between">
            <h2 className="eyebrow text-fg-subtle">Latest orders</h2>
            <Link
              href="/admin/orders"
              className="eyebrow text-fg link-underline"
            >
              All orders
            </Link>
          </div>

          {recent.length === 0 ? (
            <p className="text-fg-muted text-sm">No orders yet.</p>
          ) : (
            <ul className="border-line border-t">
              {recent.map((order) => (
                <li key={order.id} className="border-line border-b">
                  <Link
                    href={`/admin/orders/${order.reference}`}
                    className="hover:bg-accent-soft flex flex-wrap items-center justify-between gap-4 px-1 py-4 transition-colors"
                  >
                    <span className="flex flex-wrap items-baseline gap-x-5 gap-y-1">
                      <span className="text-fg text-sm tabular-nums">
                        {order.reference}
                      </span>
                      <span className="text-fg-subtle text-xs">
                        {order.email}
                      </span>
                    </span>
                    <span className="flex items-center gap-6">
                      <span className="text-fg-muted text-xs">
                        {dateFormat.format(order.placedAt)}
                      </span>
                      <span className="text-fg-muted text-xs">
                        {ORDER_STATUS_LABELS[order.status]}
                      </span>
                      <span className="text-fg text-sm tabular-nums">
                        {formatMoney(order.grandTotal)}
                      </span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}
    </div>
  );
}
