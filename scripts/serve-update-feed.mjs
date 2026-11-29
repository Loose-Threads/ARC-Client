#!/usr/bin/env node
// Serve a built dist/ folder as an update feed so the updater can be tested
// without publishing a GitHub release.
//
// electron-updater fetches the channel manifest and the installer through
// Electron's net.request, which only supports http: and https: — a file://
// URL throws "ClientRequest only supports http: and https: protocols".
// A local HTTP server is therefore the only way to exercise the real
// check -> download -> install path offline.
//
// Usage:
//   node scripts/serve-update-feed.mjs [distDir] [port]
//
// Then launch the INSTALLED build with:
//   $env:ARC_UPDATE_FEED_URL = "http://127.0.0.1:8099"
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(process.argv[2] ?? path.join(__dirname, '..', 'dist'))
const port = Number(process.argv[3] ?? 8099)

if (!fs.existsSync(root)) {
  console.error(`[feed] directory does not exist: ${root}`)
  process.exit(1)
}

const TYPES = {
  '.yml': 'text/yaml; charset=utf-8',
  '.yaml': 'text/yaml; charset=utf-8',
  '.exe': 'application/octet-stream',
  '.blockmap': 'application/octet-stream'
}

const server = http.createServer((req, res) => {
  // Strip the cache-busting query electron-updater appends to channel files.
  const requestPath = decodeURIComponent((req.url ?? '/').split('?')[0])
  const relative = requestPath.replace(/^\/+/, '')
  const target = path.resolve(root, relative)

  // Never serve outside the feed directory.
  if (target !== root && !target.startsWith(root + path.sep)) {
    res.writeHead(403).end('forbidden')
    return
  }

  let stat
  try {
    stat = fs.statSync(target)
  } catch {
    console.log(`[feed] 404 ${relative}`)
    res.writeHead(404).end('not found')
    return
  }
  if (!stat.isFile()) {
    res.writeHead(404).end('not found')
    return
  }

  const headers = {
    'Content-Type': TYPES[path.extname(target).toLowerCase()] ?? 'application/octet-stream',
    'Content-Length': stat.size,
    'Cache-Control': 'no-store'
  }

  // electron-updater's differential downloader uses Range requests. Serving
  // them keeps the blockmap path exercised rather than silently falling back.
  const range = req.headers.range
  if (range) {
    const match = /bytes=(\d*)-(\d*)/.exec(range)
    if (match) {
      const start = match[1] ? Number(match[1]) : 0
      const end = match[2] ? Number(match[2]) : stat.size - 1
      if (start >= stat.size || end >= stat.size || start > end) {
        res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` }).end()
        return
      }
      res.writeHead(206, {
        ...headers,
        'Content-Length': end - start + 1,
        'Content-Range': `bytes ${start}-${end}/${stat.size}`,
        'Accept-Ranges': 'bytes'
      })
      console.log(`[feed] 206 ${relative} bytes=${start}-${end}`)
      fs.createReadStream(target, { start, end }).pipe(res)
      return
    }
  }

  res.writeHead(200, { ...headers, 'Accept-Ranges': 'bytes' })
  console.log(`[feed] 200 ${relative} (${stat.size} bytes)`)
  fs.createReadStream(target).pipe(res)
})

server.listen(port, '127.0.0.1', () => {
  const manifests = fs.readdirSync(root).filter((f) => f.endsWith('.yml'))
  console.log(`[feed] serving ${root}`)
  console.log(`[feed] http://127.0.0.1:${port}`)
  console.log(`[feed] manifests: ${manifests.length ? manifests.join(', ') : 'NONE — run npm run build first'}`)
  console.log('[feed] launch the installed client with:')
  console.log(`[feed]   $env:ARC_UPDATE_FEED_URL = "http://127.0.0.1:${port}"`)
})
