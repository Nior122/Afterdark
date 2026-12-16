#!/usr/bin/env node
/**
 * DOM check: mounts the real app in jsdom and asserts behaviour that static
 * HTML cannot show — the mode gate, the standalone video page and the
 * dashboard sign-in.
 *
 *   npm i --no-save jsdom      # once; kept out of package.json on purpose
 *   npm run verify:dom
 */
const { execFileSync } = require('node:child_process')
const { readFileSync } = require('node:fs')
const path = require('node:path')
const { JSDOM } = require('jsdom')

const root = path.join(__dirname, '..')
const bundle = path.join(root, 'node_modules', '.tmp', 'dom-app.cjs')

execFileSync(
  path.join(root, 'node_modules', '.bin', 'esbuild'),
  [
    path.join(__dirname, 'dom-entry.tsx'),
    '--bundle',
    '--platform=browser',
    '--format=cjs',
    '--jsx=automatic',
    `--outfile=${bundle}`,
    '--loader:.css=empty',
    '--log-level=warning',
    '--define:import.meta.env={"VITE_SITE_URL":"https://afterdark.test","VITE_TELEGRAM_FEED_URL":"https://worker.test","BASE_URL":"/"}',
  ],
  { stdio: 'inherit' },
)

let mode = 'public'
// Optional payloads the admin endpoints answer with (portrait-thumb checks).
let adminVideos = []
let adminDrafts = []
let feedVideos = []
// Flip to true to answer /api/admin/views/daily the way a Worker that predates
// the endpoint does — the dashboard must explain itself, not sit empty.
let dailyViewsMissing = false
// Flip to true to answer like the shipped Worker: view counting off. The card must
// explain the zero instead of showing one, and stop polling a meter that cannot move.
let countingOff = false
// When set, the settings fixture answers with the Worker's own slot counts while carrying no ad
// text at all — a copy that lost its tags between the Worker and the screen.
let adsServeShape = null
// Where the Worker thinks the site lives. `unset` is the state that leaves the bot's
// /admin command without a link, so the dashboard has to be able to fix it.
let siteState = { site: '', source: 'unset' }
// Whether the simulated Worker can hold more than one browse row per clip. False models the build
// the owner is actually running when they report "the categories don't save": it answers 200 to a
// PATCH carrying `categories`, stores only `category`, and echoes the record without the list.
// The dashboard must read that as a FAILED save rather than printing "Saved." — see the two
// scenarios that flip this.
let workerCategories = false
const WORKER_CAPS = ['video-categories', 'bulk-add-categories']
// The stamp the fixture reports, so a refused save can name the build it came from.
let workerStamp = '2026-12-12.9'
const requests = []
// The same calls, but with the verb: a GET and a POST to one settings URL look
// identical in `requests`, and the counting switch is only proven to work if the
// dashboard actually *posts* it.
const requestLog = []
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// Read from the source, not restated: the day the built-in funnel changes, every assertion
// here has to follow it without anyone remembering to edit three files.
const FUNNEL_DEFAULT = (/export const DEFAULT_FUNNEL_URL = '([^']+)'/.exec(
  readFileSync(path.join(root, 'src', 'lib', 'settings.tsx'), 'utf8'),
) || [])[1]

// Same rule for the brand name: the logo's alt text is the site's own name, taken from the file that
// defines it rather than typed here, so the harness cannot pass on a stale string.
const BRAND = (/export const SITE_NAME = '([^']+)'/.exec(
  readFileSync(path.join(root, 'src', 'lib', 'site.ts'), 'utf8'),
) || [])[1]
if (!BRAND) {
  console.error('✗ verify-dom: SITE_NAME was not found in src/lib/site.ts')
  process.exit(1)
}
if (!FUNNEL_DEFAULT) {
  console.error('✗ verify-dom: DEFAULT_FUNNEL_URL was not found in src/lib/settings.tsx')
  process.exit(1)
}

function setupDom(pathname, accepted = true, session = null) {
  const dom = new JSDOM(
    '<!doctype html><html><head><base href="/"></head><body><div id="root"></div></body></html>',
    { url: `https://afterdark.test${pathname}`, pretendToBeVisual: true },
  )
  const { window } = dom
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  // The age gate now lives inside the router, so it is part of every page.
  // Default the harness to a returning visitor; one scenario tests the gate.
  if (accepted) window.localStorage.setItem('afterdark.age.v1', 'yes')
  // The admin token lives in sessionStorage (see lib/admin.ts), not localStorage.
  for (const [key, value] of Object.entries(session || {})) window.sessionStorage.setItem(key, value)
  window.scrollTo = () => {}
  window.HTMLElement.prototype.scrollIntoView = () => {}
  for (const key of [
    'window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'CustomEvent',
    'MutationObserver', 'getComputedStyle', 'sessionStorage', 'localStorage',
  ]) {
    global[key] = key === 'window' ? window : window[key]
  }
  global.window = window
  global.document = window.document
  global.IS_REACT_ACT_ENVIRONMENT = true
  return dom
}

function mockFetch() {
  global.fetch = async (input, init) => {
    const url = String(input)
    const method = String((init && init.method) || 'GET').toUpperCase()
    requests.push(url)
    requestLog.push({ url, method, body: String((init && init.body) || '') })
    if (url.endsWith('/api/settings')) return new Response(JSON.stringify({ mode }), { status: 200 })
    // The cache gauge reads headers, so the feed fixture has to answer with the markers the
    // Worker sets. `?fresh=1` is the bypass that fills the entry; the plain request after it
    // is the hit that proves the entry came back.
    if (url.includes('/api/videos') && /[?&]fresh=1/.test(url)) {
      return new Response(JSON.stringify({ videos: feedVideos }), {
        status: 200,
        headers: {
          'content-type': 'application/json', 'cache-control': 'public, max-age=60',
          'access-control-expose-headers': 'Cache-Control, Content-Type, X-Feed-Cache, X-Edge-Cache',
          'x-feed-cache': 'miss', 'x-edge-cache': 'bypass',
        },
      })
    }
    if (url.endsWith('/api/videos')) {
      return new Response(JSON.stringify({ videos: feedVideos }), {
        status: 200,
        headers: {
          'content-type': 'application/json', 'cache-control': 'public, max-age=60',
          'access-control-expose-headers': 'Cache-Control, Content-Type, X-Feed-Cache, X-Edge-Cache',
          'x-feed-cache': 'hit', 'x-edge-cache': 'hit',
        },
      })
    }
    if (url.endsWith('/api/admin/site')) {
      if (method === 'POST') {
        try { siteState = { site: new URL(JSON.parse(String((init && init.body) || '{}')).url).origin, source: 'stored' } } catch { /* not an origin */ }
        return new Response(JSON.stringify({ ok: true, ...siteState }), { status: 200 })
      }
      return new Response(JSON.stringify(siteState), { status: 200 })
    }
    if (url.endsWith('/api/admin/settings')) {
      // A real Worker persists what the dashboard posts. The counting fixture is
      // deliberately writable, so the toggle can be followed all the way to the
      // reply instead of only to the request.
      if (method === 'POST') {
        try {
          const posted = JSON.parse(String((init && init.body) || '{}'))
          if (typeof posted.count_views === 'boolean') countingOff = !posted.count_views
        } catch { /* the fixture only understands what it posts */ }
      }
      return new Response(
        JSON.stringify({
          mode, modes: ['public', 'direct'], github: false, feedUrl: 'https://worker.test',
          count_views: !countingOff,
          // Which build is answering, and what it claims to be able to do. An older Worker reports
          // no stamp and no capabilities, which is what the dashboard has to work with in the field.
          build: workerStamp,
          ...(workerCategories ? { capabilities: WORKER_CAPS } : {}),
          // The Worker holds no ad code but DID receive a save — the exact state that looked like
          // "everything is fine on my dashboard" while a visitor saw no banner.
          adsUpdatedAt: Date.now() - 60000,
          adsReceipt: { at: Date.now() - 60000, chars: { header: 0, native: 0, sidebar: 0, footer: 0, video: 0, popunder: 0 }, keys: ['header'] },
          ...(adsServeShape ? { adsServe: adsServeShape } : {}),
        }),
        { status: 200 },
      )
    }
    // `?heal=1` is the dashboard's Refresh button (it also asks for a self-heal), so the
    // fixture answers both spellings of the list endpoint.
    if (/\/api\/admin\/videos(\?.*)?$/.test(url) && !url.includes('/videos/')) {
      return new Response(JSON.stringify({ videos: adminVideos, total: adminVideos.length }), { status: 200 })
    }
    if (url.endsWith('/api/admin/views/daily')) {
      if (dailyViewsMissing) return new Response('{"error":"not-found"}', { status: 404 })
      return new Response(JSON.stringify({
        day: '2026-11-04',
        count: 7,
        yesterday: 3,
        counting: !countingOff,
        history: [
          { day: '2026-10-29', count: 0 }, { day: '2026-10-30', count: 0 }, { day: '2026-10-31', count: 0 },
          { day: '2026-11-01', count: 0 }, { day: '2026-11-02', count: 0 }, { day: '2026-11-03', count: 3 },
          { day: '2026-11-04', count: 7 },
        ],
      }), { status: 200 })
    }
    if (url.endsWith('/api/admin/drafts')) return new Response(JSON.stringify({ drafts: adminDrafts }), { status: 200 })
    // The mutation endpoints, answered the way build 2026-12-11.1 answers them: the
    // PATCH echoes the SAVED RECORD (and a KV record has no `views` field), the DELETE
    // echoes the id. Those echoes are what let the dashboard update a row in place
    // instead of re-listing the catalogue, so the fixtures must be honest about them.
    const oneVideo = /^https:\/\/worker\.test\/api\/admin\/videos\/([A-Za-z0-9_-]+)$/.exec(url)
    if (oneVideo && method === 'PATCH') {
      const patch = JSON.parse(String((init && init.body) || '{}'))
      const row = adminVideos.find((v) => v.id === oneVideo[1]) || { id: oneVideo[1], category: 'POV', title: '' }
      // A Worker that has never heard of `categories` ignores the key entirely — it is not an error,
      // it is an unknown field in a JSON body. Everything else saves, and the reply is the record as
      // it was actually stored, which is the only proof the dashboard gets.
      const applied = workerCategories ? patch : { ...patch, categories: undefined }
      const saved = { ...row, ...applied, updatedAt: 1700000000000 }
      if (!workerCategories) delete saved.categories
      adminVideos = adminVideos.map((v) => (v.id === saved.id ? saved : v))
      return new Response(JSON.stringify({
        ok: true,
        video: {
          id: saved.id, title: saved.title, category: saved.category, description: saved.description,
          tags: saved.tags, updatedAt: saved.updatedAt,
          ...(saved.categories ? { categories: saved.categories } : {}),
        },
      }), { status: 200 })
    }
    if (oneVideo && method === 'DELETE') {
      adminVideos = adminVideos.filter((v) => v.id !== oneVideo[1])
      return new Response(JSON.stringify({ ok: true, deleted: oneVideo[1] }), { status: 200 })
    }
    if (url.endsWith('/api/admin/videos/bulk-patch') && method === 'POST') {
      const patch = JSON.parse(String((init && init.body) || '{}'))
      const ids = (patch.ids || [])
      // The two bulk verbs, as each generation of the Worker understands them. An old one has never
      // seen `addCategories`: it is not an error to send it, the key is simply absent from the fields
      // the route copies, so the call answers 200 with `updated` full and nothing appended. That is
      // the silence the client now refuses to read as success.
      const knowsAppend = workerCategories
      adminVideos = adminVideos.map((v) => {
        if (!ids.includes(v.id)) return v
        const next = { ...v }
        if (typeof patch.category === 'string' && patch.category) next.category = patch.category
        if (knowsAppend && Array.isArray(patch.addCategories) && patch.addCategories.length) {
          const held = Array.isArray(next.categories) && next.categories.length ? next.categories : [next.category]
          const wanted = patch.addCategories.filter((c) => c && !held.some((h) => String(h).toLowerCase() === String(c).toLowerCase()))
          const rows = [...held, ...wanted]
          next.categories = rows
          next.category = rows[0]
        }
        if (!knowsAppend) delete next.categories
        return next
      })
      return new Response(JSON.stringify({
        ok: true, updated: ids, missing: [], category: patch.category,
        videos: adminVideos.filter((v) => ids.includes(v.id)),
      }), { status: 200 })
    }
    // A held upload edited from the Drafts tab, same two generations of Worker, same silence:
    // `drafts/{id}` on an old build stores `category` and forgets `categories` existed, and still
    // answers 200. The dashboard reads that reply, not the status.
    const oneDraft = /^https:\/\/worker\.test\/api\/admin\/drafts\/([A-Za-z0-9_-]+)$/.exec(url)
    if (oneDraft && method === 'PATCH') {
      const patch = JSON.parse(String((init && init.body) || '{}'))
      const row = adminDrafts.find((d) => d.id === oneDraft[1]) || { id: oneDraft[1], category: 'POV', title: '' }
      const applied = workerCategories ? patch : { ...patch, categories: undefined }
      const saved = { ...row, ...applied }
      if (!workerCategories) delete saved.categories
      adminDrafts = adminDrafts.map((d) => (d.id === saved.id ? saved : d))
      return new Response(JSON.stringify({ ok: true, draft: saved }), { status: 200 })
    }
    if (url.endsWith('/api/admin/kv-stats')) return new Response(JSON.stringify({
      build: '2026-12-11.1', isolateUptimeMs: 45_000,
      totals: { ops: 9, reads: 5, writes: 4, deletes: 0, lists: 0 },
      routes: [{ route: 'admin GET videos', requests: 1, ops: 5, reads: 4, writes: 1 }],
    }), { status: 200 })
    return new Response('{}', { status: 200 })
  }
}

function mountApp(pathname, currentMode, accepted = true, session = null) {
  mode = currentMode
  const dom = setupDom(pathname, accepted, session)
  mockFetch()
  delete require.cache[require.resolve(bundle)]
  require(bundle).mount(dom.window.document.getElementById('root'))
  return dom
}

let failures = 0
const check = (name, condition, detail = '') => {
  if (condition) console.log(`  ✓ ${name}`)
  else {
    failures += 1
    console.log(`  ✗ ${name} ${detail}`)
  }
}

async function run() {
  let dom = mountApp('/', 'direct')
  await wait(500)
  let text = dom.window.document.body.textContent
  check('direct mode: settings requested', requests.some((url) => url.endsWith('/api/settings')))
  check('direct mode: catalogue hidden', !/Latest videos|Popular categories|\bShorts\b/i.test(text), text.slice(0, 120))
  check('direct mode: neutral message', /isn’t available|not available/i.test(text), text.slice(0, 160))
  check('direct mode: no links', dom.window.document.querySelectorAll('a').length === 0)
  check('direct mode: no video ids', !dom.window.document.body.innerHTML.includes('v-pov-tatum-christine'))

  dom = mountApp('/', 'public', false)
  await wait(700)
  text = dom.window.document.body.textContent
  check('first visit: age gate renders (no blank page)', /18\+ only/i.test(text), text.slice(0, 120))
  {
    // The gate is the first thing every visitor sees, so the brand on it has to be the real artwork.
    const dialog = dom.window.document.querySelector('[role="dialog"]')
    const gateArt = dialog && dialog.querySelector('img[alt]')
    // Note the gate sits *inside* the router (Root renders <BrowserRouter><CatalogueRoot>, and
    // CatalogueRoot returns <AgeGate><App/></AgeGate>), so this artwork is a link home. The invariant
    // that actually matters — the component surviving a render with no router around it, which once
    // blanked the page — is asserted against the source by scripts/verify.mjs, because nothing in this
    // harness mounts the gate that way any more.
    check('the age gate shows the brand artwork, named for the site',
      Boolean(gateArt) && gateArt.getAttribute('alt') === BRAND &&
        /\/logo\.png$/.test(gateArt.getAttribute('src') || ''),
      JSON.stringify({ src: gateArt?.getAttribute('src'), alt: gateArt?.getAttribute('alt') }))
    check('and it is on the dark plate, so white lettering is not painted onto a white card',
      /bg-black/.test(gateArt?.parentElement?.className || ''), gateArt?.parentElement?.className)
  }

  dom = mountApp('/', 'public')
  await wait(700)
  text = dom.window.document.body.textContent
  check('public mode: catalogue renders', /Latest videos|Popular categories/i.test(text), text.slice(0, 200))
  check('public mode: has internal links', dom.window.document.querySelectorAll('a').length > 0)
  {
    // The header logo is the brand at its smallest and most repeated: one banner for the wide bar,
    // one square mark for the narrow one, and never a third thing. `compact` decides which file loads,
    // so a regression here is either two banners side by side or a phone showing a 900px-wide image
    // at 36px tall — both of which look like a bug to the visitor and neither of which any other
    // check in this file would notice.
    const header = dom.window.document.querySelector('header')
    const art = [...(header?.querySelectorAll('img[alt]') || [])]
    const wide = art.find((img) => /\/logo\.png$/.test(img.getAttribute('src') || ''))
    const mark = art.find((img) => /\/logo-mark\.png$/.test(img.getAttribute('src') || ''))
    check('header: the brand artwork is there, both responsive variants, nothing else',
      art.length === 2 && Boolean(wide) && Boolean(mark),
      `${art.length} image(s): ${art.map((i) => i.getAttribute('src')).join(' ')}`)
    check('header: each is named for the site and drawn on a plate',
      art.every((img) => img.getAttribute('alt') === BRAND && /bg-black/.test(img.parentElement?.className || '')),
      art.map((img) => img.parentElement?.className).join(' | ').slice(0, 90))
    check('header: the banner is the one for wide bars and the mark for narrow ones',
      /lg:block/.test(wide?.closest('.hidden, [class*="lg\\:block"]')?.className || '') &&
        /lg:hidden/.test(mark?.closest('[class*="lg\\:hidden"]')?.className || ''),
      `${wide?.closest('div')?.className} || ${mark?.closest('div')?.className}`)
    check('header: the sizes are declared, so the row does not jump when the art arrives',
      Number(wide?.getAttribute('width')) === 900 && Number(wide?.getAttribute('height')) === 280 &&
        Number(mark?.getAttribute('width')) === 320 && Number(mark?.getAttribute('height')) === 320,
      JSON.stringify(art.map((i) => [i.getAttribute('width'), i.getAttribute('height')])))
    check('header: the artwork is a link home, and only one of them is a link per breakpoint',
      art.filter((img) => img.closest('a')).length === 2 &&
        art.every((img) => (img.closest('a')?.getAttribute('aria-label') || '').startsWith(BRAND)),
      art.map((img) => img.closest('a')?.getAttribute('aria-label')).join(' | '))
  }

    // The owner asked for two categories on the site. A category the bot can file a clip under
    // but the site cannot browse is worse than neither: the clip exists and nobody can find it.
    const chips = Array.from(dom.window.document.querySelectorAll('a[href*="/browse/"]'))
      .map((a) => `${(a.textContent || '').trim()}|${a.getAttribute('href')}`)
    const labels = chips.join(' ').replace(/\|[^ ]*/g, '')
    check('the category bar offers the categories the owner asked for',
      chips.some((c) => c.startsWith('Masturbation|')) && chips.some((c) => c.startsWith('OnlyFans|')),
      labels.slice(0, 240))
    check('and each one links to the browse row the build will page',
      chips.includes('Masturbation|/browse/masturbation/')
        && chips.includes('OnlyFans|/browse/onlyfans/'),
      chips.filter((c) => /masturbation|onlyfans/.test(c)).join(' '))

  // More than eight older feed records must not hide newer seeded uploads.
  feedVideos = [
    ...Array.from({ length: 10 }, (_, i) => ({
      id: `tg-old-${i}`, title: `Older feed video ${i}`, category: 'Homemade',
      sourceUrl: `https://example.test/embed/old-${i}`, createdAt: Date.parse('2026-09-01T12:00:00Z') - i * 1000,
    })),
    { id: 'tg-newest', title: 'Newest feed video', category: 'Homemade',
      sourceUrl: 'https://example.test/embed/newest', createdAt: Date.parse('2026-11-01T12:00:00Z') },
  ]
  dom = mountApp('/', 'public')
  await wait(700)
  text = dom.window.document.body.textContent
  const feedTitle = text.indexOf('Newest feed video')
  const seededTitle = text.indexOf('Sunday Sex Show 55')
  const oldTitle = text.indexOf('Older feed video 0')
  check('latest: uploads, feed and seeds all reach the page', feedTitle >= 0 && seededTitle >= 0 && oldTitle >= 0)
  check('latest: all catalogue videos shown', text.includes('Older feed video 9') && text.includes('Isabella Clark') && text.includes('Swimming Public Pool'))
  const latestSection = [...dom.window.document.querySelectorAll('section')].find((section) => section.querySelector('h2')?.textContent === 'Latest videos')
  check('latest: chronological grid reads across rows', Boolean(latestSection?.querySelector('.grid')))

  // ---- shorts: sub-minute clips live in their own wall, not in the list ----
  const shortsSection = [...dom.window.document.querySelectorAll('section')].find((s) => s.querySelector('h2')?.textContent === 'Shorts')
  check('shorts: the 0:54 clip renders under a Shorts heading',
    Boolean(shortsSection) && /Twerking Aunty/.test(shortsSection.textContent || ''))
  check('shorts: the wall is a uniform grid and the list does not repeat it',
    Boolean(shortsSection?.querySelector('.grid')) && Boolean(latestSection) && !latestSection.textContent.includes('Twerking Aunty'))
  const shortTile = shortsSection?.querySelector('a[href*="/watch/"]')
  check('shorts: a tile links to the usual watch page',
    Boolean(shortTile && shortTile.getAttribute('href')?.includes('v-telegram-twerking-aunty')))
  check('shorts: every wall tile wears the red Short badge',
    Boolean(shortsSection) && shortsSection.querySelectorAll('a[href*="/watch/"]').length > 0 &&
      [...shortsSection.querySelectorAll('a[href*="/watch/"]')].every((a) => a.querySelector('.bg-red-600')) &&
      /short/i.test(shortsSection.querySelector('.bg-red-600')?.textContent || ''),
    shortsSection?.innerHTML.slice(0, 240))
  check('shorts: the long-video list carries no badge', Boolean(latestSection) && !latestSection.querySelector('.bg-red-600'))

  // ---- bottom tab bar + the dedicated Shorts page ----
  const navAnchors = [...dom.window.document.querySelectorAll('nav[aria-label="Primary"] a')]
  check('bottom nav: Home · Categories · Shorts · Trending sit below the content',
    navAnchors.length === 4 &&
      ['Home', 'Categories', 'Shorts', 'Trending'].every((label, i) => navAnchors[i].textContent.trim() === label),
    JSON.stringify(navAnchors.map((a) => a.textContent)))
  check('bottom nav: real-path hrefs, no fragment, and the home tab marked current',
    !(navAnchors[0]?.getAttribute('href') || '').includes('#') &&
      ['/explore', '/shorts', '/trending'].every((href) => navAnchors.some((a) => (a.getAttribute('href') || '').includes(href))) &&
      navAnchors[0]?.getAttribute('aria-current') === 'page')
  const domShorts = mountApp('/shorts/', 'public')
  await wait(700)
  const shortsPageText = domShorts.window.document.body.textContent
  check('shorts page: lists the sub-minute clip and nothing longer',
    /Twerking Aunty/.test(shortsPageText) && !/Sunday Sex Show 55/.test(shortsPageText), shortsPageText.slice(0, 200))
  check('shorts page: the wall tab knows it is current',
    domShorts.window.document.querySelector('nav[aria-label="Primary"] a[href*="/shorts"]')?.getAttribute('aria-current') === 'page')

  // ---- every category row is on the site, on every surface that lists categories ----
  {
    const catalogue = require(bundle)
    const rows = catalogue.CATEGORY_ROWS
    const hrefs = (dom) => [...dom.window.document.querySelectorAll('a[href*="/browse/"]')]
      .map((a) => a.getAttribute('href') || '')

    const barDom = mountApp('/', 'public')
    await wait(700)
    const barLinks = [...barDom.window.document.querySelectorAll('a[href*="/browse/"]')]
    const chips = barLinks.filter((a) => /h-\[/.test(a.getAttribute('class') || '') && a.className.includes('rounded-full'))
    check(`the category strip offers all ${rows.length} rows plus "All", not a curated handful`,
      barLinks.length >= rows.length && rows.every((name) => barLinks.some((a) => (a.getAttribute('href') || '') === catalogue.browsePath(name))),
      `${barLinks.length} chips for ${rows.length} rows`)
    check('the chips are small boxes: 30px tall, 10px of side padding, no 38px pill left',
      chips.length > 0 && chips.every((a) => {
        const height = Number(/h-\[(\d+)px\]/.exec(a.getAttribute('class') || '')?.[1] || 99)
        return height <= 30 && /px-2\.5/.test(a.getAttribute('class') || '')
      }),
      chips.map((a) => /h-\[\d+px\]/.exec(a.getAttribute('class') || '')?.[0]).join(' '))
    barDom.window.close()

    const exploreDom = mountApp('/explore', 'public')
    await wait(700)
    const exploreLinks = hrefs(exploreDom)
    const absent = rows.filter((name) => !exploreLinks.includes(catalogue.browsePath(name)))
    check(`the tab labelled "Categories" lists all ${rows.length} categories`,
      absent.length === 0, `missing: ${absent.join(', ') || 'none'}`)
    check('a category tile still tells you how much is in it, and admits when the answer is nothing',
      /no clips yet/.test(exploreDom.window.document.body.textContent || ''),
      (exploreDom.window.document.body.textContent || '').slice(0, 120))
    const tileClasses = [...exploreDom.window.document.querySelectorAll('a[href*="/browse/"]')]
      .map((a) => a.getAttribute('class') || '')
      .filter((value) => /h-\[\d+px\]/.test(value))
    check('the category boxes are the small ones',
      tileClasses.length > 0 && tileClasses.every((value) => Number(/h-\[(\d+)px\]/.exec(value)[1]) <= 80),
      tileClasses.map((value) => /h-\[\d+px\]/.exec(value)[0]).join(' '))
    exploreDom.window.close()

    // A row nobody has tagged is still a row the owner added: it has to be reachable AND answer,
    // rather than being hidden because it looked unfinished.
    const emptyRow = rows.find((name) => catalogue.categoryIndex([]).some((row) => row.category === name))
    const thinDom = mountApp(catalogue.browsePath('Lesbian'), 'public')
    await wait(700)
    const thinText = thinDom.window.document.body.textContent || ''
    check('opening a row with no clips in the seed still shows the row, not a 404',
      Boolean(emptyRow) && /Nothing in Lesbian yet/.test(thinText) && /Add a video to this category/.test(thinText),
      thinText.slice(0, 140))
    check('and the strip marks the row you are on as current',
      Boolean(thinDom.window.document.querySelector('a[href="/browse/lesbian/"][data-active="true"][aria-current="page"]')),
      (thinDom.window.document.querySelector('a[href="/browse/lesbian/"]') || {}).outerHTML || 'no chip')
    thinDom.window.close()

    const drawerDom = mountApp('/', 'public')
    await wait(700)
    const fold = [...drawerDom.window.document.querySelectorAll('button')].find((b) => /categories$/i.test((b.textContent || '').trim()))
    const folded = hrefs(drawerDom)
    if (fold) fold.click()
    await wait(120)
    const unfolded = hrefs(drawerDom)
    check('the sidebar drawer holds the whole index behind one fold, not eight rows and silence',
      Boolean(fold) && rows.every((name) => unfolded.includes(catalogue.browsePath(name)))
        && unfolded.length > folded.length,
      `${folded.length} then ${unfolded.length} links, fold ${fold ? 'found' : 'missing'}`)
    drawerDom.window.close()
  }

  // ---- the two-minute catalogue rotation (src/lib/reshuffle.ts) ----
  const app = require(bundle)
  const src = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l']
  const shuffled1 = app.seededShuffle(src, app.reshuffleBucket())
  const shuffled2 = app.seededShuffle(src, app.reshuffleBucket())
  check(
    'rotation: one window, one order — and the input is never mutated',
    shuffled1.join() === shuffled2.join() && src.join() === 'a,b,c,d,e,f,g,h,i,j,k,l',
  )
  check('rotation: the next window reshuffles', app.seededShuffle(src, app.reshuffleBucket() + 1).join() !== shuffled1.join())
  check(
    'rotation: windows tick on a fixed two-minute grid',
    app.reshuffleBucket(0) === 0 && app.reshuffleBucket(119999) === 0 && app.reshuffleBucket(120000) === 1 &&
      app.msUntilNextBucket(180000) === 60000,
  )
  // Each card links twice (cover + title) with adjacent identical hrefs —
  // collapsing those leaves the grid's actual card order.
  const idsIn = (section) => {
    const hrefs = [...(section ? section.querySelectorAll('a[href*="/watch/"]') : [])].map((a) => a.getAttribute('href'))
    return hrefs.filter((href, i) => href !== hrefs[i - 1])
  }
  const firstPass = idsIn(latestSection)
  const bucketBefore = app.reshuffleBucket()
  const domB = mountApp('/', 'public')
  await wait(700)
  const bucketAfter = app.reshuffleBucket()
  const sectionB = [...domB.window.document.querySelectorAll('section')].find((s) => s.querySelector('h2')?.textContent === 'Latest videos')
  const secondPass = idsIn(sectionB)
  check(
    'rotation: reshuffle drops and duplicates nothing',
    firstPass.length > 8 && new Set(firstPass).size === firstPass.length &&
      firstPass.slice().sort().join() === secondPass.slice().sort().join(),
    `${firstPass.length} vs ${secondPass.length} cards`,
  )
  check(
    'rotation: fresh page loads agree inside a window',
    bucketBefore !== bucketAfter || firstPass.join() === secondPass.join(),
  )

  // ---- anti-capture player guard (src/lib/anticapture.ts) ----
  feedVideos = [{
    id: 'tg-guard-1', title: 'Guarded File Clip', category: 'Homemade',
    sourceUrl: 'https://files.example.test/clip.mp4', createdAt: Date.parse('2026-10-10T00:00:00Z'),
  }]
  const guardDom = mountApp('/watch/tg-guard-1/', 'public')
  await wait(700)
  const guardVideo = guardDom.window.document.querySelector('[data-capture-guard] video')
  check(
    'guard: player hides the native download button and PiP',
    /nodownload/.test(guardVideo?.getAttribute('controlslist') || '')
      && Boolean(guardVideo?.hasAttribute('disablepictureinpicture')),
    JSON.stringify({ c: guardVideo?.getAttribute('controlslist'), p: guardVideo?.hasAttribute('disablepictureinpicture') }),
  )
  check(
    'guard: no raw video URL text is printed anywhere on the page',
    !guardDom.window.document.body.textContent.includes('files.example.test'),
  )
  check(
    'guard: right-click save paths are disabled on the media element',
    guardVideo?.hasAttribute('controls') && !/[?&]download=/.test(guardVideo?.getAttribute('src') || '')
      && Boolean(guardDom.window.document.querySelector('[data-capture-guard]')),
  )

  // ---- play gate + the WhatsApp twin of the Telegram CTA ----
  {
    const cta = guardDom.window.document.querySelectorAll('a[data-cta]')
    const gateVideoEl = guardDom.window.document.querySelector('[data-capture-guard] video')
    check('cta: Text WhatsApp sits below Telegram, pointing at the funnel link',
      cta.length === 2 && cta[0].getAttribute('data-cta') === 'telegram' &&
        cta[1].getAttribute('data-cta') === 'whatsapp' &&
        cta[1].getAttribute('href') === FUNNEL_DEFAULT &&
        cta[1].getAttribute('target') === '_blank' && /noopener/.test(cta[1].getAttribute('rel') || ''),
      JSON.stringify([...cta].map((a) => a.getAttribute('href'))))

    // ---- the Telegram button in the fixed header (src/components/TelegramHeaderCta.tsx) ----
    // The ask is "top-right corner, on every page, the link that is under the videos". Three of
    // those four words are checkable here: it exists, it is in the bar that stays on screen, and it
    // is the SAME destination as the button below the player. "Every page" is the bundle harness's
    // job, because only it mounts the router at more than one path.
    const headerBar = guardDom.window.document.querySelector('header')
    const headerCtas = [...guardDom.window.document.querySelectorAll('a[data-header-cta="telegram"]')]
    const headerCta = headerCtas[0]
    check('header: exactly one Telegram button, in the bar, not in the page body',
      headerCtas.length === 1 && Boolean(headerCta?.closest('header')),
      `${headerCtas.length} button(s), inside header: ${Boolean(headerCta?.closest('header'))}`)
    check('header: it is in the bar that is fixed to the top, which is what makes it "on every page"',
      /fixed/.test(headerBar?.className || '') && /top-0/.test(headerBar?.className || ''),
      headerBar?.className?.slice(0, 60))
    check('header: same destination as the button under the video',
      Boolean(headerCta) && headerCta.getAttribute('href') === cta[0]?.getAttribute('href'),
      JSON.stringify({ header: headerCta?.getAttribute('href'), under: cta[0]?.getAttribute('href') }))
    check('header: opens a referrer-safe background tab',
      headerCta?.getAttribute('target') === '_blank' &&
        /noopener/.test(headerCta.getAttribute('rel') || '') &&
        /noreferrer/.test(headerCta.getAttribute('rel') || ''))
    const brand = guardDom.window.document.querySelector('header a[href$="/"], header [aria-label] a, header a')
    check('header: it sits right of the wordmark, in the corner the eye lands in',
      Boolean(brand && headerCta) &&
        (brand.compareDocumentPosition(headerCta) & Node.DOCUMENT_POSITION_FOLLOWING) > 0,
      'the button must come after the logo in the header row')
    check('header: it names itself to a screen reader instead of relying on the plane glyph',
      /Telegram/i.test(headerCta?.getAttribute('aria-label') || '') &&
        headerCta.querySelector('[aria-hidden="true"]') !== null,
      headerCta?.getAttribute('aria-label'))
    check('gate: the bare video element carries no autoplay', gateVideoEl && !gateVideoEl.hasAttribute('autoplay'))
    const opened = []
    guardDom.window.open = (url) => { opened.push(url); return null }
    guardDom.window.document.querySelector('[data-play-gate]')?.click()
    await wait(40)
    check('gate: first press opens the funnel and stays covering',
      opened.length === 1 && opened[0] === cta[1]?.getAttribute('href') &&
        Boolean(guardDom.window.document.querySelector('[data-play-gate]')))
    guardDom.window.document.querySelector('[data-play-gate]')?.click()
    await wait(40)
    check('gate: second press dissolves the gate and the player is live',
      !guardDom.window.document.querySelector('[data-play-gate]'))

    // ---- what a shared link becomes (src/lib/site.ts shareUrl) ----
    // The canonical URL, title and all. It used to be the /v/ page because that was
    // the only address with an og: block in its HTML; the watch page is prerendered
    // with the identical head now, so the link a person copies, the link the sitemap
    // advertises and the page a chat app previews are one URL instead of three.
    const prompts = []
    guardDom.window.prompt = (title, value) => {
      prompts.push(value)
      return value
    }
    const sharePill = [...guardDom.window.document.querySelectorAll('button')].find(
      (button) => (button.textContent || '').trim() === 'Share',
    )
    check('share: the watch page exposes a Share action', Boolean(sharePill))
    sharePill?.click()
    await wait(30)
    check('share: the copied link is the canonical titled URL',
      prompts.length === 1 && prompts[0] === 'https://afterdark.test/watch/tg-guard-1/guarded-file-clip/',
      JSON.stringify(prompts))

    const kebab = guardDom.window.document.querySelector('button[aria-label="More actions"]')
    kebab?.click()
    await wait(30)
    prompts.length = 0
    const shareItem = [...guardDom.window.document.querySelectorAll('[role="menuitem"]')].find(
      (button) => (button.textContent || '').trim() === 'Share',
    )
    check('share: the card menu has the same action', Boolean(shareItem))
    shareItem?.click()
    await wait(30)
    check('share: the card menu copies the same titled URL, not a /v/ alias',
      prompts.length === 1 && prompts[0] === 'https://afterdark.test/watch/tg-guard-1/guarded-file-clip/',
      JSON.stringify(prompts))
    // The address bar itself: a link that arrived without the title gets it added,
    // by replace (Back must still leave the clip the way it was found).
    check('route: the watch page put the title in the address bar',
      /\/watch\/tg-guard-1\/guarded-file-clip\/$/.test(guardDom.window.location.pathname),
      guardDom.window.location.pathname)
  }
  feedVideos = []

  // ---- links from before the clean-URL change (src/lib/site.ts legacyHashTarget) ----
  // Shared in Telegram, bookmarked, written into other people's pages: these cannot
  // 404 and cannot land on the home grid. The rewrite runs in main.tsx before
  // anything mounts, so the function is exercised here with its real inputs.
  {
    const { legacyHashTarget } = require(bundle)
    const VECTORS = [
      ['#/watch/tg-1', '/watch/tg-1/', 'the app route an older build copied'],
      ['#/watch/tg-1/', '/watch/tg-1/', 'a trailing slash changes nothing'],
      ['#/results?q=pov', '/results/?q=pov', 'the query survives the move'],
      ['#/browse/Pornhub', '/browse/Pornhub/', 'a category link'],
      ['#/shorts', '/shorts/', 'a tab link'],
      ['#top', '', 'a plain fragment is not a route'],
      ['#t=40', '', 'a player timestamp is not a route'],
      ['#/', '', 'an empty hash is the home page already'],
      ['#/watch/tg-1', '/Afterdark/watch/tg-1/', 'under a sub-path deployment'],
    ]
    for (const [hash, want, why] of VECTORS) {
      const base = hash === '#/watch/tg-1' && want.startsWith('/Afterdark') ? '/Afterdark/' : '/'
      check(`legacy hash ${hash} → ${want || 'left alone'} (${why})`, legacyHashTarget(hash, base) === want,
        legacyHashTarget(hash, base))
    }
  }

  dom = mountApp('/v/v-pov-tatum-christine/', 'direct')
  await wait(600)
  text = dom.window.document.body.textContent
  check('video page: renders its title', /Tatum Christine/.test(text), text.slice(0, 120))
  // The owner's Telegram CTA (a[data-cta]) is an intentional outbound link;
  // the invariant is about site navigation leaking onto standalone pages.
  check('video page: no anchors', dom.window.document.querySelectorAll('a:not([data-cta])').length === 0)
  check('video page: no related rail', !/Up next|Related/i.test(text))

  dom = mountApp('/admin/', 'public')
  await wait(500)
  text = dom.window.document.body.textContent
  check('dashboard: renders sign-in', /Owner sign-in|ADMIN_TOKEN/i.test(text), text.slice(0, 160))
  check('dashboard: token field present', Boolean(dom.window.document.querySelector('input[type="password"]')))

  // Signed-in dashboard with portrait media: both the Videos rows and the
  // Drafts cards must frame a taller-than-wide thumb portrait (56x96 video /
  // 56x80 draft, letterboxed) instead of cropping it into a landscape band.
  const portraitThumb = { width: 400, height: 711 }
  adminVideos = [{
    id: 'w-domportrait', title: 'Dom Portrait Video', category: 'POV', tags: ['POV'],
    durationSec: 2465, kind: 'link', tooLarge: false, views: 3,
    sourceUrl: 'https://t.me/testchannel/1343', streamUrl: null,
    thumbUrl: 'https://source.test/portrait.jpg', description: '', site: 't.me',
    createdAt: Date.now(), updatedAt: null, ...portraitThumb,
  }]
  adminDrafts = [{
    id: 'd-domportrait', title: 'Dom Portrait Draft', category: 'POV', tags: [],
    durationSec: 61, sourceUrl: 'https://t.me/testchannel/9001',
    thumbUrl: 'https://source.test/portrait.jpg', description: '', site: 't.me',
    createdAt: Date.now(), ...portraitThumb,
  }]
  dom = mountApp('/admin/', 'public', true, { 'afterdark.admin.v1': 'dom-admin-token' })
  await wait(700)
  {
    const cardText = (dom.window.document.querySelector('[data-daily-views]')?.textContent || '').replace(/\s+/g, ' ').trim()
    check('dashboard: Views today card totals the day',
      /^Views today7/.test(cardText) && /\+4 vs yesterday/.test(cardText) && /yesterday 3/.test(cardText),
      cardText.slice(0, 240))
    check('dashboard: the card names the Lagos reset',
      /resets in \d+h \d\dm, at 12:00 AM Lagos time \(WAT\)/.test(cardText), cardText.slice(0, 240))
    const bars = [...dom.window.document.querySelectorAll('[data-daily-bar]')]
    check('dashboard: seven history bars with today highlighted',
      bars.length === 7 && bars.some((el) => /bg-brand-600/.test(el.className)) && bars.some((el) => /bg-brand-200/.test(el.className)),
      bars.map((el) => el.className).join(' | ').slice(0, 200))
  }
  {
    // The Worker still holds the old code: the endpoint 404s. The card must say
    // what is missing instead of rendering an empty box.
    dailyViewsMissing = true
    dom = mountApp('/admin/', 'public', true, { 'afterdark.admin.v1': 'dom-admin-token' })
    await wait(700)
    const staleText = (dom.window.document.querySelector('[data-daily-views]')?.textContent || '').replace(/\s+/g, ' ').trim()
    check('dashboard: an old Worker is reported as such, not as a silent zero',
      /Nothing to read from your Worker yet/.test(staleText) && /wrangler deploy/.test(staleText) && /Views today\s*\u2014/.test(staleText),
      staleText.slice(0, 240))
    dailyViewsMissing = false
  }
  {
    countingOff = true
    dom = mountApp('/admin/', 'public', true, { 'afterdark.admin.v1': 'dom-admin-token' })
    await wait(700)
    const card = dom.window.document.querySelector('[data-daily-views]')
    const offText = (card && card.textContent || '').replace(/\s+/g, ' ').trim()
    check('dashboard: counting off is stated as off, not as a quiet day',
      card && card.getAttribute('data-view-counting') === 'off'
        && /View counting is off\./.test(offText) && /placeholder/.test(offText),
      String(card && card.getAttribute('data-view-counting')) + ' :: ' + offText.slice(0, 200))
    const toggle = dom.window.document.querySelector('[data-counting-toggle]')
    check('dashboard: the card offers to turn counting back on',
      Boolean(toggle) && /Turn view counting on/.test(toggle.textContent || ''),
      toggle ? toggle.textContent : 'no toggle')
    // The switch is not decoration: clicking it has to reach the Worker, be
    // confirmed by the reply, and change what the card says. `saveSettings` reads
    // the settings back after every POST, so one click means a post plus a verify —
    // and a fixture that ignored the field would leave the card reading 'off'.
    const logBefore = requestLog.length
    toggle.click()
    await wait(700)
    const posted = requestLog.slice(logBefore).filter(
      (call) => call.method === 'POST' && /\/api\/admin\/settings$/.test(call.url),
    )
    check('dashboard: the toggle posts the counting switch to the Worker',
      posted.length === 1 && /"count_views":\s*true/.test(posted[0] && posted[0].body || ''),
      JSON.stringify(posted.map((call) => call.body)))
    const flipped = dom.window.document.querySelector('[data-daily-views]')
    const flippedText = (flipped && flipped.textContent || '').replace(/\s+/g, ' ').trim()
    check('dashboard: and the card follows the Worker\'s reply, not the click',
      flipped && flipped.getAttribute('data-view-counting') === 'on'
        && !/View counting is off\./.test(flippedText),
      String(flipped && flipped.getAttribute('data-view-counting')) + ' :: ' + flippedText.slice(0, 160))
    countingOff = false
  }

  {
    // The ad panel has to tell the difference between what is TYPED and what is SAVED. The
    // owner pasted complete tags into four boxes, every count on the panel confirmed them, and
    // the site still served no banner — because nothing on the screen ever compared a box with
    // the Worker's answer. That gap is what these checks hold shut.
    const adsDom = mountApp('/admin/', 'public', true, { 'afterdark.admin.v1': 'dom-admin-token' })
    await wait(700)
    const doc = adsDom.window.document
    const adsTab = Array.from(doc.querySelectorAll('button')).find((b) => /^Ads/.test((b.textContent || '').trim()))
    check('ads: the tab exists', Boolean(adsTab))
    adsTab && adsTab.click()
    await wait(300)
    const truth = doc.querySelector('[data-ads-onsite]')
    const truthText = (truth && truth.textContent || '').replace(/\s+/g, ' ').trim()
    check('ads: the panel states what the site holds, separate from the boxes',
      Boolean(truth) && /On the site right now/.test(truthText) && /no ad code is saved at all/.test(truthText),
      truthText.slice(0, 200))
    check('ads: it stamps when the Worker last took an ad save, and what arrived',
      /Last ad save your Worker recorded:/.test(truthText) &&
        /last save carried Header 0 · Native 0/.test(truthText),
      truthText.slice(-220))

    const box = doc.querySelector('#ad-header')
    // And the panel has to say WHICH address it is talking to. The owner had two deployments of
    // the same build with different contents, and every screenshot in the world could not tell them
    // apart while the number on screen was the only thing they both printed.
    check('ads: the panel names the Worker address it is reading',
      /Talking to/.test(truthText) && /worker\.test/.test(truthText), truthText.slice(0, 200))
    check('ads: the Header box is reachable', Boolean(box))
    if (box) {
      const setter = Object.getOwnPropertyDescriptor(adsDom.window.HTMLTextAreaElement.prototype, 'value').set
      setter.call(box, '<script src=\"https://ad.example/tag.js\"></script>')
      box.dispatchEvent(new adsDom.window.Event('input', { bubbles: true }))
      await wait(300)
    }
    const after = doc.querySelector('[data-ads-onsite]')
    const afterText = (after && after.textContent || '').replace(/\s+/g, ' ').trim()
    check('ads: code in a box that the Worker does not hold is called out as NOT on the site',
      after && after.getAttribute('data-ads-onsite') === 'mismatch' &&
        /Header/.test(afterText) && /NOT on the site/.test(afterText),
      afterText.slice(0, 240))
    // Whichever summary line the panel shows, it must describe the BOXES and say so — never
    // claim that something is serving on the site because a textarea is full.
    const summaryText = (
      doc.querySelector('[data-ads-summary]')?.textContent ||
      (doc.body.textContent || '').match(/Ads are switched off site-wide[^]*/)?.[0] || ''
    ).replace(/\s+/g, ' ')
    check('ads: the summary line talks about the boxes, not about the site',
      /In these boxes|Nothing in these boxes|Ads are switched off site-wide/.test(summaryText),
      summaryText.slice(0, 160))
    const receiptEl = doc.querySelector('[data-ads-receipt]')
    const receiptText = ((receiptEl && receiptEl.textContent) || '').replace(/\s+/g, ' ')
    check('ads: a full box whose slot arrived empty is named as a request that lost its body',
      receiptEl && receiptEl.getAttribute('data-ads-receipt') === 'lost' &&
        /Header 0/.test(receiptText) && /arrived empty/.test(receiptText),
      receiptText.slice(0, 220))
    check('ads: and the panel admits the boxes are unsaved',
      /Unsaved changes in these boxes/.test(doc.querySelector('[data-ads-dirty]')?.textContent || ''),
      doc.querySelector('[data-ads-dirty]')?.textContent || 'no dirty marker')

    // \"Show what is stored\" is the way out of the trap: it throws away the typed draft and
    // loads the Worker's answer, so the boxes can never be mistaken for the site again.
    const reread = Array.from(doc.querySelectorAll('button')).find(
      (b) => /Show what is stored/.test(b.textContent || ''),
    )
    check('ads: the panel offers to replace the boxes with the stored code', Boolean(reread))
    if (reread) {
      reread.click()
      await wait(700)
    }
    const boxAfter = doc.querySelector('#ad-header')
    const truthAfter = doc.querySelector('[data-ads-onsite]')
    check('ads: pressing it empties a box the Worker never received',
      boxAfter && boxAfter.value === '' && truthAfter && truthAfter.getAttribute('data-ads-onsite') === 'ok',
      JSON.stringify({ value: boxAfter && boxAfter.value, state: truthAfter && truthAfter.getAttribute('data-ads-onsite') }))
  }

  // — the two gauges that answer questions the repository cannot.
  // Whether Cloudflare's edge cache holds on a `*.workers.dev` hostname, and whether the
  // Worker knows where the site is, are both only knowable from a live request. The
  // dashboard asks them; these scenarios prove the asking is wired to the answer.
  {
    const feedCard = dom.window.document.querySelector('[data-feed-cache]')
    check('dashboard: the feed cache gauge starts unmeasured',
      Boolean(feedCard) && feedCard.getAttribute('data-edge-cache') === 'unchecked',
      feedCard ? String(feedCard.getAttribute('data-edge-cache')) : 'no card')
    const siteCard = dom.window.document.querySelector('[data-site-link]')
    check('dashboard: an origin the bot cannot link to is called out, not shrugged at',
      Boolean(siteCard) && siteCard.getAttribute('data-site-source') === 'unset' &&
        /cannot link to your site/i.test(siteCard.textContent || ''),
      siteCard ? (siteCard.textContent || '').replace(/\s+/g, ' ').slice(0, 120) : 'no card')

    const before = requestLog.length
    feedCard.querySelector('[data-feed-cache-probe]').click()
    await wait(600)
    const probed = requestLog.slice(before).map((call) => call.url)
    check('dashboard: the probe bypasses the caches first, then looks for the entry',
      /[?&]fresh=1/.test(probed[0] || '') && /\/api\/videos$/.test(probed[1] || ''),
      JSON.stringify(probed))
    const afterProbe = dom.window.document.querySelector('[data-feed-cache]')
    const verdict = (afterProbe.querySelector('[data-feed-cache-verdict]')?.textContent || '').replace(/\s+/g, ' ')
    check('and it reports what the Worker answered',
      afterProbe.getAttribute('data-edge-cache') === 'hit' && /edge cache is holding/i.test(verdict),
      afterProbe.getAttribute('data-edge-cache') + ' :: ' + verdict.slice(0, 140))
    check('naming both markers, so the reading is checkable',
      /instance hit . edge hit . public, max-age=60/.test(
        (afterProbe.querySelector('[data-feed-cache-markers]')?.textContent || '').replace(/\s+/g, ' ')),
      (afterProbe.querySelector('[data-feed-cache-markers]')?.textContent || '').trim())

    const linkButton = dom.window.document.querySelector('[data-site-link-button]')
    check('dashboard: the fix for the missing origin is one button', Boolean(linkButton),
      linkButton ? linkButton.textContent : 'no button')
    linkButton?.click()
    await wait(700)
    const sitePosts = requestLog.filter((call) => call.method === 'POST' && /\/api\/admin\/site$/.test(call.url))
    check('it posts the origin the dashboard is actually served from',
      sitePosts.length === 1 && /https:\/\/afterdark\.test/.test(sitePosts[0].body),
      JSON.stringify(sitePosts.map((call) => call.body)))
    check('and the nag goes away once the Worker knows where the site is',
      !dom.window.document.querySelector('[data-site-link]'),
      dom.window.document.querySelector('[data-site-link]')?.textContent?.slice(0, 120) || 'gone')
  }

  const thumbImg = (el) => (el.getAttribute('src') || '').includes('portrait.jpg')
  let imgs = Array.from(dom.window.document.querySelectorAll('img')).filter(thumbImg)
  check(
    'dashboard videos tab: portrait thumb framed portrait',
    imgs.some((el) => /h-24 w-14/.test(el.className) && /object-contain/.test(el.className)),
    imgs.map((el) => el.className).join(' | ').slice(0, 200),
  )
  const draftsButton = Array.from(dom.window.document.querySelectorAll('button')).find(
    (button) => /^Drafts/.test((button.textContent || '').trim()),
  )
  check('dashboard: drafts tab button found', Boolean(draftsButton))
  draftsButton?.click()
  await wait(500)
  imgs = Array.from(dom.window.document.querySelectorAll('img')).filter(thumbImg)
  check(
    'dashboard drafts tab: portrait draft thumb framed portrait',
    imgs.some((el) => /h-20 w-14/.test(el.className) && /object-contain/.test(el.className)),
    imgs.map((el) => el.className).join(' | ').slice(0, 200),
  )
  check('dashboard drafts tab: draft duration shown', /1:01/.test(dom.window.document.body.textContent), '')

  // — the caption backlog. Twenty-eight clips sharing the title `Telegram video` is
  //   why a sitemap full of "Discovered – currently not indexed" happens, and the
  //   only fix is a person renaming them, so the dashboard has to say WHICH ones.
  //   Rule lives in src/lib/captions.ts; these scenarios prove the list works.
  {
    const captionRow = (id, title, extra = {}) => ({
      id, title, category: 'Amateur', tags: [], durationSec: 42, kind: 'telegram', views: 0,
      sourceUrl: null, streamUrl: null, thumbUrl: null, site: 't.me',
      createdAt: Date.UTC(2026, 10, 14), updatedAt: null, description: '', ...extra,
    })
    const CLEAN = 'Isabella Clark meets a younger man for a date arranged online'
    adminVideos = [
      captionRow('c-dup-1', 'Telegram video'),
      captionRow('c-dup-2', 'telegram   VIDEO'),          // same string once normalised
      captionRow('c-img', 'IMG 5365', { description: 'A date arranged online, filmed at home.' }),
      captionRow('c-emoji', '\u{1F975}\u{1F975}'),
      captionRow('c-good', CLEAN),
    ]
    adminDrafts = [captionRow('c-draft-1', 'Telegram video')]
    dom = mountApp('/admin/', 'public', true, { 'afterdark.admin.v1': 'dom-admin-token' })
    await wait(700)
    const videosTab = Array.from(dom.window.document.querySelectorAll('button')).find(
      (button) => /^Videos/.test((button.textContent || '').trim()),
    )
    videosTab?.click()
    await wait(300)

    const rowChecks = () => Array.from(dom.window.document.querySelectorAll('input[aria-label^="Select "]'))
      .filter((el) => (el.getAttribute('aria-label') || '') !== 'Select all shown videos')
    const bodyText = () => (dom.window.document.body.textContent || '').replace(/\s+/g, ' ')

    check('caption chip: counts the backlog instead of hiding it',
      /Needs a caption\s*4/.test(bodyText()), bodyText().slice(0, 200))
    check('caption chip: a repeated title is named as a collision',
      /same title as 1 other/.test(bodyText()), bodyText().slice(0, 400))
    check('caption chip: a filename reads as a filename', /looks like a filename/.test(bodyText()))
    check('caption chip: an emoji-only title reads as symbols', /only symbols/.test(bodyText()))
    check('caption chip: a real caption is not flagged',
      !bodyText().includes(`${CLEAN} same title`) && !bodyText().includes(`${CLEAN} placeholder`)
        && !bodyText().includes(`${CLEAN} looks like`), CLEAN)
    check('caption chip: the flagged count is the row count, not the whole list',
      rowChecks().length === 5, `${rowChecks().length} rows`)
    // The hint rides on the flagged row, because that is the row being renamed.
    check('caption chip: the flagged row offers what the record already knows as a starting point',
      /A date arranged online, filmed at home\./.test(bodyText()), bodyText().slice(0, 400))

    const chip = Array.from(dom.window.document.querySelectorAll('button')).find(
      (button) => /Needs a caption/.test(button.textContent || ''),
    )
    check('caption chip: the control exists', Boolean(chip))
    chip?.click()
    await wait(300)
    check('caption filter: shows only the clips that need renaming',
      rowChecks().length === 4 && !bodyText().includes(CLEAN), `${rowChecks().length} rows`)
    check('caption filter: says it is a subset', /4 of 5/.test(bodyText()), bodyText().slice(0, 200))
    check('caption filter: selected rows are selectable in bulk',
      (() => { const all = dom.window.document.querySelector('[aria-label="Select all shown videos"]'); return Boolean(all) })())
    chip?.click()
    await wait(300)
    check('caption filter: off again restores the full list',
      rowChecks().length === 5 && bodyText().includes(CLEAN), `${rowChecks().length} rows`)

    const draftsTab = Array.from(dom.window.document.querySelectorAll('button')).find(
      (button) => /^Drafts/.test((button.textContent || '').trim()),
    )
    draftsTab?.click()
    await wait(400)
    check('caption chip: an untitled DRAFT is flagged before it can widen the backlog',
      /placeholder title — title it before publishing/.test(bodyText()), bodyText().slice(0, 300))
    check('caption chip: Publish all is warned about in the same breath',
      /Publish all would send them into the index sharing one/.test(bodyText()), '')
    adminDrafts = [captionRow('c-draft-2', 'Couple films their own date night at home')]
    dom = mountApp('/admin/', 'public', true, { 'afterdark.admin.v1': 'dom-admin-token' })
    await wait(700)
    Array.from(dom.window.document.querySelectorAll('button')).find((b) => /^Drafts/.test(b.textContent || ''))?.click()
    await wait(400)
    check('caption chip: a titled draft raises no warning',
      !/title it before publishing/.test((dom.window.document.body.textContent || '').replace(/\s+/g, ' ')), '')
  }

  // — the edit — in-place invariant. This is the fix for the account that spent half a
  //   day's KV read budget renaming fifteen titles: every save used to end with a request
  //   for the WHOLE catalogue (one KV read per clip when the snapshot is cold). Renaming a
  //   row must now touch one endpoint, update the row from the Worker's echo, keep the view
  //   count the echo does not carry, and re-list only when Refresh is pressed.
  {
    adminVideos = [{
      id: 'w-inplace', title: 'Before The Rename', category: 'POV', tags: ['POV'],
      durationSec: 60, kind: 'telegram', views: 3, sourceUrl: null, streamUrl: null,
      thumbUrl: null, site: 't.me', createdAt: Date.UTC(2026, 10, 20), updatedAt: null,
      description: 'A clip that is about to be renamed without a re-list.',
    }]
    adminDrafts = []
    dom = mountApp('/admin/', 'public', true, { 'afterdark.admin.v1': 'dom-admin-token' })
    await wait(700)
    const listUrl = 'https://worker.test/api/admin/videos'
    const isList = (c) => c.method === 'GET' && /^https:\/\/worker\.test\/api\/admin\/videos(\?.*)?$/.test(c.url)
    const listsBefore = requestLog.filter(isList).length
    const callsBefore = requestLog.length

    const doc = dom.window.document
    doc.querySelector('[aria-label="Rename"]')?.click()
    await wait(200)
    const field = Array.from(doc.querySelectorAll('input')).find((el) => el.value === 'Before The Rename')
    check('rename: the row opens an editor', Boolean(field))
    if (field) {
      const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set
      setter.call(field, 'After The Rename')
      field.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
      await wait(100)
      doc.querySelector('[aria-label="Save title"]')?.click()
      await wait(600)
    }
    const since = requestLog.slice(callsBefore)
    const saved = since.filter((c) => c.url === `${listUrl}/w-inplace` && c.method === 'PATCH')
    const relist = since.filter(isList)
    check('rename: saving posts exactly one PATCH', saved.length === 1 && saved[0].body.includes('After The Rename'),
      JSON.stringify(since.map((c) => `${c.method} ${c.url.replace('https://worker.test/api/admin/', '')}`)))
    check('rename: and it does NOT re-fetch the catalogue', relist.length === 0, JSON.stringify(relist))
    const body2 = (doc.body.textContent || '').replace(/\s+/g, ' ')
    check('rename: the row shows the new title from the reply', body2.includes('After The Rename'), body2.slice(0, 200))
    check('rename: the view count survives an echo that does not carry one',
      /3\s*views/.test(body2), body2.slice(0, 300))

    // Refresh is now the ONLY thing that re-lists, and it is a deliberate click.
    const callsBeforeRefresh = requestLog.length
    doc.querySelector('[data-refresh-videos]')?.click()
    await wait(600)
    const refreshed = requestLog.slice(callsBeforeRefresh).filter(isList)
    check('refresh: the button is what re-reads the catalogue',
      refreshed.length === 1 && /heal=1/.test(refreshed[0] && refreshed[0].url || ''),
      JSON.stringify(refreshed.map((c) => c.url)))
    check('refresh: a normal save never sent that request',
      requestLog.filter(isList).length === listsBefore + 1,
      JSON.stringify({ before: listsBefore, after: requestLog.filter(isList).length }))

    // Delete must drop the row locally, and the total with it.
    const callsBeforeDelete = requestLog.length
    doc.querySelector('[aria-label="Delete"]')?.click()
    await wait(200)
    Array.from(doc.querySelectorAll('button')).find((b) => /^Delete$/.test((b.textContent || '').trim()))?.click()
    await wait(600)
    const afterDelete = requestLog.slice(callsBeforeDelete)
    const body3 = (doc.body.textContent || '').replace(/\s+/g, ' ')
    check('delete: one DELETE, no re-list',
      afterDelete.some((c) => c.method === 'DELETE') && !afterDelete.some(isList),
      JSON.stringify(afterDelete.map((c) => c.method)))
    check('delete: the row is gone from the table', !body3.includes('After The Rename'), body3.slice(0, 200))
    check('delete: and the empty state explains itself instead of spinning',
      /No videos match this search|No video matches that filter|0 published/.test(body3),
      body3.slice(0, 400))
  }

  // ---- a category save the Worker cannot honour must not look like a save ----
  // Why this whole scenario exists: the owner's report was "the videos are not saving after adding or
  // editing them to different categories — when I refresh it goes back to its default category". The
  // Worker they run predates multi-category filing, so it answered their PATCH with 200 and dropped the
  // field it had never heard of, and the dashboard printed "Saved." over a row it had not changed.
  // Two things had to become true: the echo decides whether a category save worked, and the build that
  // cannot do it says so before the owner spends an afternoon on a backlog.
  {
    const openRowWithOneRow = async () => {
      adminVideos = [{
        id: 'w-catchip', title: 'Two Rows Or None', category: 'POV', categories: ['POV'], tags: ['POV'],
        durationSec: 60, kind: 'telegram', views: 3, sourceUrl: null, streamUrl: null, thumbUrl: null,
        site: 't.me', createdAt: Date.UTC(2026, 10, 20), updatedAt: null, description: '',
      }]
      adminDrafts = []
      const cdom = mountApp('/admin/', 'public', true, { 'afterdark.admin.v1': 'dom-admin-token' })
      await wait(700)
      const cdoc = cdom.window.document
      const select = cdoc.querySelector('[aria-label="Add this clip to another category"]')
      if (select) {
        const setter = Object.getOwnPropertyDescriptor(cdom.window.HTMLSelectElement.prototype, 'value').set
        setter.call(select, 'Anal')
        select.dispatchEvent(new cdom.window.Event('change', { bubbles: true }))
        select.dispatchEvent(new cdom.window.Event('input', { bubbles: true }))
        await wait(700)
      }
      const body = (cdoc.body.textContent || '').replace(/\s+/g, ' ')
      return { body, cdoc, select: Boolean(select) }
    }

    workerCategories = false
    workerStamp = '2026-12-12.9'
    const stale = await openRowWithOneRow()
    check('the chip was actually offered and tapped (so a passing check below is not vacuous)',
      stale.select && stale.body.includes('Two Rows Or None'), stale.body.slice(0, 160))
    check('a Worker that cannot hold several rows is named on the Videos tab BEFORE the owner edits',
      Boolean(stale.cdoc.querySelector('[data-worker-categories="missing"]')),
      stale.body.slice(0, 160))
    check('the old Worker\u2019s silent drop reads as a FAILED save, never as "Saved."',
      /did not save these categories/i.test(stale.body) && !/Saved\./.test(stale.body),
      stale.body.slice(0, 300))
    check('and the refusal names the fix, the build it came from, and where to paste it',
      /worker\/worker\.js/.test(stale.body) && /Deploy/.test(stale.body) && /2026-12-12\.9/.test(stale.body),
      stale.body.slice(0, 300))
    check('the chips stay on the row the Worker actually holds (no optimistic second row)',
      (stale.cdoc.querySelector('[data-categories]')?.getAttribute('data-categories') || '') === 'POV',
      stale.cdoc.querySelector('[data-categories]')?.getAttribute('data-categories'))

    workerCategories = true
    workerStamp = '2026-12-16.1'
    const fresh = await openRowWithOneRow()
    check('once the Worker reports the capability, the warning is gone',
      !fresh.cdoc.querySelector('[data-worker-categories="missing"]'), fresh.body.slice(0, 160))
    check('the identical click against a current Worker really does save',
      /Saved\./.test(fresh.body) && !/did not save/i.test(fresh.body), fresh.body.slice(0, 300))
    check('and the row now holds both browse rows, main one first',
      (fresh.cdoc.querySelector('[data-categories]')?.getAttribute('data-categories') || '') === 'POV|Anal',
      fresh.cdoc.querySelector('[data-categories]')?.getAttribute('data-categories'))

    // — the bulk bar, where one click is 130 clips and a silent REPLACE is unrecoverable
    const runBulkAdd = async () => {
      // Filed the way an old Worker files them: one `category`, no row list at all.
      adminVideos = ['b-1', 'b-2'].map((id, i) => ({
        id, title: `Bulk Row ${i + 1}`, category: 'POV', tags: ['POV'], durationSec: 45,
        kind: 'telegram', views: 1, sourceUrl: null, streamUrl: null, thumbUrl: null,
        site: 't.me', createdAt: Date.UTC(2026, 10, 10 + i), updatedAt: null, description: '',
      }))
      adminDrafts = []
      const bdom = mountApp('/admin/', 'public', true, { 'afterdark.admin.v1': 'dom-admin-token' })
      await wait(700)
      const bdoc = bdom.window.document
      const pick = (el, value) => {
        const proto = el && el.tagName === 'SELECT'
          ? bdom.window.HTMLSelectElement.prototype : bdom.window.HTMLInputElement.prototype
        Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value)
        el.dispatchEvent(new bdom.window.Event('change', { bubbles: true }))
        el.dispatchEvent(new bdom.window.Event('input', { bubbles: true }))
      }
      const rows = Array.from(bdoc.querySelectorAll('input[aria-label^="Select "]'))
        .filter((el) => (el.getAttribute('aria-label') || '') !== 'Select all shown videos')
      rows.slice(0, 2).forEach((el) => el.click())
      await wait(120)
      const modeSel = bdoc.querySelector('[aria-label="What to do with the category chosen next"]')
      const catSel = bdoc.querySelector('[aria-label="Category for the selection"]')
      if (modeSel) pick(modeSel, 'add')
      if (catSel) pick(catSel, 'Anal')
      await wait(150)
      const button = Array.from(bdoc.querySelectorAll('button')).find(
        (b) => (b.textContent || '').trim() === 'Add',
      )
      button?.click()
      await wait(800)
      return {
        body: (bdoc.body.textContent || '').replace(/\s+/g, ' '),
        clicked: Boolean(button && rows.length >= 2 && modeSel && catSel),
        held: adminVideos.map((v) => [v.category, Array.isArray(v.categories) ? v.categories.join('|') : '-']),
        bdoc,
      }
    }

    workerCategories = false
    workerStamp = '2026-12-12.9'
    const oldBulk = await runBulkAdd()
    check('bulk: two rows were selected and APPEND was the verb asked for (so the next check is real)',
      oldBulk.clicked, oldBulk.body.slice(0, 160))
    check('bulk Add to on an old Worker is REFUSED, never announced as an append',
      /Bulk APPEND needs a Worker/i.test(oldBulk.body) && !/Added 2 videos/i.test(oldBulk.body),
      oldBulk.body.slice(0, 300))
    check('and it says so without having moved a single row (no silent REPLACE)',
      oldBulk.held.every(([cat, rows]) => cat === 'POV' && rows === '-'),
      JSON.stringify(oldBulk.held))

    workerCategories = true
    workerStamp = '2026-12-16.1'
    const newBulk = await runBulkAdd()
    check('the same click against a current Worker appends the row for every selected clip',
      /Added 2 videos to Anal/.test(newBulk.body) && newBulk.held.every(([cat, rows]) => cat === 'POV' && rows === 'POV|Anal'),
      JSON.stringify({ held: newBulk.held, body: newBulk.body.slice(0, 160) }))
    check('and the main row is left alone (an append must not steal the uploader credit)',
      newBulk.held.every(([cat]) => cat === 'POV'), JSON.stringify(newBulk.held))

    // — the same lie, on the Drafts tab, where a mis-filed upload is published a tap later
    const editDraftChips = async () => {
      adminDrafts = [{
        id: 'd-capability', title: 'Held At 2am', category: 'POV', tags: [], durationSec: 58,
        sourceUrl: 'https://t.me/testchannel/9100', thumbUrl: null, description: '', site: 't.me',
        createdAt: Date.UTC(2026, 10, 21),
      }]
      const ddom = mountApp('/admin/', 'public', true, { 'afterdark.admin.v1': 'dom-admin-token' })
      await wait(700)
      const ddoc = ddom.window.document
      Array.from(ddoc.querySelectorAll('button')).find((b) => /^Drafts/.test((b.textContent || '').trim()))?.click()
      await wait(300)
      const select = ddoc.querySelector('[aria-label="Add this clip to another category"]')
      if (select) {
        const setter = Object.getOwnPropertyDescriptor(ddom.window.HTMLSelectElement.prototype, 'value').set
        setter.call(select, 'Creampie')
        select.dispatchEvent(new ddom.window.Event('change', { bubbles: true }))
        select.dispatchEvent(new ddom.window.Event('input', { bubbles: true }))
        await wait(800)
      }
      return {
        body: (ddoc.body.textContent || '').replace(/\s+/g, ' '),
        tapped: Boolean(select),
        held: adminDrafts.map((d) => (Array.isArray(d.categories) ? d.categories.join('|') : '-'))[0],
      }
    }

    workerCategories = false
    workerStamp = '2026-12-12.9'
    const oldDraft = await editDraftChips()
    check('a draft chip was offered on the Drafts tab and added (so the next check is real)',
      oldDraft.tapped && oldDraft.held === '-', JSON.stringify(oldDraft).slice(0, 200))
    check('an old Worker dropping a draft\u2019s rows is reported, not printed as "Draft updated."',
      /did not save these categories/i.test(oldDraft.body) && !/Draft updated\./.test(oldDraft.body),
      oldDraft.body.slice(0, 300))

    workerCategories = true
    workerStamp = '2026-12-16.1'
    const newDraft = await editDraftChips()
    check('the identical edit against a current Worker files the draft on both rows',
      /Draft updated\./.test(newDraft.body) && newDraft.held === 'POV|Creampie',
      JSON.stringify({ held: newDraft.held, body: newDraft.body.slice(0, 160) }))

    workerCategories = false
    workerStamp = '2026-12-12.9'
    adminVideos = []
    adminDrafts = []
  }

  adminVideos = []
  adminDrafts = []

  // — the <head> the app writes for itself
  {
    const headDom = mountApp('/v/v-seo/', 'public')
    const { applyVideoMeta, applyNeutralMeta, pageTitleFor, isoDuration, videoJsonLd } = require(bundle)
    const head = headDom.window.document.head
    const long = {
      id: 'v-long',
      title: 'POV MILF Slut With Huge Watermelons Takes On A Huge Cock [Kat Mar10]',
      thumbnail: 'https://worker.test/api/videos/v-long/thumb.jpg',
      duration: '30:59',
      views: '1.2M',
      channelId: 'c',
      category: 'POV',
      tags: ['Blowjob', 'Naija porn'],
      description: 'A long caption with several sentences.\nSecond line that must not appear.',
      addedAt: '2026-10-30',
    }
    check('a title that fits keeps the brand', pageTitleFor({ ...long, title: 'Short one' }) === 'Short one — AmateurBae',
      pageTitleFor({ ...long, title: 'Short one' }))
    check('a title that does not drops the brand instead of cutting words',
      pageTitleFor(long).length <= 60 && !pageTitleFor(long).includes('AmateurBae'), pageTitleFor(long))
    check('isoDuration reads mm:ss and hh:mm:ss', isoDuration('30:59') === 'PT30M59S' && isoDuration('1:02:03') === 'PT1H2M3S',
      `${isoDuration('30:59')} ${isoDuration('1:02:03')}`)
    check('a placeholder duration is no duration at all', isoDuration('—') === undefined && isoDuration('') === undefined)
    check('the structured data describes the clip the way the build does', (() => {
      const ld = videoJsonLd(long)
      return ld.genre === 'POV' && String(ld.keywords).includes('Naija porn') && ld.contentRating === 'XXX'
        && ld.duration === 'PT30M59S' && ld.isFamilyFriendly === false
    })(), JSON.stringify(videoJsonLd(long)).slice(0, 120))
    check('display-only view counts are never published as a measurement',
      videoJsonLd(long).interactionStatistic === undefined, JSON.stringify(videoJsonLd(long).interactionStatistic))
    check('a real count from the feed is published',
      videoJsonLd({ ...long, views: '4300' }).interactionStatistic?.userInteractionCount === 4300)

    applyVideoMeta(long)
    const meta = (attr, key) => head.querySelector(`meta[${attr}="${key}"]`)?.getAttribute('content') || ''
    check('the browser page is indexable with the large image preview',
      meta('name', 'robots') === 'index, follow, max-image-preview:large', meta('name', 'robots'))
    check('canonical points at the titled watch URL, the page the sitemap advertises',
      /^https:\/\/afterdark\.test\/watch\/v-long\/pov-milf-slut-with-huge-watermelons-takes-on-a-huge-cock-kat\/$/.test(
        head.querySelector('link[rel="canonical"]')?.href || ''),
      head.querySelector('link[rel="canonical"]')?.href)
    check('the JSON-LD the browser writes parses and is a VideoObject', (() => {
      const raw = head.querySelector('script[type="application/ld+json"]')?.textContent || '{}'
      const parsed = JSON.parse(raw)
      return parsed['@type'] === 'VideoObject' && parsed.genre === 'POV'
    })(), head.querySelector('script[type="application/ld+json"]')?.textContent?.slice(0, 80))
    check('the description is one line, under 158 characters, and ends in a full stop or ellipsis', (() => {
      const value = meta('name', 'description')
      return value.length > 20 && value.length <= 158 && !value.includes('\n') && /[.!…]$/.test(value)
    })(), meta('name', 'description'))
    check('the first description line is used, the rest is not',
      meta('name', 'description').includes('A long caption with several sentences.')
        && !meta('name', 'description').includes('Second line'))

    // A tag list that grows on every navigation would describe two clips at once.
    applyVideoMeta({ ...long, id: 'v-second', category: 'Amateur', tags: ['Homemade'] })
    const tags = [...head.querySelectorAll('meta[property="og:video:tag"]')].map((node) => node.getAttribute('content'))
    check('switching clips replaces the video tags instead of stacking them',
      tags.includes('Amateur') && tags.includes('Homemade') && !tags.includes('Naija porn'), tags.join(','))
    applyNeutralMeta()
    check('a neutral page clears canonical, structured data and video tags',
      !head.querySelector('link[rel="canonical"]')
        && !head.querySelector('script[type="application/ld+json"]')
        && !head.querySelector('meta[property="og:video:tag"]')
        && meta('name', 'robots') === 'noindex, nofollow', meta('name', 'robots'))
    // The adult label belongs to the shell (index.html) and to nothing else: if the
    // browser added its own copy, every SPA navigation would ship a duplicate
    // label, and two labels in one document is how one of them gets ignored.
    const added = [...head.querySelectorAll('meta[name="rating"], meta[name="RATING"]')].length
    check('the browser never writes its own adult label (the shell owns it)',
      added === 0, `${added} tag(s) added`)
  }

  {
    // The Worker counted scripts that this page was never handed. That is a fault in the copy, not
    // in the site — and the panel has to say so instead of asking the owner to save again.
    adsServeShape = {
      filled: ['header'], live: ['header'],
      verdicts: { header: { chars: 205, scripts: 2, runs: true, filled: true, kind: 'markup' } },
    }
    const tdom = mountApp('/admin/', 'public', true, { 'afterdark.admin.v1': 'dom-admin-token' })
    await wait(700)
    const tdoc = tdom.window.document
    const tAds = Array.from(tdoc.querySelectorAll('button')).find((b) => /^Ads/.test((b.textContent || '').trim()))
    tAds && tAds.click()
    await wait(300)
    const stripEl = tdoc.querySelector('[data-ads-tags]')
    const stripText = ((stripEl && stripEl.textContent) || '').replace(/\s+/g, ' ')
    check('ads: a Worker that counts scripts this page was not given is called a lost copy, not a lost paste',
      Boolean(stripEl) && /counts scripts in Header/.test(stripText) &&
        /code is on the site|lost between/.test(stripText),
      stripText.slice(0, 220))
    const tTruth = (tdoc.querySelector('[data-ads-onsite]')?.textContent || '').replace(/\s+/g, ' ')
    check('ads: and the character count quoted on screen is the Worker\'s, not the browser\'s guess',
      /your Worker counts 205 characters/.test(tTruth), tTruth.slice(0, 200))
    adsServeShape = null
    tdom.window.close()
  }

  // — the retired tags. The owner asked for #Vertical_Video and #Short_Clip off their videos, then
  //   for #Telegram too. The Worker prunes all three; this is the site's own copy of the rule,
  //   checked against a feed that still carries them (an edge-cached response, or a Worker that has
  //   not been re-pasted yet). #Telegram is asserted on the chips and the caption rather than on the
  //   whole page, because the site's own chrome genuinely talks about Telegram.
  {
    feedVideos = [{
      id: 'tg-retired-1', title: 'Retired Tag Clip', category: 'POV',
      tags: ['POV', 'Telegram', 'Vertical Video', 'Short Clip'],
      description: 'Filmed at home, one take.\n\n#POV #Telegram #Vertical_Video #Short_Clip',
      sourceUrl: 'https://example.test/embed/retired-1',
      streamUrl: 'https://worker.test/api/videos/tg-retired-1/stream.mp4',
      createdAt: Date.parse('2026-12-01T12:00:00Z'), width: 720, height: 1280, durationSec: 44,
    }]
    const rdom = mountApp('/watch/tg-retired-1/', 'public')
    await wait(700)
    const rtext = (rdom.window.document.body.textContent || '').replace(/\s+/g, ' ')
    const chipEls = Array.from(rdom.window.document.querySelectorAll('[aria-label="Tags"] a'))
    const chips = chipEls.map((a) => (a.textContent || '').trim())
    const caption = (rdom.window.document.querySelector('[class*="whitespace-pre-line"]')?.textContent || '')
    check('the watch page prints no retired tag, whatever the feed said',
      !/Vertical_Video|Vertical Video|Short_Clip|Short Clip/i.test(rtext) &&
        !chips.some((tag) => /telegram/i.test(tag)) &&
        !/#\s*Telegram/i.test(caption),
      JSON.stringify({ chips, caption: caption.slice(0, 60) }))
    check('and the clip itself is still there, caption and remaining tags intact',
      /Retired Tag Clip/.test(rtext) && /Filmed at home, one take/.test(caption) &&
        chips.includes('POV'),
      JSON.stringify({ chips, caption: caption.slice(0, 60) }))
    check('the tag chips are the surviving ones, in order',
      JSON.stringify(chips) === JSON.stringify(['POV']), JSON.stringify(chips))
    check('the retired words are gone from the caption but the caption is not gone',
      caption.startsWith('Filmed at home, one take.') && /#POV/.test(caption) &&
        !/#(Telegram|Vertical_Video|Short_Clip)/i.test(caption),
      JSON.stringify(caption))
  }

  console.log(failures ? `\n${failures} check(s) failed` : '\nall DOM checks passed')
  process.exit(failures ? 1 : 0)
}

run().catch((error) => {
  console.error(error)
  process.exit(1)
})
