// Runs in the isolated world before the exact-document loader. Cancelling
// a launched loader keeps its intent until late startup consumes it.
export function grantBootstrapIntent(
  operation: 'set' | 'cancel' | 'take' | 'release',
  loader = 'grant'
): boolean {
  const scope = globalThis as typeof globalThis & {
    enxGrantBootstrap?: Set<string> | 'pending' | 'cancelled'
  }
  const prior = scope.enxGrantBootstrap
  const loaders = prior instanceof Set ? prior : new Set(prior ? ['grant'] : [])
  const present = loaders.size > 0
  if (operation === 'set') {
    loaders.add(loader)
    scope.enxGrantBootstrap = loaders
  }
  if (operation === 'release') loaders.delete(loader)
  if (operation === 'take' || loaders.size === 0) delete scope.enxGrantBootstrap
  return present
}
