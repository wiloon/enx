'use client'

import { useRef, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Label } from '@/components/ui/label'
import { apiService } from '@/services/api'
import { RephraseData } from '@/types'
import PageHeader from '@/components/app/PageHeader'

const MAX_CHARS = 200

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={async () => {
        await navigator.clipboard.writeText(text)
        setCopied(true)
        setTimeout(() => setCopied(false), 1500)
      }}
    >
      {copied ? 'Copied' : 'Copy'}
    </Button>
  )
}

export default function RephrasePage() {
  const [input, setInput] = useState('')
  const inputRef = useRef<HTMLTextAreaElement>(null)

  const mutation = useMutation<RephraseData, Error, string>({
    mutationFn: async (text: string) => {
      const response = await apiService.rephrase(text)
      if (!response.success || !response.data) {
        throw new Error(response.error || 'Rephrase failed')
      }
      return response.data
    },
  })

  // Count Unicode code points, matching the backend's rune-based cap.
  const charCount = [...input].length
  const nearLimit = charCount >= MAX_CHARS * 0.9
  const tooLong = charCount > MAX_CHARS
  const canSubmit = input.trim().length > 0 && !tooLong && !mutation.isPending
  const canClear = input.length > 0 || mutation.isSuccess || mutation.isError

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (canSubmit) mutation.mutate(input.trim())
  }

  // Wipe the box and the previous result so the next sentence starts clean.
  const handleClear = () => {
    setInput('')
    mutation.reset()
    inputRef.current?.focus()
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // Skip Enter/Escape presses that are confirming or dismissing an IME
    // candidate (e.g. pinyin), not acting on the form.
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      if (canSubmit) mutation.mutate(input.trim())
    }
    if (e.key === 'Escape' && canClear) {
      e.preventDefault()
      handleClear()
    }
  }

  // Once a result is showing, the box still holds the sentence we just
  // rephrased -- select it all on focus so the next keystroke replaces it
  // without a manual Cmd+A or backspacing.
  const handleFocus = (e: React.FocusEvent<HTMLTextAreaElement>) => {
    if (mutation.isSuccess && input.trim() === mutation.variables) {
      e.currentTarget.select()
    }
  }

  const result = mutation.data

  return (
    <div className="container mx-auto max-w-2xl space-y-4 p-6 md:p-8">
      <PageHeader
        title="Rephrase"
        description="Turn Chinese or rough English into idiomatic workplace English."
      />
      <Card>
        <CardContent className="space-y-6">
          <form onSubmit={handleSubmit} className="space-y-2">
            <Label htmlFor="rephrase-input">
              Type in Chinese or rough English
            </Label>
            <textarea
              id="rephrase-input"
              ref={inputRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              onFocus={handleFocus}
              rows={4}
              placeholder="What do you want to say?"
              className="w-full rounded-md border border-input bg-transparent px-3 py-2 text-base shadow-xs outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
            <div className="flex items-center justify-between">
              {nearLimit && (
                <span
                  className={`text-xs ${tooLong ? 'text-destructive' : 'text-muted-foreground'}`}
                >
                  {charCount} / {MAX_CHARS}
                </span>
              )}
              <div className="ml-auto flex items-center gap-2">
                {canClear && (
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={handleClear}
                    title="Clear (Esc)"
                  >
                    Clear
                  </Button>
                )}
                <Button type="submit" disabled={!canSubmit}>
                  {mutation.isPending ? 'Rephrasing…' : 'Rephrase'}
                </Button>
              </div>
            </div>
          </form>

          {mutation.isError && (
            <div className="text-sm text-destructive">
              {mutation.error.message}
            </div>
          )}

          {result && (
            <div className="space-y-6">
              <div className="space-y-2">
                <div className="flex items-start justify-between gap-3">
                  <p className="text-lg font-medium">{result.idiomatic}</p>
                  <CopyButton text={result.idiomatic} />
                </div>
              </div>

              {result.alternatives.length > 0 && (
                <div className="space-y-3">
                  <h3 className="text-sm font-semibold text-foreground">
                    Alternatives
                  </h3>
                  {result.alternatives.map((alt, i) => (
                    <div
                      key={i}
                      className="flex items-start justify-between gap-3"
                    >
                      <div className="space-y-1">
                        <Badge variant="secondary">{alt.register}</Badge>
                        <p>{alt.text}</p>
                      </div>
                      <CopyButton text={alt.text} />
                    </div>
                  ))}
                </div>
              )}

              {result.notes.length > 0 && (
                <div className="space-y-2">
                  <h3 className="text-sm font-semibold text-foreground">
                    Notes
                  </h3>
                  <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
                    {result.notes.map((note, i) => (
                      <li key={i}>{note}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
