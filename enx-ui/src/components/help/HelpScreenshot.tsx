import Image from 'next/image'

const publishedScreenshots: Record<
  string,
  { alt: string; width: number; height: number } | undefined
> = {
  'get-started/word-lookup.png': {
    alt: 'Catglish word popover showing the Chinese definition of reliable beside the sample article.',
    width: 573,
    height: 188,
  },
  'explanation-language/settings-dropdown.png': {
    alt: 'Settings Explanations card with Chinese selected in the Explanation language dropdown.',
    width: 704,
    height: 168,
  },
  'explanation-language/lookup-switch.png': {
    alt: 'Word Lookup with EN selected in the 中 / EN switch and the Always explain in English button above the definition.',
    width: 624,
    height: 406,
  },
}

export default function HelpScreenshot({
  file,
  caption,
}: {
  file: string
  caption: string
}) {
  const screenshot = publishedScreenshots[file]
  return (
    <figure data-screenshot={file} className="space-y-2">
      {screenshot ? (
        <Image
          src={`/help/${file}`}
          alt={screenshot.alt}
          width={screenshot.width}
          height={screenshot.height}
          unoptimized
          className="h-auto max-w-full rounded-xl border border-border"
        />
      ) : (
        <div className="flex min-h-40 items-center justify-center rounded-xl border border-dashed border-brand/40 bg-brand/5 p-6 text-center text-sm text-muted-foreground sm:min-h-56">
          Screenshot coming soon: {caption}
        </div>
      )}
      <figcaption className="text-sm text-muted-foreground">
        {caption}
      </figcaption>
    </figure>
  )
}
