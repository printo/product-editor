'use client';

import React from 'react';
import { usePathname } from 'next/navigation';
import { signOut, useSession } from 'next-auth/react';
import { useHeader } from '@/context/HeaderContext';
import { HeaderBrand } from '@/components/HeaderBrand';
import { HeaderUserMenu } from '@/components/HeaderUserMenu';
import { SegmentedNav } from '@/components/ui/SegmentedNav';
import { headerRoleBadge } from '@/lib/header-role-label';
import { canManageTemplates } from '@/lib/roles';
import { ubuntu } from '@/lib/site-fonts';

const noopSubscribe = () => () => {};

export const Header = () => {
  // False on the server and during hydration, true on the client afterwards, with no effect and no extra setState.
  const mounted = React.useSyncExternalStore(noopSubscribe, () => true, () => false);
  const { title, description, centerActions, rightActions, headerHeight, setHeaderHeight } = useHeader();
  const { data: session } = useSession();
  const roleBadge = headerRoleBadge(session);
  const pathname = usePathname();
  // Highlight "Layouts" tab for the layouts list AND any sub-editor pages
  // (e.g. /editor/layouts/calendar/new, /editor/layouts/calendar/[name])
  const isLayoutEditor = pathname === '/editor/layouts' || pathname.startsWith('/editor/layouts/');
  // The Layouts tab is the only entry point into the ops authoring UI, so it
  // follows the same rule as the page itself (proxy.ts) and its writes (the
  // internal proxy). Showing it to the Editor tier would offer a tab that
  // redirects straight back to the dashboard — a permission boundary that
  // reads as a broken link. Built once so the desktop and mobile navs cannot
  // disagree about who sees it.
  const navItems = React.useMemo(() => {
    const items = [{ href: '/dashboard', label: 'Dashboard', active: !isLayoutEditor }];
    if (canManageTemplates(session)) {
      items.push({ href: '/editor/layouts', label: 'Layouts', active: isLayoutEditor });
    }
    return items;
  }, [isLayoutEditor, session]);

  const headerRef = React.useRef<HTMLElement>(null);


  // Row content varies per page (e.g. the mobile search row only exists when
  // a page sets centerActions) and per breakpoint, so measure the real
  // rendered height instead of hardcoding it — every spacer/sticky-offset
  // elsewhere reads this back via useHeader().headerHeight.
  React.useLayoutEffect(() => {
    const el = headerRef.current;
    if (!el) return;
    // Measure synchronously first (covers content/breakpoint changes React
    // already re-rendered for, e.g. centerActions appearing/disappearing) —
    // don't rely solely on the observer callback, which can lag a frame.
    setHeaderHeight(Math.round(el.getBoundingClientRect().height));
    // ResizeObserver stays on as a safety net for size changes CSS alone
    // causes without a React re-render (e.g. a window resize that crosses
    // the md breakpoint and toggles the search row's `md:hidden`).
    const observer = new ResizeObserver((entries) => {
      const height = entries[0]?.contentRect.height;
      if (height) setHeaderHeight(Math.round(height));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [setHeaderHeight, mounted, centerActions]);

  if (!mounted) {
    return <header style={{ height: headerHeight }} className="border-b border-slate-100 bg-white fixed top-0 left-0 right-0 z-[2000]" />;
  }

  return (
    <header ref={headerRef} className="border-b border-slate-100 bg-[#EFEAF3] flex flex-col fixed top-0 left-0 right-0 z-[2000] shadow-[0_1px_2px_rgba(0,0,0,0.02)]">
      {/* Row 1: Brand + Actions — the only row on desktop; on mobile this is the sticky top bar */}
      <div className="h-[72px] md:h-20 flex items-center justify-between px-4 md:px-6">
        {/* Left: Branding & Context — the context block flexes/truncates on mobile
            (no room for a fixed 280px column there) and locks to the fixed desktop width at xl+.
            Only a page with a title needs that width: without one the column is just the brand,
            and holding 480px for it squeezed the centre search box to nothing (Layouts page).

            The two 480px side columns are an xl (1280px) rule, never an md one: together with
            the padding they need 1040px, and this bar is fixed to the window, so on anything
            narrower the right-hand controls ran past the edge where nothing could reach them.
            From md up to xl each side is as wide as what it holds, and the title is the one
            piece that gives way (it is cut with an ellipsis). */}
        <div className={`flex items-center gap-3 xl:gap-6 flex-1 min-w-0 ${title ? 'md:flex-initial xl:flex-none xl:shrink-0 xl:w-[480px]' : 'md:flex-none md:shrink-0'}`}>
          <HeaderBrand />

          {/* Page context — only rendered when a page actually sets a title.
              Pages that set none (dashboard, template library, the canvas
              editor) get brand-only, with no divider and no placeholder text. */}
          {title && (
            <>
              <div className="block w-px h-6 md:h-7 bg-slate-300 shrink-0" />

              <div className="flex flex-col flex-1 min-w-0 md:flex-initial md:max-w-[280px] xl:flex-none xl:w-[280px] xl:shrink-0 overflow-hidden">
                <span className={`${ubuntu.className} text-xs md:text-[13px] font-medium text-slate-900/90 uppercase tracking-tight leading-none truncate`}>
                  {title}
                </span>
                {description && (
                  <p className={`${ubuntu.className} text-[11px] text-slate-600/90 font-light uppercase tracking-wider mt-1 truncate`}>
                    {description}
                  </p>
                )}
              </div>
            </>
          )}
        </div>

        {/* Center: Universal Search / Centerpiece — desktop only; mobile gets its own full-width row below.
            No overflow-hidden here: centerActions can include a Dropdown (e.g. TagFilter) whose open
            panel is position:absolute and must paint outside this row, not get clipped by it. Content
            (SearchInput min-w-0, fixed-width TagFilter/Fonts) already shrinks to fit via flex, so this
            never needed the clip for horizontal safety. With nothing in it, it is only the
            space between the title and the right-hand controls, so it keeps the smaller padding. */}
        <div className={`hidden md:flex flex-1 justify-center px-2 min-w-0 ${centerActions ? 'md:px-4' : ''}`}>
          {centerActions}
        </div>

        {/* Right: Actions & Universal Nav — page action slot stays visible on mobile (pages
            provide a compact icon-only variant there); the Dashboard/Layouts toggle hides
            on mobile here and reappears in row 2 below instead. Never shrinks: what it holds
            are controls, and a control that is squeezed is drawn over its neighbour. The
            wider gaps, here and on the left, are for xl: below it the page with the most in
            its bar (a layout's templates page, two buttons) had 5px left for its title. */}
        <div className="flex items-center gap-3 xl:gap-4 xl:w-[480px] justify-end shrink-0">
          {rightActions && (
            <div className="flex items-center gap-2 md:pr-3 md:border-r md:border-slate-100 shrink-0">
              {rightActions}
            </div>
          )}

          {!!session && (
            <div className="hidden md:block">
              <SegmentedNav
                items={navItems}
              />
            </div>
          )}

          <HeaderUserMenu
            name={session?.user?.name}
            roleLabel={roleBadge.label}
            roleHref={roleBadge.href}
            onSignOut={() => signOut({ callbackUrl: '/login' })}
          />
        </div>
      </div>

      {/* Row 2: Search + Dashboard/Layouts toggle — mobile only, sits directly below the
          sticky top bar. Only rendered when a page actually sets centerActions, so pages
          without a search box (e.g. the canvas editor) don't carry a dead empty strip — the
          ResizeObserver above picks up the resulting height change automatically. */}
      {centerActions && (
        <div className="md:hidden h-14 px-4 pb-3 flex items-center justify-between gap-2">
          {centerActions}
          {!!session && (
            <SegmentedNav
              items={navItems}
            />
          )}
        </div>
      )}
    </header>
  );
};
