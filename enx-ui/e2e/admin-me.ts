import type { MeData } from '@/types'

// The signed-in admin every admin e2e spec stubs /api/me with.
export const me: MeData = {
  id: 'admin',
  name: 'Admin',
  email: 'admin@example.com',
  status: 'active',
  isAdmin: true,
  avatarUrl: '',
  createdAt: '2026-01-01T00:00:00Z',
  betaPrograms: [],
}
