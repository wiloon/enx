'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { SITE } from '@/lib/site'
import { cn } from '@/lib/utils'
import { useIsAdmin } from '@/hooks/useIsAdmin'
import {
  NAV_ADMIN,
  NAV_FOOTER,
  NAV_INSIGHTS,
  NAV_MAIN,
  type NavItem,
  isNavItemActive,
} from './app-nav'
import SidebarVersions from './SidebarVersions'
import BrandMark from '@/components/site/BrandMark'
import GitHubIcon from '@/components/site/GitHubIcon'

function NavLink({
  item,
  active,
  onNavigate,
}: {
  item: NavItem
  active: boolean
  onNavigate?: () => void
}) {
  const Icon = item.icon
  // A page localised by choice (/welcome) sits under the same root layout as
  // the English-only app, so entering it needs a full page load for its own
  // <html lang> and messages.
  const Anchor = item.fullPage ? 'a' : Link
  return (
    <Anchor
      href={item.href}
      onClick={onNavigate}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors',
        active
          ? 'bg-sidebar-accent text-sidebar-accent-foreground'
          : 'text-sidebar-foreground/70 hover:bg-sidebar-accent/50 hover:text-sidebar-foreground'
      )}
    >
      <Icon aria-hidden className="h-4 w-4 shrink-0" />
      {item.label}
    </Anchor>
  )
}

// The app-shell primary navigation (ADR-016). Rendered both as the fixed
// desktop rail and inside the mobile drawer; `onNavigate` lets the drawer
// close itself on selection.
export default function AppSidebar({
  onNavigate,
}: {
  onNavigate?: () => void
}) {
  const pathname = usePathname()
  const { isAdmin } = useIsAdmin()

  const renderGroup = (items: NavItem[]) =>
    items
      .filter((item) => item.enabled?.() ?? true)
      .map((item) => (
        <NavLink
          key={item.href}
          item={item}
          active={isNavItemActive(pathname, item.href)}
          onNavigate={onNavigate}
        />
      ))

  return (
    <div className="flex h-full flex-col bg-sidebar text-sidebar-foreground">
      <div className="flex h-14 items-center border-b border-sidebar-border px-4">
        {/* The logo goes back to the marketing site (ADR-027 decision 4);
            the Home nav item already owns /app. */}
        <Link
          href="/"
          onClick={onNavigate}
          className="flex items-center gap-2 font-semibold"
        >
          <BrandMark />
        </Link>
      </div>

      <nav className="flex flex-1 flex-col gap-1 overflow-y-auto p-3">
        {renderGroup(NAV_MAIN)}

        <div className="my-2 border-t border-sidebar-border" />
        {renderGroup(NAV_INSIGHTS)}

        {isAdmin && (
          <>
            <div className="my-2 border-t border-sidebar-border" />
            <p className="px-3 pb-1 text-xs font-medium uppercase tracking-wide text-sidebar-foreground/50">
              Admin
            </p>
            {renderGroup(NAV_ADMIN)}
          </>
        )}

        <div className="mt-auto flex flex-col gap-1 pt-2">
          <div className="mb-1 border-t border-sidebar-border" />
          {renderGroup(NAV_FOOTER)}
          {/* External, so it sits outside NAV_FOOTER's in-app <Link>s. */}
          <a
            href={SITE.githubUrl}
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium text-sidebar-foreground/70 transition-colors hover:bg-sidebar-accent/50 hover:text-sidebar-foreground"
          >
            <GitHubIcon className="h-4 w-4 shrink-0" />
            GitHub
          </a>
          <SidebarVersions />
        </div>
      </nav>
    </div>
  )
}
