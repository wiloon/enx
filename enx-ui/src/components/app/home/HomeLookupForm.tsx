'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Search } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { lookupHref, stashLookupHandoff } from '@/lib/lookupHandoff'

// Header word-lookup entry for returning users on Home: submits into /lookup
// via a one-time handoff so Home shows no inline result and keeps no solid
// brand button in the header.
export default function HomeLookupForm() {
  const [word, setWord] = useState('')
  const router = useRouter()

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    const trimmed = word.trim()
    if (!trimmed) return
    const token = stashLookupHandoff(trimmed)
    router.push(lookupHref(trimmed, token ?? undefined))
  }

  return (
    <form onSubmit={handleSubmit} className="relative w-64 max-w-full">
      <Label htmlFor="home-word-lookup" className="sr-only">
        Look up a word
      </Label>
      <Search
        className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
        aria-hidden="true"
      />
      <Input
        id="home-word-lookup"
        type="search"
        value={word}
        onChange={(e) => setWord(e.target.value)}
        placeholder="Look up a word…"
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        className="h-9 pl-9"
      />
    </form>
  )
}
