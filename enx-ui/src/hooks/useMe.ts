'use client'

import { useQuery } from '@tanstack/react-query'
import { apiService } from '@/services/api'
import { useAuthContext } from '@/auth/context'
import { unwrap } from '@/lib/apiResult'

// The signed-in account as enx-api knows it (GET /api/me): the enx user ID,
// profile, avatar, join date and admin flag. One cached query per session
// subject, shared by the account menu, /account and useIsAdmin. Keyed by
// subject so a signed-out cache entry or a late response for the previous
// account is never returned for the current one.
export function useMe() {
  const { subject } = useAuthContext()

  const { data, isLoading, error } = useQuery({
    queryKey: ['me', subject],
    queryFn: async () => {
      const resp = await apiService.getMe()
      return unwrap(resp, 'Failed to load account')
    },
    enabled: subject !== null,
  })

  return {
    me: subject === null ? undefined : data,
    // Only "loading" while we actually expect an answer.
    isLoading: subject !== null && isLoading,
    error: subject === null ? null : error,
  }
}
