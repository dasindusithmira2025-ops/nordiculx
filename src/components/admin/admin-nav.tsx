'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useState } from 'react';
import { staffSignOut } from '@/app/actions/staff-auth';
import { cn } from '@/lib/cn';

const sections = [
  { label: 'Workspace', routes: [''] },
  {
    label: 'Sales & service',
    routes: ['orders', 'returns', 'customers', 'support'],
  },
  { label: 'Catalogue', routes: ['products', 'brands', 'reviews'] },
  {
    label: 'Marketing',
    routes: ['promotions', 'content', 'campaigns', 'routine-finder'],
  },
  { label: 'Settings', routes: ['staff'] },
];

export function AdminNav({
  items,
  role,
  email,
}: {
  items: { href: string; label: string }[];
  role: string;
  email: string;
}) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const activeItem = items.find(
    ({ href }) =>
      pathname === href ||
      (href !== '/admin' && pathname.startsWith(href + '/')),
  );

  return (
    <div className="flex h-full flex-col">
      <div className="border-line flex items-center justify-between gap-3 border-b px-4 py-3 lg:px-5 lg:py-5">
        <div className="min-w-0">
          <Link
            href="/admin"
            onNavigate={() => setOpen(false)}
            className="font-display text-fg text-xl"
          >
            Nordic Lux
          </Link>
          <p className="text-fg-muted text-xs">
            {activeItem?.label ?? 'Admin'}
          </p>
        </div>
        <button
          type="button"
          aria-controls="admin-navigation"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="border-line-strong text-fg rounded-md border px-4 py-2 text-sm font-medium lg:hidden"
        >
          {open ? 'Close menu' : 'Menu'}
        </button>
      </div>

      <div
        id="admin-navigation"
        className={cn(
          'min-h-0 flex-1 flex-col lg:flex',
          open ? 'flex' : 'hidden',
        )}
      >
        <nav
          aria-label="Admin"
          className="flex-1 space-y-4 overflow-y-auto px-3 py-4"
        >
          {sections.map((section) => {
            const visible = section.routes.flatMap((route) =>
              items.filter(
                (item) => item.href === (route ? '/admin/' + route : '/admin'),
              ),
            );
            if (!visible.length) return null;
            return (
              <div key={section.label}>
                <h2 className="text-fg-muted px-3 pb-1 text-xs font-semibold">
                  {section.label}
                </h2>
                <ul className="space-y-0.5">
                  {visible.map((item) => {
                    const active = activeItem?.href === item.href;
                    return (
                      <li key={item.href}>
                        <Link
                          href={item.href}
                          onNavigate={() => setOpen(false)}
                          aria-current={
                            active
                              ? pathname === item.href
                                ? 'page'
                                : 'location'
                              : undefined
                          }
                          className={cn(
                            'block rounded-md border-l-2 px-3 py-2.5 text-sm transition-colors lg:py-1.5',
                            active
                              ? 'border-fg bg-accent-soft text-fg font-semibold'
                              : 'text-fg-muted hover:bg-surface hover:text-fg border-transparent',
                          )}
                        >
                          {item.label}
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          })}
        </nav>

        <div className="border-line border-t px-5 py-4">
          <p className="text-fg text-xs font-medium break-all">{email}</p>
          <p className="text-fg-muted mt-1 text-xs">{role}</p>
          <div className="mt-3 flex flex-wrap gap-x-4 gap-y-2 text-sm">
            <Link href="/" className="text-fg link-underline">
              View store
            </Link>
            <form action={staffSignOut}>
              <button type="submit" className="text-fg link-underline">
                Sign out
              </button>
            </form>
          </div>
        </div>
      </div>
    </div>
  );
}
