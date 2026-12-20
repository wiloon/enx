// Runs in the extension's isolated world on the exact document, before its loader.
// A cancelled loader still suppresses startup auto-enable if it arrives late.
export function grantBootstrapIntent(
  operation: 'set' | 'cancel' | 'take'
): boolean {
  const scope = globalThis as typeof globalThis & {
    enxGrantBootstrap?: 'pending' | 'cancelled'
  }
  const present = scope.enxGrantBootstrap !== undefined
  if (operation === 'set') scope.enxGrantBootstrap = 'pending'
  if (operation === 'cancel' && present) scope.enxGrantBootstrap = 'cancelled'
  if (operation === 'take') delete scope.enxGrantBootstrap
  return present
}
