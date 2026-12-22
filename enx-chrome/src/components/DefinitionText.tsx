import type { MouseEventHandler } from 'react'
import { normalizePos, splitDefinition } from '@/lib/definitionParts'

function PosBadge({ text, matched }: { text: string; matched: boolean }) {
  return (
    <span
      data-testid="definition-pos"
      className={`rounded-sm px-1 py-0.5 text-[10px] font-medium ${matched ? 'bg-brand-muted text-brand' : 'bg-muted text-muted-foreground'}`}
    >
      {normalizePos(text)}
    </span>
  )
}

export function DefinitionText({
  text,
  pos,
  matched = false,
  onTextMouseUp,
}: {
  text: string
  pos?: string
  matched?: boolean
  onTextMouseUp?: MouseEventHandler<HTMLElement>
}) {
  if (pos !== undefined) {
    return (
      <>
        {pos.trim() && (
          <>
            <PosBadge text={pos} matched={matched} />{' '}
          </>
        )}
        <span
          onMouseUp={onTextMouseUp}
          className={matched && !pos.trim() ? 'text-brand' : undefined}
        >
          {text}
        </span>
      </>
    )
  }
  const parts = splitDefinition(text)
  const highlightText = matched && !parts.some(part => part.partOfSpeech)
  return (
    <span
      onMouseUp={onTextMouseUp}
      className={highlightText ? 'text-brand' : undefined}
    >
      {parts.map((part, index) =>
        part.partOfSpeech ? (
          <PosBadge key={index} text={part.text} matched={matched} />
        ) : (
          part.text
        )
      )}
    </span>
  )
}
