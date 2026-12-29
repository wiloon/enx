'use client'

import { useQuery } from '@tanstack/react-query'
import { useAuthContext } from '@/auth/context'
import PageHeader from '@/components/app/PageHeader'
import { Card } from '@/components/ui/card'
import { apiService } from '@/services/api'

export default function ReadingPositionsPage() {
  const { subject } = useAuthContext()
  const {
    data: positions,
    isLoading,
    error,
  } = useQuery({
    // Like useMe, scope results to the subject. Passing the signal also
    // cancels work when the previous account's query loses its observer.
    queryKey: ['reading-positions', subject],
    enabled: subject !== null,
    gcTime: 0,
    retry: false,
    queryFn: async ({ signal }) => {
      const response = await apiService.listReadingPositions(signal)
      if (response.success && response.data) return response.data.positions
      if (response.status === 503 && response.code === 'feature_disabled') {
        return null
      }
      throw new Error('Could not load reading positions.')
    },
  })

  if (subject === null) return null

  return (
    <div className="container mx-auto max-w-2xl space-y-6 p-6 md:p-8">
      <PageHeader
        title="Reading Positions"
        description="The last reading position saved for each book."
      />
      <Card className="py-0">
        {isLoading && (
          <p role="status" className="px-6 py-4 text-sm text-muted-foreground">
            Loading reading positions…
          </p>
        )}
        {error && (
          <p role="alert" className="px-6 py-4 text-sm text-destructive">
            {error.message}
          </p>
        )}
        {positions?.length ? (
          <ul aria-label="Reading positions" className="divide-y divide-border">
            {positions.map(({ bookKey, anchor }) => (
              <li
                key={bookKey}
                className="space-y-1 px-6 py-4 [overflow-wrap:anywhere]"
              >
                <p className="font-medium">{anchor.sentence}</p>
                <p className="text-sm text-muted-foreground">
                  {anchor.sourceUrl}
                </p>
              </li>
            ))}
          </ul>
        ) : (
          positions !== undefined && (
            <p className="px-6 py-4 text-sm text-muted-foreground">
              {positions === null
                ? 'Reading positions are unavailable on this deployment.'
                : 'No reading positions yet.'}
            </p>
          )
        )}
      </Card>
    </div>
  )
}
