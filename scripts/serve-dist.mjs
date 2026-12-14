#!/usr/bin/env node
/**
 * Serve dist/ the way GitHub Pages / Cloudflare Pages do:
 *
 *   npm run preview:static           (after `npm run build`, port 4173)
 *
 * `/v/<id>/` resolves to `v/<id>/index.html` (200). Anything that does not
 * exist falls back to `404.html` with a real 404 status, which is what those
 * hosts do and what keeps "/" and unknown routes out of search indexes.
 *
 * Two more things the host does that this server now copies, because
 * `node scripts/check-domain.mjs http://127.0.0.1:4173` is the only way to
 * exercise them before a deploy:
 *
 *   dist/_redirects   the app's view modes (`/shorts`, `/results`, …) have no file,
 *                     and Pages answers them with `/index.html` at status 200.
 *   dist/_headers     those same paths are told apart from `/` by an HTTP header
 *                     (`X-Robots-Tag: noindex, follow`), so a server that ignores the
 *                     file would show a robot what no robot ever sees.
 */
import { createReadStream, readFileSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import { dirname, extname, join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'

const dist = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist')
const port = Number(process.env.PORT || 4173)

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.mp4': 'video/mp4',
}

async function fileAt(path) {
  try {
    const info = await stat(path)
    return info.isFile() ? path : null
  } catch {
    return null
  }
}

/**
 * `_redirects` / `_headers` are read from `dist/` rather than hardcoded, so this
 * server cannot drift from what a build ships: the same files Cloudflare Pages reads
 * are the files this one reads, and a rule added to `SHELL_ROUTES` shows up here on
 * the next build with nothing to remember.
 *
 * Only the shapes those two files use here are understood — a path, optionally with a
 * `/*` splat, and for `_redirects` a `200` status. Anything else is ignored, which is
 * the right failure: an unsupported rule means a path 404s locally that would answer
 * on the host, and the checker says so out loud.
 */
function parseRules(text, headers) {
  const rules = []
  let current = null
  for (const line of String(text || '').split('\n')) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    if (headers) {
      if (line.startsWith(' ') || line.startsWith('\t')) {
        const colon = trimmed.indexOf(':')
        if (current && colon > 0) current.headers[trimmed.slice(0, colon).trim()] = trimmed.slice(colon + 1).trim()
        continue
      }
      current = { paths: trimmed.split(/\s+/), headers: {} }
      rules.push(current)
      continue
    }
    const [from, to, status] = trimmed.split(/\s+/)
    if (!from || !to || status !== '200') continue
    rules.push({ from, to })
  }
  return rules
}

function matches(pattern, pathname) {
  if (pattern.endsWith('/*')) return pathname === pattern.slice(0, -2) || pathname.startsWith(pattern.slice(0, -1))
  if (pattern === '/*') return true
  const clean = pathname.replace(/\/+$/, '') || '/'
  return clean === pattern.replace(/\/+$/, '')
}

let REWRITES = []
let HEADERRULES = []
try {
  REWRITES = parseRules(readFileSync(join(dist, '_redirects'), 'utf8'), false)
} catch {
  /* a build with no _redirects is a host with no rewrites: 404 is the honest answer */
}
try {
  HEADERRULES = parseRules(readFileSync(join(dist, '_headers'), 'utf8'), true)
} catch {
  /* ditto */
}

/** The headers the host would add for this path, from `dist/_headers`. */
function headersFor(pathname) {
  const out = {}
  for (const rule of HEADERRULES) if (rule.paths.some((pattern) => matches(pattern, pathname))) Object.assign(out, rule.headers)
  return out
}

const server = createServer(async (request, response) => {
  // A request line that is not a path (`//`, `*`, a proxied absolute form) threw out
  // of `new URL` and took the whole server down with it — every later request in that
  // browser tab then hung. Answer it and stay up.
  let url
  try {
    url = new URL(request.url || '/', 'http://localhost')
  } catch {
    response.writeHead(400, { 'Content-Type': 'text/plain' }).end('Bad request')
    return
  }
  let pathname = decodeURIComponent(url.pathname)
  if (pathname.includes('..')) {
    response.writeHead(400).end('Bad request')
    return
  }

  const candidates = []
  if (pathname.endsWith('/')) candidates.push(join(dist, pathname, 'index.html'))
  else {
    candidates.push(join(dist, pathname))
    candidates.push(join(dist, `${pathname}.html`))
    candidates.push(join(dist, pathname, 'index.html'))
  }

  for (const candidate of candidates) {
    const file = await fileAt(normalize(candidate))
    if (file) {
      response.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', ...headersFor(pathname) })
      createReadStream(file).pipe(response)
      return
    }
  }

  // No file: a `_redirects` 200 rule may still own this path — the app's view modes
  // (`/shorts`, `/results`, `/channel/whatever`), which Pages answers with the
  // catalogue document. They answer 200 here for the same reason, and they pick up
  // the `X-Robots-Tag` from `_headers` that keeps them out of the index.
  const rewrite = REWRITES.find((rule) => matches(rule.from, pathname))
  if (rewrite) {
    const file = await fileAt(normalize(join(dist, rewrite.to)))
    if (file) {
      response.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', ...headersFor(pathname) })
      createReadStream(file).pipe(response)
      return
    }
  }

  const fallback = await fileAt(join(dist, '404.html'))
  response.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8', ...headersFor(pathname) })
  if (fallback) createReadStream(fallback).pipe(response)
  else response.end('Not found')
})

server.listen(port, '0.0.0.0', () => {
  console.log(`Serving dist/ on http://0.0.0.0:${port}`)
})
