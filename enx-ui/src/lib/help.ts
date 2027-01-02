import { SITE } from './site'

export const HELP_GUIDES = [
  {
    href: '/help/install',
    label: 'Chrome Web Store',
    title: 'Install from the Chrome Web Store',
    description: 'Find the extension, add it to Chrome and continue setup.',
  },
  {
    href: '/help/install/offline',
    label: 'Manual installation',
    title: 'Install manually from a ZIP file',
    description: 'Use the GitHub download when you cannot access the store.',
  },
  {
    href: '/help/get-started',
    label: 'Get started',
    title: `Get started with ${SITE.name}`,
    description: 'Pin the icon, sign in and look up your first word.',
  },
  {
    href: '/help/word-lookup',
    label: 'Word lookup',
    title: 'Look up words while reading',
    description: 'Open, use and close the word popover on an article.',
  },
  {
    href: '/help/rephrase',
    label: 'Rephrase',
    title: 'Rephrase into idiomatic English',
    description:
      'Turn Chinese or rough English into natural workplace English.',
  },
  {
    href: '/help/explanation-language',
    label: 'Explanation language',
    title: 'Switch explanations between Chinese and English',
    description:
      'Choose the explanation language and see what English mode changes.',
  },
  {
    href: '/help/saved-links',
    label: 'Saved links',
    title: 'Save links and find them again',
    description:
      'Save a web page from the extension popup and open or remove it in Saved Links.',
  },
] as const
