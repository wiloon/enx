'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useMutation } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useAuth } from '@/hooks/useAuth'
import { deleteConfirmed } from '@/lib/account'
import { currentUiDefaultLanguage } from '@/lib/runtimeEnv'
import { hrefInUiLanguage } from '@/lib/uiLanguage'
import { apiService } from '@/services/api'

// Self-serve account deletion (ADR-062 Decision 2): a hard delete, confirmed
// by typing DELETE. A refusal (an active subscription) comes
// back with enx-api's message.
export default function DeleteAccountCard() {
  const { logout } = useAuth()
  const [typed, setTyped] = useState('')

  const remove = useMutation({
    mutationFn: async (confirmation: string) => {
      const resp = await apiService.deleteMyAccount(confirmation)
      if (resp.success) return
      throw new Error(resp.error || 'Could not delete the account')
    },
    // The Clerk user is gone too; end the session on this device.
    onSuccess: () => logout(),
  })

  const confirmed = deleteConfirmed(typed)

  return (
    <Card>
      <CardHeader>
        <CardTitle>Delete account</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-2 text-sm text-muted-foreground">
          <p>
            Deleting your account removes your word list, reading statistics,
            saved pages, reader documents and settings for good. It cannot be
            undone.
          </p>
          <p>
            Any remaining trial, subscription and top-up credits are lost.
            Deleting your account does not refund anything: to ask for a refund,
            follow the{' '}
            <Link
              href={hrefInUiLanguage(
                '/refund',
                'en',
                currentUiDefaultLanguage()
              )}
              className="underline"
            >
              Refund Policy
            </Link>{' '}
            before you delete it. Cancel an active subscription on the{' '}
            <Link href="/billing" className="underline">
              Billing
            </Link>{' '}
            page first.
          </p>
          <p>
            If you sign up again with the same email, you will not get trial
            credits or invite rewards again.
          </p>
        </div>

        <div className="space-y-2">
          <Label htmlFor="delete-account-confirmation">
            Type DELETE to confirm
          </Label>
          <Input
            id="delete-account-confirmation"
            type="text"
            autoComplete="off"
            placeholder="DELETE"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            disabled={remove.isPending}
          />
        </div>

        <Button
          variant="destructive"
          disabled={!confirmed || remove.isPending}
          onClick={() => remove.mutate(typed)}
        >
          {remove.isPending ? 'Deleting...' : 'Delete my account'}
        </Button>

        {remove.isError && (
          <p role="alert" className="text-sm text-destructive">
            {remove.error instanceof Error
              ? remove.error.message
              : 'Could not delete the account'}
          </p>
        )}
      </CardContent>
    </Card>
  )
}
