'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cn } from '@/lib/cn';
import type { NavItem } from '@/lib/catalogue/taxonomy';
import { Wordmark } from './wordmark';
import { IconButton } from '@/components/ui/button';
import { Drawer } from '@/components/ui/overlay';
import {
  BagIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  HeartIcon,
  MenuIcon,
  SearchIcon,
  UserIcon,
} from '@/components/ui/icons';

/**
 * Site header with desktop mega navigation and a mobile drawer.
 *
 * Interaction rules (docs/ACCESSIBILITY.md § Menu navigation):
 *   - each top-level item with children is a <button aria-expanded>, not a link
 *     that also opens something; a control does one thing
 *   - pointer users get hover-to-open with a small close delay so a diagonal
 *     mouse path to the panel does not dismiss it
 *   - keyboard users get click-to-toggle, Escape to close, and focus returns
 *     to the trigger
 *   - the panel closes on route change, which `usePathname` drives
 */
export function SiteHeader({
  navigation,
  cartCount = 0,
  wishlistCount = 0,
  isSignedIn = false,
  socialLinks,
  mobileSocialLinks,
  onOpenSearch,
  onOpenCart,
}: {
  navigation: NavItem[];
  cartCount?: number;
  wishlistCount?: number;
  isSignedIn?: boolean;
  /** Server-rendered profile links; see the storefront layout for the slot. */
  socialLinks?: ReactNode;
  /** Labelled social block rendered at the foot of the menu drawer. */
  mobileSocialLinks?: ReactNode;
  onOpenSearch?: () => void;
  onOpenCart?: () => void;
}) {
  const pathname = usePathname();
  const [openId, setOpenId] = useState<string | null>(null);
  const [mobileOpen, setMobileOpen] = useState(false);
  const closeTimer = useRef<number | null>(null);
  // Ref lives on <header>, not <nav>: the mega panels render as siblings of
  // the nav, so a nav-scoped ref would treat clicks inside a panel as
  // outside clicks and close it before the link's click event fires.
  const headerRef = useRef<HTMLElement>(null);

  // Navigating away must never leave a panel hanging open. Resetting during
  // render (rather than in an effect) collapses the panel in the same commit
  // as the new route, so there is no frame where the old panel is still shown.
  const [lastPath, setLastPath] = useState(pathname);
  if (lastPath !== pathname) {
    setLastPath(pathname);
    setOpenId(null);
    setMobileOpen(false);
  }

  useEffect(() => {
    if (!openId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const trigger = Array.from(
        headerRef.current?.querySelectorAll<HTMLButtonElement>(
          'button[aria-controls]',
        ) ?? [],
      ).find(
        (button) =>
          button.getAttribute('aria-controls') === `meganav-${openId}`,
      );
      if (headerRef.current?.contains(document.activeElement)) trigger?.focus();
      setOpenId(null);
    };
    const onPointerDown = (e: PointerEvent) => {
      if (!headerRef.current?.contains(e.target as Node)) setOpenId(null);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [openId]);

  const cancelClose = () => {
    if (closeTimer.current) window.clearTimeout(closeTimer.current);
    closeTimer.current = null;
  };
  const scheduleClose = () => {
    cancelClose();
    closeTimer.current = window.setTimeout(() => setOpenId(null), 180);
  };

  return (
    <>
      <header
        ref={headerRef}
        className="border-line bg-surface/95 sticky top-0 z-40 border-b backdrop-blur-sm"
      >
        <nav
          aria-label="Primary"
          className="mx-auto grid min-h-16 max-w-(--container-page) grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2 px-3 min-[27rem]:flex min-[27rem]:gap-3 sm:px-6 lg:min-h-20 xl:px-10"
          onMouseLeave={scheduleClose}
        >
          {/* Menu trigger: same left drawer on every breakpoint */}
          <IconButton
            label="Open menu"
            className="-ml-1 shrink-0"
            onClick={() => {
              setOpenId(null);
              setMobileOpen(true);
            }}
          >
            <MenuIcon />
          </IconButton>

          <Wordmark className="whitespace-nowrap" />

          {/* Desktop navigation */}
          <ul className="hidden min-w-0 flex-1 flex-wrap items-center justify-center gap-x-3 gap-y-0.5 py-2 xl:flex 2xl:gap-x-5">
            {navigation.map((item) => {
              const hasChildren = item.children.length > 0;
              const isOpen = openId === item.id;

              if (!hasChildren) {
                return (
                  <li className="max-w-full min-w-0" key={item.id}>
                    <Link
                      href={item.href}
                      className="eyebrow text-fg-muted hover:text-fg inline-flex min-h-11 max-w-full items-center text-center [overflow-wrap:anywhere] transition-colors"
                      onMouseEnter={() => {
                        cancelClose();
                        setOpenId(null);
                      }}
                    >
                      {item.label}
                      {item.badge ? (
                        <span className="text-signal-sale ml-1.5">•</span>
                      ) : null}
                    </Link>
                  </li>
                );
              }

              return (
                <li key={item.id}>
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    aria-controls={`meganav-${item.id}`}
                    className={cn(
                      'eyebrow inline-flex min-h-11 max-w-full items-center gap-1.5 text-left [overflow-wrap:anywhere] transition-colors',
                      isOpen ? 'text-fg' : 'text-fg-muted hover:text-fg',
                    )}
                    onClick={(event) =>
                      setOpenId(isOpen && event.detail === 0 ? null : item.id)
                    }
                    onMouseEnter={() => {
                      cancelClose();
                      setOpenId(item.id);
                    }}
                  >
                    <span className="min-w-0">{item.label}</span>
                    <ChevronDownIcon
                      width={12}
                      height={12}
                      className={cn(
                        'duration-micro shrink-0 transition-transform',
                        isOpen && 'rotate-180',
                      )}
                    />
                  </button>
                </li>
              );
            })}
          </ul>

          {/* Compact desktop signature; on smaller screens the labelled block
              lives in the menu drawer instead. The divider separates company
              presence from a customer's account and bag. */}
          {socialLinks ? (
            <div className="border-line hidden shrink-0 border-l pl-3 2xl:block">
              {socialLinks}
            </div>
          ) : null}

          {/* Actions */}
          <div className="col-span-2 flex shrink-0 items-center justify-center gap-1 min-[27rem]:ml-auto xl:ml-0">
            <IconButton label="Search" onClick={onOpenSearch}>
              <SearchIcon />
            </IconButton>

            <Link
              href={isSignedIn ? '/account' : '/account/login'}
              aria-label={isSignedIn ? 'Your account' : 'Sign in'}
              title={isSignedIn ? 'Your account' : 'Sign in'}
              className="text-fg hover:bg-accent-soft inline-flex size-11 items-center justify-center transition-colors"
            >
              <UserIcon />
            </Link>

            <Link
              href="/account/wishlist"
              aria-label={
                wishlistCount > 0
                  ? `Wishlist, ${wishlistCount} items`
                  : 'Wishlist'
              }
              title="Wishlist"
              className="text-fg hover:bg-accent-soft relative inline-flex size-11 items-center justify-center transition-colors"
            >
              <HeartIcon />
              {wishlistCount > 0 ? <CountDot count={wishlistCount} /> : null}
            </Link>

            <button
              type="button"
              onClick={onOpenCart}
              aria-label={
                cartCount > 0 ? `Bag, ${cartCount} items` : 'Bag, empty'
              }
              title="Bag"
              className="text-fg hover:bg-accent-soft relative inline-flex size-11 items-center justify-center transition-colors"
            >
              <BagIcon />
              {cartCount > 0 ? <CountDot count={cartCount} /> : null}
            </button>
          </div>
        </nav>

        {/* Mega panels */}
        {navigation.map((item) =>
          item.children.length > 0 ? (
            <MegaPanel
              key={item.id}
              item={item}
              open={openId === item.id}
              onMouseEnter={cancelClose}
              onMouseLeave={scheduleClose}
            />
          ) : null,
        )}
      </header>

      <MobileNav
        open={mobileOpen}
        onClose={() => setMobileOpen(false)}
        navigation={navigation}
        isSignedIn={isSignedIn}
        socialLinks={mobileSocialLinks}
      />
    </>
  );
}

function CountDot({ count }: { count: number }) {
  return (
    <span
      aria-hidden
      className="bg-fg text-surface absolute top-2 right-1.5 min-w-4 rounded-full px-1 text-center text-[10px] leading-4 font-medium"
    >
      {count > 99 ? '99+' : count}
    </span>
  );
}

/**
 * Full-width mega panel. Children are grouped into columns by `columnGroup`,
 * which lets merchandising restructure the menu from the admin without a
 * deploy.
 */
function MegaPanel({
  item,
  open,
  onMouseEnter,
  onMouseLeave,
}: {
  item: NavItem;
  open: boolean;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
}) {
  const columns = new Map<string, NavItem[]>();
  for (const child of item.children) {
    const key = child.columnGroup ?? item.label;
    const existing = columns.get(key);
    if (existing) existing.push(child);
    else columns.set(key, [child]);
  }

  return (
    <div
      id={`meganav-${item.id}`}
      hidden={!open}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      className={cn(
        'border-line bg-surface-raised absolute inset-x-0 top-full max-h-[70dvh] overflow-y-auto border-b',
        open ? 'hidden xl:block' : 'hidden',
        open && 'animate-slide-down',
      )}
    >
      <div className="page-x mx-auto grid max-w-(--container-page) grid-cols-4 gap-10 py-12 [overflow-wrap:anywhere]">
        {[...columns.entries()].map(([group, items]) => (
          <div key={group}>
            <p className="eyebrow text-fg-subtle mb-5">{group}</p>
            <ul className="space-y-3">
              {items.map((child) => (
                <li key={child.id}>
                  <Link
                    href={child.href}
                    className="link-underline text-fg-muted hover:text-fg text-sm transition-colors"
                  >
                    {child.label}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ))}

        {/* Editorial tile fills the trailing column so the panel never looks
            like a bare list of links. */}
        <div className="border-line col-start-4 row-start-1 self-start border p-8">
          <p className="eyebrow text-fg-subtle mb-3">
            Not sure where to start?
          </p>
          <p className="font-display text-display-sm">
            Four questions, one honest routine.
          </p>
          <Link
            href="/routine-finder"
            className="eyebrow text-fg link-underline mt-6 inline-flex items-center gap-2"
          >
            Routine Finder
            <ChevronRightIcon width={12} height={12} />
          </Link>
        </div>
      </div>
    </div>
  );
}

/** Mobile navigation: a drawer with one level of in-place expansion. */
function MobileNav({
  open,
  onClose,
  navigation,
  isSignedIn,
  socialLinks,
}: {
  open: boolean;
  onClose: () => void;
  navigation: NavItem[];
  isSignedIn: boolean;
  socialLinks?: ReactNode;
}) {
  const [expanded, setExpanded] = useState<string | null>(null);

  return (
    <Drawer open={open} onClose={onClose} title="Menu" side="left">
      <nav aria-label="Menu" className="flex flex-col [overflow-wrap:anywhere]">
        {navigation.map((item) => {
          const hasChildren = item.children.length > 0;
          const isExpanded = expanded === item.id;

          if (!hasChildren) {
            return (
              <Link
                key={item.id}
                href={item.href}
                className="border-line font-display text-fg flex items-center justify-between border-b px-5 py-4 text-xl"
              >
                {item.label}
                <ChevronRightIcon
                  width={16}
                  height={16}
                  className="text-fg-subtle shrink-0"
                />
              </Link>
            );
          }

          return (
            <div key={item.id} className="border-line border-b">
              <button
                type="button"
                aria-expanded={isExpanded}
                aria-controls={`mobilenav-${item.id}`}
                onClick={() => setExpanded(isExpanded ? null : item.id)}
                className="font-display text-fg flex w-full items-center justify-between px-5 py-4 text-left text-xl"
              >
                <span className="min-w-0">{item.label}</span>
                <ChevronDownIcon
                  width={16}
                  height={16}
                  className={cn(
                    'text-fg-subtle duration-micro shrink-0 transition-transform',
                    isExpanded && 'rotate-180',
                  )}
                />
              </button>

              <div id={`mobilenav-${item.id}`} hidden={!isExpanded}>
                <ul className="bg-surface-sunken/40 pb-4">
                  {/* The implicit "All Skincare" row is suppressed when the
                      menu already carries an explicit link to the same place.
                      Merchandising adding "All Skincare" to the mega-menu
                      must not produce two identical rows here. */}
                  {item.children.some(
                    (child) => child.href === item.href,
                  ) ? null : (
                    <li>
                      <Link
                        href={item.href}
                        className="text-fg block px-5 py-2.5 text-sm"
                      >
                        All {item.label}
                      </Link>
                    </li>
                  )}
                  {item.children.map((child) => (
                    <li key={child.id}>
                      <Link
                        href={child.href}
                        className="text-fg-muted block px-5 py-2.5 text-sm"
                      >
                        {child.label}
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          );
        })}

        <div className="mt-8 space-y-1 px-5 pb-10">
          <Link
            href={isSignedIn ? '/account' : '/account/login'}
            className="eyebrow text-fg-muted block py-3"
          >
            {isSignedIn ? 'Your account' : 'Sign in'}
          </Link>
          <Link
            href="/account/wishlist"
            className="eyebrow text-fg-muted block py-3"
          >
            Wishlist
          </Link>
          <Link href="/track" className="eyebrow text-fg-muted block py-3">
            Track your order
          </Link>
          <Link href="/contact" className="eyebrow text-fg-muted block py-3">
            Contact
          </Link>
        </div>

        {socialLinks ? <div className="px-5 pb-10">{socialLinks}</div> : null}
      </nav>
    </Drawer>
  );
}
