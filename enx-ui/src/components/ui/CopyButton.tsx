'use client'

import { Check, Copy } from 'lucide-react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'

export default function CopyButton({
  text,
  label,
  idle,
}: {
  text: string
  label: string
  idle?: string
}) {
  const [copiedText, setCopiedText] = useState<string>()
  const copied = copiedText === text

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedText(text)
    } catch (err) {
      console.info('Copy failed:', err)
    }
  }

  if (idle) {
    return (
      <Button variant="outline" aria-label={label} onClick={copy}>
        {copied ? 'Copied' : idle}
      </Button>
    )
  }

  const Icon = copied ? Check : Copy
  return (
    <Button
      variant="ghost"
      size="icon"
      aria-label={label}
      title={copied ? 'Copied' : label}
      onClick={copy}
    >
      <Icon aria-hidden="true" />
    </Button>
  )
}
