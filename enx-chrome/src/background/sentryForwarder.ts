// Posts a content script's error envelope to Sentry (ADR-117). The content
// script runs inside other sites' pages and never fetches; it hands the
// already-filtered envelope to the worker, which posts it from the extension's
// own origin with the fetch transport the page and worker clients use. Where
// it goes comes only from the DSN stamped into the build, never from the
// message.

import type { SentrySdk } from '@/lib/errorReporting'
import { envelopeEndpoint } from '@/lib/sentry/dsnEndpoint'

const MAX_ENVELOPE_BYTES = 200 * 1024

type Envelope = Parameters<
  ReturnType<SentrySdk['makeFetchTransport']>['send']
>[0]

const looksLikeEnvelope = (value: unknown): value is Envelope =>
  Array.isArray(value) &&
  value.length === 2 &&
  typeof value[0] === 'object' &&
  value[0] !== null &&
  Array.isArray(value[1])

/**
 * A forwarder for one build. With no DSN, or a build without Sentry (no
 * loader), it does nothing.
 */
export function createEnvelopeForwarder(
  dsn: string | undefined,
  loadSdk: (() => Promise<SentrySdk>) | undefined
): (envelope: unknown) => Promise<void> {
  const url = loadSdk && dsn ? envelopeEndpoint(dsn) : null
  let transport: Promise<ReturnType<SentrySdk['makeFetchTransport']>> | undefined

  return async envelope => {
    if (!url || !loadSdk || !looksLikeEnvelope(envelope)) return
    if (
      new TextEncoder().encode(JSON.stringify(envelope)).length >
      MAX_ENVELOPE_BYTES
    ) {
      return
    }
    try {
      transport ??= loadSdk().then(sentry =>
        sentry.makeFetchTransport(
          { url, recordDroppedEvent: () => {} },
          (input, init) => globalThis.fetch(input, init)
        )
      )
      await (await transport).send(envelope)
    } catch {
      // Reporting must never raise an error of its own.
    }
  }
}
