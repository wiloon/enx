'use client'

import { useState } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import Link from 'next/link'
import { useMutation } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useAuth } from '@/hooks/useAuth'
import { deleteConfirmed } from '@/lib/account'
import { currentEdition, currentUiDefaultLanguage } from '@/lib/runtimeEnv'
import { hrefInUiLanguage } from '@/lib/uiLanguage'
import { apiService } from '@/services/api'

// Self-serve account deletion (ADR-062 Decision 2): a hard delete, confirmed
// by typing DELETE. A refusal (an active subscription) comes
// back with enx-api's message.
export default function DeleteAccountCard() {
  const t = useTranslations('DeleteAccount')
  const language = useLocale()
  const china = currentEdition() === 'cn'
  const { logout } = useAuth()
  const [typed, setTyped] = useState('')

  const remove = useMutation({
    mutationFn: async (confirmation: string) => {
      const resp = await apiService.deleteMyAccount(confirmation)
      if (resp.success) return
      throw new Error(resp.error || t('failed'))
    },
    // End the session on this device after successful deletion.
    onSuccess: () => logout(),
  })

  const confirmed = deleteConfirmed(typed)

  return (
    <Card lang={language}>
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-2 text-sm text-muted-foreground">
          <p>{t('irreversible')}</p>
          <p>
            {t.rich('credits', {
              refund: (chunks) => (
                <Link
                  href={hrefInUiLanguage(
                    '/refund',
                    language,
                    currentUiDefaultLanguage()
                  )}
                  className="underline"
                >
                  {chunks}
                </Link>
              ),
            })}{' '}
            {!china &&
              t.rich('cancel', {
                billing: (chunks) => (
                  <Link href="/billing" className="underline">
                    {chunks}
                  </Link>
                ),
              })}
          </p>
          <p>{t(china ? 'wechat' : 'email')}</p>
        </div>

        <div className="space-y-2">
          <Label htmlFor="delete-account-confirmation">{t('confirm')}</Label>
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
          {remove.isPending ? t('pending') : t('submit')}
        </Button>

        {remove.isError && (
          <p role="alert" className="text-sm text-destructive">
            {remove.error instanceof Error ? remove.error.message : t('failed')}
          </p>
        )}
      </CardContent>
    </Card>
  )
}
