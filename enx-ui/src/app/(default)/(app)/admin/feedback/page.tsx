'use client'

import Link from 'next/link'
import { useState } from 'react'
import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import PageHeader from '@/components/app/PageHeader'
import { apiService } from '@/services/api'
import type {
  AdminFeedback,
  ArticleChoiceGroup,
  FeedbackKind,
  FeedbackStatus,
} from '@/types'
import { unwrap } from '@/lib/apiResult'

const PAGE_SIZE = 100

type View = 'records' | 'article-choice-groups'

const VIEWS: { value: View; label: string }[] = [
  { value: 'records', label: 'Records' },
  { value: 'article-choice-groups', label: 'Article choice groups' },
]

const KINDS: { value: FeedbackKind | ''; label: string }[] = [
  { value: '', label: 'All kinds' },
  { value: 'page_report', label: 'Page report' },
  { value: 'text', label: 'Text' },
  { value: 'article_choice', label: 'Article choice' },
  { value: 'definition', label: 'Definition' },
]

const STATUSES: { value: FeedbackStatus | ''; label: string }[] = [
  { value: '', label: 'All statuses' },
  { value: 'new', label: 'New' },
  { value: 'resolved', label: 'Resolved' },
]

function kindLabel(kind: FeedbackKind): string {
  return KINDS.find((k) => k.value === kind)?.label ?? kind
}

function formatWhen(ms: number): string {
  if (!ms) return '—'
  return new Date(ms)
    .toISOString()
    .replace('T', ' ')
    .replace(/\.\d+Z$/, ' UTC')
}

// "key: value · key: value" for a JSON object of scalar fields.
function fields(obj: Record<string, unknown>): string {
  return Object.entries(obj)
    .filter(([, v]) => v !== '' && v != null)
    .map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`)
    .join(' · ')
}

const selectClass =
  'h-9 rounded-md border border-input bg-background px-2 text-sm text-foreground cursor-pointer transition-colors hover:border-foreground/40 active:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'

// The feedback queue (ADR-076 Decision 7-8): everything users sent, newest
// first, filtered on the server. Resolving keeps the record. Article choices
// can also be seen grouped by host + selector (ADR-073), the rule candidates
// for #710; nothing becomes a rule from here.
export default function AdminFeedbackPage() {
  const [view, setView] = useState<View>('records')
  const [kind, setKind] = useState<FeedbackKind | ''>('')
  const [status, setStatus] = useState<FeedbackStatus | ''>('')
  // Offsets of the pages before this one, so Previous can step back.
  const [offsets, setOffsets] = useState<number[]>([0])

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-6 md:p-8">
      <PageHeader
        title="Feedback"
        description="What users sent: page reports and more. Cleaned URL only — no page content. Newest first."
      />

      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2 text-sm text-muted-foreground">
          View
          <select
            value={view}
            onChange={(e) => {
              setView(e.target.value as View)
              setOffsets([0])
            }}
            className={selectClass}
          >
            {VIEWS.map((v) => (
              <option key={v.value} value={v.value}>
                {v.label}
              </option>
            ))}
          </select>
        </label>
        {view === 'records' && (
          <label className="flex items-center gap-2 text-sm text-muted-foreground">
            Kind
            <select
              value={kind}
              onChange={(e) => {
                setKind(e.target.value as FeedbackKind | '')
                setOffsets([0])
              }}
              className={selectClass}
            >
              {KINDS.map((k) => (
                <option key={k.value} value={k.value}>
                  {k.label}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="flex items-center gap-2 text-sm text-muted-foreground">
          Status
          <select
            value={status}
            onChange={(e) => {
              setStatus(e.target.value as FeedbackStatus | '')
              setOffsets([0])
            }}
            className={selectClass}
          >
            {STATUSES.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      {view === 'records' ? (
        <FeedbackRecords
          kind={kind}
          status={status}
          offsets={offsets}
          setOffsets={setOffsets}
        />
      ) : (
        <ArticleChoiceGroups
          status={status}
          offsets={offsets}
          setOffsets={setOffsets}
        />
      )}
    </div>
  )
}

type Paging = {
  offsets: number[]
  setOffsets: (offsets: number[]) => void
}

function FeedbackRecords({
  kind,
  status,
  offsets,
  setOffsets,
}: Paging & { kind: FeedbackKind | ''; status: FeedbackStatus | '' }) {
  const offset = offsets[offsets.length - 1]
  const query = useQuery({
    queryKey: ['admin-feedback', kind, status, offset],
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const resp = await apiService.adminListFeedback({
        kind,
        status,
        limit: PAGE_SIZE,
        offset,
      })
      return unwrap(resp, 'Failed to load feedback')
    },
  })

  const nextOffset = query.data?.nextOffset ?? null
  const rows = query.data?.feedback ?? []

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">
          {query.isLoading
            ? 'Loading…'
            : query.isError
              ? 'Could not load'
              : `Records ${rows.length === 0 ? 0 : offset + 1}–${offset + rows.length}`}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {query.isError && (
          <p role="alert" className="text-sm text-destructive">
            {(query.error as Error).message}
          </p>
        )}
        {query.isSuccess && rows.length === 0 && (
          <p className="text-sm text-muted-foreground">No feedback matches.</p>
        )}
        {rows.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b text-muted-foreground">
                  <th className="py-2 pr-3 font-medium">When</th>
                  <th className="py-2 pr-3 font-medium">Kind</th>
                  <th className="py-2 pr-3 font-medium">User</th>
                  <th className="py-2 pr-3 font-medium">Page</th>
                  <th className="py-2 pr-3 font-medium">Details</th>
                  <th className="py-2 font-medium">Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((f) => (
                  <FeedbackRow key={f.id} record={f} />
                ))}
              </tbody>
            </table>
          </div>
        )}
        {query.isSuccess && (
          <Pager
            offsets={offsets}
            setOffsets={setOffsets}
            nextOffset={nextOffset}
          />
        )}
      </CardContent>
    </Card>
  )
}

function ArticleChoiceGroups({
  status,
  offsets,
  setOffsets,
}: Paging & { status: FeedbackStatus | '' }) {
  const offset = offsets[offsets.length - 1]
  const query = useQuery({
    queryKey: ['admin-article-choice-groups', status, offset],
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const resp = await apiService.adminListArticleChoiceGroups({
        status,
        limit: PAGE_SIZE,
        offset,
      })
      return unwrap(resp, 'Failed to load article choices')
    },
  })

  const nextOffset = query.data?.nextOffset ?? null
  const groups = query.data?.groups ?? []

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">
          {query.isLoading
            ? 'Loading…'
            : query.isError
              ? 'Could not load'
              : `Groups ${groups.length === 0 ? 0 : offset + 1}–${offset + groups.length}`}
        </CardTitle>
        <p className="text-sm text-muted-foreground">
          Article choices by host and selector, most chosen first. Each user
          counts once per group.
        </p>
      </CardHeader>
      <CardContent className="space-y-4">
        {query.isError && (
          <p role="alert" className="text-sm text-destructive">
            {(query.error as Error).message}
          </p>
        )}
        {query.isSuccess && groups.length === 0 && (
          <p className="text-sm text-muted-foreground">
            No article choices match.
          </p>
        )}
        {groups.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b text-muted-foreground">
                  <th className="py-2 pr-3 font-medium">Host</th>
                  <th className="py-2 pr-3 font-medium">Selector</th>
                  <th className="py-2 pr-3 font-medium">Users</th>
                  <th className="py-2 pr-3 font-medium">Sample page</th>
                  <th className="py-2 font-medium">Status</th>
                </tr>
              </thead>
              <tbody>
                {groups.map((g) => (
                  <ArticleChoiceGroupRow
                    key={`${g.host}\n${g.selector}`}
                    group={g}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}
        {query.isSuccess && (
          <Pager
            offsets={offsets}
            setOffsets={setOffsets}
            nextOffset={nextOffset}
          />
        )}
      </CardContent>
    </Card>
  )
}

function Pager({
  offsets,
  setOffsets,
  nextOffset,
}: Paging & { nextOffset: number | null }) {
  if (offsets.length === 1 && nextOffset === null) return null
  return (
    <div className="flex justify-end gap-2">
      <Button
        variant="outline"
        size="sm"
        disabled={offsets.length === 1}
        onClick={() => setOffsets(offsets.slice(0, -1))}
      >
        Previous
      </Button>
      <Button
        variant="outline"
        size="sm"
        disabled={nextOffset === null}
        onClick={() =>
          nextOffset !== null && setOffsets([...offsets, nextOffset])
        }
      >
        Next
      </Button>
    </div>
  )
}

function ArticleChoiceGroupRow({ group: g }: { group: ArticleChoiceGroup }) {
  const queryClient = useQueryClient()
  const resolve = useMutation({
    mutationFn: async () => {
      const resp = await apiService.adminResolveArticleChoiceGroup(
        g.host,
        g.selector
      )
      if (resp.success && resp.data?.success) return resp.data
      throw new Error(resp.error || 'Could not resolve')
    },
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({
          queryKey: ['admin-article-choice-groups'],
        }),
        queryClient.invalidateQueries({ queryKey: ['admin-feedback'] }),
      ]),
  })

  return (
    <tr className="border-b border-border/60 align-top">
      <td className="py-2 pr-3 min-w-32 break-all font-mono text-xs">
        {g.host}
      </td>
      <td className="py-2 pr-3 min-w-40 break-all font-mono text-xs whitespace-pre-wrap">
        {g.selector}
      </td>
      <td className="py-2 pr-3 whitespace-nowrap">{g.count}</td>
      <td className="py-2 pr-3 min-w-48 break-all font-mono text-xs">
        {g.sampleUrl || '—'}
      </td>
      <td className="py-2 whitespace-nowrap">
        <div className="space-y-1">
          <Button
            variant="outline"
            size="sm"
            disabled={resolve.isPending}
            onClick={() => resolve.mutate()}
          >
            {resolve.isPending ? 'Resolving…' : `Resolve all ${g.total}`}
          </Button>
          {resolve.isError && (
            <p role="alert" className="text-xs text-destructive">
              {(resolve.error as Error).message}
            </p>
          )}
        </div>
      </td>
    </tr>
  )
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : ''
}

// A definition report's snapshot as labelled fields (ADR-076 Decision 9). The
// snapshot keeps its line breaks and wraps inside 24rem; the link opens the
// word in the dictionary admin, whether or not the record has a wordId.
function DefinitionDetails({ details }: { details: Record<string, unknown> }) {
  const word = str(details.word)
  const rows: [string, string, string][] = [
    ['Word', 'definition-word', word],
    ['Origin', 'definition-origin', str(details.origin)],
    [
      'Explanation language',
      'definition-language',
      str(details.explanationLanguage),
    ],
    ['Category', 'definition-category', str(details.category)],
  ]
  return (
    <div className="space-y-1">
      {rows.map(([label, testId, value]) => (
        <p key={testId} data-testid={testId} className="font-mono">
          <span className="text-muted-foreground">{label}: </span>
          {value}
        </p>
      ))}
      <p
        data-testid="definition-snapshot"
        className="font-mono whitespace-pre-wrap break-words max-w-sm"
      >
        {str(details.definition)}
      </p>
      <Link
        href={`/admin/dictionary?word=${encodeURIComponent(word)}`}
        className="inline-block hover:underline active:opacity-70 focus-visible:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm"
      >
        Open in dictionary admin
      </Link>
    </div>
  )
}

function FeedbackRow({ record: f }: { record: AdminFeedback }) {
  const queryClient = useQueryClient()
  const resolve = useMutation({
    mutationFn: async () => {
      const resp = await apiService.adminResolveFeedback(f.id)
      if (resp.success && resp.data?.success) return resp.data
      throw new Error(resp.error || 'Could not resolve')
    },
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: ['admin-feedback'] }),
  })
  const details = fields(f.details)
  const context = fields(f.context)

  return (
    <tr className="border-b border-border/60 align-top">
      <td className="py-2 pr-3 whitespace-nowrap font-mono text-xs">
        {formatWhen(f.createdAt)}
      </td>
      <td className="py-2 pr-3 whitespace-nowrap">{kindLabel(f.kind)}</td>
      <td className="py-2 pr-3 max-w-32 break-all font-mono text-xs">
        <Link
          href={`/admin/users/${f.userId}`}
          className="hover:underline active:opacity-70 focus-visible:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm"
        >
          {f.userId}
        </Link>
      </td>
      <td className="py-2 pr-3 min-w-48 break-all font-mono text-xs">
        {f.url || '—'}
      </td>
      <td className="py-2 pr-3 min-w-40 space-y-1 text-xs">
        {f.text && <p className="whitespace-pre-wrap">{f.text}</p>}
        {f.kind === 'definition' ? (
          <DefinitionDetails details={f.details} />
        ) : (
          details && <p className="font-mono">{details}</p>
        )}
        {context && (
          <p className="font-mono text-muted-foreground">{context}</p>
        )}
      </td>
      <td className="py-2 whitespace-nowrap">
        {f.status === 'resolved' ? (
          <Badge variant="outline">Resolved</Badge>
        ) : (
          <div className="space-y-1">
            <Button
              variant="outline"
              size="sm"
              disabled={resolve.isPending}
              onClick={() => resolve.mutate()}
            >
              {resolve.isPending ? 'Resolving…' : 'Resolve'}
            </Button>
            {resolve.isError && (
              <p role="alert" className="text-xs text-destructive">
                {(resolve.error as Error).message}
              </p>
            )}
          </div>
        )}
      </td>
    </tr>
  )
}
