import type { Metadata } from 'next'
import Link from 'next/link'
import HelpScreenshot from '@/components/help/HelpScreenshot'
import { currentUiDefaultLanguage } from '@/lib/runtimeEnv'
import { SITE } from '@/lib/site'
import { hrefInUiLanguage } from '@/lib/uiLanguage'

export const metadata: Metadata = {
  title: `Explanation language — ${SITE.name}`,
}

// Written from ADR-129 (setting and switch) and ADR-133, 135, 137 and 139
// (what English mode changes). Word Lookup and the Word List miss behaviour is
// deliberately not described here.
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
          The explanation language is one account setting. It is saved on the
          server and shared by the website and the extension, so it needs a
          signed-in account.
        </p>
        <p>
          The first value is set once, from your browser language the first time
          the account is used: Chinese for a Chinese browser, English otherwise.
        </p>
      </section>
      <section aria-labelledby="change" className="space-y-4">
        <h2 id="change" className="text-xl font-semibold">
          Where to change it
        </h2>
        <ul className="list-disc space-y-3 pl-5">
          <li>
            In the word popover and on Word Lookup (<code>/lookup</code>),
            switch with <strong>中 / EN</strong>, then choose{' '}
            <strong>Always explain in English</strong> or{' '}
            <strong>Always explain in Chinese</strong> to save it.
          </li>
          <li>
            In the extension’s Options page, under <strong>Explanations</strong>
            , set <strong>Explanation language</strong>.
          </li>
          <li>
            On the website’s <Link href="/settings">Settings</Link> page, under{' '}
            <strong>Explanations</strong>, set{' '}
            <strong>Explanation language</strong>.
          </li>
        </ul>
        <HelpScreenshot
          file="explanation-language/popover-switch.png"
          caption="A word popover after switching with 中 / EN, with Always explain in English shown."
        />
        <HelpScreenshot
          file="explanation-language/settings-dropdown.png"
          caption="The Explanations card on the Settings page with the Explanation language dropdown."
        />
      </section>
      <section aria-labelledby="switch" className="space-y-4">
        <h2 id="switch" className="text-xl font-semibold">
          The 中 / EN switch is temporary
        </h2>
        <p>
          The <strong>中 / EN</strong> switch does not change the saved setting.
          In the word popover it re-reads the open word, and later popovers on
          the same page follow it until the page is reloaded. On Word Lookup (
          <code>/lookup</code>) it lasts for the current visit. It does not
          change side panel AI (in-context meanings and the sentence card) or
          the Word List: those follow the saved setting.
        </p>
      </section>
      <section aria-labelledby="english" className="space-y-4">
        <h2 id="english" className="text-xl font-semibold">
          What English mode changes
        </h2>
        <ul className="list-disc space-y-3 pl-5">
          <li>
            Definitions come from English Wiktionary, with part of speech and
            examples where the dictionary has them.
          </li>
          <li>In-context meanings are written in plain English.</li>
          <li>
            The sentence card restates the sentence in simpler English instead
            of translating it.
          </li>
          <li>The Word List shows English definitions.</li>
          <li>Chinese is never shown as a fallback.</li>
        </ul>
        <p>
          When English Wiktionary has no entry for a word, the word popover can
          look it up with AI for an account with AI access: by itself when{' '}
          <strong>Look up unknown words with AI automatically</strong> is on,
          otherwise through a <strong>Look up with AI</strong> button.
        </p>
      </section>
      <section aria-labelledby="cards" className="space-y-4">
        <h2 id="cards" className="text-xl font-semibold">
          Older side panel cards
        </h2>
        <p>
          Side panel cards keep the language they were looked up in; switching
          does not rewrite old cards.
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
