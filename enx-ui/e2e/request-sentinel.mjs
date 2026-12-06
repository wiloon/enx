#!/usr/bin/env node
// Test-owned request recorder for the China edition server (#1424). The cn
// Next server's API_BASE_URL points here as a test-only override: the public
// review pages must render without enx-api, so every request that reaches this
// server is a server-side call the shell should not have made. Browser network
// events cannot see server fetches, so the spec reads the count from here.
//
//   GET /__sentinel/requests  -> {"count": N}   (not itself counted)
//   GET /__sentinel/reset     -> resets the count
import http from 'node:http'

const host = '127.0.0.1'
const port = Number(process.env.E2E_REQUEST_SENTINEL_PORT || 18092)

let recorded = []

const server = http.createServer((req, res) => {
  const pathname = req.url?.split('?')[0] ?? ''
  if (pathname === '/__sentinel/requests') {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ count: recorded.length, requests: recorded }))
    return
  }
  if (pathname === '/__sentinel/reset') {
    recorded = []
    res.writeHead(204)
    res.end()
    return
  }
  recorded.push(`${req.method} ${req.url}`)
  res.writeHead(503, { 'Content-Type': 'text/plain' })
  res.end('request sentinel: the China edition must not call enx-api')
})

server.listen(port, host, () => {
  console.log(`request sentinel on http://${host}:${port}`)
})
