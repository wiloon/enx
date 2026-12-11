#!/usr/bin/env node
// Test-owned fake Sentry ingest (#1651). The :3003 Next server's SENTRY_DSN
// points here, so sentry.spec.ts can see exactly what the browser and the
// server would have sent to Sentry.
//
//   POST /api/<project>/envelope/  -> records the event items, answers 200
//   GET  /__ingest/events          -> {"events": [...]}  (not itself recorded)
//   GET  /__ingest/reset           -> forgets the events
import http from 'node:http'

const host = '127.0.0.1'
const port = Number(process.env.E2E_SENTRY_INGEST_PORT || 18093)

let events = []

// An envelope is newline-delimited JSON: the envelope header, then pairs of an
// item header and its payload.
function eventsOf(envelope) {
  const lines = envelope.split('\n')
  const found = []
  for (let i = 1; i + 1 < lines.length; i += 2) {
    try {
      if (JSON.parse(lines[i]).type === 'event') {
        found.push(JSON.parse(lines[i + 1]))
      }
    } catch {
      // Not JSON (a binary attachment): not an event.
    }
  }
  return found
}

const server = http.createServer((req, res) => {
  const pathname = req.url?.split('?')[0] ?? ''
  // The page is on another origin, so the browser asks first.
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Headers', '*')
  if (req.method === 'OPTIONS') {
    res.writeHead(204)
    res.end()
    return
  }
  if (pathname === '/__ingest/events') {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ events }))
    return
  }
  if (pathname === '/__ingest/reset') {
    events = []
    res.writeHead(204)
    res.end()
    return
  }
  const chunks = []
  req.on('data', (chunk) => chunks.push(chunk))
  req.on('end', () => {
    events.push(...eventsOf(Buffer.concat(chunks).toString('utf8')))
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end('{}')
  })
})

server.listen(port, host, () => {
  console.log(`sentry ingest on http://${host}:${port}`)
})
