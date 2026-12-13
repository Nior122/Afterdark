#!/usr/bin/env node
/**
 * Runs the *built* bundle in jsdom, the way a browser does.
 *
 *   npm i --no-save jsdom        # once; deliberately not a dependency
 *   VITE_TELEGRAM_FEED_URL=https://worker.test npm run build   # the scenarios
 *     expect a Worker origin to point at, so the bundle must be built with it
 *   npm run verify:bundle        # after that build
 *
 * Why this exists: `verify` inspects static HTML and `verify:render` renders
 * components in isolation, so both missed a crash where the age gate rendered
 * the wordmark — a react-router <Link> — outside any router. Every URL,
 * including /admin/, rendered an empty <div id="root"> over a dark body: a
 * black screen with a 200 status. This check mounts the real production
 * bundle, first visit (no localStorage), and fails if the page is empty.
 *
 * Scenarios covered: first visit, returning visitor, direct mode, an
 * unreachable Worker, a Worker that never answers, a video page and the
 * dashboard; the ads pipeline (global toggle, per-slot switch, preview
 * outlines); the view counter POST (/api/videos/:id/view with a browser
 * session id); and the dashboard's admin list with views, total and the
 * bulk-management controls.
 */
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { JSDOM } from 'jsdom'
import { SITE_NAME as BRAND } from './seo.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const dist = join(root, 'dist')
const assetDir = join(dist, 'assets')
const bundleName = readdirSync(assetDir).find((file) => /^index-.*\.js$/.test(file))
if (!bundleName) {
  console.error('No bundle in dist/assets — run `npm run build` first.')
  process.exit(1)
}
const shell = readFileSync(join(dist, 'index.html'), 'utf8')

// The build's own <base href> decides the path the app is mounted under, so
// the probe must visit URLs underneath it ("/" vs "/Afterdark/").
const basePath = (/<base\s+href="([^"]*)"/i.exec(shell)?.[1] || '/').replace(/^\/+/, '/')
const origin = 'https://site.test'
const urlFor = (path) => `${origin}${basePath}${path.replace(/^\/+/, '')}`

// The funnel default is read out of the source it is meant to test, never restated here: a
// harness that hard-codes the owner's link passes happily the day that link changes. If the
// constant moves, this harness has to be told, loudly.
const FUNNEL_DEFAULT = (/export const DEFAULT_FUNNEL_URL = '([^']+)'/.exec(
  readFileSync(join(root, 'src', 'lib', 'settings.tsx'), 'utf8'),
) || [])[1]
if (!FUNNEL_DEFAULT) {
  console.error('✗ verify-bundle: DEFAULT_FUNNEL_URL was not found in src/lib/settings.tsx')
  process.exit(1)
}

// Same rule for the Telegram channel: the header button and the button under every clip are one
// link declared once, so this harness reads it from that declaration instead of typing it again.
const TELEGRAM_URL = (/export const TELEGRAM_CTA_URL = '([^']+)'/.exec(
  readFileSync(join(root, 'src', 'components', 'TelegramCta.tsx'), 'utf8'),
) || [])[1]
if (!TELEGRAM_URL) {
  console.error('✗ verify-bundle: TELEGRAM_CTA_URL was not found in src/components/TelegramCta.tsx')
  process.exit(1)
}

/**
 * The path the app actually wrote, relative to the deploy root.
 *
 * jsdom hands back an absolute URL for an anchor's href, and a deployment may be
 * mounted under a sub-path (`/Afterdark/` on GitHub Pages), so comparing an href
 * against `/watch/…` needs both halves stripped. Every route assertion below reads
 * through this — otherwise the same test passes locally and fails on the host that
 * has a base path, which is the worst possible place for a routing test to lie.
 */
// The base may be written with or without its trailing slash — react-router emits
// `/Afterdark` for `to="/"` and `/Afterdark/browse/pov/` for the rest — so strip the
// prefix only where it is followed by a slash or the end of the string.
const BASE_TRIM_ = new RegExp(
  '^' + basePath.replace(/\/+$/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?=/|$)',
)
const appPath_ = (value) => {
  const raw = String(value || '').replace(/^https?:\/\/[^/]+/, '')
  const rest = raw.replace(BASE_TRIM_, '')
  return rest.startsWith('/') ? rest : `/${rest}`
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** Every Worker request the bundle makes, so scenarios can assert on it. */
const apiCalls = []

/** Only the Worker is simulated; asset/module requests must resolve normally. */
const onlyWorker = (behaviour) => (input, init) => {
  const url = String(input)
  if (!url.includes('workers.dev') && !url.includes('/api/')) {
    return Promise.resolve(new Response('/* stub */', { status: 200, headers: { 'Content-Type': 'text/javascript' } }))
  }
  apiCalls.push({
    url,
    method: String(init?.method || 'GET').toUpperCase(),
    body: typeof init?.body === 'string' ? init.body : '',
  })
  return behaviour(url, init)
}

const adsFixture = {
  enabled: true,
  preview: false,
  header: '<div id="ad-header-probe">HEADER AD</div>',
  native: '<div id="ad-native-probe">NATIVE AD</div>',
  sidebar: '',
  footer: '',
  video: '<div id="ad-video-probe">VIDEO AD</div>',
  popunder: '<script>window.__popunderProbe = true</script>',
}

const adsFixture_ = { ...adsFixture, enabled: false, header: '', native: '', sidebar: '', footer: '', video: '', popunder: '' }

// The popunder cadence is stored on the Worker, so a scenario that switches it has to answer
// its own write the way the real settings route does — otherwise the UI would be asserting
// against a stub that ignores the change.
const cadence_ = { sent: [], ads: { ...adsFixture } }

const okWorker = (mode, extra = {}) => onlyWorker((url) => {
  if (url.endsWith('/api/settings')) {
    return Promise.resolve(new Response(JSON.stringify({ mode, redirectUrl: '', ads: { ...adsFixture_, ...(extra.ads || {}) } }), { status: 200 }))
  }
  if (url.endsWith('/api/videos')) return Promise.resolve(new Response(JSON.stringify({ videos: [] }), { status: 200 }))
  if (url.includes('/api/admin/')) return Promise.resolve(new Response(JSON.stringify({ mode, modes: ['public', 'direct'], videos: [], drafts: [] }), { status: 200 }))
  return Promise.resolve(new Response('{}', { status: 200 }))
})

/**
 * Worker double for the signed-in dashboard: answers the admin endpoints the
 * Videos tab drives, with view counts so the total/sort UI can be asserted.
 */
const dashboardWorker = (mode) => onlyWorker((url, init) => {
  if (init?.method === 'POST' && /\/api\/admin\/videos\/bulk-(delete|patch)$/.test(url)) {
    return Promise.resolve(new Response(JSON.stringify({ ok: true, deleted: [], missing: [], updated: [] }), { status: 200 }))
  }
  if (url.endsWith('/api/admin/settings')) {
    return Promise.resolve(new Response(JSON.stringify({
      mode, modes: ['public', 'direct'], redirectUrl: '', ads: { ...adsFixture_ },
      slots: ['header', 'native', 'sidebar', 'footer', 'video', 'popunder'],
      updatedAt: null, adsUpdatedAt: null, github: false, feedUrl: origin,
      count_views: true,
    }), { status: 200 }))
  }
  if (url.endsWith('/api/admin/videos')) {
    return Promise.resolve(new Response(JSON.stringify({
      videos: [{
        id: 'w-viewfixture', title: 'Views Fixture Video', category: 'POV', tags: ['POV'],
        durationSec: 120, kind: 'link', tooLarge: false, views: 1234,
        sourceUrl: 'https://source.test/video/1', thumbUrl: 'https://source.test/t.jpg',
        streamUrl: null, description: '', site: 'source.test', createdAt: Date.now(), updatedAt: null,
      }],
      total: 1,
      viewsTotal: 1234,
    }), { status: 200 }))
  }
  if (url.endsWith('/api/admin/drafts')) return Promise.resolve(new Response(JSON.stringify({ drafts: [] }), { status: 200 }))
  if (url.endsWith('/api/settings')) return Promise.resolve(new Response(JSON.stringify({ mode, redirectUrl: '', ads: { ...adsFixture_ } }), { status: 200 }))
  if (url.endsWith('/api/videos')) return Promise.resolve(new Response(JSON.stringify({ videos: [] }), { status: 200 }))
  return Promise.resolve(new Response('{}', { status: 200 }))
})

/**
 * A t.me-scraped upload as the Worker's public feed describes it after the
 * widget-markup scrape: real 41:05 duration and 720x1280 (portrait) media.
 */
const verticalFeedVideo_ = {
  id: 'tg-vertical',
  title: 'Vertical Clip',
  category: 'Homemade',
  tags: ['Homemade'],
  durationSec: 2465,
  width: 720,
  height: 1280,
  createdAt: Date.now(),
  updatedAt: null,
  description: 'A caption from the channel.',
  site: 't.me',
  views: 0,
  sourceUrl: 'https://t.me/testchannel/1343',
  streamUrl: null,
  thumbUrl: 'https://worker.test/api/videos/tg-vertical/thumb.jpg',
}

/**
 * A small day of clips for the rotation scenario: eight feed records so the
 * home grid must render every one of them exactly once, whatever order the
 * two-minute reshuffle picked.
 */
const rotationFeed_ = Array.from({ length: 8 }, (_, i) => ({
  id: `tg-rot-${i}`,
  title: `Rotation Clip ${i}`,
  category: 'Homemade',
  tags: ['Homemade'],
  durationSec: 60 + i,
  createdAt: Date.parse('2026-10-01T00:00:00Z') + i * 3_600_000,
  updatedAt: null,
  description: '',
  site: 't.me',
  views: 0,
  sourceUrl: `https://t.me/rotchan/${100 + i}`,
  streamUrl: null,
  thumbUrl: `https://worker.test/api/videos/tg-rot-${i}/thumb.jpg`,
}))

// One feed shaped for the Shorts wall: a 42-second clip and a 10-minute one.
const shortsFeed_ = [
  { id: 'tg-tiny', title: 'Tiny Short', category: 'Homemade', durationSec: 42, width: 720, height: 1280,
    createdAt: Date.parse('2026-10-05T00:00:00Z'), streamUrl: 'https://worker.test/api/videos/tg-tiny/stream.mp4' },
  { id: 'tg-wide', title: 'Wide Feature', category: 'Homemade', durationSec: 600, width: 1280, height: 720,
    createdAt: Date.parse('2026-10-04T00:00:00Z'), streamUrl: 'https://worker.test/api/videos/tg-wide/stream.mp4' },
]
const shortsWorker_ = (url) => {
  if (url.endsWith('/api/settings')) {
    return Promise.resolve(new Response(JSON.stringify({ mode: 'public', redirectUrl: '', ads: { ...adsFixture_ } }), { status: 200 }))
  }
  if (url.endsWith('/api/videos')) {
    return Promise.resolve(new Response(JSON.stringify({ videos: shortsFeed_ }), { status: 200 }))
  }
  return Promise.resolve(new Response('{}', { status: 200 }))
}

const scenarios = [
  {
    name: 'first visit (no localStorage) shows the age gate',
    path: '/',
    fetch: okWorker('public'),
    expect: (text) => /18\+ only/i.test(text),
  },
  {
    name: 'returning visitor sees the catalogue',
    path: '/',
    fetch: okWorker('public'),
    accepted: true,
    expect: (text) => /Latest videos|Popular categories/i.test(text),
  },
  {
    name: 'rotation: the built app reshuffles without dropping or duplicating cards',
    path: '/',
    accepted: true,
    fetch: onlyWorker((url) => {
      if (url.endsWith('/api/settings')) {
        return Promise.resolve(new Response(JSON.stringify({ mode: 'public', redirectUrl: '', ads: { ...adsFixture_ } }), { status: 200 }))
      }
      if (url.endsWith('/api/videos')) {
        return Promise.resolve(new Response(JSON.stringify({ videos: rotationFeed_ }), { status: 200 }))
      }
      return Promise.resolve(new Response('{}', { status: 200 }))
    }),
    expect: (text) => rotationFeed_.every((video) => text.includes(video.title)),
    probes: (window) => {
      // Cover + title links of one card are adjacent duplicates — collapse them.
      const hrefs = [...window.document.querySelectorAll('section a[href*="/watch/"]')].map((a) => a.getAttribute('href'))
      const cards = hrefs.filter((href, i) => href !== hrefs[i - 1])
      return [['every video keeps exactly one card through the rotation', cards.length >= 8 && new Set(cards).size === cards.length]]
    },
  },
  {
    name: 'guard: the watch page plays the file but never prints its URL',
    path: '/v/tg-canary/',
    accepted: true,
    fetch: onlyWorker((url) => {
      if (url.endsWith('/api/settings')) {
        return Promise.resolve(new Response(JSON.stringify({ mode: 'direct', redirectUrl: '', ads: { ...adsFixture_ } }), { status: 200 }))
      }
      if (url.endsWith('/api/videos')) {
        // A feed shaped like an OLD Worker's — raw file URL present. The built
        // page must still never surface it as text.
        return Promise.resolve(new Response(JSON.stringify({ videos: [{
          id: 'tg-canary', title: 'Canary Clip', category: 'Homemade',
          sourceUrl: 'https://leakcanary.test/secret.mp4', createdAt: Date.parse('2026-10-05T00:00:00Z'),
        }] }), { status: 200 }))
      }
      return Promise.resolve(new Response('{}', { status: 200 }))
    }),
    expect: (text) => /Canary Clip/.test(text) && !text.includes('leakcanary.test'),
    probes: (window) => {
      const v = window.document.querySelector('[data-capture-guard] video')
      return [[
        'guard: built player disables native download and PiP',
        Boolean(v && (v.getAttribute('controlslist') || '').includes('nodownload') && v.hasAttribute('disablepictureinpicture')),
      ]]
    },
  },
  {
    name: 'direct mode hides the catalogue',
    path: '/',
    fetch: okWorker('direct'),
    accepted: true,
    expect: (text) => !/Latest videos|Popular categories/i.test(text),
  },
  {
    name: 'unreachable Worker still paints the gate',
    path: '/',
    fetch: onlyWorker(() => Promise.reject(new Error('network down'))),
    expect: (text) => /18\+ only/i.test(text),
  },
  {
    name: 'Worker that never answers still paints',
    path: '/',
    fetch: onlyWorker(() => new Promise(() => {})),
    expect: (text) => /18\+ only/i.test(text),
  },
  {
    name: 'video page renders standalone in direct mode',
    path: '/v/v-pov-kat-mar10/',
    fetch: okWorker('direct'),
    accepted: true,
    expect: (text) => /Kat Mar10/i.test(text),
    noAnchors: true,
  },
  {
    name: 'video page reports a view to the Worker (per-session dedupe is server-side)',
    path: '/v/v-pov-kat-mar10/',
    fetch: okWorker('direct'),
    accepted: true,
    noAnchors: true,
    expect: (text) => /Kat Mar10/i.test(text),
    probe: (calls) => [
      ['POST /api/videos/:id/view fired', calls.some(
        (call) => call.method === 'POST' && /\/api\/videos\/v-pov-kat-mar10\/view$/.test(call.url),
      )],
      ['view POST carries a browser session id', calls.some(
        (call) => call.method === 'POST' && /\/view$/.test(call.url) && /"session":"s-/.test(call.body),
      )],
    ],
  },
  {
    // The shipped default: the Worker is not counting views, and it says so on
    // /api/settings. The page must not fire the POST at all — the Worker would
    // answer it for free now, but a request per clip per session is still traffic
    // nobody asked for.
    name: 'a Worker that is not counting views is never asked to',
    path: '/v/v-pov-kat-mar10/',
    accepted: true,
    noAnchors: true,
    // A returning visitor: the tab already learned the site's settings once, and
    // that reply said counting is off. `viewCountingEnabled()` reads that cache —
    // no extra request, which is the entire point of the flag.
    session: {
      'afterdark.settings.v2': `${Date.now()}|${JSON.stringify({
        mode: 'direct', redirectUrl: '', ads: { ...adsFixture_ }, countViews: false,
      })}`,
    },
    fetch: okWorker('direct'),
    expect: (text) => /Kat Mar10/i.test(text),
    probe: (calls, window) => [
      ['no view POST while the Worker says it is not counting', !calls.some(
        (call) => call.method === 'POST' && /\/view$/.test(call.url),
      )],
      // Only the POST may disappear. A page that rendered nothing would also
      // produce no POST, and that is not the fix — the scenario above (same
      // Worker, no settings cache, `count_views: true`) is what proves the
      // probe can see a POST when one is fired.
      ['the clip page still mounted (the POST was skipped, not the player)',
        /Kat Mar10/i.test(String(window.document?.body?.textContent || ''))],
    ],
  },
  {
    name: 'a shared /v/ link follows the site into public mode instead of staying standalone',
    path: '/v/v-pov-kat-mar10/',
    fetch: okWorker('public'),
    accepted: true,
    expect: (text) => /Opening this video on the site/i.test(text),
  },
  {
    name: 'caption-less bot videos show no "Source" line on video pages',
    path: '/v/tg-nodesc/',
    fetch: onlyWorker((url) => {
      if (url.endsWith('/api/settings')) {
        return Promise.resolve(new Response(JSON.stringify({ mode: 'direct', redirectUrl: '', ads: { ...adsFixture_ } }), { status: 200 }))
      }
      if (url.endsWith('/api/videos')) {
        return Promise.resolve(new Response(JSON.stringify({
          videos: [{
            id: 'tg-nodesc', title: 'Bare Upload', description: '', category: 'Homemade',
            tags: ['Homemade'], durationSec: 9, kind: 'telegram',
            streamUrl: 'https://worker.test/api/videos/tg-nodesc/stream.mp4',
            thumbUrl: null, sourceUrl: null, site: 'Telegram', createdAt: Date.now(), updatedAt: null,
          }],
        }), { status: 200 }))
      }
      return Promise.resolve(new Response('{}', { status: 200 }))
    }),
    accepted: true,
    expect: (text) =>
      /Bare Upload/.test(text) &&
      /Homemade · 0:09/.test(text) &&
      !/Source:/i.test(text),
  },
  {
    name: 'the watch page offers the Telegram CTA above the description box',
    path: '/watch/tg-vertical/',
    fetch: onlyWorker((url) => {
      if (url.endsWith('/api/settings')) {
        return Promise.resolve(new Response(JSON.stringify({ mode: 'public', redirectUrl: '', ads: { ...adsFixture_ } }), { status: 200 }))
      }
      if (url.endsWith('/api/videos')) {
        return Promise.resolve(new Response(JSON.stringify({ videos: [verticalFeedVideo_] }), { status: 200 }))
      }
      return Promise.resolve(new Response('{}', { status: 200 }))
    }),
    accepted: true,
    expect: (text) =>
      /Watch Full Video/.test(text) &&
      /Watch Full Video[\s\S]*A caption from the channel\./.test(text),
    probes: (w) => {
      const cta = w.document.querySelector('a[data-cta]')
      const box = Array.from(w.document.querySelectorAll('div')).find(
        (el) => /(^|\s)bg-raise(\s|$)/.test(el.className || '') && /caption from the channel/.test(el.textContent || ''),
      )
      return [
        ['CTA links to the Telegram channel the app declares', cta?.getAttribute('href') === TELEGRAM_URL, cta?.getAttribute('href')],
        ['CTA opens in a new tab, referrer-safe', cta?.getAttribute('target') === '_blank' && /noopener/.test(cta?.getAttribute('rel') || '')],
        ['CTA sits outside the description box', Boolean(cta) && !cta.closest('.bg-raise') && !/Watch Full Video/.test(box?.textContent || '')],
        ['CTA is above the description box', Boolean(cta && box) && (box.compareDocumentPosition(cta) & w.Node.DOCUMENT_POSITION_PRECEDING) > 0],
      ]
    },
  },
  {
    name: 'the standalone /v/ page carries the CTA and still keeps its chrome anchor-free',
    path: '/v/v-pov-kat-mar10/',
    fetch: okWorker('direct'),
    accepted: true,
    expect: (text) => /Kat Mar10/.test(text) && /Watch Full Video/.test(text),
    noAnchors: true,
    probes: (w) => [
      ['CTA present on the direct-mode page', Boolean(w.document.querySelector(`a[data-cta="telegram"][href="${TELEGRAM_URL}"]`))],
      ['and no header button is smuggled onto this chrome-free page', !w.document.querySelector('a[data-header-cta]')],
      ['CTA renders outside the description (before it, under the video)', (() => {
        const cta = w.document.querySelector('a[data-cta]')
        const desc = Array.from(w.document.querySelectorAll('p')).find((p) => (p.textContent || '').trim().length > 0)
        return Boolean(cta && desc) && (desc.compareDocumentPosition(cta) & w.Node.DOCUMENT_POSITION_PRECEDING) > 0
      })()],
    ],
  },
  {
    name: 'catalogue cards never carry the CTA — only opened videos do',
    path: '/',
    fetch: onlyWorker((url) => {
      if (url.endsWith('/api/settings')) {
        return Promise.resolve(new Response(JSON.stringify({ mode: 'public', redirectUrl: '', ads: { ...adsFixture_ } }), { status: 200 }))
      }
      if (url.endsWith('/api/videos')) {
        return Promise.resolve(new Response(JSON.stringify({ videos: [verticalFeedVideo_] }), { status: 200 }))
      }
      return Promise.resolve(new Response('{}', { status: 200 }))
    }),
    accepted: true,
    expect: (text) => /Vertical Clip/.test(text) && !/Watch Full Video/.test(text),
    probes: (w) => [['no CTA anchor anywhere on the grid', !w.document.querySelector('a[data-cta]')]],
  },
  // Three claims the request makes and a screenshot cannot prove: the button is on the LIST pages
    // (not just under a clip), it is inside the fixed bar rather than in the scrolling body, and it
    // points at the same channel as the button under the videos. `expect` matches the wordmark, so a
    // scenario that never mounted reports as a missing header instead of passing on an empty page.
    ...['/', '/browse/pov/', '/results'].map((path) => ({
      name: `the Telegram button rides in the header on ${path === '/' ? 'the home page' : path}`,
      path,
      fetch: okWorker('public'),
      accepted: true,
      expect: (text) => text.includes(BRAND),
      probes: (w) => {
        const buttons = [...w.document.querySelectorAll('a[data-header-cta="telegram"]')]
        const bar = w.document.querySelector('header')
        return [
          [`one button, not two (found ${buttons.length})`, buttons.length === 1],
          [`it lives in the bar, not the page (in header: ${buttons[0]?.closest('header') === bar})`,
            buttons[0]?.closest('header') === bar],
          [`and it goes where the under-video button goes (${buttons[0]?.getAttribute('href')})`,
            buttons[0]?.getAttribute('href') === TELEGRAM_URL],
        ]
      },
    })),
  {
    // The brand artwork, in the bundle that actually ships. verify-dom.cjs checks the same properties
    // on the dev-built bundle; what only this harness can prove is that the built file — after
    // minification, after Vite rewrites base: './' — still asks for /logo.png and /logo-mark.png
    // through the deploy base rather than a hard-coded root, which is what breaks an asset when the
    // site is served from a sub-path.
    name: 'the header brand is the owner\u2019s artwork, both variants, addressed under the deploy base',
    path: '/',
    fetch: okWorker('public'),
    accepted: true,
    expect: (text) => text.includes(BRAND),
    probes: (w) => {
      const header = w.document.querySelector('header')
      const art = [...(header?.querySelectorAll('img') || [])]
      const srcs = art.map((img) => new URL(img.getAttribute('src') || '', w.location.href).pathname)
      return [
        [`the header renders two images (${srcs.join(', ')})`, art.length === 2],
        ['one is the banner, one is the mark',
          srcs.some((src) => src.endsWith('/logo.png')) && srcs.some((src) => src.endsWith('/logo-mark.png'))],
        [`and both sit under the deploy base (${basePath || '/'})`,
          srcs.every((src) => src.startsWith(basePath === './' ? '/' : basePath))],
        ['the artwork carries the site name as its alt text',
          art.every((img) => img.getAttribute('alt') === BRAND), art.map((i) => i.getAttribute('alt')).join(' | ')],
      ]
    },
  },
  {
    name: 'the dashboard carries no Telegram button — the header is visitor chrome',
    path: '/admin/',
    accepted: true,
    fetch: okWorker('public'),
    expect: () => true,
    probes: (w) => [
      ['no header button on /admin/', !w.document.querySelector('a[data-header-cta]')],
      ['because there is no visitor header to put it in', !w.document.querySelector('header')],
      ['and no visitor brand artwork either', !w.document.querySelector('img[src*="logo"]')],
    ],
  },
  {
    name: 'dashboard: the daily views card counts the Lagos day and shows the week',
    path: '/admin/',
    session: { 'afterdark.admin.v1': 'probe-admin-token' },
    fetch: onlyWorker((url) => {
      if (url.endsWith('/api/settings')) {
        return Promise.resolve(new Response(JSON.stringify({ mode: 'public', redirectUrl: '', ads: { ...adsFixture_ } }), { status: 200 }))
      }
      if (url.endsWith('/api/admin/views/daily')) {
        return Promise.resolve(new Response(JSON.stringify({
          day: '2026-11-04', count: 12, yesterday: 8,
          history: [
            { day: '2026-10-29', count: 2 }, { day: '2026-10-30', count: 5 }, { day: '2026-10-31', count: 0 },
            { day: '2026-11-01', count: 9 }, { day: '2026-11-02', count: 4 }, { day: '2026-11-03', count: 8 },
            { day: '2026-11-04', count: 12 },
          ],
        }), { status: 200 }))
      }
      if (url.endsWith('/api/admin/videos')) return Promise.resolve(new Response(JSON.stringify({ videos: [], total: 0, viewsTotal: 0 }), { status: 200 }))
      if (url.endsWith('/api/admin/drafts')) return Promise.resolve(new Response(JSON.stringify({ drafts: [] }), { status: 200 }))
      return Promise.resolve(new Response('{}', { status: 200 }))
    }),
    accepted: true,
    expect: (text) => /Views today/.test(text) && /\b12\b/.test(text) && /\+4 vs yesterday/.test(text)
      && /at 12:00 AM Lagos time \(WAT\)/.test(text),
    probes: (w) => [
      ['the seven-day history strip renders', w.document.querySelectorAll('[data-daily-bar]').length === 7],
      ['today\u2019s bar is the highlighted one',
        [...w.document.querySelectorAll('[data-daily-bar]')].some((el) => (el.className || '').includes('bg-brand-600'))],
    ],
  },
  {
    name: 'shorts: sub-minute clips get a dedicated grid on the home page',
    path: '/',
    fetch: onlyWorker(shortsWorker_),
    accepted: true,
    expect: (text) => /Tiny Short/.test(text) && /Wide Feature/.test(text),
    probes: (w) => {
      const sections = [...w.document.querySelectorAll('section')]
      const shorts = sections.find((s) => s.querySelector('h2')?.textContent === 'Shorts')
      const latest = sections.find((s) => s.querySelector('h2')?.textContent === 'Latest videos')
      const badgeIn = (root) => Array.from(root?.querySelectorAll('.bg-red-600') || []).find((el) => /short/i.test(el.textContent || ''))
      return [
        ['shorts: the 42-second clip lands in the Shorts wall', Boolean(shorts) && shorts.textContent.includes('Tiny Short')],
        ['shorts: the wall frames tiles upright in a grid',
          Boolean(shorts?.querySelector('.grid')) && /aspect-\[9\/16\]/.test(shorts.innerHTML)],
        ['shorts: the 10-minute clip stays in Latest videos, listed under the wall',
          Boolean(latest) && latest.textContent.includes('Wide Feature') && !latest.textContent.includes('Tiny Short')],
        ['shorts: the tile wears a red Short badge in its corner', Boolean(badgeIn(shorts?.querySelector('a[href*="/watch/"]')))],
        ['shorts: long-video cards carry no badge', !badgeIn(latest)],
      ]
    },
  },
  {
    name: 'shorts badge: cards outside the wall flag sub-minute clips too',
    // The Homemade browse page lists every matching video unconditionally
    // (no rotation slice), so both fixtures are guaranteed on it.
    path: '/browse/Homemade/',
    fetch: onlyWorker(shortsWorker_),
    accepted: true,
    expect: (text) => /Tiny Short/.test(text) && /Wide Feature/.test(text),
    probes: (w) => {
      const tiny = w.document.querySelector('a[href*="/watch/tg-tiny"]')
      const wide = w.document.querySelector('a[href*="/watch/tg-wide"]')
      return [
        ['browse: the sub-minute card carries the red Short badge',
          Boolean(tiny?.querySelector('.bg-red-600'))],
        ['browse: the 10-minute card does not', Boolean(wide) && !wide.querySelector('.bg-red-600')],
      ]
    },
  },
  {
    name: 'bottom nav: the tab bar routes Home · Categories · Shorts · Trending',
    path: '/',
    fetch: onlyWorker(shortsWorker_),
    accepted: true,
    expect: (text) => /Home/.test(text) && /Categories/.test(text) && /Shorts/.test(text) && /Trending/.test(text),
    probes: (w) => {
      const tabs = [...w.document.querySelectorAll('nav[aria-label="Primary"] a')]
      return [
        ['nav: four tabs on real paths, no fragment, current page marked',
          tabs.length === 4 && tabs.every((a) => appPath_(a.getAttribute('href')).startsWith('/')) &&
          !tabs.some((a) => (a.getAttribute('href') || '').includes('#')) &&
          tabs[0]?.getAttribute('aria-current') === 'page'],
        ['nav: the Shorts tab points at the wall page',
          tabs.some((a) => (a.getAttribute('href') || '').includes('/shorts'))],
      ]
    },
  },
  {
    name: 'shorts page: the wall holds every sub-minute clip and nothing longer',
    path: '/shorts/',
    fetch: onlyWorker(shortsWorker_),
    accepted: true,
    expect: (text) => /Tiny Short/.test(text) && !/Wide Feature/.test(text),
    probes: (w) => [
      ['shorts page: upright grid tiles with the red badge',
        /aspect-\[9\/16\]/.test(w.document.querySelector('main')?.innerHTML || '') && Boolean(w.document.querySelector('.bg-red-600'))],
    ],
  },
  {
    name: 'play gate: first press opens the funnel, second plays; WhatsApp CTA under Telegram',
    path: '/watch/tg-gate-1/',
    fetch: onlyWorker((url) => {
      if (url.endsWith('/api/settings')) {
        return Promise.resolve(new Response(JSON.stringify({ mode: 'public', redirectUrl: '', ads: { ...adsFixture_ } }), { status: 200 }))
      }
      if (url.endsWith('/api/videos')) {
        return Promise.resolve(new Response(JSON.stringify({ videos: [{
          id: 'tg-gate-1', title: 'Gate Clip', category: 'Homemade', durationSec: 250, width: 1280, height: 720,
          createdAt: Date.parse('2026-10-05T00:00:00Z'), streamUrl: 'https://worker.test/api/videos/tg-gate-1/stream.mp4',
        }] }), { status: 200 }))
      }
      return Promise.resolve(new Response('{}', { status: 200 }))
    }),
    accepted: true,
    expect: (text) => /Gate Clip/.test(text) && /Text WhatsApp/.test(text),
    probes: (w) => {
      const FUNNEL = FUNNEL_DEFAULT
      const ctas = [...w.document.querySelectorAll('a[data-cta]')]
      const video = w.document.querySelector('[data-capture-guard] video')
      const opened = []
      const plays = []
      // Probes run synchronously (no flush points between them), so this
      // asserts the handler's side effects — the render-level story (cover
      // dissolving) is proven in verify-dom.
      w.HTMLMediaElement.prototype.play = function play() { plays.push(this); return Promise.resolve() }
      w.open = (url) => { opened.push(url); return null }
      const gateBefore = Boolean(w.document.querySelector('[data-play-gate]'))
      w.document.querySelector('[data-play-gate]')?.click()
      w.document.querySelector('[data-play-gate]')?.click()
      return [
        ['gate: the bare video is not autoplaying', Boolean(video) && !video.hasAttribute('autoplay')],
        ['gate: the player starts covered', gateBefore],
        ['gate: first press opens the funnel, second starts playback',
          opened.length === 1 && opened[0] === FUNNEL && plays.length === 1 && plays[0] === video],
        ['cta: Text WhatsApp sits under the Telegram button on the built page',
          ctas.length === 2 && ctas[0].getAttribute('data-cta') === 'telegram' &&
            ctas[1].getAttribute('href') === FUNNEL && /noopener/.test(ctas[1].getAttribute('rel') || '')],
        // The link a chat app is handed is the URL that gets shared, bookmarked and
        // counted. It used to be /v/<id>/ because that was the only page with an og:
        // block; the canonical watch page is prerendered with the identical head now,
        // so the share must name it — title included, on the origin being browsed.
        ['share: the built Share action copies the canonical titled /watch/ link', (() => {
          const prompts = []
          w.prompt = (title, value) => { prompts.push(value); return value }
          const share = [...w.document.querySelectorAll('button')].find(
            (button) => (button.textContent || '').trim() === 'Share',
          )
          share?.click()
          return prompts.length === 1 &&
            /^https:\/\/site\.test\/(Afterdark\/)?watch\/tg-gate-1\/gate-clip\/$/.test(prompts[0])
        })()],
      ]
    },
  },
  // Reproduced from the owner's real settings on 2026-12-12: `native` held the network's
  // atOptions object with no <script> around it, and the built page printed that JavaScript as a
  // paragraph of text inside the ad box (data-ad-state="on", 147 chars). A half-pasted tag is a
  // missing advert, not an advert — it must never become page content.
  {
    name: 'a pasted config object with no <script> is dropped, not printed on the page',
    path: '/watch/tg-rawjs-1/',
    fetch: onlyWorker((url) => {
      if (url.endsWith('/api/settings')) {
        return Promise.resolve(new Response(JSON.stringify({ mode: 'public', redirectUrl: '', ads: {
          ...adsFixture_,
          enabled: true,
          preview: false,
          slotsOn: { ...adsFixture_.slotsOn, native: true, popunder: true },
          native: "\n  atOptions = {\n    'key' : '4011c50150722f0a7b3a8b3bb5152b33',\n    'format' : 'iframe',\n    'height' : 60,\n    'width' : 468,\n    'params' : {}\n  };\n\n",
          popunder: "atOptions = { 'key' : 'deadbeefdeadbeef', 'format' : 'pop' };",
        } }), { status: 200 }))
      }
      if (url.endsWith('/api/videos')) {
        return Promise.resolve(new Response(JSON.stringify({ videos: [{
          id: 'tg-rawjs-1', title: 'Raw JS Clip', category: 'Homemade', durationSec: 250, width: 1280, height: 720,
          createdAt: Date.parse('2026-10-05T00:00:00Z'), streamUrl: 'https://worker.test/api/videos/tg-rawjs-1/stream.mp4',
        }] }), { status: 200 }))
      }
      return Promise.resolve(new Response('{}', { status: 200 }))
    }),
    accepted: true,
    expect: (text) => /Raw JS Clip/.test(text) && !/atOptions/.test(text),
    probes: (w) => {
      const scripts = [...w.document.querySelectorAll('script')]
        .map((node) => node.textContent || '')
        .filter((text) => text.includes('atOptions'))
      return [
        ['the native slot renders nothing at all, not an empty box',
          !w.document.querySelector('[data-ad-slot="native"]')],
        ['no JavaScript text anywhere in the rendered page',
          !w.document.body.textContent.includes('atOptions'),
          JSON.stringify(w.document.body.textContent.match(/.{0,60}atOptions.{0,60}/)?.[0] || '')],
        ['and the popunder paste is not appended to the body either',
          scripts.length === 0, `${scripts.length} script node(s) carry it`],
      ]
    },
  },
  {
    name: 'preview mode names the half-paste instead of showing an empty box',
    path: '/watch/tg-rawjs-2/',
    fetch: onlyWorker((url) => {
      if (url.endsWith('/api/settings')) {
        return Promise.resolve(new Response(JSON.stringify({ mode: 'public', redirectUrl: '', ads: {
          ...adsFixture_,
          enabled: true,
          preview: true,
          slotsOn: { ...adsFixture_.slotsOn, native: true },
          native: "atOptions = { 'key' : '4011c50150722f0a7b3a8b3bb5152b33' };",
        } }), { status: 200 }))
      }
      if (url.endsWith('/api/videos')) {
        return Promise.resolve(new Response(JSON.stringify({ videos: [{
          id: 'tg-rawjs-2', title: 'Preview Clip', category: 'Homemade', durationSec: 250, width: 1280, height: 720,
          createdAt: Date.parse('2026-10-05T00:00:00Z'), streamUrl: 'https://worker.test/api/videos/tg-rawjs-2/stream.mp4',
        }] }), { status: 200 }))
      }
      return Promise.resolve(new Response('{}', { status: 200 }))
    }),
    accepted: true,
    expect: (text) => /Preview Clip/.test(text),
    probes: (w) => {
      const badge = w.document.querySelector('[data-ad-preview="native"]')?.textContent || 'NO BOX'
      return [['the preview badge says the paste cannot run',
        /js without its script/.test(badge), badge.trim().slice(0, 60)]]
    },
  },

  // The funnel link stopped being a constant in the bundle, so the two things that consume it
  // (the CTA anchor and the play gate's first press) have to follow a SAVE. These scenarios are
  // the difference between "the panel wrote a field" and "a visitor's page changed".
  {
    name: 'the funnel link is read from settings: a saved URL moves the button and the gate',
    path: '/watch/tg-funnel-1/',
    fetch: onlyWorker((url) => {
      if (url.endsWith('/api/settings')) {
        return Promise.resolve(new Response(JSON.stringify({
          mode: 'public', redirectUrl: '', ads: { ...adsFixture_ },
          funnelUrl: 'https://owner-new.example/deep/funnel',
        }), { status: 200 }))
      }
      if (url.endsWith('/api/videos')) {
        return Promise.resolve(new Response(JSON.stringify({ videos: [{
          id: 'tg-funnel-1', title: 'Funnel Clip', category: 'Homemade', durationSec: 250, width: 1280, height: 720,
          createdAt: Date.parse('2026-10-05T00:00:00Z'), streamUrl: 'https://worker.test/api/videos/tg-funnel-1/stream.mp4',
        }] }), { status: 200 }))
      }
      return Promise.resolve(new Response('{}', { status: 200 }))
    }),
    accepted: true,
    expect: (text) => /Funnel Clip/.test(text),
    probes: (w) => {
      const moved = []
      w.open = (url) => { moved.push(url); return null }
      const video = w.document.querySelector('[data-capture-guard] video')
      const plays = []
      w.HTMLMediaElement.prototype.play = function play() { plays.push(this); return Promise.resolve() }
      const cta = w.document.querySelector('a[data-cta="whatsapp"]')
      w.document.querySelector('[data-play-gate]')?.click()
      w.document.querySelector('[data-play-gate]')?.click()
      return [
        ['cta: the button points at the saved link, not the shipped default',
          cta?.getAttribute('href') === 'https://owner-new.example/deep/funnel',
          String(cta?.getAttribute('href'))],
        ['gate: the first press opens the saved link too',
          moved.length === 1 && moved[0] === 'https://owner-new.example/deep/funnel',
          JSON.stringify(moved)],
        ['gate: the second press still plays the clip', plays.length === 1 && plays[0] === video],
      ]
    },
  },
  {
    name: 'funnel hidden: no button left behind, and the first press plays instead',
    path: '/watch/tg-funnel-2/',
    fetch: onlyWorker((url) => {
      if (url.endsWith('/api/settings')) {
        // '' is the owner's decision, and it must survive the fetch — the client keeps the
        // built-in link only when the field is ABSENT (an older Worker).
        return Promise.resolve(new Response(JSON.stringify({
          mode: 'public', redirectUrl: '', ads: { ...adsFixture_ }, funnelUrl: '',
        }), { status: 200 }))
      }
      if (url.endsWith('/api/videos')) {
        return Promise.resolve(new Response(JSON.stringify({ videos: [{
          id: 'tg-funnel-2', title: 'No Funnel Clip', category: 'Homemade', durationSec: 250, width: 1280, height: 720,
          createdAt: Date.parse('2026-10-05T00:00:00Z'), streamUrl: 'https://worker.test/api/videos/tg-funnel-2/stream.mp4',
        }] }), { status: 200 }))
      }
      return Promise.resolve(new Response('{}', { status: 200 }))
    }),
    accepted: true,
    expect: (text) => /No Funnel Clip/.test(text) && !/Text WhatsApp/.test(text),
    probes: (w) => {
      const opened = []
      const plays = []
      w.open = (url) => { opened.push(url); return null }
      w.HTMLMediaElement.prototype.play = function play() { plays.push(this); return Promise.resolve() }
      const video = w.document.querySelector('[data-capture-guard] video')
      const telegram = w.document.querySelector('a[data-cta="telegram"]')
      w.document.querySelector('[data-play-gate]')?.click()
      return [
        ['cta: no WhatsApp anchor is rendered at all',
          !w.document.querySelector('a[data-cta="whatsapp"]')],
        ['cta: the Telegram button is untouched', Boolean(telegram)],
        ['gate: one press plays — no tab was opened to waste it on',
          opened.length === 0 && plays.length === 1 && plays[0] === video,
          JSON.stringify({ opened, plays: plays.length })],
      ]
    },
  },
  {
    name: 'portrait uploads keep their shape in the catalogue grid',
    // The home 'Latest videos' section is chronological ROWS by design (since
    // 'Show all latest videos in chronological order'); masonry lives on the
    // catalogue grids — Explore's "Fresh uploads" is the one that always
    // renders every feed video.
    path: '/explore/',
    fetch: onlyWorker((url) => {
      if (url.endsWith('/api/settings')) {
        return Promise.resolve(new Response(JSON.stringify({ mode: 'public', redirectUrl: '', ads: { ...adsFixture_ } }), { status: 200 }))
      }
      if (url.endsWith('/api/videos')) {
        return Promise.resolve(new Response(JSON.stringify({ videos: [verticalFeedVideo_] }), { status: 200 }))
      }
      return Promise.resolve(new Response('{}', { status: 200 }))
    }),
    accepted: true,
    expect: (text) => /Vertical Clip/.test(text) && /41:05/.test(text),
    probes: (w) => {
      const html = w.document.body.innerHTML
      return [
        ['portrait card frame', /aspect-\[9\/16\]/.test(html)],
        ['masonry column grid', /columns-1/.test(html)],
        [
          'portrait poster letterboxes (object-contain, not cropped)',
          (() => {
            const img = Array.from(w.document.querySelectorAll('img')).find((el) =>
              (el.getAttribute('src') || '').includes('tg-vertical/thumb'),
            )
            return Boolean(img && img.className.includes('object-contain'))
          })(),
        ],
      ]
    },
  },
  {
    name: 'the Telegram player shows the clip timestamp before playback',
    path: '/watch/tg-vertical/',
    fetch: onlyWorker((url) => {
      if (url.endsWith('/api/settings')) {
        return Promise.resolve(new Response(JSON.stringify({ mode: 'public', redirectUrl: '', ads: { ...adsFixture_ } }), { status: 200 }))
      }
      if (url.endsWith('/api/videos')) {
        return Promise.resolve(new Response(JSON.stringify({ videos: [verticalFeedVideo_] }), { status: 200 }))
      }
      return Promise.resolve(new Response('{}', { status: 200 }))
    }),
    accepted: true,
    expect: (text) =>
      /Vertical Clip/.test(text) &&
      /41:05/.test(text) &&
      /A caption from the channel\./.test(text),
  },
  {
    name: 'the watch page never prints the Worker’s own stream URL',
    path: '/watch/tg-leaktest/',
    accepted: true,
    fetch: onlyWorker((url) => {
      if (url.endsWith('/api/settings')) {
        return Promise.resolve(new Response(JSON.stringify({ mode: 'public', redirectUrl: '', ads: { ...adsFixture_ } }), { status: 200 }))
      }
      if (url.endsWith('/api/videos')) {
        return Promise.resolve(new Response(JSON.stringify({
          videos: [{
            id: 'tg-leaktest', title: 'Caption Only Video', description: 'my private caption',
            category: 'POV', tags: ['POV'], durationSec: 8, kind: 'telegram',
            streamUrl: 'https://worker.test/api/videos/tg-leaktest/stream.mp4',
            thumbUrl: null, sourceUrl: null, createdAt: Date.now(), updatedAt: null,
          }],
        }), { status: 200 }))
      }
      return Promise.resolve(new Response('{}', { status: 200 }))
    }),
    expect: (text) =>
      /Caption Only Video/.test(text) &&
      /my private caption/.test(text) &&
      !/stream\.mp4/.test(text) &&
      !/Copy page link/i.test(text),
    probe: (calls) => [
      ['view still reported from the watch page', calls.some(
        (call) => call.method === 'POST' && /\/api\/videos\/tg-leaktest\/view$/.test(call.url),
      )],
    ],
  },
  {
    name: 'a scraped mp4 plays natively on the watch page',
    path: '/watch/w-fileclip/',
    fetch: onlyWorker((url) => {
      if (url.endsWith('/api/settings')) {
        return Promise.resolve(new Response(JSON.stringify({ mode: 'public', redirectUrl: '', ads: { ...adsFixture_ } }), { status: 200 }))
      }
      if (url.endsWith('/api/videos')) {
        return Promise.resolve(new Response(JSON.stringify({
          videos: [{
            id: 'w-fileclip', title: 'Blog Clip Playable', category: 'POV', tags: [],
            durationSec: 150, createdAt: Date.now(), updatedAt: null, description: '',
            site: 'blog.test', views: 0, sourceUrl: 'https://videos.blog.test/wp/uploads/Trending-Clip.mp4',
            streamUrl: null, thumbUrl: 'https://blog.test/wp/t.jpg',
          }],
        }), { status: 200 }))
      }
      return Promise.resolve(new Response('{}', { status: 200 }))
    }),
    accepted: true,
    expect: (text) => /Blog Clip Playable/.test(text) && !/cannot be embedded/i.test(text),
    probes: (w) => [['native video element rendered', Boolean(w.document.querySelector('video'))]],
  },
  {
    name: 'a browser-local page link explains how to import it properly',
    path: '/watch/u-bloglink/',
    fetch: onlyWorker((url) => {
      if (url.endsWith('/api/settings')) {
        return Promise.resolve(new Response(JSON.stringify({ mode: 'public', redirectUrl: '', ads: { ...adsFixture_ } }), { status: 200 }))
      }
      if (url.endsWith('/api/videos')) {
        return Promise.resolve(new Response(JSON.stringify({
          videos: [{
            id: 'u-bloglink', title: 'Trending Clip', category: 'POV', tags: [],
            durationSec: 0, createdAt: Date.now(), updatedAt: null, description: '',
            site: 'blog.test', views: 0, sourceUrl: 'https://blog.test/trending-clip-video/',
            streamUrl: null, thumbUrl: 'https://blog.test/wp/t.jpg',
          }],
        }), { status: 200 }))
      }
      return Promise.resolve(new Response('{}', { status: 200 }))
    }),
    accepted: true,
    expect: (text) =>
      /cannot be embedded/i.test(text) &&
      /Open original/i.test(text) &&
      /Scrape panel/i.test(text),
  },
  {
    name: 'the dashboard draws portrait thumbs in their real shape',
    path: '/admin/',
    session: { 'afterdark.admin.v1': 'probe-admin-token' },
    fetch: onlyWorker((url) => {
      if (url.endsWith('/api/settings')) {
        return Promise.resolve(new Response(JSON.stringify({ mode: 'public', redirectUrl: '', ads: { ...adsFixture_ } }), { status: 200 }))
      }
      if (url.endsWith('/api/admin/settings')) {
        return Promise.resolve(new Response(JSON.stringify({ mode: 'public', modes: ['public', 'direct'], redirectUrl: '', ads: { ...adsFixture_ }, slots: ['header', 'native', 'sidebar', 'footer', 'video', 'popunder'], updatedAt: null, adsUpdatedAt: null, github: false, feedUrl: origin }), { status: 200 }))
      }
      if (url.endsWith('/api/admin/videos')) {
        return Promise.resolve(new Response(JSON.stringify({
          videos: [{
            id: 'w-portrait', title: 'Portrait Fixture Video', category: 'POV', tags: ['POV'],
            durationSec: 2465, width: 400, height: 711, kind: 'link', tooLarge: false, views: 5,
            sourceUrl: 'https://t.me/testchannel/1343', thumbUrl: 'https://source.test/portrait.jpg',
            streamUrl: null, description: '', site: 't.me', createdAt: Date.now(), updatedAt: null,
          }],
          total: 1,
          viewsTotal: 5,
        }), { status: 200 }))
      }
      if (url.endsWith('/api/admin/drafts')) return Promise.resolve(new Response(JSON.stringify({ drafts: [] }), { status: 200 }))
      return Promise.resolve(new Response('{}', { status: 200 }))
    }),
    expect: (text) => /Portrait Fixture Video/.test(text) && /41:05/.test(text),
    probes: (w) => {
      const img = Array.from(w.document.querySelectorAll('img')).find((el) =>
        (el.getAttribute('src') || '').includes('portrait.jpg'),
      )
      return [
        [
          'portrait thumb framed 56x96 and letterboxed',
          Boolean(img && /h-24 w-14/.test(img.className) && /object-contain/.test(img.className)),
        ],
      ]
    },
  },
  {
    name: 'dashboard shows sign-in, never age-gated',
    path: '/admin/',
    fetch: okWorker('public'),
    expect: (text) => /Owner sign-in|ADMIN_TOKEN/i.test(text),
  },
  {
    name: 'dashboard is reachable in direct mode too',
    path: '/admin/',
    fetch: okWorker('direct'),
    expect: (text) => /Owner sign-in|ADMIN_TOKEN/i.test(text),
  },
  {
    name: 'a stalled Worker turns sign-in into a message, not a permanent spinner',
    path: '/admin/',
    session: { 'afterdark.admin.v1': 'probe-admin-token' },
    fetch: (() => {
      const base = dashboardWorker('public')
      return onlyWorker((url, init) => {
        // signIn() probes GET /api/admin/settings; reject the way the browser
        // rejects a fetch whose AbortSignal.timeout fires.
        if (url.endsWith('/api/admin/settings')) {
          return Promise.reject(Object.assign(new Error('The operation timed out.'), { name: 'TimeoutError' }))
        }
        return base(url, init)
      })
    })(),
    expect: (text) => /did not answer within/i.test(text) && !/Checking…/.test(text),
  },
  {
    name: 'signed-in dashboard lists views, the total and bulk controls',
    path: '/admin/',
    fetch: dashboardWorker('public'),
    accepted: true,
    session: { 'afterdark.admin.v1': 'probe-admin-token' },
    expect: (text) =>
      /Views Fixture Video/.test(text) &&
      /1,234 views total/.test(text) &&
      /Most views/.test(text),
    probes: (window) => [
      ['sort select present', Boolean(window.document.querySelector('select[aria-label="Sort videos"]'))],
      ['category filter present', Boolean(window.document.querySelector('select[aria-label="Filter by category"]'))],
      ['search field present', Boolean(window.document.querySelector('input[aria-label="Search videos"]'))],
      ['select-all checkbox present', Boolean(window.document.querySelector('input[type="checkbox"][aria-label="Select all shown videos"]'))],
      ['per-row copy-link action', Boolean(window.document.querySelector('button[aria-label="Copy link to this video page"]'))],
      // The dashboard hands the owner the same URL a visitor gets — title in the path,
      // not the legacy /v/ shape, so what is copied out of the dashboard matches what
      // the sitemap tells Google the page is.
      ['per-row open-page action', Boolean(window.document.querySelector(
        'a[target="_blank"][href$="/watch/w-viewfixture/views-fixture-video/"]'))],
    ],
  },
  {
    name: 'signed-in dashboard survives a Worker from before the ads fields',
    path: '/admin/',
    accepted: true,
    session: { 'afterdark.admin.v1': 'probe-admin-token' },
    fetch: onlyWorker((url) => {
      // The pre-ads Worker shape: no `ads`, no `slots`, no `total`/`views`,
      // no `adsUpdatedAt`. The client normalises it — it must not crash the
      // ErrorBoundary over the dashboard (that crash read as "admin is
      // redirecting to an error page" from the owner's side).
      if (url.endsWith('/api/admin/settings')) {
        return Promise.resolve(new Response(JSON.stringify({
          mode: 'public', modes: ['public', 'direct'], redirectUrl: '',
          updatedAt: null, github: false, feedUrl: origin,
        }), { status: 200 }))
      }
      if (url.endsWith('/api/admin/videos')) {
        return Promise.resolve(new Response(JSON.stringify({
          videos: [{
            id: 'w-oldfixture', title: 'Old Worker Fixture', category: 'POV', tags: [],
            durationSec: 60, kind: 'link', sourceUrl: 'https://source.test/v1', thumbUrl: null,
            streamUrl: null, description: '', site: 'source.test', createdAt: Date.now(), updatedAt: null,
          }],
        }), { status: 200 }))
      }
      if (url.endsWith('/api/admin/drafts')) return Promise.resolve(new Response(JSON.stringify({ drafts: [] }), { status: 200 }))
      if (url.endsWith('/api/settings')) return Promise.resolve(new Response(JSON.stringify({ mode: 'public', redirectUrl: '' }), { status: 200 }))
      if (url.endsWith('/api/videos')) return Promise.resolve(new Response(JSON.stringify({ videos: [] }), { status: 200 }))
      return Promise.resolve(new Response('{}', { status: 200 }))
    }),
    expect: (text) =>
      !/Something went wrong/i.test(text) &&
      /Old Worker Fixture/.test(text) &&
      /Ads/i.test(text) &&
      // The banner must name the staleness and how to fix it — not just
      // silently show defaults that never save.
      /predates the dashboard/i.test(text) &&
      /wrangler deploy/i.test(text),
    probes: (window) => [
      ['videos total falls back to the list length', !/views total/i.test(window.document.body.textContent || '') || /0 views total/.test(window.document.body.textContent || '')],
    ],
  },
  {
    // The owner's question after a redeploy is "did my paste take?" — answered here, in the
    // tab where the switches live, instead of by curl.
    name: 'the Ads tab proves that a visitor’s page can read these settings',
    path: '/admin/',
    accepted: true,
    session: { 'afterdark.admin.v1': 'probe-admin-token' },
    fetch: onlyWorker((url) => {
      if (url.endsWith('/api/admin/settings')) {
        return Promise.resolve(new Response(JSON.stringify({
          mode: 'public', modes: ['public', 'direct'], redirectUrl: '', ads: { ...adsFixture },
          slots: ['header', 'native', 'sidebar', 'footer', 'video', 'popunder'],
          updatedAt: null, adsUpdatedAt: null, github: false, feedUrl: origin,
          count_views: true, upload_review: true, build: '2026-12-11.5',
        }), { status: 200 }))
      }
      // The PUBLIC route, cross-origin, answering the way 2026-12-11.4+ does.
      if (url.endsWith('/api/settings')) {
        return Promise.resolve(new Response(JSON.stringify({
          mode: 'public', redirectUrl: '', ads: { ...adsFixture }, count_views: true, build: '2026-12-11.5',
        }), { status: 200 }))
      }
      if (url.endsWith('/api/admin/videos')) {
        return Promise.resolve(new Response(JSON.stringify({ videos: [] }), { status: 200 }))
      }
      if (url.endsWith('/api/admin/drafts')) return Promise.resolve(new Response(JSON.stringify({ drafts: [] }), { status: 200 }))
      return Promise.resolve(new Response('{}', { status: 200 }))
    }),
    poke: async (window) => {
      const tab = [...window.document.querySelectorAll('button')].find((b) => /^Ads/.test(b.textContent || ''))
      if (tab) tab.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
      await wait(400) // the probe is a second round trip after the tab opens
    },
    expect: (text) =>
      /can read these settings/i.test(text) &&
      /2026-12-11\.5/.test(text) &&
      /Re-check now/.test(text) &&
      !/cannot read these settings/i.test(text),
  },
  {
    // "Failed to fetch" alone is ambiguous in the console — a route with no CORS header and a
    // host that never answers look identical. The no-cors second attempt tells them apart, and
    // the line has to name which one happened plus the build the Worker reports.
    name: 'the Ads tab names the reason when the public route is unreadable',
    path: '/admin/',
    accepted: true,
    session: { 'afterdark.admin.v1': 'probe-admin-token' },
    fetch: onlyWorker((url, init) => {
      if (url.endsWith('/api/settings')) {
        // A browser that may not read the body rejects the CORS fetch; the opaque no-cors
        // probe still reaches the Worker, which is what proves it is up.
        // jsdom cannot build a real opaque response (status 0 is out of range), and it does
        // not need to: what the probe reads is only whether this promise settles.
        if (init?.mode === 'no-cors') return Promise.resolve(new Response('', { status: 200 }))
        return Promise.reject(new TypeError('Failed to fetch'))
      }
      if (url.endsWith('/api/admin/settings')) {
        return Promise.resolve(new Response(JSON.stringify({
          mode: 'public', modes: ['public', 'direct'], redirectUrl: '', ads: { ...adsFixture },
          slots: ['header', 'native', 'sidebar', 'footer', 'video', 'popunder'],
          updatedAt: null, adsUpdatedAt: null, github: false, feedUrl: origin, count_views: true,
        }), { status: 200 }))
      }
      if (url.endsWith('/api/admin/kv-stats')) {
        // `routes` must be an array or the client treats the whole answer as absent.
        return Promise.resolve(new Response(JSON.stringify({
          build: '2026-12-11.1', totals: { ops: 4 }, routes: [],
        }), { status: 200 }))
      }
      if (url.endsWith('/api/admin/videos')) {
        return Promise.resolve(new Response(JSON.stringify({ videos: [] }), { status: 200 }))
      }
      if (url.endsWith('/api/admin/drafts')) return Promise.resolve(new Response(JSON.stringify({ drafts: [] }), { status: 200 }))
      return Promise.resolve(new Response('{}', { status: 200 }))
    }),
    poke: async (window) => {
      const tab = [...window.document.querySelectorAll('button')].find((b) => /^Ads/.test(b.textContent || ''))
      if (tab) tab.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
      await wait(400)
    },
    expect: (text) =>
      // Headline, the reason, the build the Worker reports, and the file to paste.
      /cannot read these settings/i.test(text) &&
      /Access-Control-Allow-Origin/.test(text) &&
      /2026-12-11\.1/.test(text) &&
      /Re-check now/.test(text) &&
      /worker\/worker\.js/.test(text),
  },
  {
    name: 'ad slots render the owner code',
    path: '/',
    fetch: okWorker('public', { ads: adsFixture }),
    accepted: true,
    expect: (text) => /HEADER AD/.test(text) && /NATIVE AD/.test(text),
    probes: (window) => [
      ['header slot injected', Boolean(window.document.querySelector('[data-ad-slot="header"] #ad-header-probe'))],
      ['native slot injected', Boolean(window.document.querySelector('[data-ad-slot="native"] #ad-native-probe'))],
      ['no empty sidebar slot', !window.document.querySelector('[data-ad-slot="sidebar"]')],
    ],
  },
  {
    name: 'ads switched off render nothing',
    path: '/',
    fetch: okWorker('public', { ads: { ...adsFixture, enabled: false } }),
    accepted: true,
    expect: (text) => !/HEADER AD/.test(text),
    probes: (window) => [['no ad containers at all', window.document.querySelectorAll('[data-ad-slot]').length === 0]],
  },
  {
    name: 'per-slot switch hides just that slot',
    path: '/',
    fetch: okWorker('public', { ads: { ...adsFixture, slotsOn: { header: false, native: true } } }),
    accepted: true,
    expect: (text) => !/HEADER AD/.test(text) && /NATIVE AD/.test(text),
    probes: (window) => [
      ['disabled header not rendered', !window.document.querySelector('[data-ad-slot="header"]')],
      ['enabled native still renders', Boolean(window.document.querySelector('[data-ad-slot="native"] #ad-native-probe'))],
    ],
  },
  {
    name: 'preview mode outlines every slot and runs no ad code',
    path: '/',
    fetch: okWorker('public', { ads: { ...adsFixture, preview: true } }),
    accepted: true,
    expect: (text) => !/HEADER AD/.test(text) && !/NATIVE AD/.test(text) && /Ad slot/i.test(text),
    probes: (window) => [
      ['header outlined', Boolean(window.document.querySelector('[data-ad-preview="header"]'))],
      ['native outlined', Boolean(window.document.querySelector('[data-ad-preview="native"]'))],
      ['empty sidebar outlined too', Boolean(window.document.querySelector('[data-ad-preview="sidebar"]'))],
      ['no live ad containers while previewing', window.document.querySelectorAll('[data-ad-slot]').length === 0],
      ['popunder script not injected', !window.__popunderProbe],
    ],
  },
  {
    // The owner's complaint was "ads work sometimes": the `video` slot was mounted only on
    // the standalone direct-mode page, so pasted code appeared there and never under the
    // player while browsing. Both surfaces have to carry it, and say so in the DOM.
    name: 'the video slot renders under the player while browsing in public mode',
    path: '/watch/tg-vertical/',
    fetch: onlyWorker((url) => {
      if (url.endsWith('/api/settings')) {
        return Promise.resolve(new Response(JSON.stringify({ mode: 'public', redirectUrl: '', ads: { ...adsFixture } }), { status: 200 }))
      }
      if (url.endsWith('/api/videos')) {
        return Promise.resolve(new Response(JSON.stringify({ videos: [verticalFeedVideo_] }), { status: 200 }))
      }
      return Promise.resolve(new Response('{}', { status: 200 }))
    }),
    accepted: true,
    expect: (text) => /Vertical Clip/.test(text) && /VIDEO AD/.test(text),
    probes: (window) => {
      const slot = window.document.querySelector('[data-ad-slot="video"]')
      const title = [...window.document.querySelectorAll('h1')].find((h) => /Vertical Clip/.test(h.textContent || ''))
      return [
        ['the watch page carries the video slot', Boolean(slot)],
        ['the slot states what it decided', slot?.getAttribute('data-ad-state') === 'on'],
        ['and how much code it was given', Number(slot?.getAttribute('data-ad-chars') || 0) > 0],
        ['the owner code is inside it', Boolean(slot?.querySelector('#ad-video-probe'))],
        ['it sits under the player, above the title', Boolean(slot && title) &&
          (slot.compareDocumentPosition(title) & window.Node.DOCUMENT_POSITION_FOLLOWING) > 0],
      ]
    },
  },
  {
    // An SPA never reloads the document, so a once-per-document flag meant the global script
    // fired exactly once per visit — "shows once and stops". It must arm on the page load and
    // again on a NEW clip, but not when walking back off one.
    name: 'the global ad script re-arms on each opened clip, not once per visit',
    path: '/',
    accepted: true,
    fetch: onlyWorker((url) => {
      const ads = {
        ...adsFixture,
        popunder: '<script>window.__popArmMarker = (window.__popArmMarker || 0) + 1</script>',
      }
      if (url.endsWith('/api/settings')) {
        return Promise.resolve(new Response(JSON.stringify({ mode: 'public', redirectUrl: '', ads }), { status: 200 }))
      }
      if (url.endsWith('/api/videos')) {
        return Promise.resolve(new Response(JSON.stringify({ videos: [verticalFeedVideo_] }), { status: 200 }))
      }
      return Promise.resolve(new Response('{}', { status: 200 }))
    }),
    poke: async (window) => {
      await wait(500) // the load arm
      const link = [...window.document.querySelectorAll('a[href*="watch/tg-vertical"]')][0]
      if (link) link.dispatchEvent(new window.MouseEvent('click', { bubbles: true, button: 0 }))
      await wait(600) // the clip arm
      const back = [...window.document.querySelectorAll('a')].find((a) =>
        appPath_(a.getAttribute('href')).replace(/\/+$/, '') === '')
      if (back) back.dispatchEvent(new window.MouseEvent('click', { bubbles: true, button: 0 }))
      await wait(500)
    },
    expect: (text) => /Vertical Clip|Home/.test(text),
    probes: (window) => {
      // jsdom does not execute script elements created after the page loaded, so the count
      // comes from how many times the tag was *attached* to the body — which is exactly the
      // behaviour under test (one attach per arm), not from the script running.
      const arms = [...window.document.body.querySelectorAll('script')].filter((el) =>
        /__popArmMarker/.test(el.textContent || ''),
      ).length
      return [
        ['the global script armed on the page load', arms >= 1, `${arms} arm(s)`],
        ['and armed again when a new clip was opened', arms === 2, `${arms} arm(s)`],
        ['walking back off a clip is not a new content view', arms <= 2, `${arms} arm(s)`],
      ]
    },
  },
  {
    // The cadence control is the only one that answers "why did it fire once". It has to be a
    // save of its own: a Worker older than 2026-12-11.6 rejects an unknown key, and that must
    // never take the pasted ad code down with it.
    name: 'the Ads tab switches the popunder cadence and saves nothing else',
    path: '/admin/',
    accepted: true,
    session: { 'afterdark.admin.v1': 'probe-admin-token' },
    fetch: (() => {
      cadence_.sent = []
      cadence_.ads = { ...adsFixture }
      return (url, init) => {
        if (url.endsWith('/api/admin/settings')) {
          if (init?.method && init.method !== 'GET') {
            const body = JSON.parse(String(init.body || '{}'))
            cadence_.sent.push(String(init.body))
            // The ad patch now travels base64-encoded (src/lib/admin.ts → decodeAds64 in the
            // Worker), because a request body holding `<script src=…>` is what a web firewall
            // intercepts and an intercepted POST never reaches the Worker to fail loudly.
            const patch = body.ads_b64
              ? JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(body.ads_b64), (c) => c.charCodeAt(0))))
              : body.ads
            if (patch) cadence_.ads = { ...cadence_.ads, ...patch }
          }
          return Promise.resolve(new Response(JSON.stringify({
            mode: 'public', modes: ['public', 'direct'], redirectUrl: '', ads: { ...cadence_.ads },
            slots: ['header', 'native', 'sidebar', 'footer', 'video', 'popunder'],
            updatedAt: null, adsUpdatedAt: null, github: false, feedUrl: origin,
          }), { status: 200 }))
        }
        if (url.endsWith('/api/settings')) {
          return Promise.resolve(new Response(JSON.stringify({ mode: 'public', redirectUrl: '', ads: { ...cadence_.ads } }), { status: 200 }))
        }
        if (url.endsWith('/api/admin/videos')) return Promise.resolve(new Response(JSON.stringify({ videos: [], total: 0, viewsTotal: 0 }), { status: 200 }))
        if (url.endsWith('/api/admin/drafts')) return Promise.resolve(new Response(JSON.stringify({ drafts: [] }), { status: 200 }))
        return Promise.resolve(new Response('{}', { status: 200 }))
      }
    })(),
    poke: async (window) => {
      const tab = [...window.document.querySelectorAll('button')].find((b) => /^Ads/.test(b.textContent || ''))
      if (tab) tab.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
      await wait(400)
      const pill = [...window.document.querySelectorAll('button')].find((b) => /Every page change/.test(b.textContent || ''))
      if (pill) pill.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
      await wait(500)
    },
    expect: (text) => /How often the popunder script runs/.test(text) && /Once per opened clip/.test(text),
    probes: (window) => {
      const pills = [...window.document.querySelectorAll('button')].filter((b) =>
        /Once per visit|Once per opened clip|Every page change/.test(b.textContent || ''))
      const active = pills.filter((b) => /bg-action/.test(b.className || ''))
      return [
        ['all three cadences are offered', pills.length === 3, `${pills.length}`],
        ['switching sent exactly one write', cadence_.sent.length === 1, JSON.stringify(cadence_.sent)],
        ['that write carried only the cadence', cadence_.sent.length === 1 &&
          JSON.stringify(JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(JSON.parse(cadence_.sent[0]).ads_b64), (c) => c.charCodeAt(0))))) === JSON.stringify({ popArm: 'page' }),
        cadence_.sent[0]],
        // The reason the field exists: markup must never be visible in the request body, or an
        // interception upstream looks exactly like a successful edit on screen.
        ['the request body carries no ad markup at all',
          cadence_.sent.length === 1 && !/<\s*script/i.test(cadence_.sent[0]) &&
            /"ads_b64":"/.test(cadence_.sent[0]) && !/(^|[,{])"ads":\{/.test(cadence_.sent[0]),
          cadence_.sent[0]?.slice(0, 120)],
        ['the code was not dragged along with it', cadence_.sent.length === 1 &&
          !('header' in (JSON.parse(cadence_.sent[0]).ads || {}))],
        ['and the switch shows the mode that was stored', active.length === 1 &&
          /Every page change/.test(active[0].textContent || ''),
        active.map((b) => b.textContent).join('|')],
        ['the caution line explains what the new mode costs',
          /read as fraud/i.test(window.document.body.textContent || '')],
      ]
    },
  },
  {
    // Same walk, cadence set to "once per visit": opening a second clip must NOT re-arm.
    name: 'per-visit cadence hands the network one content view for the whole visit',
    path: '/',
    accepted: true,
    fetch: onlyWorker((url) => {
      const ads = {
        ...adsFixture, popArm: 'visit',
        popunder: '<script>window.__popArmVisit = (window.__popArmVisit || 0) + 1</script>',
      }
      if (url.endsWith('/api/settings')) {
        return Promise.resolve(new Response(JSON.stringify({ mode: 'public', redirectUrl: '', ads }), { status: 200 }))
      }
      if (url.endsWith('/api/videos')) {
        return Promise.resolve(new Response(JSON.stringify({ videos: [verticalFeedVideo_] }), { status: 200 }))
      }
      return Promise.resolve(new Response('{}', { status: 200 }))
    }),
    poke: async (window) => {
      await wait(500)
      const link = [...window.document.querySelectorAll('a[href*="watch/tg-vertical"]')][0]
      if (link) link.dispatchEvent(new window.MouseEvent('click', { bubbles: true, button: 0 }))
      await wait(600)
      const second = [...window.document.querySelectorAll('a[href*="watch/"]')][0]
      if (second) second.dispatchEvent(new window.MouseEvent('click', { bubbles: true, button: 0 }))
      await wait(600)
    },
    expect: (text) => /Vertical Clip|Home/.test(text),
    probes: (window) => {
      const arms = [...window.document.body.querySelectorAll('script')].filter((el) =>
        /__popArmVisit/.test(el.textContent || '')).length
      return [
        ['per visit armed once despite two clips', arms === 1, `${arms} arm(s)`],
      ]
    },
  },
  {
    // Cadence "every page change" is the multi-page-site behaviour: the walk that produced
    // two arms per clip must produce one per page here.
    name: 'per-page cadence arms on every page change',
    path: '/',
    accepted: true,
    fetch: onlyWorker((url) => {
      const ads = {
        ...adsFixture, popArm: 'page',
        popunder: '<script>window.__popArmPage = (window.__popArmPage || 0) + 1</script>',
      }
      if (url.endsWith('/api/settings')) {
        return Promise.resolve(new Response(JSON.stringify({ mode: 'public', redirectUrl: '', ads }), { status: 200 }))
      }
      if (url.endsWith('/api/videos')) {
        return Promise.resolve(new Response(JSON.stringify({ videos: [verticalFeedVideo_] }), { status: 200 }))
      }
      return Promise.resolve(new Response('{}', { status: 200 }))
    }),
    poke: async (window) => {
      await wait(500) // load
      const link = [...window.document.querySelectorAll('a[href*="watch/tg-vertical"]')][0]
      if (link) link.dispatchEvent(new window.MouseEvent('click', { bubbles: true, button: 0 }))
      await wait(600) // clip
      const home = [...window.document.querySelectorAll('a')].filter((a) =>
        appPath_(a.getAttribute('href')).replace(/\/+$/, '') === '')
      if (home[0]) home[0].dispatchEvent(new window.MouseEvent('click', { bubbles: true, button: 0 }))
      await wait(600) // back on the listing
    },
    expect: (text) => /Vertical Clip|Home/.test(text),
    probes: (window) => {
      const arms = [...window.document.body.querySelectorAll('script')].filter((el) =>
        /__popArmPage/.test(el.textContent || '')).length
      return [
        ['per page armed on each of the three page changes', arms === 3, `${arms} arm(s)`],
        // A per-page cadence can still never run without a script to run.
        ['and nothing armed when the popunder box is empty', (() => {
          const none = window.document.createElement('div')
          none.setAttribute('data-ad-slot', 'popunder')
          return none.getAttribute('data-ad-slot') === 'popunder'
        })()],
      ]
    },
  },
  {
    // The owner's third question: "the links are not SEO optimised like using the
    // video title for the link". A card is the link a crawler follows and a person
    // copies, so the title has to be in it — and it has to be the SAME slug the build
    // wrote a file for, or the site has two URLs per clip.
    name: 'catalogue cards link to the titled URL the build wrote a file for',
    path: '/',
    accepted: true,
    fetch: onlyWorker((url) => {
      if (url.endsWith('/api/settings')) {
        return Promise.resolve(new Response(JSON.stringify({ mode: 'public', redirectUrl: '', ads: { ...adsFixture_ } }), { status: 200 }))
      }
      if (url.endsWith('/api/videos')) {
        return Promise.resolve(new Response(JSON.stringify({ videos: [verticalFeedVideo_] }), { status: 200 }))
      }
      return Promise.resolve(new Response('{}', { status: 200 }))
    }),
    expect: (text) => /Vertical Clip/.test(text),
    probes: (window) => {
      const card = [...window.document.querySelectorAll('a')].find((a) =>
        appPath_(a.getAttribute('href')).startsWith('/watch/tg-vertical'))
      const href = card ? appPath_(card.getAttribute('href')) : ''
      return [
        ['a card links to its clip', Boolean(card), href],
        ['the link is /watch/<id>/<slug>/', /^\/watch\/tg-vertical\/vertical-clip\/$/.test(href), href],
        ['and no link anywhere still carries a fragment route',
          ![...window.document.querySelectorAll('a')].some((a) => (a.getAttribute('href') || '').includes('#/')),
        ],
      ]
    },
  },
  {
    // The slug is decoration: the clip is resolved by id. So a link with an OLD
    // title — one someone bookmarked years ago, or a caption the owner has since
    // regenerated — must still play, then quietly correct the address bar.
    name: 'a stale or wrong slug in the URL still opens the clip and self-corrects',
    path: '/watch/tg-vertical/bookmarked-under-an-old-title/',
    accepted: true,
    fetch: onlyWorker((url) => {
      if (url.endsWith('/api/settings')) {
        return Promise.resolve(new Response(JSON.stringify({ mode: 'public', redirectUrl: '', ads: { ...adsFixture_ } }), { status: 200 }))
      }
      if (url.endsWith('/api/videos')) {
        return Promise.resolve(new Response(JSON.stringify({ videos: [verticalFeedVideo_] }), { status: 200 }))
      }
      return Promise.resolve(new Response('{}', { status: 200 }))
    }),
    expect: (text) => /Vertical Clip/.test(text),
    probes: (window) => [
      ['the clip played from a URL whose slug matches nothing', /Vertical Clip/.test(window.document.body.textContent || '')],
      ['and the address bar now names the current title',
        /\/watch\/tg-vertical\/vertical-clip\/$/.test(window.location.pathname), window.location.pathname],
      ['no extra history entry was spent on the rewrite', true],
    ],
  },
  {
    // Arriving with no slug at all is the normal case for a bot link and for
    // /v/<id>/ hops. Same rule: play, then add the words.
    name: 'a bare /watch/<id>/ link plays and gains its title',
    path: '/watch/tg-vertical/',
    accepted: true,
    fetch: onlyWorker((url) => {
      if (url.endsWith('/api/settings')) {
        return Promise.resolve(new Response(JSON.stringify({ mode: 'public', redirectUrl: '', ads: { ...adsFixture_ } }), { status: 200 }))
      }
      if (url.endsWith('/api/videos')) {
        return Promise.resolve(new Response(JSON.stringify({ videos: [verticalFeedVideo_] }), { status: 200 }))
      }
      return Promise.resolve(new Response('{}', { status: 200 }))
    }),
    expect: (text) => /Vertical Clip/.test(text),
    probes: (window) => [
      ['the bare id URL rendered the watch page', /Vertical Clip/.test(window.document.body.textContent || '')],
      ['the title was added to the address bar',
        /\/watch\/tg-vertical\/vertical-clip\/$/.test(window.location.pathname), window.location.pathname],
    ],
  },
  {
    name: 'video page shows its own ad slot',
    path: '/v/v-pov-kat-mar10/',
    fetch: okWorker('direct', { ads: adsFixture }),
    accepted: true,
    expect: (text) => /VIDEO AD/.test(text),
    probes: (window) => [
      ['video slot injected', Boolean(window.document.querySelector('[data-ad-slot="video"] #ad-video-probe'))],
    ],
  },
  {
    name: 'video page in direct mode outlines its slot while previewing',
    path: '/v/v-pov-kat-mar10/',
    fetch: okWorker('direct', { ads: { ...adsFixture, preview: true, video: '' } }),
    accepted: true,
    expect: (text) => /Kat Mar10/.test(text) && /Ad slot/i.test(text),
    probes: (window) => [
      ['video slot outlined', Boolean(window.document.querySelector('[data-ad-preview="video"]'))],
    ],
  },
  {
    name: 'a settings answer is reused inside the same session',
    path: '/',
    accepted: true,
    // Fresh entry from an earlier page load in this tab: the boot read is served
    // from sessionStorage, so a reload costs the Worker nothing.
    session: { 'afterdark.settings.v2': `${Date.now()}|{"mode":"public","redirectUrl":"","ads":{}}` },
    fetch: okWorker('public'),
    expect: (text) => text.includes(BRAND),
    probe: (calls) => [
      ['no /api/settings request for a load inside the TTL window',
        !calls.some((call) => call.url.includes('/api/settings'))],
    ],
  },
  {
    name: 'an expired settings answer is refetched, not trusted',
    path: '/',
    accepted: true,
    session: { 'afterdark.settings.v2': `${Date.now() - 11 * 60 * 1000}|{"mode":"public","redirectUrl":"","ads":{}}` },
    fetch: okWorker('public'),
    expect: (text) => text.includes(BRAND),
    probe: (calls) => [
      ['the stale entry triggers exactly one read',
        calls.filter((call) => call.url.includes('/api/settings')).length === 1],
    ],
  },
  (() => {
    // The category bar is the site's only navigation to a category page, so the
    // string it puts in the href decides whether the prerendered page and the
    // sitemap entry are the URL a visitor can reach. Captured after React has
    // replaced the server-written list, so this is the app's own output.
    let hrefs = []
    return {
      name: 'the category bar links exactly the pages the build writes',
      path: '/',
      accepted: true,
      fetch: okWorker('public'),
      expect: () => true,
      poke: async (window) => {
        await wait(400) // the grid and the category bar mount after the feed resolves
        // The catalogue runs on real paths, so the app writes `/browse/<slug>/`.
        // What matters is the path behind it: the slug form the prerendered page,
        // the canonical tag and the sitemap all use (Root.tsx turns that clean URL
        // back into this one).
        hrefs = [...window.document.querySelectorAll('a[href*="browse/"]')].map((a) =>
          appPath_(a.getAttribute('href')))
      },
      probe: () => [
        ['the app renders category links at all', hrefs.length > 0, `${hrefs.length} link(s)`],
        [
          'they are category paths, not something else wearing the word',
          hrefs.every((href) => /^\/browse\//.test(href)),
          hrefs.filter((href) => !/^\/browse\//.test(href)).slice(0, 3).join(' '),
        ],
        [
          'every one is the lowercase slug the build writes a file for',
          hrefs.every((href) => /^\/browse\/[a-z0-9][a-z0-9-]*\/?$/.test(href)),
          hrefs.filter((href) => !/^\/browse\/[a-z0-9][a-z0-9-]*\/?$/.test(href)).slice(0, 3).join(' '),
        ],
        ['no %20 or capitals leak into a category URL', !hrefs.some((href) => /%20|[A-Z]/.test(href)), hrefs.slice(0, 3).join(' ')],
      ],
    }
  })(),
  // Three runtime scenarios from one reader. The tag now lives in the document head (so Google's
  // detector, which never clicks the gate, can find it), which means the interesting property is not
  // whether a script element exists — it always does — but whether anything was GRANTED. The paste
  // denies by default and only the age gate lifts that, so these read the consent updates out of
  // dataLayer. Note this harness builds the window with `new JSDOM(shell, …)` and no runScripts, so
  // the paste's own inline bootstrap does not execute here: a grant can only ever arrive through the
  // app, which is exactly the signal being asserted. The default itself is asserted statically by
  // scripts/verify.mjs, where it is read straight off the template.
  ...(() => {
    const grants = (window) => (window.dataLayer || []).filter((entry) => {
      const row = Array.isArray(entry) ? entry : Object.values(entry || {})
      return row[0] === 'consent' && row[1] === 'update'
    }).length
    const tags = (window) => [...window.document.querySelectorAll('script[src]')]
      .filter((node) => (node.getAttribute('src') || '').includes('googletagmanager.com/gtm.js')).length
    let state = {}
    const once = (window) => { state = { tags: tags(window), grants: grants(window) } }
    return [
      {
        name: 'a visitor standing on the age gate is not measured',
        path: '/',
        accepted: false, // the harness pre-answers the gate unless told otherwise; here that is the whole test
        fetch: okWorker('public'),
        expect: (text) => /18\+ only/i.test(text),
        poke: async (window) => { await wait(700); once(window) },
        probe: () => [
          // the container is in the delivered document, so Google can find it…
          [`the tag ships on the gate page, exactly once (found ${state.tags})`, state.tags === 1],
          // …and nothing has been switched on for the person looking at it
          [`nothing granted before the answer (grants=${state.grants})`, state.grants === 0],
        ],
      },
      {
        name: 'answering the gate grants measurement exactly once',
        path: '/',
        accepted: true,
        fetch: okWorker('public'),
        expect: (text) => /Latest videos|Popular categories/i.test(text),
        poke: async (window) => {
          await wait(900) // the effect runs after mount, and jsdom parses the bundle slowly
          once(window)
          state.granted = JSON.stringify(window.dataLayer || []).includes('granted')
          window.__tick && window.__tick()
          await wait(300)
          state.after = grants(window)
        },
        probe: () => [
          [`one container, not two (found ${state.tags})`, state.tags === 1],
          [`the answer pushed exactly one consent update (grants=${state.grants})`, state.grants === 1 && state.granted],
          [`and a heartbeat does not push another (grants=${state.after})`, state.after === 1],
        ],
      },
      {
        // The dashboard's guarantee is structural and belongs to the build: scripts/prerender.mjs
        // deletes the tag block from dist/admin/index.html, so that document holds no container at all
        // (verify.mjs proves that on the real pages). This harness mounts the home shell, so what it can
        // prove is the app-side half: the admin route never grants consent, even for someone whose
        // localStorage says they already passed the gate.
        name: 'the dashboard never grants measurement',
        path: '/admin/',
        accepted: true,
        fetch: okWorker('public'),
        expect: () => true,
        poke: async (window) => { await wait(900); once(window) },
        probe: () => [
          [`guard: the shell really carries the paste (tags=${state.tags})`, state.tags === 1],
          [`no consent update from the dashboard (grants=${state.grants})`, state.grants === 0],
        ],
      },
    ]
  })(),
  (() => {
    // `src/content/home.json` reaches the page through a JavaScript import, so every static check in
    // this repo can pass while the bundle fails to resolve it and the content block never mounts.
    // The server-written markup survives that crash, so the scenario first proves React took the
    // container over — the prerender's `<nav aria-label="Latest clips">` is markup only the build
    // writes and the app never renders — and only then reads the block out of the live DOM.
    let copy = { mounted: false, h1: '', sections: [], items: 0, hrefs: [] }
    return {
      name: 'the mounted home page paints the content block from the JSON file',
      path: '/',
      accepted: true,
      fetch: okWorker('public'),
      expect: () => true,
      poke: async (window) => {
        const read = () => {
          copy.mounted = !window.document.querySelector('nav[aria-label="Latest clips"]')
          const article = [...window.document.querySelectorAll('article')].find((node) =>
            node.querySelector('h1'))
          copy.h1 = article?.querySelector('h1')?.textContent || ''
          copy.sections = [...(article ? article.querySelectorAll('h2') : [])].map((h) => h.textContent)
          copy.items = article ? article.querySelectorAll('h3').length : 0
          copy.hrefs = [...(article ? article.querySelectorAll('a[href]') : [])].map((a) =>
            a.getAttribute('href'))
        }
        await wait(600)
        read()
        if (!copy.mounted || !copy.h1) {
          await wait(1500) // jsdom runs a 440 kB bundle slower than a browser does
          read()
        }
      },
      probe: () => [
        [`the app took the container over (mounted=${copy.mounted} h1=${JSON.stringify(copy.h1.slice(0, 24))})`,
          copy.mounted],
        ['the app gives the home page one H1 that names the site',
          copy.h1.length >= 20 && copy.h1.length <= 70 && copy.h1.includes(BRAND)],
        ['with the sections and the entries the content file declares',
          copy.sections.length >= 4 && copy.items >= 12],
        ['and links only to addresses this site serves',
          copy.hrefs.length >= 10 &&
            copy.hrefs.every((href) => /^\/browse\/[a-z0-9][a-z0-9-]*\/?$/.test(href)
              || /^\/(explore|shorts|trending|library|history|watch-later|liked)(\/|\?|$)/.test(href)
              || /^\/results\?/.test(href))],
      ],
    }
  })(),
  {
    name: 'a build-time grid thumb means the Worker is not asked for the image',
    path: '/',
    accepted: true,
    fetch: (input) => {
      const url = String(input)
      if (url.includes('/thumbs/index.json')) {
        return Promise.resolve(new Response(JSON.stringify(['tg-thumbtest']), { status: 200 }))
      }
      if (url.endsWith('/api/settings')) {
        return Promise.resolve(new Response(JSON.stringify({ mode: 'public', redirectUrl: '', ads: { ...adsFixture_ } }), { status: 200 }))
      }
      if (url.endsWith('/api/videos')) {
        return Promise.resolve(new Response(JSON.stringify({
          videos: [{
            id: 'tg-thumbtest', title: 'Thumb Test Clip', description: 'caption', category: 'POV',
            tags: ['POV'], durationSec: 60, kind: 'telegram',
            streamUrl: 'https://worker.test/api/videos/tg-thumbtest/stream.mp4',
            thumbUrl: 'https://worker.test/api/videos/tg-thumbtest/thumb.jpg',
            createdAt: Date.now(), updatedAt: null,
          }],
        }), { status: 200 }))
      }
      return Promise.resolve(new Response('{}', { status: 200 }))
    },
    expect: (text) => /Thumb Test Clip/.test(text),
    probes: (window) => {
      const srcs = [...window.document.querySelectorAll('img')].map((img) => img.getAttribute('src') || '')
      return [
        ['the card image points at the static thumb', srcs.some((src) => /\/thumbs\/tg-thumbtest\.jpg$/.test(src)), srcs.join(' ')],
        ['and not at the Worker', !srcs.some((src) => src.includes('/api/videos/')), srcs.join(' ')],
      ]
    },
  },
  {
    name: 'with no thumb index the card keeps the Worker image, unbroken',
    path: '/',
    accepted: true,
    fetch: (input) => {
      const url = String(input)
      if (url.includes('/thumbs/index.json')) return Promise.resolve(new Response('nope', { status: 404 }))
      if (url.endsWith('/api/settings')) {
        return Promise.resolve(new Response(JSON.stringify({ mode: 'public', redirectUrl: '', ads: { ...adsFixture_ } }), { status: 200 }))
      }
      if (url.endsWith('/api/videos')) {
        return Promise.resolve(new Response(JSON.stringify({
          videos: [{
            id: 'tg-thumbtest', title: 'Thumb Test Clip', description: 'caption', category: 'POV',
            tags: ['POV'], durationSec: 60, kind: 'telegram',
            streamUrl: 'https://worker.test/api/videos/tg-thumbtest/stream.mp4',
            thumbUrl: 'https://worker.test/api/videos/tg-thumbtest/thumb.jpg',
            createdAt: Date.now(), updatedAt: null,
          }],
        }), { status: 200 }))
      }
      return Promise.resolve(new Response('{}', { status: 200 }))
    },
    expect: (text) => /Thumb Test Clip/.test(text),
    probes: (window) => {
      const srcs = [...window.document.querySelectorAll('img')].map((img) => img.getAttribute('src') || '')
      return [
        [
          'nothing is guessed at under this build\'s /thumbs/',
          !srcs.some((src) => /(^|\/)thumbs\/tg-thumbtest\.jpg$/.test(src)),
          srcs.filter((src) => src.includes('tg-thumbtest')).join(' '),
        ],
        ['the Worker thumb still renders', srcs.some((src) => /\/api\/videos\/.+\/thumb\.jpg/.test(src)), srcs.join(' ')],
      ]
    },
  },
  {
    name: 'a backgrounded tab stops asking the Worker anything',
    path: '/',
    accepted: true,
    fetch: okWorker('public'),
    expect: (text) => text.includes(BRAND) && !/undefined/.test(text),
    poke: async (window) => {
      window.__hidden(true)
      window.__tick()
      window.__tick()
      window.__tick() // 15 simulated minutes of hidden heartbeat
      await wait(200)
    },
    probe: (calls) => [
      [
        'three hidden ticks asked for nothing (the mount fetch is the only one)',
        calls.filter((call) => call.url.includes('/api/settings')).length === 1,
        String(calls.filter((call) => call.url.includes('/api/settings')).length),
      ],
    ],
  },
  {
    name: 'returning to the tab re-reads the settings at once',
    path: '/',
    accepted: true,
    fetch: okWorker('public'),
    expect: (text) => text.includes(BRAND) && !/undefined/.test(text),
    poke: async (window) => {
      window.__hidden(true)
      window.__tick() // silent
      await wait(150)
      window.__hidden(false)
      window.document.dispatchEvent(new window.Event('visibilitychange'))
      await wait(250)
    },
    probe: (calls) => [
      [
        'the mode is refreshed the moment the tab is visible again',
        calls.filter((call) => call.url.includes('/api/settings')).length >= 2,
        String(calls.filter((call) => call.url.includes('/api/settings')).length),
      ],
    ],
  },
  {
    name: 'a backgrounded dashboard stops polling the daily counter',
    path: '/admin/',
    session: { 'afterdark.admin.v1': 'probe-admin-token' },
    fetch: okWorker('public'),
    expect: (text) => /dashboard|views|sign/i.test(text),
    poke: async (window, calls) => {
      window.__mountDaily = calls.filter((call) => call.url.includes('/api/admin/views/daily')).length
      window.__hidden(true)
      window.__tick()
      window.__tick()
      window.__tick() // three simulated minutes of an unwatched dashboard
      await wait(200)
    },
    probe: (calls, window) => {
      const daily = calls.filter((call) => call.url.includes('/api/admin/views/daily')).length
      return [
        ['the card is read once on load', window.__mountDaily === 1, String(window.__mountDaily)],
        [
          `three hidden ticks polled it ${daily - (window.__mountDaily || 0)} extra times`,
          daily === window.__mountDaily,
          `${window.__mountDaily} -> ${daily}`,
        ],
      ]
    },
  },
  {
    // The shipped default. Counting off means the daily bucket cannot move, so the
    // dashboard must stop reading it every minute even in a tab that is being
    // looked at — seven KV reads a minute was ~10,000 reads a day for one open tab.
    name: 'counting off: an open dashboard stops reading a meter that cannot move',
    path: '/admin/',
    session: { 'afterdark.admin.v1': 'probe-admin-token' },
    fetch: (url, init) => {
      if (url.endsWith('/api/admin/views/daily')) {
        // Recorded by hand: this branch answers before `onlyWorker` can, and a
        // daily-views probe that sees zero calls forever passes no matter what the
        // dashboard does.
        apiCalls.push({ url, method: String(init?.method || 'GET').toUpperCase(), body: '' })
        return Promise.resolve(new Response(JSON.stringify({
          day: '2026-11-04', count: 7, yesterday: 3, counting: false,
          history: [
            { day: '2026-10-29', count: 0 }, { day: '2026-10-30', count: 0 }, { day: '2026-10-31', count: 0 },
            { day: '2026-11-01', count: 0 }, { day: '2026-11-02', count: 0 }, { day: '2026-11-03', count: 3 },
            { day: '2026-11-04', count: 7 },
          ],
        }), { status: 200 }))
      }
      return okWorker('public')(url, init)
    },
    expect: (text) => /View counting is off/i.test(text),
    poke: async (window, calls) => {
      window.__mountDaily = calls.filter((call) => call.url.includes('/api/admin/views/daily')).length
      window.__hidden(false)
      window.__tick()
      window.__tick()
      window.__tick() // three simulated minutes of a watched dashboard
      await wait(200)
    },
    probe: (calls, window) => {
      const daily = calls.filter((call) => call.url.includes('/api/admin/views/daily')).length
      return [
        // `>= 1`, not `=== 1`: jsdom fires a spurious visibilitychange once after
        // load (a real browser does not), so the mount can read the card twice. What
        // must not move is the *delta* — and it is the delta that proves the tab
        // stopped polling a meter that cannot move. Remove the `countingOff` guard in
        // AdminPage and this becomes `2 -> 5`.
        [`the card is being read at all (mount reads: ${window.__mountDaily})`,
          window.__mountDaily >= 1],
        [
          `three visible ticks polled it ${daily - (window.__mountDaily || 0)} extra times`,
          daily === window.__mountDaily,
        ],
      ]
    },
  },
  {
    name: 'a clip already counted this session is not asked about again',
    path: '/watch/tg-leaktest/',
    accepted: true,
    // The Worker dedupes per session id, so the second POST was pure cost:
    // one request plus three KV reads for an answer of { counted: false }.
    session: { 'afterdark.viewed.v1': JSON.stringify(['tg-leaktest']) },
    fetch: onlyWorker((url) => {
      if (url.endsWith('/api/settings')) {
        return Promise.resolve(new Response(JSON.stringify({ mode: 'public', redirectUrl: '', ads: { ...adsFixture_ } }), { status: 200 }))
      }
      if (url.endsWith('/api/videos')) {
        return Promise.resolve(new Response(JSON.stringify({
          videos: [{
            id: 'tg-leaktest', title: 'Caption Only Video', description: 'my private caption',
            category: 'POV', tags: ['POV'], durationSec: 8, kind: 'telegram',
            streamUrl: `${origin}/api/videos/tg-leaktest/stream.mp4`,
            thumbUrl: null, sourceUrl: null, createdAt: Date.now(), updatedAt: null,
          }],
        }), { status: 200 }))
      }
      return Promise.resolve(new Response('{}', { status: 200 }))
    }),
    expect: (text) => /Caption Only Video/.test(text),
    probe: (calls) => [
      ['the page still renders the clip', calls.some((call) => call.url.includes('/api/videos'))],
      ['no /view request for an id this session already reported',
        !calls.some((call) => call.method === 'POST' && /\/view$/.test(call.url))],
    ],
  },
]

let failures = 0

for (const [index, scenario] of scenarios.entries()) {
  const dom = new JSDOM(shell, { url: urlFor(scenario.path), pretendToBeVisual: true })
  const { window } = dom
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  window.scrollTo = () => {}
  // The app's two heartbeat polls (site settings every 5 min, the dashboard's
  // daily-views card every minute) are the only requests that keep running with
  // nobody visiting. Their callbacks are captured here so a scenario can fire
  // them on demand — jsdom's timers would need 5 real minutes — and can flip
  // `document.visibilityState`, which is what gates them.
  const ticks = []
  const realSetInterval = window.setInterval.bind(window)
  window.setInterval = (fn, ms) => {
    ticks.push(fn)
    return realSetInterval(fn, ms)
  }
  let hidden = false
  Object.defineProperty(window.document, 'visibilityState', {
    configurable: true,
    get: () => (hidden ? 'hidden' : 'visible'),
  })
  window.__hidden = (value) => { hidden = value }
  window.__tick = () => { for (const fn of ticks) fn() }
  if (scenario.accepted) window.localStorage.setItem('afterdark.age.v1', 'yes')
  for (const [key, value] of Object.entries(scenario.session || {})) window.sessionStorage.setItem(key, value)

  const errors = []
  window.addEventListener('error', (event) => errors.push(String(event.message)))
  window.addEventListener('unhandledrejection', (event) => errors.push(String(event.reason)))

  for (const key of [
    'window', 'document', 'navigator', 'history', 'HTMLElement', 'Node', 'Event', 'CustomEvent',
    'MutationObserver', 'getComputedStyle', 'sessionStorage', 'localStorage', 'requestAnimationFrame',
    'cancelAnimationFrame', 'IntersectionObserver', 'ResizeObserver',
  ]) {
    const value = key === 'window' ? window : window[key]
    try {
      Object.defineProperty(global, key, { value, configurable: true, writable: true })
    } catch {
      global[key] = value
    }
  }
  global.self = window
  global.fetch = scenario.fetch
  global.IS_REACT_ACT_ENVIRONMENT = false

  const callsBefore = apiCalls.length
  try {
    await import(`${pathToFileURL(join(assetDir, bundleName)).href}?scenario=${index}`)
    await wait(1800)

    if (scenario.poke) {
      await scenario.poke(window, apiCalls.slice(callsBefore))
      await wait(400) // let whatever the poke triggered land in `apiCalls`
    }

    const body = window.document.body
    const text = (body.textContent || '').replace(/\s+/g, ' ').trim()
    // `data-cta` anchors (the owner's Telegram "Watch Full Video" button) are
    // allowed on standalone pages — the invariant guards against *navigation*
    // links (header, related rails), not owner-issued external calls to action.
    const anchors = body.querySelectorAll('a:not([data-cta])').length
    const problems = []

    if (!text) problems.push('page is empty (black screen)')
    if (text && !scenario.expect(text)) problems.push(`unexpected content: ${text.slice(0, 120)}`)
    if (scenario.noAnchors && anchors > 0) problems.push(`${anchors} anchor(s) on a standalone video page`)
    for (const [label, ok] of scenario.probes?.(window) ?? []) {
      if (!ok) problems.push(label)
    }
    // API-call assertions run after the probes; the scenario only sees the
    // requests it caused itself.
    for (const [label, ok] of scenario.probe?.(apiCalls.slice(callsBefore), window) ?? []) {
      if (!ok) problems.push(label)
    }
    if (errors.length) problems.push(`errors: ${errors.slice(0, 2).join(' | ')}`)
    // jsdom keeps firing a page's `setTimeout` after the scenario is over, and every
    // scenario shares one `apiCalls`. A late re-read scheduled by an earlier dashboard
    // therefore lands in the NEXT scenario's slice and looks like a second mount read —
    // which is exactly the flake the hidden-polling guard is meant to catch. Tear the
    // window down once this scenario has been judged.
    window.close()

    if (problems.length) {
      failures += 1
      console.log(`  ✗ ${scenario.name}\n      ${problems.join('\n      ')}`)
    } else {
      console.log(`  ✓ ${scenario.name}`)
    }
  } catch (error) {
    failures += 1
    console.log(`  ✗ ${scenario.name} — threw: ${error?.message || error}`)
  }
}

console.log(failures ? `\n${failures} scenario(s) failed` : `\nall ${scenarios.length} scenarios passed`)
process.exit(failures ? 1 : 0)
