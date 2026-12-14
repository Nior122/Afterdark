#!/usr/bin/env node
/**
 * Ask a *live* deployment the questions this repo can answer about a domain move.
 *
 *   node scripts/check-domain.mjs https://amateurbae.com
 *   node scripts/check-domain.mjs https://amateurbae.com --old https://rawclips.pages.dev
 *   node scripts/check-domain.mjs http://127.0.0.1:4173 --insecure     # local dist/
 *   node scripts/check-domain.mjs https://amateurbae.com --worker https://afterdark-bot.x.workers.dev
 *
 * `npm run verify` proves what a BUILD emitted. It cannot prove what a HOST is
 * serving: the domain may not resolve yet, the Pages project may not have the
 * variable, and the deploy visitors get may not be the one you just triggered. Those
 * are different failures and they look identical from the dashboard.
 *
 * So this fetches the running site and checks what only exists at the far end of a
 * URL: one hostname for every canonical, `<loc>`, `og:url` and `robots.txt` entry; a
 * video page and a category page that answer 200 and indexable; a dashboard that is
 * not indexed and, above all, is never moved by the host hop; and — with `--old` —
 * that the previous hostname now 301s here instead of quietly serving a second copy
 * of everything.
 *
 * It is NOT part of CI: the suites must run offline. Nothing here gates a build; it
 * is a tool for the evening you move the domain.
 */

import { readFileSync } from 'node:fs'
import { INDEXNOW_KEY_DEFAULT, SITE_NAME } from './seo.mjs'

const argv = process.argv.slice(2)
const flag = (name) => argv.includes(name)
const opt = (name, fallback = '') => {
  const index = argv.indexOf(name)
  return index >= 0 && argv[index + 1] ? argv[index + 1] : fallback
}

const target = argv.find((arg) => /^https?:\/\//.test(arg)) || opt('--url')
if (!target) {
  console.error('usage: node scripts/check-domain.mjs https://yourdomain.com [--old https://old.host] [--worker https://bot.workers.dev] [--indexnow-key 0123abcd] [--insecure] [--timeout 15000]')
  process.exit(2)
}

let origin
try {
  origin = new URL(target)
} catch {
  console.error(`not a URL: ${target}`)
  process.exit(2)
}

/**
 * The site's base URL, with no trailing slash. `URL#href` always carries one, so
 * writing `${origin.href}/sitemap.xml` asks the host for `//sitemap.xml` — a doubled
 * slash is a different document, and on a static server it is a crash.
 */
const siteBase = origin.origin + origin.pathname.replace(/\/+$/, '')
const TIMEOUT = Number(opt('--timeout', '15000')) || 15000
const INSECURE = flag('--insecure')
const local = /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])$/.test(origin.hostname)
if (origin.protocol !== 'https:' && !local && !INSECURE) {
  console.error(
    `${siteBase} is not https. A site indexed over http gets no chat cards (Telegram and\n` +
      'WhatsApp require an https image URL) and no browser trust. Re-run with --insecure\n' +
      'only when you are pointing this script at a local build.',
  )
  process.exit(1)
}

/**
 * A plain browser UA on purpose. Preview bots are handed the video page instead of
 * the app route, and what a search engine sees is what a visitor's navigation gets —
 * so if this request bounces to an ad offer, that is a real finding, not noise.
 */
const HEADERS = {
  'user-agent':
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36 AmateurBaeDomainCheck/1.0',
  accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'accept-language': 'en',
}

let passed = 0
let failed = 0
let noted = 0
const check = (name, condition, detail = '') => {
  if (condition) {
    passed += 1
    console.log(`  ✓ ${name}`)
    return true
  }
  failed += 1
  console.log(`  ✗ ${name} ${detail}`)
  return false
}
const note = (name, detail = '') => {
  noted += 1
  console.log(`  · ${name}${detail ? ` — ${detail}` : ''}`)
}

/** Why a request died, phrased as the thing to fix. */
function classify(error, where = '') {
  const port = where ? `:${new URL(where).port || (new URL(where).protocol === 'https:' ? '443' : '80')}` : ':443'
  const code = (error && error.cause && error.cause.code) || error?.code || ''
  const text = `${code} ${error?.message || ''} ${error?.name || ''}`
  if (/ENOTFOUND|EAI_AGAIN/.test(text)) {
    return 'DNS did not answer. The domain is not on Cloudflare DNS yet (or the zone is still Pending): the nameservers have to be REPLACED at the registrar, and Pages cannot serve an apex whose zone is not active in this account.'
  }
  if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY|SSL|tls/i.test(text)) {
    return `TLS failed (${error?.message}). Cloudflare issues the certificate once the custom domain is Active — so it is still provisioning, or the zone is on Flexible SSL and looping.`
  }
  if (/ECONNREFUSED|ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT|UND_ERR_HEADERS_TIMEOUT|TimeoutError|abort/i.test(text)) {
    return `connection failed (${code || error?.name}). Nothing is listening on ${where ? new URL(where).hostname + port : 'that host'} — a Pages custom domain still "Verifying" answers like this, and so does a local build whose server has stopped.`
  }
  if (/ECONNRESET|EPIPE|socket disconnected|fetch failed/i.test(`${code} ${error?.cause?.message || ''} ${text}`)) {
    return 'the connection was cut before a response (' + (error?.cause?.message || code || error?.message) + '). ' +
      'That is what a TLS-intercepting network looks like from here — a corporate filter, a VPN, a proxy that only allows a few hosts, or a sandbox. ' +
      'Open the same URL in a browser: if it loads there, this machine cannot reach the internet; it is not the domain that is down.'
  }
  const detail = error?.cause?.code || error?.cause?.message || ''
  return `${error?.name || 'Error'}: ${error?.message}${detail ? ` (${detail})` : ''} — unrecognised failure; the URL printed above is what was tried.`
}

async function grab(url) {
  try {
    const response = await fetch(url, { redirect: 'manual', headers: HEADERS, signal: AbortSignal.timeout(TIMEOUT) })
    const status = response.status
    const body = status >= 200 && status < 300 ? (await response.text()).slice(0, 500_000) : ''
    return {
      ok: true,
      url,
      status,
      body,
      location: response.headers.get('location') || '',
      type: response.headers.get('content-type') || '',
      cache: response.headers.get('cache-control') || '',
      robotsHeader: response.headers.get('x-robots-tag') || '',
    }
  } catch (error) {
    return { ok: false, url, error: classify(error, url) }
  }
}

/**
 * The same fetch, but keeping the bytes: an `og:image` is a claim about a file,
 * and the only honest way to check it is to read the file's own header.
 */
async function grabBytes(url) {
  try {
    const response = await fetch(url, { redirect: 'follow', headers: HEADERS, signal: AbortSignal.timeout(TIMEOUT) })
    if (!response.ok) return { ok: false, url, status: response.status, error: `${response.status} ${response.headers.get('content-type') || ''}`.trim() }
    return { ok: true, url, status: response.status, bytes: Buffer.from(await response.arrayBuffer()) }
  } catch (error) {
    return { ok: false, url, error: classify(error, url) }
  }
}

/** Does this URL name the site (this host, inside this deployment's base path)? */
const onSite = (value) => {
  if (!value) return false
  if (/^https?:\/\//i.test(value)) {
    try {
      const found = new URL(value)
      if (found.host !== origin.host) return false
      return value === siteBase || value.startsWith(`${siteBase}/`)
    } catch {
      return false
    }
  }
  return value.startsWith('/') // site-relative: it follows this host by definition
}
const absolute = (value) => {
  if (!value) return ''
  if (/^https?:\/\//i.test(value)) return value
  return new URL(value, `${siteBase}/`).toString()
}
const first = (html, re) => (re.exec(html) || [])[1] || ''
const all = (html, re) => [...html.matchAll(re)].map((match) => match[1])

console.log(`checking ${siteBase}`)

// ---------------------------------------------------------------- the root ----
console.log('\n— does the domain answer at all')
const home = await grab(`${siteBase}/`)
if (!home.ok) {
  check(`${origin.hostname} answers over ${origin.protocol.replace(':', '').toUpperCase()}`, false, home.error)
  console.log(`\nIf this machine has no plain HTTPS egress (sandbox, VPN, filtered network), this is\nits problem and not the domain's. Cross-check from somewhere else — or just open\nhttps://${origin.hostname}/sitemap.xml in a browser and read the host inside <loc>.`)
  console.log('\nNothing below this line can be trusted until it resolves: the checks are all\nabout what this host serves. Fix the nameservers (and, in Cloudflare,\nWebsites → Add a site → then Pages → Custom domains), then run this again.')
  console.log(`\nSummary: ${passed} passed, ${failed} failed, ${noted} note(s)`)
  process.exit(1)
}
check('the homepage answers', home.status === 200, `${home.status}${home.location ? ` -> ${home.location}` : ''}`)
if (home.status >= 300 && home.status < 400 && !onSite(home.location)) {
  check('the homepage does not bounce to another hostname', false, `${home.status} -> ${home.location}`)
  // Three different things all look like "my new domain redirects somewhere", and the
  // fix is completely different for each. They are separable from the outside:
  //   301 + public, max-age=3600      the middleware's host hop, i.e. VITE_SITE_URL
  //                                   on the Pages project names the OTHER host
  //   302 + no-store + Vary: Accept   the dashboard's funnel URL (direct mode)
  //   and /admin behaving differently  a Cloudflare zone rule vs the middleware,
  //                                   because the middleware never moves /admin
  let who = 'an unknown redirect'
  if (home.status === 301 && /max-age=3600/i.test(home.cache)) {
    who = `the middleware's host hop. The Pages build variable still names another origin:\n` +
      `    VITE_SITE_URL = ${new URL(home.location).origin}\n` +
      `  Set it to ${siteBase} (Pages → ${'`rawclips`'} → Settings → Environment variables →\n` +
      `  Production) and redeploy. Nothing in this repository hardcodes that hostname —\n` +
      `  the redirect is the code obeying the variable.`
  } else if (home.status === 302 && /no-store/i.test(home.cache)) {
    who = 'the funnel redirect. The dashboard has Public mode on "direct" with a\n' +
      '    redirect URL pointing at another host.\n' +
      `  Set the site back to "public" (or point the funnel somewhere else) — a site meant\n` +
      '  to rank cannot spend its own URLs bouncing to an offer.'
  }
  const adminProbe = await grab(`${siteBase}/admin/`)
  const adminMoved = adminProbe.ok && adminProbe.status >= 300 && adminProbe.status < 400
  console.log(`\nThis domain is redirecting to ${home.location}. That is\n${who}`)
  console.log(
    `\nDiscriminator: /admin/ answered ${adminProbe.ok ? `${adminProbe.status}${adminProbe.location ? ` -> ${adminProbe.location}` : ''}` : 'with an error'}.\n` +
      '  - / bounces but /admin/ does NOT  → the middleware (a build variable).\n' +
      '  - both bounce                    → a Cloudflare Redirect Rule on the zone\n' +
      '                                     (Rules → Redirect Rules) or a DNS record that\n' +
      '                                     points at the old host instead of the Pages project.\n' +
      '\nAfter the fix, a rebuild is required: the canonicals and sitemap.xml are written at\nbuild time, so the old hostname stays in every published URL until a build runs with\nthe new one.',
  )
  console.log(`\nSummary: ${passed} passed, ${failed} failed, ${noted} note(s)`)
  process.exit(1)
}

console.log('\n— one hostname, everywhere the crawler is pointed')
const canonical = first(home.body, /<link rel="canonical" href="([^"]+)"/)
check('the homepage has exactly one canonical', (home.body.match(/rel="canonical"/g) || []).length === 1,
  `${(home.body.match(/rel="canonical"/g) || []).length} found`)
check('its canonical is on this hostname', Boolean(canonical) && onSite(canonical), canonical)
const homeOg = first(home.body, /<meta property="og:url" content="([^"]+)"/)
check('og:url agrees with the canonical', !homeOg || homeOg === canonical, `${homeOg} vs ${canonical}`)
// The name comes from scripts/seo.mjs, so this cannot pass on a site that has not been renamed yet —
// which is the point of a deploy check. If the deployment still says "AfterDark", the build with the
// rename in it has not gone out.
check('the title names the site', new RegExp(`<title>[^<]*${SITE_NAME}`, 'i').test(home.body),
  `${first(home.body, /<title>([^<]*)<\/title>/)} — deploy the build whose head carries ${SITE_NAME}`)
check('the homepage is indexable', /<meta name="robots" content="index, follow/.test(home.body),
  first(home.body, /<meta name="robots" content="([^"]+)"/))
check('the body is not an empty shell', /<div[^>]*id="root"[^>]*>\s*<[a-z]/i.test(home.body), 'nothing prerendered inside #root')

/*
 * Search-engine ownership tokens, asked of the live host rather than the build.
 *
 * `npm run verify` proves a token is in `dist/`; only the host proves it is
 * deployed, and this file is the one that can tell the two apart. The failure worth
 * catching is the quiet kind: the Bing token is a literal in index.html, so a build
 * from an older commit or a hostname nobody re-verified ships the page without it —
 * Bing answers "verification failed" while every other check here still passes, and
 * there is nothing else to look at. Google's is a Pages build variable, which is
 * absent by default, so a missing one is a note rather than a failure.
 */
console.log('\n— webmaster ownership tokens (on the live host, not in dist/)')
{
  const bing = (home.body.match(/name="msvalidate\.01"/g) || []).length
  const value = (/name="msvalidate\.01" content="([0-9A-F]*)"/.exec(home.body) || [])[1] || ''
  check('the homepage carries the Bing token exactly once', bing === 1, `${bing} found`)
  if (bing) {
    check('and it is a full 32-hex-digit value, not a truncated paste',
      /^[0-9A-F]{32}$/.test(value), value)
  }
  if (!(home.body.match(/name="google-site-verification"/g) || []).length) {
    note('no Google token on the live home page',
      'set VITE_GOOGLE_SITE_VERIFICATION on the Pages project and redeploy, or verify a ' +
      'domain property by DNS — that needs nothing from the site at all')
  }
}


/**
 * A paste of the home URL is the most-shared thing a site has, and it is the one
 * card the build folder cannot prove: `public/og-cover.jpg` is optional by design,
 * so an image-less home card degrades quietly to text while every other crawler
 * check still passes. So ask the live host, and read the file it points at.
 */
console.log('\n— the homepage as a card')
{
  const homeImage = first(home.body, /<meta property="og:image" content="([^"]+)"/)
  const declared = {
    width: Number(first(home.body, /<meta property="og:image:width" content="(\d+)"/) || 0),
    height: Number(first(home.body, /<meta property="og:image:height" content="(\d+)"/) || 0),
  }
  if (check('the homepage advertises a card image', Boolean(homeImage),
    'no og:image — a pasted link previews as bare text. Add public/og-cover.jpg ' +
      '(python3 scripts/og-cover-svg.py && npm run og-cover) and rebuild.')) {
    check('it names this hostname, not another copy of the site', onSite(homeImage), homeImage)
    const card = await grabBytes(absolute(homeImage))
    check('the file itself loads', card.ok, card.ok ? String(card.status) : card.error)
    if (card.ok) {
      const { jpegSize } = await import('./preview-card.mjs')
      const actual = jpegSize(card.bytes)
      check('and it is a real JPEG, not an error page served as an image', Boolean(actual),
        card.bytes.slice(0, 24).toString('utf8').replace(/[^ -~]/g, '.'))
      if (actual) {
        check('the declared dimensions are the file’s own',
          !declared.width || (declared.width === actual.width && declared.height === actual.height),
          `head says ${declared.width}×${declared.height}, the file is ${actual.width}×${actual.height}`)
        // Below ~300px on the short edge the apps draw a small square thumb beside
        // the text instead of a card, which is the entire reason the file exists.
        check('it is big enough for the apps to draw it large',
          Math.min(actual.width, actual.height) >= 300, `${actual.width}×${actual.height}`)
        console.log(`  · the card image is ${(card.bytes.length / 1000).toFixed(1)} kB`)
      }
    }
  }
  const layout = first(home.body, /<meta name="twitter:card" content="([^"]+)"/)
  check('and it asks for the large layout', layout === 'summary_large_image', layout || 'no twitter:card')
}

// ------------------------------------------------------------- sitemap ----
console.log('\n— sitemap')
const sitemap = await grab(`${siteBase}/sitemap.xml`)
let locs = []
let videoLoc = ''
let categoryLoc = ''
if (check('sitemap.xml answers', sitemap.ok && sitemap.status === 200, sitemap.ok ? String(sitemap.status) : sitemap.error)) {
  locs = all(sitemap.body, /<loc>([^<]+)<\/loc>/g)
  check('sitemap lists pages', locs.length > 0, `${locs.length} URLs`)
  const offHost = locs.filter((loc) => !onSite(loc))
  check('every <loc> is on this hostname', offHost.length === 0, `${offHost.length} off-host, e.g. ${offHost.slice(0, 2).join(' ')}`)
  const doubled = locs.filter((loc) => loc.slice(loc.indexOf('://') + 3).includes('//'))
  check('no <loc> carries a doubled slash', doubled.length === 0, doubled.slice(0, 2).join(' '))
  // The canonical clip URL is /watch/<id>/<slug>/ now; /v/<id>/ is the alias every
  // older share still points at. Both are probed below, because a domain migration is
  // exactly the moment a wrong canonical becomes visible to Google.
  videoLoc = locs.find((loc) => /\/watch\/[^/]+\/[^/]+\/$/.test(loc)) || locs.find((loc) => /\/v\/[^/]+\/$/.test(loc)) || ''
  categoryLoc = locs.find((loc) => /\/browse\/[^/]+\/$/.test(loc)) || ''
  check('the sitemap includes category pages', Boolean(categoryLoc), 'no /browse/ entry — this deploy predates the category pages')
  if (!videoLoc) note('no video entry in the sitemap', 'nothing to spot-check')
  else if (/\/v\//.test(videoLoc) && !locs.some((loc) => /\/watch\//.test(loc))) {
    note('the sitemap still lists /v/ URLs', 'this deploy predates the titled URLs — rebuild and redeploy the site')
  }
  note('sitemap size', `${locs.length} URLs`)
}

// ------------------------------------------------------------- robots ----
console.log('\n— robots.txt')
const robots = await grab(`${siteBase}/robots.txt`)
if (check('robots.txt answers', robots.ok && robots.status === 200, robots.ok ? String(robots.status) : robots.error)) {
  const declared = first(robots.body, /^Sitemap:\s*(\S+)/im)
  check('robots points at this sitemap', onSite(declared) && /^https?:\/\//i.test(declared), declared || 'no Sitemap: line')
  check('robots keeps the dashboard out', /Disallow:\s*\/admin/i.test(robots.body))
  check('robots allows the crawlers', /User-agent:\s*\*/i.test(robots.body))
}

// --------------------------------------------------- the crawl surface ----
//
// "Discovered – currently not indexed" is the bucket that fills from the *links on
// the pages*, not from sitemap.xml — a sitemap with 27 entries cannot produce 251
// discovered URLs on its own. What produces them is everything a crawler can follow
// and then decide not to keep: the app's own view modes (which have no file, so the
// host answers them with the home page), every parameter shape Google tries after it
// finds one, and any alias host that answers instead of moving.
//
// So this walks the surface a crawler sees and splits it three ways: listed, marked
// out of the index, or **an unlabelled duplicate**. The last column is the one to
// work through, and it is the only one this repository can fix.
console.log('\n\u2014 the crawl surface (what a crawler can reach beyond the sitemap)')
{
  const { SHELL_ROUTES, shellRobotsFor } = await import('./seo.mjs')
  // A canonical is the same claim on any host, and this script is routinely pointed
  // at a local `dist/` whose canonicals still name the production domain (that is the
  // build, not the host). Every comparison below is therefore on PATHS, never URLs.
  const pathKey = (value) => {
    try { return new URL(value, siteBase + '/').pathname.replace(/\/+$/, '') || '/' } catch { return String(value) }
  }
  const listed = new Set(locs.map(pathKey))
  const noindexInBody = (html) => /<meta name="robots" content="[^"]*noindex/i.test(html)
  const robotsLine = (directive) => all(robots.body || '', new RegExp(`^${directive}:\\s*(\\S+)`, 'gmi'))
  const blockedPaths = [...robotsLine('Disallow'), ...robotsLine('Noindex')]
  const blockedByRobots = (pathname) =>
    /\?/.test(pathname) ? /\*\?/.test(robots.body || '') : blockedPaths.some((rule) => {
      const base = rule.replace(/\/\*$/, '').replace(/\*.*$/, '')
      return base && (pathname === base || pathname.startsWith(`${base}/`))
    })

  /** What one URL says it is. */
  const classify = async (href) => {
    const response = await grab(href)
    if (!response.ok) return { href, status: 0, error: response.error }
    const canonical = first(response.body, /<link rel="canonical" href="([^"]+)"/)
    const title = first(response.body, /<title>([^<]*)<\/title>/)
    return {
      href,
      status: response.status,
      tag: response.robotsHeader || '',
      canonical,
      title,
      metaNoindex: noindexInBody(response.body),
      body: response.body,
    }
  }
  const indexable = (page) =>
    page.status === 200 && !/noindex/i.test(page.tag) && !page.metaNoindex

  // 1. The routes the app routes and the site has no page for. They must say so in
  //    the header, because the bytes they serve are the home page's bytes.
  const shells = []
  for (const route of SHELL_ROUTES) {
    const probe = route.path === '/admin' ? '/admin/' : route.path
    shells.push(await classify(`${siteBase}${probe}`))
  }
  const leaky = shells.filter((page) => indexable(page) && !blockedByRobots(new URL(page.href).pathname))
  check('every view-mode route is labelled out of the index', leaky.length === 0,
    leaky.map((page) => `${page.href.replace(siteBase, '')} ${page.status}`).join(' '))
  const gone = shells.filter((page) => page.status >= 400 || page.status === 0)
  if (gone.length) note('routes that do not answer here', gone.map((page) => `${page.href.replace(siteBase, '')} ${page.status || page.error}`).join(' '))
  // The reverse mistake is the one that empties the site: a real page on the list.
  check('and no listed clip or category page is noindex',
    shells.every((page) => (!page.href.includes('/watch/') && !page.href.includes('/browse/')) || indexable(page)))

  // 2. Every link the home page hands out. This is the frontier Google works from,
  //    so anything here that is neither listed nor labelled is a URL that will be
  //    discovered and then set aside.
  const hrefs = home.ok ? all(home.body, /<a[^>]+href="([^"#]+)"/g) : []
  const sameOrigin = hrefs
    .map((href) => { try { return new URL(href, siteBase + '/') } catch { return null } })
    .filter(Boolean)
    .filter((url) => url.origin === origin.origin && !url.pathname.startsWith('/assets/'))
    .map((url) => url.pathname + url.search)
  const unique = [...new Set(sameOrigin)]
  const unlabelled = []
  for (const path of unique.slice(0, 40)) {
    if (listed.has(pathKey(path))) continue
    if (blockedByRobots(path)) continue
    const page = await classify(`${siteBase}${path}`)
    // Reachable, indexable, not listed — and its own canonical names a DIFFERENT
    // path: that is Google's "Duplicate, Google chose different canonical" line, and
    // the reason a crawl budget goes to a page nobody asked for.
    if (indexable(page) && page.canonical && pathKey(page.canonical) !== pathKey(path)) {
      unlabelled.push(`${path} -> canonical ${pathKey(page.canonical)}`)
    }
  }
  note('links on the home page', `${unique.length} same-origin, ${listed.size} listed in sitemap.xml`)
  if (unlabelled.length) {
    for (const line of unlabelled.slice(0, 12)) note('reachable, indexable, not its own canonical', line)
    check('nothing on the page is an unlabelled duplicate of another URL', false, `${unlabelled.length} found`)
  } else {
    check('nothing on the page is an unlabelled duplicate of another URL', true)
  }

  // 3. The parameter shapes. Google invents these once it sees one query URL that
  //    answers 200, and an unbounded set of them is what a "Discovered" backlog of
  //    hundreds is normally made of.
  for (const probe of ['/?utm_source=google', '/results?q=test', '/browse/pov/?sort=newest']) {
    const page = await classify(`${siteBase}${probe}`)
    const path = new URL(page.href).pathname + new URL(page.href).search
    const handled = !page.ok || page.status >= 400 || blockedByRobots(path) || !indexable(page)
    check(`${probe} is not a second copy of a page`, handled,
      `${page.status} tag=${page.tag || 'none'} canonical=${(page.canonical || '').replace(siteBase, '') || 'none'}`)
  }

  // 4. <lastmod> is the field that decides what gets re-crawled; a future date makes
  //    Google stop trusting it for the whole file.
  const lastmods = all(sitemap.body || '', /<lastmod>([^<]+)<\/lastmod>/g)
  const future = lastmods.filter((day) => day > new Date().toISOString().slice(0, 10))
  check('no <lastmod> claims a date that has not happened', lastmods.length === 0 || future.length === 0,
    future.slice(0, 3).join(' '))
  // Title collisions are the other half of "Discovered – currently not indexed": a
  // page whose title repeats another's has nothing to be indexed for.
  const titles = new Map()
  for (const loc of locs.slice(0, 30)) {
    const page = await classify(loc)
    if (page.title) titles.set(page.title, (titles.get(page.title) || 0) + 1)
  }
  const dupeTitles = [...titles].filter(([, count]) => count > 1)
  check('listed pages have distinct titles', dupeTitles.length === 0,
    dupeTitles.slice(0, 3).map(([title, count]) => `${count}\u00d7 ${title}`).join(' | '))
  if (locs.length > 30) note('spot-checked 30 of the listed pages for title collisions')
}

// -------------------------------------------------- IndexNow key file ----
// The one file whose absence is invisible in the app and total for the engine: with it
// missing, every submission the Worker makes is answered 403 and Bing keeps indexing
// only what it stumbles on. A rebuild can also publish a DIFFERENT key from the one the
// Worker submits — Pages got a new VITE_INDEXNOW_KEY, the Worker kept its old secret —
// and that reads as a verified, working site from both dashboards. Both halves are
// checked here because only the live host knows what it is actually serving.
console.log('\n— IndexNow (Bing, Yandex, Seznam, Naver)')
{
  // A key is not a secret — it is a public ownership token, so reading it out of the
  // committed default is legitimate; the flag exists for a rotated key you have not
  // committed yet.
  const key = (opt('--indexnow-key') || process.env.VITE_INDEXNOW_KEY || INDEXNOW_KEY_DEFAULT)
    .trim().toLowerCase()
  if (!/^[0-9a-f]{32}$/.test(key)) {
    note('skipped the key-file check', `"${key.slice(0, 12)}" is not a 32-hex-digit key — pass --indexnow-key`)
  } else {
    const keyFile = await grab(`${siteBase}/${key}.txt`)
    const said = check('the key file answers 200 at the site root',
      keyFile.ok && keyFile.status === 200,
      keyFile.ok ? String(keyFile.status) : keyFile.error)
    if (said) {
      check('it contains exactly the key Bing is sent',
        keyFile.body.replace(/^/, '').trim() === key,
        `it says "${keyFile.body.trim().slice(0, 40)}"`)
      check('and is served as a plain file, not the SPA',
        !/<\s*!doctype|<div id="root"/i.test(keyFile.body.slice(0, 400)) &&
          !/text\/html/i.test(keyFile.type || ''),
        keyFile.type || '')
    } else {
      console.log(`      ${key.slice(0, 8)}…${key.slice(-4)}.txt — a 404 here means IndexNow is OFF for this host:` +
        ' the build never published the file, so the Worker’s submissions are rejected with 403.')
    }
  }
}

// ------------------------------------------------------ a video page ----
console.log('\n— one video page (the URL people actually share)')
if (videoLoc) {
  const video = await grab(absolute(videoLoc))
  if (check('the video URL answers 200', video.ok && video.status === 200, video.ok ? String(video.status) : video.error)) {
    const vc = first(video.body, /<link rel="canonical" href="([^"]+)"/)
    check('it is canonical to itself on this host', onSite(vc), vc)
    check('it is indexable', /content="index, follow/.test(video.body), first(video.body, /<meta name="robots" content="([^"]+)"/))
    check('it carries a title for the card', /<meta property="og:title" content="[^"]{4,}"/.test(video.body))
    const image = first(video.body, /<meta property="og:image" content="([^"]+)"/)
    check('its card image is an absolute https URL', /^https:\/\/.+/.test(image), image)
    check('it declares a VideoObject', video.body.includes('"@type":"VideoObject"'))
    // Bing will verify from any URL it can fetch, and the pages its crawler
    // actually spends requests on are the ones the sitemap lists. A token on the
    // home page only is the version that half-works.
    check('the same page carries the Bing token once',
      (video.body.match(/name="msvalidate\.01"/g) || []).length === 1,
      `${(video.body.match(/name="msvalidate\.01"/g) || []).length} found`)
    check('the answer is cacheable at the edge', !/no-store/i.test(video.cache), video.cache)
    if (/^https:\/\/.+/.test(image)) {
      const card = await grab(image)
      check('and that card image really loads', card.ok && card.status === 200,
        `${image} — ${card.ok ? `${card.status} ${card.type}` : card.error}`)
    }
  }
} else {
  note('skipped the video-page checks', 'no /v/ URL to test')
}

// ------------------------------------------------------ a category page ----
if (categoryLoc) {
  console.log('\n— one category page')
  const category = await grab(absolute(categoryLoc))
  if (check('the category URL answers 200', category.ok && category.status === 200, category.ok ? String(category.status) : category.error)) {
    check('it is canonical to itself on this host', onSite(first(category.body, /<link rel="canonical" href="([^"]+)"/)))
    check('it is indexable', /content="index, follow/.test(category.body))
    check('it shows a breadcrumb a crawler can read', /aria-label="Breadcrumb"/.test(category.body))
    check('it lists clips rather than an empty shell',
      /\/watch\//.test(category.body) || /\/v\//.test(category.body),
      'no clip link in the raw HTML — the category page is a shell to a crawler')
  }
}

// ------------------------------------------------------ the dashboard ----
console.log('\n— the dashboard (must stay reachable, must stay out of the index)')
const admin = await grab(`${siteBase}/admin/`)
if (check('/admin/ answers', admin.ok && admin.status < 400, admin.ok ? String(admin.status) : admin.error)) {
  check('/admin/ is NOT moved by the host hop', admin.status !== 301, `301 -> ${admin.location}`)
  const hidden = /noindex/i.test(admin.robotsHeader) || /name="robots" content="[^"]*noindex/i.test(admin.body)
  check('/admin/ tells crawlers to stay out', hidden, `header="${admin.robotsHeader}"`)
}
for (const ghostPath of ['/v/this-id-does-not-exist-99999/', '/watch/this-id-does-not-exist-99999/']) {
  const ghost = await grab(`${siteBase}${ghostPath}`)
  if (ghost.ok) {
    const safe = ghost.status === 404 || /noindex/i.test(ghost.robotsHeader) || /content="[^"]*noindex/i.test(ghost.body)
    check(`an unknown video id is not indexable (${ghostPath.split('/')[1]})`, safe,
      `${ghost.status} header="${ghost.robotsHeader}"`)
  } else {
    note('unknown-id probe failed', ghost.error)
  }
}

// The alias must not become a second copy of the clip in the index. On a host whose
// middleware renders `/watch/<id>/` live, this is also the proof that the titled URL
// — not the address that happened to be requested — is what gets published.
if (videoLoc && /\/watch\//.test(videoLoc)) {
  const legacyPath = videoLoc.replace(/\/watch\/([^/]+)\/[^/]+\/$/, '/v/$1/')
  if (legacyPath !== videoLoc) {
    const alias = await grab(absolute(legacyPath))
    if (check('the old /v/<id>/ address still answers', alias.ok && alias.status === 200, alias.ok ? String(alias.status) : alias.error)) {
      const aliasCanonical = first(alias.body, /<link rel="canonical" href="([^"]+)"/)
      check('and it names the titled watch URL as canonical',
        aliasCanonical.replace(/\/+$/, '') === videoLoc.replace(/\/+$/, ''), aliasCanonical)
    }
  }
}

// ------------------------------------------------------ what is deployed ----
console.log('\n— which deploy is live')
// The stamp is the answer to "did my deploy land?" — but an empty build field is
// normal and honest: it is written only when the build could reach the Worker's
// /health, so it reports itself as a note rather than a failure.
const stamp = await grab(`${siteBase}/publish-stamp.json`)
if (stamp.ok && stamp.status === 200 && stamp.body.includes('"build"')) {
  const build = first(stamp.body, /"build":"([^"]*)"/)
  const wanted = opt('--expect-build')
  if (wanted) check('the live build is the Worker you pasted', build === wanted, `live=${build || 'none'} wanted=${wanted}`)
  if (build) note('live Worker build', build)
  else note('no Worker stamp in this build', 'the build could not reach /health, so it will rebuild nightly — on Pages that usually means VITE_TELEGRAM_FEED_URL is unset or the Worker is down')
} else {
  note('no publish-stamp.json', stamp.ok ? `HTTP ${stamp.status}` : 'this host predates the deploy stamp; a rebuild ships it')
}

// ------------------------------------------------------ the old hostname ----
const oldUrl = opt('--old')
if (oldUrl) {
  console.log('\n— the previous hostname (a silent copy is worse than a 404)')
  const oldBase = new URL(oldUrl)
  const oldSite = oldBase.origin + oldBase.pathname.replace(/\/+$/, '')
  const probes = [`${oldSite}/`]
  if (videoLoc) probes.push(absolute(videoLoc).replace(origin.origin, oldBase.origin))
  for (const url of probes) {
    const response = await grab(url)
    if (!response.ok) {
      check(`${url} answers`, false, response.error)
      continue
    }
    const moved = response.status === 301 && onSite(response.location)
    check(
      `${url.replace(oldSite, '') || '/'} is a 301 onto this host`,
      moved,
      response.status === 200
        ? `it serves a full copy here — set VITE_SITE_URL to ${siteBase} on the Pages project and redeploy; that is what arms the host hop`
        : `${response.status} -> ${response.location}`,
    )
  }
} else {
  note('no --old host given', `add  --old https://rawclips.pages.dev  to prove the move is permanent, not duplicated`)
}

// ------------------------------------------------- http forced + www ----
if (origin.protocol === 'https:' && !local) {
  console.log('\n— the two loose ends people forget')
  const insecure = await grab(`http://${origin.host}/`)
  if (insecure.ok) {
    check('plain http gives way to https', insecure.status >= 301 && insecure.status < 390,
      `${insecure.status}: the site answers over http — turn on SSL/TLS → Always Use HTTPS`)
  } else {
    note('http probe', insecure.error)
  }
  if (!origin.hostname.startsWith('www.')) {
    const www = await grab(`https://www.${origin.host}/`)
    if (!www.ok) {
      note('www is not attached yet', 'add it under Pages → Custom domains → Set up a domain; until then typed-in www traffic is simply lost')
    } else if (www.status === 200) {
      check('www is moved to the bare domain, not served twice', false, 'it serves the site at both hostnames — the middleware hop needs VITE_SITE_URL set to the apex')
    } else {
      check('www is moved to the bare domain', www.status === 301 && onSite(www.location), `${www.status} -> ${www.location}`)
    }
  }
}

// ------------------------------------------------------- the Worker's own view ----
//
// A domain move has a second half that no page on the site can show you: the
// Worker holds its OWN `SITE_URL` variable (it is what the bot's `/admin` reply and
// any link it hands out are built from), and a Worker variable is invisible from
// the outside — nothing the site serves is built from it. So `/health` prints it,
// and asking the Worker directly is the only proof that the bot is not still
// pointing people at the old hostname. The build stamp rides along in the same
// line, which answers the other question nobody can remember the answer to: is the
// Worker that is deployed the Worker that is in this repository?
const workerUrl = opt('--worker')
if (workerUrl) {
  console.log('\n— the Worker (the bot, the feed, and every link it hands out)')
  const health = await grab(`${workerUrl.replace(/\/+$/, '')}/health`)
  if (check('the Worker answers /health', health.ok && health.status === 200, health.ok ? String(health.status) : health.error)) {
    const stamp = first(health.body, /build (\d{4}-\d{2}-\d{2}\.\d+)/)
    const siteVar = first(health.body, /· site (\S+)/)
    // '(variable)' or '(stored)' after the origin tells you which knob to turn: the
    // dashboard's own button, or the environment in Cloudflare.
    const siteFrom = first(health.body, /· site \S+ \((variable|stored)\)/) || ''
    let repoStamp = ''
    try {
      repoStamp = (readFileSync(new URL('../worker/worker.js', import.meta.url), 'utf8').match(/WORKER_BUILD = '([^']+)'/) || [])[1] || ''
    } catch {
      note('cannot read worker/worker.js', 'skipping the deployed-vs-repository comparison')
    }
    check('the deployed Worker is the code in this repo', !repoStamp || stamp === repoStamp,
      `deployed ${stamp || 'no stamp in /health'} vs repository ${repoStamp || '?'}` +
      (stamp && repoStamp && stamp !== repoStamp ? ' — the running Worker predates these fixes: paste worker/worker.js into the dashboard and press Deploy, then re-check' : ''))
    check('SITE_URL is set on the Worker', Boolean(siteVar) && siteVar !== 'unset',
      siteVar || 'no `· site` field — this Worker predates that report, so update it')
    if (siteVar && siteVar !== 'unset') {
      if (siteVar === 'unset') {
        note('Worker SITE_URL', 'unset — the bot sends the admin link as plain text. Press "Link this\n  domain" in /admin/, or set the variable; /health says which of the two it used.')
      }
      let workerHost = ''
      try { workerHost = new URL(siteVar).hostname } catch { workerHost = '' }
      // A local `dist/` build is legitimately paired with the production Worker,
      // so on loopback this is information, never a failure.
      if (local) {
        note('Worker SITE_URL vs this local target', `the Worker links ${workerHost} (checking a local build, so that is expected)`)
      } else {
        check('and it names the hostname under test, not a stale one', workerHost === origin.hostname,
          `the Worker links ${workerHost || siteVar}${siteFrom ? ` (from its ${siteFrom} config)` : ''}, this check is about ${origin.hostname}`)
      }
    } else {
      note('the Worker has no SITE_URL', 'the bot cannot link to the site: set SITE_URL = ' + `${origin.protocol}//${origin.hostname} under Workers → Settings → Variables, then Deploy`)
    }
  }
} else {
  note('no --worker host given', 'add  --worker https://<name>.<account>.workers.dev  to prove the bot links here as well')
}

console.log(`\nSummary: ${passed} passed, ${failed} failed, ${noted} note(s)`)
if (failed) {
  console.log('Work the ✗ lines top-down: a hostname that does not resolve makes every finding below it meaningless.')
  process.exit(1)
}
console.log('The live site agrees with itself. Next: Search Console → Add property (Domain) → submit sitemap.xml → URL Inspection on the homepage and three video pages.')
