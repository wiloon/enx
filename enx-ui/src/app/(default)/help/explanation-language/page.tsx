import type { Metadata } from 'next'
import Link from 'next/link'
import HelpScreenshot from '@/components/help/HelpScreenshot'
import { currentUiDefaultLanguage } from '@/lib/runtimeEnv'
import { SITE } from '@/lib/site'
import { hrefInUiLanguage } from '@/lib/uiLanguage'

export const metadata: Metadata = {
  title: `Explanation language — ${SITE.name}`,
}

export default function ExplanationLanguageHelpPage() {
  return (
    <article className="space-y-8">
      <header className="space-y-3">
        <h1 className="text-3xl font-bold tracking-tight">
          Switch explanations between Chinese and English
        </h1>
        <p className="text-lg text-muted-foreground">
          Choose whether {SITE.name} explains words in Chinese or in plain
          English.
        </p>
      </header>
      <section aria-labelledby="setting" className="space-y-4">
        <h2 id="setting" className="text-xl font-semibold">
          What the explanation language is
        </h2>
        <p>
          The explanation language is an account setting. Sign in to save your
          choice.
        </p>
        <p>
          The first value is set once, from your browser language the first time
          the account is used: Chinese for a Chinese browser, English otherwise.
        </p>
      </section>
      <section aria-labelledby="change" className="space-y-4">
        <h2 id="change" className="text-xl font-semibold">
          Save a language for your account
        </h2>
        <p>
          On the website, sign in and open{' '}
          <Link href="/settings">Settings</Link>. Under{' '}
          <strong>Explanations</strong>, choose an{' '}
          <strong>Explanation language</strong>. Your choice is saved to your
          account.
        </p>
        <HelpScreenshot
          file="explanation-language/settings-dropdown.png"
          caption="The Explanations card on the Settings page with the Explanation language dropdown."
        />
      </section>
      <section aria-labelledby="switch" className="space-y-4">
        <h2 id="switch" className="text-xl font-semibold">
          Try another language in Word Lookup
        </h2>
        <p>
          On <Link href="/lookup">Word Lookup</Link>, look up a word. When the{' '}
          <strong>中 / EN</strong> switch is shown, it re-reads the word in the
          selected language for your current visit. Your saved setting stays the
          same.
        </p>
        <p>
          To keep the language from the displayed definition, choose{' '}
          <strong>Always explain in English</strong> or{' '}
          <strong>Always explain in Chinese</strong> when that button appears.
        </p>
        <HelpScreenshot
          file="explanation-language/lookup-switch.png"
          caption="Word Lookup showing the English definition and the option to save English as your explanation language."
        />
      </section>
      <section aria-labelledby="cards" className="space-y-4">
        <h2 id="cards" className="text-xl font-semibold">
          How the Chrome Web Store extension uses your choice
        </h2>
        <p>
          In the side panel, your next request for a sentence translation or an
          in-context explanation uses your saved language. You can stay signed
          in when you change it. Existing side panel cards keep the text they
          already show.
        </p>
        <p>
          The word popover only displays Chinese definitions. With English
          selected, a new word lookup shows no definition. A previously
          looked-up word may still show its Chinese definition from the cache.
        </p>
      </section>
      <section aria-labelledby="source" className="space-y-4">
        <h2 id="source" className="text-xl font-semibold">
          Dictionary source
        </h2>
        <p>
          English definitions come from Wiktionary; see{' '}
          <Link
            href={hrefInUiLanguage(
              '/data-sources',
              'en',
              currentUiDefaultLanguage()
            )}
          >
            Data sources
          </Link>{' '}
          for the attribution.
        </p>
      </section>
    </article>
  )
}
