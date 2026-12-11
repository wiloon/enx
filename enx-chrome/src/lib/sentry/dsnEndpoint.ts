/**
 * The envelope endpoint of a Sentry DSN
 * (`https://<key>@<host>/<path>/<project>`), or null for a DSN that is not one.
 * Nothing but the DSN decides where an envelope goes (ADR-117).
 */
export function envelopeEndpoint(dsn: string): string | null {
  try {
    const { protocol, username, host, pathname } = new URL(dsn)
    const segments = pathname.split('/').filter(Boolean)
    const project = segments.pop()
    if (!/^https?:$/.test(protocol) || !username || !project) return null
    const prefix = segments.map(segment => `/${segment}`).join('')
    return `${protocol}//${host}${prefix}/api/${project}/envelope/?sentry_key=${username}&sentry_version=7`
  } catch {
    return null
  }
}
