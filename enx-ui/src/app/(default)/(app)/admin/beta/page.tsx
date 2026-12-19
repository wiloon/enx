'use client'

import { useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import PageHeader from '@/components/app/PageHeader'
import { apiService } from '@/services/api'
import { unwrap } from '@/lib/apiResult'
import {
  MAX_EXPIRY_DAYS,
  MAX_JOIN_CREDITS,
  MIN_JOIN_CREDITS,
  canExtend,
  defaultEndDate,
  endDateRange,
  endOfDayMs,
  extendedEndMs,
  joinCreditsExpiryLabel,
  parseJoinCredits,
  parseJoinCreditsExpiryDays,
} from '@/lib/adminBeta'
import { toLocalISODate } from '@/lib/statsWindow'
import type { AdminBetaProgram, JoinCreditsExpiry } from '@/types/adminBeta'
import type { BetaLink, BetaLinkInput, BetaMember } from '@/types'

const MIN_CLAIMS = 1
const MAX_CLAIMS = 1000

const date = (ms: number) => new Date(ms).toLocaleDateString()

// Beta programs, their invite links and members (ADR-102 Decision 7).
export default function AdminBetaPage() {
  const queryClient = useQueryClient()
  const [archivedView, setArchivedView] = useState(false)
  const [name, setName] = useState('')
  // null until the admin edits the field, so it shows the default meanwhile.
  const [creditsText, setCreditsText] = useState<string | null>(null)

  const programs = useQuery({
    queryKey: ['admin-beta-programs'],
    queryFn: async () =>
      unwrap(
        await apiService.adminListBetaPrograms(),
        'Failed to load beta programs'
      ),
  })
  const pendingArchive = useRef(new Set<number>())
  const [archiveState, setArchiveState] = useState<
    Record<number, { pending: boolean; error?: string }>
  >({})
  const archive = useMutation({
    mutationFn: async (program: AdminBetaProgram) => {
      const restoring = program.archived_at != null
      return unwrap(
        await (restoring
          ? apiService.adminRestoreBetaProgram(program.id)
          : apiService.adminArchiveBetaProgram(program.id)),
        restoring ? 'Failed to restore program' : 'Failed to archive program'
      ).program
    },
    onSuccess: async (updated) => {
      await queryClient.cancelQueries({ queryKey: ['admin-beta-programs'] })
      queryClient.setQueryData<NonNullable<typeof programs.data>>(
        ['admin-beta-programs'],
        (previous) =>
          previous && {
            ...previous,
            programs: previous.programs.map((p) =>
              p.id === updated.id ? updated : p
            ),
          }
      )
      await queryClient.invalidateQueries({ queryKey: ['admin-beta-programs'] })
    },
    onSettled: (_updated, error, program) => {
      pendingArchive.current.delete(program.id)
      setArchiveState((previous) => ({
        ...previous,
        [program.id]: { pending: false, error: error?.message },
      }))
    },
  })
  const changeArchive = (program: AdminBetaProgram) => {
    const current = queryClient
      .getQueryData<NonNullable<typeof programs.data>>(['admin-beta-programs'])
      ?.programs.find((p) => p.id === program.id)
    if (
      pendingArchive.current.has(program.id) ||
      !current ||
      current.archived_at !== program.archived_at
    )
      return
    pendingArchive.current.add(program.id)
    setArchiveState((previous) => ({
      ...previous,
      [program.id]: { pending: true },
    }))
    archive.mutate(program)
  }
  const visiblePrograms = programs.data?.programs.filter(
    (program) => (program.archived_at != null) === archivedView
  )
  const defaultJoinCredits = programs.data?.default_join_credits ?? null
  const creditsValue =
    creditsText ??
    (defaultJoinCredits === null ? '' : String(defaultJoinCredits))
  const joinCredits = parseJoinCredits(creditsValue)
  const [expiryKind, setExpiryKind] =
    useState<JoinCreditsExpiry['kind']>('never')
  const [expiryDaysText, setExpiryDaysText] = useState('')
  const expiryDays = parseJoinCreditsExpiryDays(expiryDaysText)
  // null while "Days after joining" is chosen and the days are invalid.
  const joinCreditsExpiry: JoinCreditsExpiry | null =
    expiryKind === 'never'
      ? { kind: 'never' }
      : expiryDays === null
        ? null
        : { kind: 'days', days: expiryDays }
  // null until the admin edits the field, so it shows the default meanwhile.
  const [endDateText, setEndDateText] = useState<string | null>(null)
  const now = new Date()
  const endDateValue = endDateText ?? defaultEndDate(now)
  const endsAt = endOfDayMs(endDateValue, now)
  const range = endDateRange(now)

  const create = useMutation({
    mutationFn: async (input: {
      name: string
      joinCredits: number
      endsAt: number
      joinCreditsExpiry: JoinCreditsExpiry
    }) =>
      unwrap(
        await apiService.adminCreateBetaProgram(
          input.name,
          input.joinCredits,
          input.endsAt,
          input.joinCreditsExpiry
        ),
        'Failed to create program'
      ),
    onSuccess: () => {
      setName('')
      setCreditsText(null)
      setExpiryKind('never')
      setExpiryDaysText('')
      setEndDateText(null)
      queryClient.invalidateQueries({ queryKey: ['admin-beta-programs'] })
    },
  })

  return (
    <div className="mx-auto max-w-4xl p-6 md:p-8">
      <div className="mb-6">
        <PageHeader
          title="Beta"
          description="Closed-beta programs, their invite links and members."
        />
      </div>

      <form
        className="mb-6 flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          // Revalidate against the clock now: the form may have stayed open
          // past midnight since the last render.
          const submitEndsAt = endOfDayMs(endDateValue, new Date())
          if (
            name.trim() &&
            joinCredits !== null &&
            submitEndsAt !== null &&
            joinCreditsExpiry !== null
          )
            create.mutate({
              name: name.trim(),
              joinCredits,
              endsAt: submitEndsAt,
              joinCreditsExpiry,
            })
        }}
      >
        <div className="min-w-48 flex-1 space-y-1">
          <Label htmlFor="beta-program-name">Program name</Label>
          <Input
            id="beta-program-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <div className="w-32 space-y-1">
          <Label htmlFor="beta-join-credits">Join credits</Label>
          <Input
            id="beta-join-credits"
            type="number"
            inputMode="numeric"
            min={MIN_JOIN_CREDITS}
            max={MAX_JOIN_CREDITS}
            step={1}
            value={creditsValue}
            onChange={(e) => setCreditsText(e.target.value)}
          />
        </div>
        <div className="w-44 space-y-1">
          <Label htmlFor="beta-expiry-kind">Expires</Label>
          <select
            id="beta-expiry-kind"
            className="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm"
            value={expiryKind}
            onChange={(e) =>
              setExpiryKind(e.target.value as JoinCreditsExpiry['kind'])
            }
          >
            <option value="never">Never</option>
            <option value="days">Days after joining</option>
          </select>
        </div>
        {expiryKind === 'days' && (
          <div className="w-32 space-y-1">
            <Label htmlFor="beta-expiry-days">Days after joining</Label>
            <Input
              id="beta-expiry-days"
              type="number"
              inputMode="numeric"
              min={1}
              max={MAX_EXPIRY_DAYS}
              step={1}
              value={expiryDaysText}
              onChange={(e) => setExpiryDaysText(e.target.value)}
            />
          </div>
        )}
        <div className="w-44 space-y-1">
          <Label htmlFor="beta-end-date">End date</Label>
          <Input
            id="beta-end-date"
            type="date"
            min={range.min}
            max={range.max}
            required
            value={endDateValue}
            onChange={(e) => setEndDateText(e.target.value)}
          />
        </div>
        <Button
          type="submit"
          variant="brand"
          disabled={
            create.isPending ||
            !name.trim() ||
            joinCredits === null ||
            joinCreditsExpiry === null ||
            endsAt === null
          }
        >
          {create.isPending ? 'Creating…' : 'Create program'}
        </Button>
      </form>
      {create.error && (
        <p role="alert" className="mb-4 text-sm text-destructive">
          {(create.error as Error).message}
        </p>
      )}

      <div role="group" aria-label="Program view" className="mb-4 flex gap-2">
        <Button
          variant={archivedView ? 'outline' : 'brand'}
          aria-pressed={!archivedView}
          onClick={() => setArchivedView(false)}
        >
          Unarchived
        </Button>
        <Button
          variant={archivedView ? 'brand' : 'outline'}
          aria-pressed={archivedView}
          onClick={() => setArchivedView(true)}
        >
          Archived
        </Button>
      </div>
      {programs.isLoading && <p className="text-muted-foreground">Loading…</p>}
      {programs.error && (
        <p role="alert" className="text-sm text-destructive">
          {(programs.error as Error).message}
        </p>
      )}
      {visiblePrograms?.length === 0 && (
        <p className="text-muted-foreground">
          {archivedView
            ? 'No archived beta programs.'
            : 'No unarchived beta programs.'}
        </p>
      )}

      <div className="space-y-6">
        {visiblePrograms?.map((p) => (
          <ProgramCard
            key={p.id}
            program={p}
            archivePending={archiveState[p.id]?.pending ?? false}
            archiveError={archiveState[p.id]?.error}
            onArchive={() => changeArchive(p)}
          />
        ))}
      </div>
    </div>
  )
}

function ProgramCard({
  program,
  archivePending,
  archiveError,
  onArchive,
}: {
  program: AdminBetaProgram
  archivePending: boolean
  archiveError?: string
  onArchive: () => void
}) {
  const queryClient = useQueryClient()
  const [confirmingEnd, setConfirmingEnd] = useState(false)
  // null while the extend form is closed.
  const [extendDate, setExtendDate] = useState<string | null>(null)
  const archived = program.archived_at != null
  const ended = program.ended_at !== null

  const end = useMutation({
    mutationFn: async () =>
      unwrap(
        await apiService.adminEndBetaProgram(program.id),
        'Failed to end program'
      ),
    onSuccess: () => {
      setConfirmingEnd(false)
      // Ending a program also ends its members and links.
      queryClient.invalidateQueries({ queryKey: ['admin-beta-programs'] })
      queryClient.invalidateQueries({
        queryKey: ['admin-beta-links', program.id],
      })
      queryClient.invalidateQueries({
        queryKey: ['admin-beta-members', program.id],
      })
    },
  })

  const now = new Date()
  const extendable = !archived && canExtend(program, now)

  const extend = useMutation({
    mutationFn: async (endsAt: number) =>
      unwrap(
        await apiService.adminExtendBetaProgram(program.id, endsAt),
        'Failed to extend program'
      ),
    onSuccess: () => {
      setExtendDate(null)
      queryClient.invalidateQueries({ queryKey: ['admin-beta-programs'] })
    },
  })
  const pickedEnd =
    extendDate !== null && program.ends_at != null
      ? extendedEndMs(extendDate, program.ends_at, now)
      : null

  return (
    <Card data-program={program.id}>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <CardTitle className="text-lg break-words">{program.name}</CardTitle>
          <p className="mt-1 text-xs text-muted-foreground">
            {/* An older API response has no amount; show none, not zero. */}
            {program.join_credits !== undefined && (
              <>{program.join_credits.toLocaleString()} join credits · </>
            )}
            {joinCreditsExpiryLabel(program.join_credits_expiry)} · Created{' '}
            {date(program.created_at)}
            {program.ended_at === null && <> · Running</>}
            {program.ends_at != null && <> · Ends {date(program.ends_at)}</>}
            {program.ended_at !== null && (
              <> · Ended {date(program.ended_at)}</>
            )}
            {archived && <> · Archived</>}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {extendable && extendDate === null && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => setExtendDate('')}
            >
              Extend
            </Button>
          )}
          {program.archived_at !== undefined && (ended || archived) && (
            <Button
              size="sm"
              variant="outline"
              disabled={archivePending}
              onClick={onArchive}
            >
              {archived ? 'Restore' : 'Archive'}
            </Button>
          )}
          {!archived && !ended && !confirmingEnd && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => setConfirmingEnd(true)}
            >
              End program
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent className="space-y-6">
        {extendable && extendDate !== null && program.ends_at != null && (
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              // Revalidate against the clock now: the card may have stayed
              // open past its end or past midnight.
              const submitNow = new Date()
              const ms = extendedEndMs(
                extendDate,
                program.ends_at as number,
                submitNow
              )
              if (canExtend(program, submitNow) && ms !== null)
                extend.mutate(ms)
            }}
          >
            <div className="w-44 space-y-1">
              <Label htmlFor={`beta-${program.id}-extend`}>New end date</Label>
              <Input
                id={`beta-${program.id}-extend`}
                type="date"
                min={toLocalISODate(new Date(program.ends_at))}
                max={endDateRange(now).max}
                required
                value={extendDate}
                onChange={(e) => setExtendDate(e.target.value)}
              />
            </div>
            <Button
              type="submit"
              size="sm"
              variant="brand"
              disabled={extend.isPending || pickedEnd === null}
            >
              {extend.isPending ? 'Saving…' : 'Save end date'}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                setExtendDate(null)
                extend.reset()
              }}
            >
              Cancel
            </Button>
          </form>
        )}
        {extend.error && (
          <p role="alert" className="text-sm text-destructive">
            {(extend.error as Error).message}
          </p>
        )}
        {!archived && confirmingEnd && (
          <Confirm
            label={`End ${program.name}`}
            message="End this program? Its active members lose their membership and its links stop working."
            confirmLabel="Confirm end"
            pending={end.isPending}
            onConfirm={() => end.mutate()}
            onCancel={() => {
              setConfirmingEnd(false)
              end.reset()
            }}
          />
        )}
        {end.error && (
          <p role="alert" className="text-sm text-destructive">
            {(end.error as Error).message}
          </p>
        )}
        {archiveError && (
          <p role="alert" className="text-sm text-destructive">
            {archiveError}
          </p>
        )}
        <LinksSection program={program} />
        <MembersSection program={program} />
      </CardContent>
    </Card>
  )
}

// The in-page confirmation for a destructive action (as /admin/ai-words).
function Confirm({
  label,
  message,
  confirmLabel,
  pending,
  onConfirm,
  onCancel,
}: {
  label: string
  message: string
  confirmLabel: string
  pending: boolean
  onConfirm: () => void
  onCancel: () => void
}) {
  return (
    <div
      role="alertdialog"
      aria-label={label}
      className="space-y-2 rounded-md border border-warning bg-warning-muted px-3 py-2 text-sm text-warning-foreground"
    >
      <p>{message}</p>
      <div className="flex gap-2">
        <Button
          size="sm"
          variant="destructive"
          disabled={pending}
          onClick={onConfirm}
        >
          {confirmLabel}
        </Button>
        <Button size="sm" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  )
}

function LinksSection({ program }: { program: AdminBetaProgram }) {
  const queryClient = useQueryClient()
  const key = ['admin-beta-links', program.id]
  const [maxClaims, setMaxClaims] = useState('1')
  const [email, setEmail] = useState('')
  const [expires, setExpires] = useState('')
  const [formError, setFormError] = useState<string | null>(null)
  const [copied, setCopied] = useState<number | null>(null)
  const [copyError, setCopyError] = useState<string | null>(null)

  const links = useQuery({
    queryKey: key,
    queryFn: async () =>
      unwrap(
        await apiService.adminListBetaLinks(program.id),
        'Failed to load links'
      ).links,
  })

  const create = useMutation({
    mutationFn: async (body: BetaLinkInput) =>
      unwrap(
        await apiService.adminCreateBetaLink(program.id, body),
        'Failed to create link'
      ),
    onSuccess: () => {
      setEmail('')
      setExpires('')
      queryClient.invalidateQueries({ queryKey: key })
    },
  })

  const revoke = useMutation({
    mutationFn: async (id: number) =>
      unwrap(await apiService.adminRevokeBetaLink(id), 'Failed to revoke link'),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: key }),
  })

  const submit = () => {
    const n = Number(maxClaims)
    if (!Number.isInteger(n) || n < MIN_CLAIMS || n > MAX_CLAIMS) {
      setFormError(`Claim limit must be a whole number between 1 and 1000.`)
      return
    }
    const body: BetaLinkInput = { max_claims: n }
    if (email.trim()) body.allowed_email = email.trim()
    if (expires) {
      const t = new Date(expires).getTime()
      if (Number.isNaN(t)) {
        setFormError('Expiry is not a valid date.')
        return
      }
      body.expires_at = t
    }
    setFormError(null)
    create.mutate(body)
  }

  const joinUrl = (l: BetaLink) => `${window.location.origin}/join/${l.token}`

  const copy = async (l: BetaLink) => {
    try {
      await navigator.clipboard.writeText(joinUrl(l))
      setCopyError(null)
      setCopied(l.id)
    } catch {
      setCopied(null)
      setCopyError('Could not copy. Select the link and copy it by hand.')
    }
  }

  const error =
    formError ?? copyError ?? (create.error ?? revoke.error)?.message ?? null
  const id = `beta-${program.id}`

  return (
    <section aria-label="Invite links" className="space-y-3">
      <h3 className="text-sm font-semibold">Invite links</h3>
      {links.isLoading && (
        <p className="text-sm text-muted-foreground">Loading…</p>
      )}
      {links.error && (
        <p role="alert" className="text-sm text-destructive">
          {(links.error as Error).message}
        </p>
      )}
      {links.data?.length === 0 && (
        <p className="text-sm text-muted-foreground">No invite links yet.</p>
      )}
      <ul className="divide-y">
        {links.data?.map((l) => (
          <li
            key={l.id}
            className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"
          >
            <div className="min-w-0">
              <span className="font-medium">{l.state}</span>
              <span className="ml-2 text-muted-foreground">
                {l.claim_count} / {l.max_claims} claimed
              </span>
              <p className="break-all text-xs text-muted-foreground select-all">
                {joinUrl(l)}
              </p>
              {l.allowed_email && (
                <p className="break-all text-xs text-muted-foreground">
                  Only {l.allowed_email}
                </p>
              )}
              {l.expires_at !== null && (
                <p className="text-xs text-muted-foreground">
                  Expires {new Date(l.expires_at).toLocaleString()}
                </p>
              )}
            </div>
            <div className="flex shrink-0 gap-2">
              <Button size="sm" variant="outline" onClick={() => copy(l)}>
                Copy link
              </Button>
              {copied === l.id && (
                <span className="self-center text-xs text-muted-foreground">
                  Copied
                </span>
              )}
              {program.archived_at == null && l.revoked_at === null && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={revoke.isPending}
                  onClick={() => revoke.mutate(l.id)}
                >
                  Revoke
                </Button>
              )}
            </div>
          </li>
        ))}
      </ul>

      {program.archived_at == null && program.ended_at === null && (
        <form
          className="grid gap-3 sm:grid-cols-3"
          onSubmit={(e) => {
            e.preventDefault()
            submit()
          }}
        >
          <div className="space-y-1">
            <Label htmlFor={`${id}-max`}>Claim limit</Label>
            <Input
              id={`${id}-max`}
              inputMode="numeric"
              value={maxClaims}
              onChange={(e) => setMaxClaims(e.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor={`${id}-email`}>Allowed email (optional)</Label>
            <Input
              id={`${id}-email`}
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor={`${id}-expires`}>Expires at (optional)</Label>
            <Input
              id={`${id}-expires`}
              type="datetime-local"
              value={expires}
              onChange={(e) => setExpires(e.target.value)}
            />
          </div>
          <div className="sm:col-span-3">
            <Button
              type="submit"
              size="sm"
              variant="brand"
              disabled={create.isPending}
            >
              {create.isPending ? 'Creating…' : 'Create link'}
            </Button>
          </div>
        </form>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </section>
  )
}

function MembersSection({ program }: { program: AdminBetaProgram }) {
  const queryClient = useQueryClient()
  const key = ['admin-beta-members', program.id]
  const [removing, setRemoving] = useState<BetaMember | null>(null)

  const members = useQuery({
    queryKey: key,
    queryFn: async () =>
      unwrap(
        await apiService.adminListBetaMembers(program.id),
        'Failed to load members'
      ).members,
  })

  const remove = useMutation({
    mutationFn: async (id: number) =>
      unwrap(
        await apiService.adminRemoveBetaMember(id),
        'Failed to remove member'
      ),
    onSuccess: () => {
      setRemoving(null)
      queryClient.invalidateQueries({ queryKey: key })
    },
  })

  return (
    <section aria-label="Members" className="space-y-3">
      <h3 className="text-sm font-semibold">Members</h3>
      {members.isLoading && (
        <p className="text-sm text-muted-foreground">Loading…</p>
      )}
      {members.error && (
        <p role="alert" className="text-sm text-destructive">
          {(members.error as Error).message}
        </p>
      )}
      {members.data?.length === 0 && (
        <p className="text-sm text-muted-foreground">No members yet.</p>
      )}
      <ul className="divide-y">
        {members.data?.map((m) => (
          <li
            key={m.id}
            className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"
          >
            <div className="min-w-0">
              <p className="break-all font-medium">{m.email}</p>
              <p className="text-xs text-muted-foreground">
                Joined {date(m.started_at)} ·{' '}
                {m.credits_granted.toLocaleString('en-US')} credits
              </p>
              {m.ended_at !== null && (
                <p className="text-xs text-muted-foreground">
                  Ended {date(m.ended_at)}
                  {m.end_reason && ` (${m.end_reason})`}
                </p>
              )}
            </div>
            {program.archived_at == null &&
              m.ended_at === null &&
              removing?.id !== m.id && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setRemoving(m)}
                >
                  Remove
                </Button>
              )}
            {program.archived_at == null && removing?.id === m.id && (
              <div className="basis-full">
                <Confirm
                  label={`Remove ${m.email}`}
                  message="Remove this member from the program? Credits already granted stay on their account."
                  confirmLabel="Confirm remove"
                  pending={remove.isPending}
                  onConfirm={() => remove.mutate(m.id)}
                  onCancel={() => {
                    setRemoving(null)
                    remove.reset()
                  }}
                />
              </div>
            )}
          </li>
        ))}
      </ul>
      {remove.error && (
        <p role="alert" className="text-sm text-destructive">
          {(remove.error as Error).message}
        </p>
      )}
    </section>
  )
}
