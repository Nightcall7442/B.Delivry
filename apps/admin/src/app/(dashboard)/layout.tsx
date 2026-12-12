'use client';

import { PERMISSION, type Permission } from '@bazar/constants';
import { formatUzPhone } from '@bazar/utils/phone';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, type ReactNode } from 'react';

import { useAuth } from '@/features/auth';

/**
 * The sections, each with the permission its page needs to show anything: settings and the brand are
 * read and written only with settings:write, so an operator is not sent to a page that can only 403.
 */
const NAV: readonly { href: string; label: string; needs?: Permission }[] = [
  { href: '/orders', label: 'Заказы' },
  { href: '/requests', label: 'Запросы' },
  { href: '/automation', label: 'Автопилот' },
  { href: '/couriers', label: 'Курьеры' },
  { href: '/stores', label: 'Прилавки' },
  { href: '/vendors', label: 'Продавцы' },
  { href: '/companies', label: 'Компании' },
  { href: '/invoices', label: 'Счета' },
  { href: '/demand', label: 'Спрос' },
  { href: '/brand', label: 'Бренд', needs: PERMISSION.SETTINGS_WRITE },
  { href: '/settings', label: 'Настройки', needs: PERMISSION.SETTINGS_WRITE },
];

export default function DashboardLayout({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const { user, ready, isStaff, signOut } = useAuth();

  useEffect(() => {
    if (ready && (!user || !isStaff)) router.replace('/login');
  }, [ready, user, isStaff, router]);

  // The page you are on is the label you see: the strip brings it into view.
  const strip = useRef<HTMLElement>(null);
  useEffect(() => {
    strip.current
      ?.querySelector('[aria-current="page"]')
      ?.scrollIntoView({ inline: 'center', block: 'nearest' });
  }, [pathname, ready]);

  if (!ready || !user || !isStaff) return null;

  const allowed = NAV.filter((item) => !item.needs || user.permissions.includes(item.needs));
  const nav = allowed.map((item) => (
    <Link
      key={item.href}
      href={item.href}
      className="nav-link shrink-0"
      aria-current={pathname.startsWith(item.href) ? 'page' : undefined}
    >
      {item.label}
    </Link>
  ));
  const signOutButton = (
    <button
      type="button"
      className="text-sm font-bold underline decoration-dotted underline-offset-4"
      onClick={() => {
        void signOut().then(() => router.replace('/login'));
      }}
    >
      Выйти
    </button>
  );

  return (
    <div className="flex min-h-screen flex-col md:flex-row">
      <div className="ground" />

      {/* Phones and tablets: a strip of glass over the ground, the labels scroll sideways. */}
      <header
        className="glass sticky top-0 z-10 flex items-center gap-3 border-x-0 border-t-0 px-4 py-3 md:hidden"
        style={{ color: 'var(--cream)' }}
      >
        <div className="font-display shrink-0 text-title font-bold">
          Bazar<span style={{ color: 'var(--ochre)' }}>.</span>
        </div>
        {/* The strip fades at its edges instead of cutting a label against «Выйти». */}
        <nav
          ref={strip}
          className="flex min-w-0 flex-1 gap-2 overflow-x-auto px-3 py-1 [mask-image:linear-gradient(to_right,transparent,black_12px,black_calc(100%-12px),transparent)] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {nav}
        </nav>
        <div className="shrink-0">{signOutButton}</div>
      </header>

      {/* Laptops: a sheet of kraft along the left, the plan of the rows, lifted off the ground. */}
      <aside
        className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col p-5 shadow-paper md:flex"
        style={{ background: 'var(--kraft)' }}
      >
        <div className="font-display text-headline font-bold">
          Bazar<span style={{ color: 'var(--ochre)' }}>.</span>
        </div>
        <div className="font-display mt-1 text-lead italic text-ink-muted">диспетчерская</div>
        <nav className="mt-7 flex flex-col gap-2">{nav}</nav>
        <div
          className="mt-auto pt-4"
          style={{
            borderTop: '1.5px dashed color-mix(in srgb, var(--ink-paper) 35%, transparent)',
          }}
        >
          <div className="truncate text-sm font-bold tabular-nums">{formatUzPhone(user.phone)}</div>
          <div className="mt-1">{signOutButton}</div>
        </div>
      </aside>

      <main className="on-ground min-w-0 flex-1 p-4 text-[var(--cream)] sm:p-6 lg:p-8 [&_h1+p]:text-[var(--cream-muted)] [&_h1]:font-bold [&_h1]:text-[var(--cream)]">
        {children}
      </main>
    </div>
  );
}
