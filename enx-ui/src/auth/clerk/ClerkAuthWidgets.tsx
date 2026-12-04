import { SignIn, SignUp } from '@clerk/nextjs'

// Catglish theme tokens for the two forms only (P-6): the primary action takes
// the brand teal and the card follows the page surface, in both themes through
// the CSS variables. Nothing else about Clerk's look is overridden.
const appearance = {
  variables: {
    colorPrimary: 'var(--brand)',
    colorPrimaryForeground: 'var(--brand-foreground)',
    colorBackground: 'var(--card)',
    colorForeground: 'var(--card-foreground)',
    colorMutedForeground: 'var(--muted-foreground)',
    colorBorder: 'var(--border)',
  },
}

export function SignInBody({
  forceRedirectUrl,
}: {
  forceRedirectUrl?: string
}) {
  return <SignIn forceRedirectUrl={forceRedirectUrl} appearance={appearance} />
}

export function SignUpBody() {
  return <SignUp appearance={appearance} />
}
