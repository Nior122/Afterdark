#!/usr/bin/env node
/**
 * Tests functions/_middleware.ts — the redirect/direct-mode gate.
 *
 *   npm run verify:middleware
 *
 * The middleware is bundled with esbuild and driven with fake Pages contexts,
 * so the rules are checked without deploying: which URLs redirect, which never
 * do, and that a video page added after the build still gets a 200.
 */
import { mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const outfile = join(root, 'node_modules', '.tmp', 'middleware.cjs')
await mkdir(dirname(outfile), { recursive: true })
await build({
  entryPoints: [join(root, 'functions/_middleware.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile,
  logLevel: 'warning',
})
const { onRequest } = await import(pathToFileURL(outfile).href)

const WORKER = 'https://worker.test'
const SITE = 'https://site.test'

let passed = 0
let failed = 0
const check = (name, condition, extra = '') => {
  if (condition) {
    passed += 1
    console.log(`  ✓ ${name}`)
  } else {
    failed += 1
    console.log(`  ✗ ${name} ${extra}`)
  }
}

/** Make a context; `next` returns 200 unless `missing` says 404. */
function context(path, { settings = null, accept = 'text/html', method = 'GET', missing = [], shell = true, slash308 = false, siteUrl = '', ua = '', host = '', feedUrl = WORKER } = {}) {
  // `host` lets a scenario pretend the request arrived on some other hostname —
  // a branch preview, or the free `.pages.dev` name a project never loses.
  const url = `${host || SITE}${path}`
  const headers = { accept }
  if (ua) headers['user-agent'] = ua
  return {
    request: new Request(url, { method, headers }),
    env: {
      VITE_TELEGRAM_FEED_URL: feedUrl,
      VITE_SITE_URL: siteUrl,
      ASSETS: {
        fetch: async () =>
          shell
            ? new Response(
                '<!doctype html><html><head><title>s</title><meta name="robots" content="noindex, follow" /></head><body>SHELL</body></html>',
                { status: 200, headers: { 'Content-Type': 'text/html' } },
              )
            : new Response('missing', { status: 404 }),
      },
    },
    // `slash308` impersonates Pages' trailing-slash normalization, which a
    // static site would answer for '/admin' with a browser-cacheable 308.
    next: async () =>
      slash308 && path === '/admin'
        ? new Response(null, { status: 308, headers: { Location: `${url}/` } })
        : new Response('STATIC', { status: missing.includes(path) ? 404 : 200 }),
    _settings: settings,
  }
}

const realFetch = globalThis.fetch
function withSettings(settings, feed = 'fail') {
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url === `${WORKER}/api/settings`) return Response.json(settings)
    if (url === `${WORKER}/api/videos`) {
      if (feed === 'fail') return new Response('down', { status: 500 })
      return Response.json({ videos: feed })
    }
    return new Response('unexpected fetch ' + url, { status: 500 })
  }
}

const run = async (path, options) => {
  withSettings(options?.settings ?? null, options?.feed)
  return onRequest(context(path, options))
}

// ---------------------------------------------------------------- public ----
console.log('— public mode never redirects')
{
  const settings = { mode: 'public', redirectUrl: 'https://ads.example.com/offer', ads: { enabled: false } }
  const home = await run('/', { settings })
  check('home passes through', home.status === 200 && !home.headers.get('location'), `${home.status}`)
  const browse = await run('/browse/POV', { settings })
  check('category page passes through', browse.status === 200)
  // /browse/<slug>/ is the exact form the sitemap and the category pages use
  // (scripts/seo.mjs: categoryPageUrl). If the middleware ever decided to redirect
  // or 404 that shape, the sitemap would point at a broken URL.
  const slashed = await run('/browse/pov/', { settings })
  check('the sitemap form of a category URL (/browse/<slug>/) answers 200', slashed.status === 200, `${slashed.status}`)
  const missingCategory = await run('/browse/never-built/', { settings })
  check('a category published after the build still reaches the app', missingCategory.status === 200, `${missingCategory.status}`)

  // The above passed while the real case was broken. A category with fewer than two clips has
  // NO prerendered file (`categoryPages(videos, { minVideos: 2 })`), and the category bar links
  // it anyway — so the honest simulation is `next()` answering 404, which is what Pages does
  // for /browse/masturbation/ on a build where that row is still empty.
  const thin = await run('/browse/masturbation/', { settings, missing: ['/browse/masturbation/'] })
  const thinHtml = await thin.text()
  check('a category with no prerendered file is served from the app, not 404',
    thin.status === 200 && thinHtml.includes('SHELL'), `${thin.status} ${thinHtml.slice(0, 40)}`)
  check('the thin row is noindex, so the two-clip SEO rule still holds',
    (thin.headers.get('x-robots-tag') || '').includes('noindex'), thin.headers.get('x-robots-tag'))
  check('and it is not cacheable, because the next upload changes it',
    (thin.headers.get('cache-control') || '').includes('no-store'), thin.headers.get('cache-control'))
  const thinHead = await run('/browse/onlyfans/', { settings, missing: ['/browse/onlyfans/'], method: 'HEAD' })
  check('HEAD on an unbuilt row answers 200 with no body',
    thinHead.status === 200 && (await thinHead.text()) === '', `${thinHead.status}`)
  const builtRow = await run('/browse/pov/', { settings })
  const builtBody = await builtRow.text()
  check('a built category page is untouched: Pages answers its own file',
    builtRow.status === 200 && builtBody.includes('STATIC') && !builtRow.headers.get('x-robots-tag'),
    `${builtRow.status} ${builtRow.headers.get('x-robots-tag')}`)
  const noShell = await onRequest(context('/browse/masturbation/', { settings, missing: ['/browse/masturbation/'], shell: false }))
  check('with no shell at all the 404 is honest', noShell.status === 404, `${noShell.status}`)

  // No Worker configured at all: the settings read that used to gate this branch does not
  // happen, so the row has to be served from the same fallback. A deployment can be in that
  // state for a whole afternoon (missing build variable) and the category bar is still on screen.
  const dark = await run('/browse/masturbation/', { settings, missing: ['/browse/masturbation/'], feedUrl: '' })
  check('an unbuilt row answers even with no feed configured', dark.status === 200, `${dark.status}`)
  check('and it is still the app, not a static stub', (await dark.text()).includes('SHELL'))
  const darkOther = await run('/explore', { settings, missing: ['/explore'], feedUrl: '' })
  check('a route that is not a category row is left alone', darkOther.status === 404, `${darkOther.status}`)

  // A POST is not a page view. Rewriting one into HTML would answer a form submission
  // with a document and hide the real 404 from whoever is testing the API.
  const posted = await run('/browse/masturbation/', { settings, missing: ['/browse/masturbation/'], method: 'POST' })
  check('only GET/HEAD take the fallback', posted.status === 404, `${posted.status}`)
}

// ---------------------------------------------------------------- direct ----
console.log('— direct mode + redirect URL')
{
  const settings = { mode: 'direct', redirectUrl: 'https://ads.example.com/offer', ads: { enabled: false } }
  const home = await run('/', { settings })
  check('home answers a real 302', home.status === 302, `${home.status}`)
  check('302 points at the configured URL', home.headers.get('location') === 'https://ads.example.com/offer')
  check('302 is not cacheable', (home.headers.get('cache-control') || '').includes('no-store'))
  check('302 varies on Accept', (home.headers.get('vary') || '').includes('Accept'))

  for (const path of ['/browse/POV', '/browse/pov/', '/explore', '/trending', '/results?q=x', '/nonsense']) {
    const response = await run(path, { settings })
    check(`${path} redirects too`, response.status === 302, `${response.status}`)
  }

  const video = await run('/v/v-pov-kat-mar10/', { settings })
  check('prerendered video page is never redirected', video.status === 200, `${video.status}`)

  const newVideo = await run('/v/tg-new-video/', { settings, missing: ['/v/tg-new-video/'] })
  check('video added after the build gets a 200', newVideo.status === 200, `${newVideo.status}`)
  check('fallback shell is served', (await newVideo.text()).includes('SHELL'))
  check('fallback is noindex', (newVideo.headers.get('x-robots-tag') || '').includes('noindex'))

  for (const path of ['/admin/', '/admin', '/assets/index.js', '/sitemap.xml', '/robots.txt', '/favicon.svg', '/thumbnails/x.jpg', '/avatars/a.svg']) {
    const response = await run(path, { settings })
    check(`${path} never redirects`, response.status === 200, `${response.status}`)
  }

  const assets = await run('/assets/index.js', { settings, accept: '*/*' })
  check('asset requests pass through', assets.status === 200)
}

console.log('— direct mode without a URL, and failure modes')
{
  const noUrl = await run('/', { settings: { mode: 'direct', redirectUrl: '', ads: { enabled: false } } })
  check('no URL set -> neutral page, no redirect', noUrl.status === 200)

  const offline = await run('/', { settings: null })
  check('worker unreachable -> no redirect', offline.status === 200)

  const self = await run('/', { settings: { mode: 'direct', redirectUrl: `${SITE}/loop`, ads: { enabled: false } } })
  check('self-redirect is ignored (no loop)', self.status === 200)

  const bad = await run('/', { settings: { mode: 'direct', redirectUrl: 'javascript:alert(1)', ads: { enabled: false } } })
  check('non-http URL is ignored', bad.status === 200)
}

console.log('— the dashboard is never redirected or bounced')
{
  const settings = { mode: 'direct', redirectUrl: 'https://elsewhere.example/go', ads: { enabled: false } }
  let settingsCalls = 0
  globalThis.fetch = async () => {
    settingsCalls += 1
    return Response.json(settings)
  }
  const direct = await onRequest(context('/admin', { slash308: true }))
  const directHtml = await direct.text()
  globalThis.fetch = realFetch

  check('GET /admin answers 200 — no 308 the browser could cache', direct.status === 200, `${direct.status}`)
  check('the dashboard file is served directly', directHtml.includes('SHELL'))
  check('the admin path never waits on the Worker', settingsCalls === 0, `${settingsCalls} fetch(es)`)
  check('admin replies are not cacheable', (direct.headers.get('cache-control') || '').includes('no-store'))
  check('admin stays noindex', (direct.headers.get('x-robots-tag') || '').includes('noindex'))

  const slashed = await run('/admin/', { settings })
  check('GET /admin/ is a direct 200 too', slashed.status === 200, `${slashed.status}`)

  const head = await run('/admin', { settings, method: 'HEAD' })
  check('HEAD /admin answers 200 without a body', head.status === 200 && (await head.text()) === '')

  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url === `${WORKER}/api/settings`) return Promise.reject(new Error('offline'))
    return new Response('unexpected fetch ' + url, { status: 500 })
  }
  const offline = await onRequest(context('/admin', { slash308: true }))
  check('the dashboard loads even while the Worker is offline', offline.status === 200)
  globalThis.fetch = realFetch

  const noFile = await onRequest(context('/admin', { shell: false, slash308: true }))
  check('without a prerendered dashboard file the normal site flow applies', noFile.status === 308, `${noFile.status}`)
}

console.log('— a hung Worker is cut off, never waited on')
{
  // Black-holed origin: the request only settles when the caller aborts it.
  globalThis.fetch = async (input, init) => {
    const url = String(input)
    if (url !== `${WORKER}/api/settings`) return new Response('unexpected fetch ' + url, { status: 500 })
    return new Promise((_resolve, reject) => {
      const signal = init && init.signal
      if (signal && typeof signal.addEventListener === 'function') {
        signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
      }
    })
  }
  const startedAt = Date.now()
  const raced = await Promise.race([
    onRequest(context('/', { settings: null })),
    new Promise((resolve) => setTimeout(() => resolve('TIMEOUT'), 6000)),
  ])
  const elapsed = Date.now() - startedAt
  check('hung Worker is cut off instead of hanging the navigation', raced !== 'TIMEOUT' && raced.status === 200,
    raced === 'TIMEOUT' ? 'the page request was still waiting' : '')
  check('cutoff happens within the timeout budget', elapsed < 5000, `${elapsed}ms`)
}

console.log('— no feed origin configured')
{
  globalThis.fetch = realFetch
  const bare = {
    request: new Request(`${SITE}/`, { headers: { accept: 'text/html' } }),
    env: {},
    next: async () => new Response('STATIC', { status: 200 }),
  }
  const response = await onRequest(bare)
  check('no Worker configured -> site behaves as before', response.status === 200)
}

// ------------------------------------------------ live SEO head for new videos ----
console.log('— live SEO head for videos published after the last build')
{
  const settings = { mode: 'public', redirectUrl: '', ads: { enabled: false } }
  const feed = [
    {
      id: 'w-fresh-clip',
      title: 'Fresh Clip',
      category: 'Amateur',
      description: 'Posted minutes ago.',
      thumbUrl: 'https://worker.test/api/videos/w-fresh-clip/thumb.jpg',
      streamUrl: 'https://worker.test/api/videos/w-fresh-clip/stream.mp4',
      sourceUrl: 'https://blog.test/fresh.mp4',
      sourceKind: 'file',
      durationSec: 61,
      views: 7,
      createdAt: Date.UTC(2026, 9, 30),
    },
  ]
  const page = await run('/v/w-fresh-clip/', { settings, missing: ['/v/w-fresh-clip/'], feed })
  const html = await page.text()
  check('unbuilt video page answers 200', page.status === 200, `${page.status}`)
  check('live page gets the video title', /<title>Fresh Clip — AmateurBae<\/title>/.test(html), html.slice(0, 300))
  check('live page is indexable', /content="index, follow/.test(html), html.slice(0, 400))
  check('the noindex header is gone on a real video page', !page.headers.get('x-robots-tag'))
  // The canonical is the titled watch URL, not the address that happened to be
  // requested: `/v/<id>/` and `/watch/<id>/` are two names for one document, and a
  // live head that points at whichever name was used would create a duplicate for
  // every shape a link ever took.
  check('canonical points at the titled watch URL, whichever shape was asked for',
    html.includes(`href="${SITE}/watch/w-fresh-clip/fresh-clip/"`), /rel="canonical" href="[^"]*"/.exec(html)?.[0] || '')
  check('VideoObject JSON-LD is injected with real views', html.includes('"@type":"VideoObject"') && html.includes('"userInteractionCount":7'))
  check('OG block asks the proxy for the big poster a card needs', html.includes('property="og:image" content="https://worker.test/api/videos/w-fresh-clip/thumb.jpg?poster=1"'))
  check('live pages revalidate within the minute', (page.headers.get('cache-control') || '').includes('max-age=60'))

  const missingId = await run('/v/w-nope-nope/', { settings, missing: ['/v/w-nope-nope/'], feed })
  check('an id the live feed does not know gets a real 404', missingId.status === 404, `${missingId.status}`)

  const offline = await run('/v/w-fresh-clip/', { settings, missing: ['/v/w-fresh-clip/'] })
  check('feed unreachable -> old shell, noindex, never a false 404', offline.status === 200 && (offline.headers.get('x-robots-tag') || '').includes('noindex'))

  const custom = await run('/v/w-fresh-clip/', {
    settings,
    missing: ['/v/w-fresh-clip/'],
    feed,
    siteUrl: 'https://afterdark.example',
  })
  // This used to assert that the *body* carried a canonical pointing elsewhere.
  // That was the weaker answer: a page served on a hostname that is not the site
  // is a duplicate no matter what its head claims. The middleware now moves the
  // request instead, so the check follows the move and proves the canonical is
  // still pinned once the site answers on its own host.
  check(
    'a hostname that is not the site is moved rather than duplicated',
    custom.status === 301 && custom.headers.get('location') === 'https://afterdark.example/v/w-fresh-clip/',
    `${custom.status} -> ${custom.headers.get('location')}`,
  )
  const onHome = await run('/v/w-fresh-clip/', { settings, missing: ['/v/w-fresh-clip/'], feed, siteUrl: SITE })
  check(
    'VITE_SITE_URL pins the canonical when the site answers on its own host',
    (await onHome.text()).includes(`href="${SITE}/watch/w-fresh-clip/fresh-clip/"`),
  )
}

// -------------------------------------------------- one hostname ----
console.log('\n— the site answers on exactly one hostname')
{
  const settings = { mode: 'public', redirectUrl: 'https://ads.example.com/offer', ads: { enabled: false } }
  const CANON = 'https://afterdark.example'
  const moved = (path, opts = {}) => run(path, { settings, siteUrl: CANON, ...opts })

  const home = await moved('/')
  check('the free preview hostname is moved to the site hostname', home.status === 301, `${home.status}`)
  check('the move points at the same path on the canonical host', home.headers.get('location') === `${CANON}/`)
  check('a move is permanent, so signals carry across', (home.headers.get('cache-control') || '').includes('max-age=3600'), home.headers.get('cache-control') || '')

  const deep = await moved('/v/w-hop-clip/?utm=1')
  check('path and query survive the move', deep.status === 301 && deep.headers.get('location') === `${CANON}/v/w-hop-clip/?utm=1`,
    deep.headers.get('location') || `${deep.status}`)

  const card = await moved('/v/w-hop-clip/', { ua: 'WhatsApp/2.23.0', accept: '*/*' })
  check('a preview bot is moved too — the card lives on the canonical URL', card.status === 301, `${card.status}`)

  let fetches = 0
  globalThis.fetch = async (input) => {
    fetches += 1
    return Response.json(settings)
  }
  const cheap = await onRequest(context('/v/w-hop-clip/', { siteUrl: CANON }))
  globalThis.fetch = realFetch
  check('the move costs no Worker request', cheap.status === 301 && fetches === 0, `${fetches} fetch(es)`)

  const offline = await moved('/v/w-unknown-9/', { missing: ['/v/w-unknown-9/'] })
  check('an id nobody knows is moved rather than answered 404', offline.status === 301, `${offline.status}`)

  const admin = await moved('/admin')
  check('the dashboard is NOT moved — it stays reachable on any host', admin.status === 200 && (admin.headers.get('location') || '') === '', `${admin.status}`)

  const api = await run('/api/scrape', { settings, siteUrl: CANON, method: 'POST' })
  check('only GET/HEAD moves; a POST reaches its function', api.status !== 301, `${api.status}`)

  const same = await run('/', { settings, siteUrl: SITE })
  check('the canonical host serves the page itself, no hop', same.status === 200, `${same.status}`)

  const unconfigured = await run('/', { settings })
  check('with VITE_SITE_URL unset nothing moves (preview builds stay usable)', unconfigured.status === 200, `${unconfigured.status}`)

  const subpath = await moved('/x', { siteUrl: `${CANON}/Afterdark` })
  check('a sub-path deployment is left alone (no path arithmetic invented)', subpath.status !== 301, `${subpath.status}`)

  const junk = await run('/', { settings, siteUrl: 'not a url' })
  check('a malformed VITE_SITE_URL cannot break the site', junk.status === 200, `${junk.status}`)

  const insecure = await run('/', { settings, siteUrl: 'http://afterdark.example' })
  check('an http canonical is honoured, not dropped', insecure.status === 301 && insecure.headers.get('location') === 'http://afterdark.example/',
    insecure.headers.get('location') || `${insecure.status}`)

  const trailing = await run('/', { settings, siteUrl: `${CANON}/` })
  check('a trailing slash in the variable is not read as a sub-path', trailing.status === 301, `${trailing.status}`)

  const robots = await moved('/robots.txt')
  check('robots.txt and the sitemap move with the site', robots.status === 301 && robots.headers.get('location') === `${CANON}/robots.txt`)

  // The migration trap in one line: the domain is bought, the DNS is done, the Pages
  // project still has VITE_SITE_URL = https://<project>.pages.dev from before. The
  // rule above would then 301 the *new domain* onto the free hostname — a real site
  // bouncing itself to a platform alias because one variable was never edited.
  // A free hostname is an alias of a deployment, never the identity of a site, so
  // when they disagree the hostname that answered wins.
  const staleVar = { mode: 'public', redirectUrl: '', ads: { enabled: false } }
  const staleFeed = [
    {
      id: 'w-hop-clip',
      title: 'Hop Clip',
      category: 'Amateur',
      description: 'Only here to be looked up.',
      thumbUrl: 'https://worker.test/api/videos/w-hop-clip/thumb.jpg',
      streamUrl: 'https://worker.test/api/videos/w-hop-clip/stream.mp4',
      sourceKind: 'file',
      durationSec: 44,
      views: 3,
      createdAt: Date.UTC(2026, 9, 30),
    },
  ]

  const notMoved = await run('/v/w-hop-clip/', { settings: staleVar, siteUrl: 'https://rawclips.pages.dev' })
  check('a real domain is never redirected onto a free platform hostname', notMoved.status !== 301,
    `${notMoved.status} -> ${notMoved.headers.get('location') || 'none'}`)

  const staleHead = await run('/v/w-hop-clip/', {
    settings: staleVar,
    missing: ['/v/w-hop-clip/'],
    feed: staleFeed,
    siteUrl: 'https://rawclips.pages.dev',
  })
  const staleHtml = await staleHead.text()
  check('and the live head canonicalises to the domain that answered, on the titled path', staleHtml.includes(`href="${SITE}/watch/w-hop-clip/hop-clip/"`),
    /<link rel="canonical" href="([^"]+)"/.exec(staleHtml)?.[1])
  // Guarded against a vacuous pass: with the platform guard missing this response is
  // an empty 301 body, and "the string is not in the document" would then be true.
  check('the page is a real document before its hostname is judged', staleHtml.length > 500, `${staleHtml.length} bytes`)
  check('and the old hostname is nowhere in it', !staleHtml.includes('rawclips.pages.dev'),
    (staleHtml.match(/https:\/\/rawclips\.pages\.dev[^"\s<]*/) || [])[0] || '')

  // The guard must not swallow the legitimate direction: a branch preview is a copy
  // of the project, and the project's own pages.dev name is its canonical.
  globalThis.fetch = realFetch
  const preview = await onRequest(
    context('/v/w-hop-clip/', { host: 'https://deadbeef.rawclips.pages.dev', siteUrl: 'https://rawclips.pages.dev' }),
  )
  check('platform-to-platform still moves (a branch preview defers to the project)', preview.status === 301 && preview.headers.get('location') === 'https://rawclips.pages.dev/v/w-hop-clip/',
    `${preview.status} -> ${preview.headers.get('location') || 'none'}`)

  const ontoDomain = await onRequest(
    context('/x', { host: 'https://deadbeef.rawclips.pages.dev', siteUrl: 'https://amateurbae.com' }),
  )
  check('a preview hostname is moved onto the bought domain', ontoDomain.status === 301 && ontoDomain.headers.get('location') === 'https://amateurbae.com/x',
    `${ontoDomain.status} -> ${ontoDomain.headers.get('location') || 'none'}`)
}


// ------------------------------------------------------ link previews ----
// What the owner sees when they paste a video link into a chat. A titled link
// (/watch/<id>/<slug>/) is prerendered with its own og: block and answers for
// itself. The slugless shapes still in circulation — /watch/<id>, which the bot
// posted before the title joined the URL — have no file of their own, so a preview
// agent is handed to the prerendered /v/<id>/ page. A browser is never moved: it
// renders the clip and the app adds the slug itself.
console.log('\n— link previews on the in-app /watch/ route')
{
  const public_ = { mode: 'public', redirectUrl: '', ads: { enabled: false } }
  const direct = { mode: 'direct', redirectUrl: 'https://ads.example.com/offer', ads: { enabled: false } }
  const BOT_UAS = [
    'WhatsApp/2.23.18.0',
    'TelegramBot (like TwitterBot)',
    'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
    'Twitterbot/1.0',
    'Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)',
    'Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)',
    'Mozilla/5.0 (iPhone; CPU iPhone OS 13_4_5 like Mac OS X) like Gecko BridgeBot/1.0 crds_fetcher ios ivars bot imessagebot predarbots',
    'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
  ]
  for (const ua of BOT_UAS) {
    const res = await run('/watch/tg-4493bfffd4d3', { settings: public_, ua })
    check(`preview fetch (${ua.split(/\s+/)[0].slice(0, 22)}) is answered by the video page`,
      res.status === 302 && res.headers.get('location') === `${SITE}/v/tg-4493bfffd4d3/`,
      `${res.status} ${res.headers.get('location')}`)
  }

  const hop = await run('/watch/tg-4493bfffd4d3/', { settings: public_, ua: 'WhatsApp/2.23.18.0' })
  check('the trailing-slash form hops the same way', hop.status === 302 && hop.headers.get('location') === `${SITE}/v/tg-4493bfffd4d3/`)
  check('the preview hop is never cacheable (a shared cache must not hand it to a browser)',
    (hop.headers.get('cache-control') || '').includes('no-store') && (hop.headers.get('vary') || '').includes('User-Agent'),
    `${hop.headers.get('cache-control')} / ${hop.headers.get('vary')}`)

  const human = await run('/watch/tg-4493bfffd4d3', { settings: public_, ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36' })
  check('a person on /watch/<id> sees no redirect at all', human.status === 200 && !human.headers.get('location'), `${human.status} ${human.headers.get('location')}`)

  const directHuman = await run('/watch/tg-4493bfffd4d3', { settings: direct, ua: 'Mozilla/5.0 (Macintosh) Safari/537.36' })
  // Inverted on purpose. `/watch/<id>` used to be an in-app fragment, so in
  // link-only mode it was fair to funnel it to the offer like any other page.
  // It is now the canonical VIDEO address — the one the sitemap advertises and the
  // share button copies — and direct mode promises that video links keep working.
  // Funnelling it would break every link sent before the mode was switched.
  check('direct mode plays a video link instead of funnelling it away',
    directHuman.status === 200 && !directHuman.headers.get('location'),
    `${directHuman.status} ${directHuman.headers.get('location') || 'none'}`)

  // A link that already carries the title IS the canonical page — the build wrote a
  // real file there. Hopping it to /v/ would make the chat app preview, and the
  // crawler index, a different URL from the one the site shares.
  const titledBot = await run('/watch/tg-4493bfffd4d3/clip-title/', { settings: public_, ua: 'WhatsApp/2.23.18.0' })
  check('a titled watch link is answered where it stands, never bounced to /v/',
    titledBot.status !== 302, `${titledBot.status} -> ${titledBot.headers.get('location') || 'none'}`)
  const titledHuman = await run('/watch/tg-4493bfffd4d3/clip-title/', { settings: public_, ua: 'Mozilla/5.0 Chrome/120' })
  check('and a person following that link from a chat app lands on it too',
    titledHuman.status === 200 && !titledHuman.headers.get('location'),
    `${titledHuman.status} ${titledHuman.headers.get('location') || 'none'}`)
  const directBot = await run('/watch/tg-4493bfffd4d3', { settings: direct, ua: 'WhatsApp/2.23.18.0' })
  check('direct mode still shows the card to the chat app', directBot.status === 302 && directBot.headers.get('location') === `${SITE}/v/tg-4493bfffd4d3/`)

  for (const path of ['/watch', '/watch/', '/watch/a.png', '/watching/tg-1']) {
    const res = await run(path, { settings: public_, ua: 'WhatsApp/2.23.18.0' })
    check(`${path} is left alone even for a bot`, !res.headers.get('location'), `${res.status} ${res.headers.get('location')}`)
  }

  globalThis.fetch = realFetch
  const noOrigin = {
    request: new Request(`${SITE}/watch/tg-4493bfffd4d3`, { headers: { accept: 'text/html', 'user-agent': 'WhatsApp/2.23.18.0' } }),
    env: {},
    next: async () => new Response('STATIC', { status: 200 }),
  }
  const bareHop = await onRequest(noOrigin)
  check('the preview hop works without a Worker configured', bareHop.status === 302 && bareHop.headers.get('location') === `${SITE}/v/tg-4493bfffd4d3/`, `${bareHop.status}`)

  const videoBot = await run('/v/tg-4493bfffd4d3/', { settings: public_, ua: 'WhatsApp/2.23.18.0' })
  check('the video page itself is served, not redirected', videoBot.status === 200, `${videoBot.status}`)

  // The composed preview card lives at /previews/<id>.jpg. In direct mode every
  // HTML page that is not a video page is 302'd at the offer, so if that rule ever
  // caught the card, every chat preview would lose its picture — and a bot fetching
  // an image would be handed an offer. Both directions must stay a 200.
  for (const [label, ua] of [['visitor', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120'], ['WhatsApp', 'WhatsApp/2.23.18.0']]) {
    const image = await run('/previews/tg-4493bfffd4d3.jpg', { settings: direct, ua })
    check(`a card image is served as an image to a ${label}, never redirected to the offer`,
      image.status === 200 && !image.headers.get('location'), `${image.status} ${image.headers.get('location')}`)
  }
}

// ------------------------------------------- the paths that are not pages ----
//
// `/shorts`, `/results`, `/library` … are routes inside one single-page app. They
// have no file, so Pages answers them with the catalogue document — the same bytes
// as `/`, whose `<link rel=canonical>` and `<meta name=robots>` both say "the home
// page". Left alone, Google crawls all ten of them, reads them as copies of the root,
// and spends the crawl budget the video pages needed. The header is the only
// instrument that can tell them apart, and the list is `SHELL_ROUTES` in
// scripts/seo.mjs so the header file, robots.txt and this code agree by construction.
console.log('\n\u2014 the paths that are not pages')
{
  const settings = { mode: 'public', redirectUrl: 'https://ads.example.com/offer', ads: { enabled: false } }
  for (const path of [
    '/explore', '/shorts', '/trending', '/subscriptions', '/library', '/history',
    '/watch-later', '/liked', '/results', '/results?q=amateur', '/channel/some-channel', '/v/_shell.html',
  ]) {
    const res = await run(path, { settings })
    check(`${path} is marked noindex so it cannot compete with /`,
      res.status === 200 && res.headers.get('x-robots-tag') === 'noindex, follow',
      `${res.status} ${res.headers.get('x-robots-tag')}`)
  }
  // The other direction is the one that can take the site out of the index: a real
  // page must never pick up the tag.
  for (const path of ['/', '/browse/pov/', '/watch/tg-1/clip-title/', '/v/tg-1/']) {
    const res = await run(path, { settings })
    check(`${path} is a page and is left indexable`, !res.headers.get('x-robots-tag'),
      `${res.status} x-robots-tag: ${res.headers.get('x-robots-tag')}`)
  }
  const admin = await run('/admin', { settings })
  check('the dashboard keeps its own noindex answer', (admin.headers.get('x-robots-tag') || '').includes('noindex'),
    admin.headers.get('x-robots-tag'))

  const junkFeed = [{
    id: 'w-junk-clip',
    title: 'Telegram video',
    createdAt: Date.now(),
    thumbUrl: `${WORKER}/api/videos/w-junk-clip/thumb.jpg`,
    streamUrl: `${WORKER}/api/videos/w-junk-clip/stream.mp4`,
  }]
  const junk = await run('/watch/w-junk-clip/', { settings, feed: junkFeed, missing: ['/watch/w-junk-clip/'] })
  const junkHtml = await junk.text()
  check('a clip published after the build with no caption is noindex on its live page',
    junk.status === 200 && junk.headers.get('x-robots-tag') === 'noindex, follow',
    `${junk.status} ${junk.headers.get('x-robots-tag')}`)
  check('and it still carries the card, because noindex is a search instruction, not a preview one',
    junkHtml.includes('property="og:title" content="Telegram video"') && junkHtml.includes('og:image'),
    junkHtml.slice(junkHtml.indexOf('<title>'), junkHtml.indexOf('<title>') + 60))
  const namedFeed = [{ ...junkFeed[0], id: 'w-named-clip', title: 'A caption worth ranking' }]
  const named = await run('/watch/w-named-clip/', { settings, feed: namedFeed, missing: ['/watch/w-named-clip/'] })
  check('a captioned clip is indexable from its first minute',
    named.status === 200 && !named.headers.get('x-robots-tag'), named.headers.get('x-robots-tag'))
}

globalThis.fetch = realFetch
console.log(`\n${failed ? `${failed} check(s) failed` : `all ${passed} checks passed`}`)
process.exit(failed ? 1 : 0)
