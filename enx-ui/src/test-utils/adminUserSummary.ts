import type { AdminUserSummary } from '@/types'

export function adminUserSummary(
  overrides: Partial<AdminUserSummary> = {}
): AdminUserSummary {
  return {
    id: 'u1',
    email: 'reader@example.com',
    name: 'Reader',
    status: 'active',
    createdAt: '2026-10-01T08:00:00Z',
    lastLoginAt: '2026-10-15T09:30:00Z',
    plan: 'pro',
    subscriptionStatus: 'active',
    balances: {
      subscription: 400,
      topup: 100,
      trial: 0,
      trialExpiresAt: null,
      total: 500,
    },
    totals: { paid: 900, gifted: 0, trial: 100, consumed: 400, clawedBack: 0 },
    hadClawback: false,
    ...overrides,
  }
}
