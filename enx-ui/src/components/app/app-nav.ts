import {
  BarChart3,
  BookOpenCheck,
  Bookmark,
  BookText,
  ClipboardCheck,
  FileText,
  Filter,
  FlaskConical,
  Gift,
  Globe,
  Home,
  CircleHelp,
  Layers,
  ListChecks,
  MessageSquare,
  Pin,
  Search,
  Settings,
  Sparkles,
  Users,
  Wrench,
  type LucideIcon,
} from 'lucide-react'
import {
  pinnedSentencesEnabled,
  readingPositionsEnabled,
  reviewEnabled,
} from '@/lib/runtimeEnv'

import { AppDestinations, Review } from '../../../messages/en.json'

// Single source of truth for the app-shell navigation (ADR-016). Adding a
// section is one entry here — the sidebar, the mobile drawer and the topbar
// title all read from these arrays.
export type NavItem = {
  label: string
  href: string
  icon: LucideIcon
  /** A plain anchor: the destination needs a document of its own. */
  fullPage?: boolean
  enabled?: () => boolean
}

// Primary destinations.
export const NAV_MAIN: NavItem[] = [
  { label: 'Home', href: '/app', icon: Home },
  { label: 'Word Lookup', href: '/lookup', icon: Search },
  { label: 'Rephrase', href: '/rephrase', icon: Sparkles },
  { label: 'Reader', href: '/reader', icon: FileText },
  // The words looked up in articles (user_dicts), and the pages saved from
  // the extension popup (ADR-032).
  { label: 'Word List', href: '/words', icon: BookText },
  {
    label: Review.title,
    href: '/review',
    icon: Layers,
    enabled: reviewEnabled,
  },
  { label: AppDestinations.savedPages, href: '/saved', icon: Bookmark },
  {
    label: 'Pinned Sentences',
    href: '/pinned-sentences',
    icon: Pin,
    enabled: pinnedSentencesEnabled,
  },
]

// Reading insights — daily / weekly / monthly stats and charts live under here
// as they land.
export const NAV_INSIGHTS: NavItem[] = [
  { label: 'Reading Stats', href: '/stats', icon: BarChart3 },
  {
    label: 'Reading Positions',
    href: '/reading-positions',
    icon: BookOpenCheck,
    enabled: readingPositionsEnabled,
  },
]

// Utility items, pinned to the bottom of the sidebar so they don't compete
// with the primary navigation. Account and Billing live in the top bar's
// account menu (#211).
export const NAV_FOOTER: NavItem[] = [
  { label: AppDestinations.settings, href: '/settings', icon: Settings },
  // Invite links (ADR-051 Decision 8).
  { label: 'Invite friends', href: '/invite', icon: Gift },
  { label: 'Help', href: '/help', icon: CircleHelp },
  // Back to /welcome, which shows a finished user their extension status
  // (ADR-047 #873).
  // It follows the UI language choice, so it loads as its own document.
  { label: 'Check setup', href: '/welcome', icon: ListChecks, fullPage: true },
  // Back to the marketing site (ADR-027 decision 4). Same Next.js app, so it
  // is a plain in-app link, not an external one.
  { label: 'Back to site', href: '/', icon: Globe },
]

// Admin-only tools (ADR-021). Rendered in the sidebar only when
// useIsAdmin() is true; the routes underneath are gated by
// (app)/admin/layout.tsx on the client and RequireAdmin on the server.
export const NAV_ADMIN: NavItem[] = [
  { label: 'Dictionary', href: '/admin/dictionary', icon: Wrench },
  // AI-made definitions waiting for review (ADR-045).
  { label: 'AI definitions', href: '/admin/ai-words', icon: ClipboardCheck },
  // Everything users sent: page reports, notes, ... (ADR-076).
  { label: 'Feedback', href: '/admin/feedback', icon: MessageSquare },
  // Accounts, balances and the credit ledger (ADR-049).
  { label: 'Users', href: '/admin/users', icon: Users },
  // Sign-up to first payment, per weekly sign-up cohort.
  { label: 'Funnel', href: '/admin/funnel', icon: Filter },
  // Closed-beta programs, invite links and members (ADR-102).
  { label: 'Beta', href: '/admin/beta', icon: FlaskConical },
]

export const ALL_NAV: NavItem[] = [
  ...NAV_MAIN,
  ...NAV_INSIGHTS,
  ...NAV_FOOTER,
  ...NAV_ADMIN,
]

// True when `pathname` is `item.href` or a nested route beneath it, so
// /stats/weekly still lights up "Reading Stats".
export function isNavItemActive(pathname: string, href: string): boolean {
  // '/' is a prefix of every route, so the generic startsWith() rule would
  // light up "Back to site" everywhere. Only an exact match counts.
  if (href === '/') return pathname === '/'
  return pathname === href || pathname.startsWith(href + '/')
}
