/**
 * Cloudflare Pages middleware — the SEO/traffic switch for the site.
 *
 * Three jobs shape what a request gets. Two of them are decided at request time
 * from the Worker's `/api/settings`, so the owner can change them from the bot
 * or the dashboard without a rebuild:
 *
 * 1. **Direct-link mode + a redirect URL set** → every HTML page that is not a
 *    video page answers a real `302` to that URL. Video pages (`/v/<id>/`), the
 *    dashboard (`/admin`), assets and the crawler files (`sitemap.xml`,
 *    `robots.txt`) are never redirected, so links keep working and Google/Bing
 *    keep reading the sitemap. Nothing is cloaked: crawlers get the same 302 a
 *    visitor gets.
 * 2. **A video added after the last build** has no prerendered file. Instead of
 *    a 404 it gets the shell, which renders the video from the live feed — so
 *    "every video, old or new" works from its own link in both modes.
 *
 * 3. A chat app that fetches a `/watch/<id>` link for a preview is answered by
 *    the video's own prerendered `/v/<id>/` page, so the paste gets a card with
 *    the thumbnail and the caption instead of a bare URL. Preview agents only,
 *    decided by User-Agent alone — see previewHop().
 *
 * If the Worker is unreachable (or `VITE_TELEGRAM_FEED_URL` is not set on the
 * Pages project) every rule falls through to the normal static site: no
 * redirects, no surprises. The dashboard is exempt from all of it: `/admin`
 * and `/admin/` answer as a plain `200` before anything is fetched, so a
 * browser-cached redirect can never lock the owner out of the site's controls.
 */

// Same head the build writes (scripts/prerender.mjs) — one source of truth.
// @ts-ignore — bundler resolves the .mjs; tsc never looks at this folder.
import { applyHead, buildHead, feedToSeoVideo, shellRobotsFor, unusableTitle, videoBody } from '../scripts/seo.mjs'

interface Env {
  VITE_TELEGRAM_FEED_URL?: string
  TELEGRAM_FEED_URL?: string
  VITE_SITE_URL?: string
  ASSETS?: { fetch: (input: Request | string, init?: RequestInit) => Promise<Response> }
}

interface Settings {
  mode?: 'public' | 'direct'
  redirectUrl?: string
}

interface Context {
  request: Request
  env: Env
  next: () => Promise<Response>
}

/** Paths that must never be redirected (assets, crawler files, dashboard). */
const EXCLUDED_PREFIXES = [
  '/admin',
  '/assets/',
  '/thumbnails/',
  '/avatars/',
  // The 1200x630 image a chat preview shows. Never a page, never redirected:
  // in direct mode the offer must not replace the card's picture.
  '/previews/',
  '/api/',
  '/_',
]

const EXCLUDED_FILES = new Set([
  '/robots.txt',
  '/sitemap.xml',
  '/favicon.svg',
  '/favicon.ico',
  '/404.html',
  '/site.webmanifest',
])

const VIDEO_PATH = /^\/v\/(?:[^/]+\/?)?$/
const VIDEO_ANY = /^\/v\//
/**
 * The canonical video route: `/watch/<id>/` and `/watch/<id>/<slug>/`. Both are
 * video pages, both must survive direct-link mode's 302 (a link is a link in
 * either mode), and both get a real, indexable head here when the build has no
 * file for them — which is the normal state for a clip published after the last
 * build.
 *
 * It used to be different: `/watch/...` was a hash route with no HTML of its own,
 * so a preview agent was bounced to `/v/<id>/` (see previewHop below) and a human
 * was bounced there by the app. The watch URL has its own prerendered file now, so
 * it answers for itself.
 */
const WATCH_ANY = /^\/watch\/[^/]+(?:\/[^/]+)?\/?$/
/**
 * The in-app video route (`/#/watch/<id>` style links, and the URL the app
 * itself used to copy) renders the clip from the SPA shell — and the shell has
 * no preview metadata, so pasting such a link unfurled as a bare URL: no
 * card, no thumbnail, no caption. The page that carries the card is the video's
 * own prerendered `/v/<id>/`. Only the agents that build previews are moved
 * there; a browser keeps the SPA route exactly as before, in both site modes.
 */
// Group 1 is the id, group 2 the title slug when the link has one.
const WATCH_PATH = /(?:^|\/)watch\/([^/?#]+)(?:\/([^/?#]+))?\/?$/
const UNFURL_AGENTS =
  /(whatsapp|telegrambot|facebookexternalhit|facebot|fban|twitterbot|twitterbrowser|xbot|discordbot|slackbot|skypebubblespreview|linkedinbot|vkshare|viber|imessagebot|applebot|bingpreview|googlebot|googleother|pinterest|snapchat|metaexternalagent|qqimagebot|weixin|micromessenger|keybase|kik|teamsbot|notionbot|airtable|zoomitbot|prerender|embedly|ifttt|zapier|redditbot|okhttp)/i

/**
 * Where a preview fetch of `/watch/<id>` should be answered instead: same
 * origin, same sub-path prefix (a project Pages deployment can sit under one),
 * `/v/<id>/` so it lands on the prerendered file. '' means "leave this request
 * alone" — which is what every human request gets.
 */
function previewHop(request: Request, url: URL): string {
  if (request.method !== 'GET' && request.method !== 'HEAD') return ''
  if (!UNFURL_AGENTS.test(request.headers.get('user-agent') || '')) return ''
  const match = WATCH_PATH.exec(url.pathname)
  if (!match) return ''
  const id = match[1]
  if (!id || id === '_' || id.startsWith('.')) return ''
  if (HAS_EXTENSION.test(id)) return '' // an asset URL is not a video page
  // A link that already carries the title slug is the canonical page: the build
  // wrote a file there with the full Open Graph head, so nothing may bounce it —
  // a redirect makes the chat app preview the WRONG address and, worse, splits one
  // clip across two URLs in the crawler's index.
  if (match[2]) return ''
  // The bare `/watch/<id>/` shape (what the bot posted before the title joined the
  // URL, and anything typed by hand) has no file of its own. Send an agent that
  // cannot run JavaScript to the prerendered page, which is identical in content
  // and canonicals to the watch URL. A browser gets no hop at all: it renders the
  // clip from this path and the app adds the slug itself.
  const prefix = url.pathname.slice(0, match.index)
  return `${url.origin}${prefix}/v/${id}/`
}

/** The dashboard's two canonical URL variants — served with a 200, never a 308. */
const ADMIN_PATH = /^\/admin\/?$/
/**
 * A category row: `/browse/<slug>/`. Only a category holding at least two clips gets a
 * prerendered file — that is the deliberate SEO rule, because a one-clip listing is a copy
 * of that clip's page and reads as a doorway. The CATEGORY BAR, though, lists every category
 * the site knows, and it has to stay honest: a name the owner added (Masturbation, OnlyFans)
 * is a chip on every page from the moment it ships, and it cannot be allowed to answer 404
 * until the second upload lands. So an unbuilt row is served from the app shell, which renders
 * "Nothing in <category> yet" from the live catalogue, and it is marked `noindex, follow` so
 * the SEO rule below the surface is unchanged: the thin row is browsable, never indexable.
 */
const BROWSE_PATH = /^\/browse\/[a-z0-9][a-z0-9-]{1,60}\/?$/
/** Only a navigational GET/HEAD on a category row, never an API call or an asset. */
function BROWSE_ROW(request: Request, url: URL): boolean {
  if (!BROWSE_PATH.test(url.pathname)) return false
  return request.method === 'GET' || request.method === 'HEAD'
}

/**
 * Answer a category row the build did not page. `next()` is asked first, so a prerendered
 * file — its Open Graph head, its sitemap-matching body, its `_headers` cache entry — is
 * served exactly as Pages would serve it. Only a 404 from that lookup is rewritten, and only
 * into the app shell, which renders "Nothing in <category> yet" from the live catalogue.
 */
async function serveBrowseRow(context: Context, url: URL): Promise<Response> {
  const { request } = context
  if (!context.env.ASSETS) return context.next()
  const built = await context.next()
  if (built && built.status !== 404) return built
  const shell = await context.env.ASSETS.fetch(new URL('/index.html', url).toString())
  if (shell.ok) {
    return new Response(request.method === 'HEAD' ? null : shell.body, {
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Robots-Tag': 'noindex, follow',
      },
    })
  }
  if (built) return built
  return new Response(null, { status: 404 })
}

/** Anything with a file extension is an asset request, never a page. */
const HAS_EXTENSION = /\.[a-z0-9]{2,5}$/i

/**
 * Add an `X-Robots-Tag` to a response Pages already produced.
 *
 * Needed because `/shorts`, `/results`, `/library` and the rest have no file: Pages
 * answers them from `_redirects` with `dist/index.html` — byte-identical to `/`,
 * canonical for `/`, `index, follow`. A `<meta>` tag cannot tell those two URLs
 * apart, and the header is the only instruction that travels per-URL. The rule
 * itself lives in `SHELL_ROUTES` (scripts/seo.mjs) so the header file, robots.txt
 * and this function can never disagree about which paths are not pages.
 *
 * A response that already carries one wins: the `/admin` branch above sets it
 * deliberately, and `serveVideo` sets it from the clip's own title.
 */
async function withRobotsTag(response: Response, tag: string): Promise<Response> {
  if (!tag || response.headers.get('X-Robots-Tag')) return response
  if (response.status < 200 || response.status >= 300) return response
  const headers = new Headers(response.headers)
  headers.set('X-Robots-Tag', tag)
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}

/** Ask the asset host for the path, then say what kind of path it was. */
async function serveStatic(context: Context, url: URL): Promise<Response> {
  const response = await context.next()
  const tag = shellRobotsFor(url.pathname)
  return tag ? withRobotsTag(response, tag) : response
}

const CACHE_TTL_SECONDS = 60

function feedOrigin(env: Env): string {
  const raw = env.VITE_TELEGRAM_FEED_URL || env.TELEGRAM_FEED_URL || ''
  return String(raw).trim().replace(/\/+$/, '')
}

async function readSettings(origin: string): Promise<Settings | null> {
  try {
    const response = await fetch(`${origin}/api/settings`, {
      // One request per minute at most, not one per visitor.
      cf: { cacheTtl: CACHE_TTL_SECONDS, cacheEverything: true },
      headers: { Accept: 'application/json' },
      // Never let a hung Worker hang the site: after this grace period the
      // request is cut and the static page is served (the client re-fetches
      // settings with its own timeout).
      signal: AbortSignal.timeout(2000),
    } as RequestInit)
    if (!response.ok) return null
    return (await response.json()) as Settings
  } catch {
    return null
  }
}

function isNavigation(request: Request, pathname: string): boolean {
  if (EXCLUDED_FILES.has(pathname)) return false
  if (EXCLUDED_PREFIXES.some((prefix) => pathname.startsWith(prefix))) return false
  if (HAS_EXTENSION.test(pathname)) return false
  const accept = request.headers.get('accept') || ''
  // Browsers send text/html for a page; assets send image/*, text/css, etc.
  return accept === '' || accept.includes('text/html') || accept.includes('*/*')
}

function redirectTarget(settings: Settings | null, requestUrl: URL): string {
  if (!settings || settings.mode !== 'direct') return ''
  const raw = String(settings.redirectUrl || '').trim()
  if (!raw) return ''
  try {
    const target = new URL(raw)
    if (target.protocol !== 'http:' && target.protocol !== 'https:') return ''
    // Redirecting to ourselves would loop; fall through to the neutral page.
    if (target.origin === requestUrl.origin) return ''
    return target.toString()
  } catch {
    return ''
  }
}

/**
 * One hostname is the site. Every other address that answers is a copy of it —
 * the free `*.pages.dev` hostname a Pages project keeps serving forever, an old
 * domain, a stray `www`, a preview alias — and the correct answer from a copy is a
 * permanent redirect to the original.
 *
 * Why this is not a nicety: search signals are per-host. When the site moves,
 * every share, bookmark and index entry left behind on the old hostname is a
 * duplicate competing with the new one, and a `<link rel=canonical>` alone still
 * lets the old URLs get crawled and clicked. A 301 is what tells Google the move
 * happened, and it is the one migration task nobody can do retroactively.
 *
 * Deliberately narrow, because a wrong permanent redirect is a loud failure:
 *  - only when `VITE_SITE_URL` names a host other than the one answering — and never
 *    onto a free platform hostname, because `siteOrigin()` lets a real domain win;
 *  - only for GET/HEAD (a redirect must not swallow a dashboard form);
 *  - never when the configured origin carries a path — a sub-directory deploy like
 *    `host/Afterdark` would need path arithmetic this function refuses to guess at;
 *  - never for `/admin`: the dashboard branch above runs first, because a cached
 *    permanent redirect on the owner's control panel is exactly the trap that
 *    branch exists to prevent;
 *  - cacheable, but for an hour rather than a month, so a change of mind heals.
 */
/**
 * Hostnames a platform hands out for free: Cloudflare Pages and Workers, GitHub
 * Pages, Vercel, Netlify. They are aliases of a deployment, never the identity of
 * a site, and they keep answering forever even after a real domain is attached.
 */
const PLATFORM_HOST = /(?:^|\.)(?:pages\.dev|workers\.dev|github\.io|githubusercontent\.com|vercel\.app|netlify\.app)$/i

/**
 * Which origin this request should consider "the site".
 *
 * Normally that is simply `VITE_SITE_URL`. The one case where it must not be is the
 * case that bites during a migration: the variable still names the free hostname the
 * project grew up on (`*.pages.dev`) while the request arrives on the domain you just
 * bought. A stale build variable must not be able to bounce a real domain onto a
 * platform alias — so there, the hostname that answered wins, and both the host hop
 * below and the live video head above follow it.
 */
function siteOrigin(env: Env, url: URL): string {
  const raw = String(env.VITE_SITE_URL || '').trim().replace(/\/+$/, '')
  if (!raw) return url.origin
  let configured: URL
  try {
    configured = new URL(raw)
  } catch {
    return url.origin
  }
  if (PLATFORM_HOST.test(configured.hostname) && !PLATFORM_HOST.test(url.hostname)) return url.origin
  return raw
}

function canonicalHop(env: Env, url: URL): string {
  const raw = siteOrigin(env, url)
  if (!raw) return ''
  let target: URL
  try {
    target = new URL(raw)
  } catch {
    return ''
  }
  if (target.protocol !== 'https:' && target.protocol !== 'http:') return ''
  if (target.pathname.replace(/\/+$/, '')) return '' // a sub-path deploy: leave it alone
  if (target.host === url.host) return ''
  try {
    return new URL(`${url.pathname}${url.search}`, target).toString()
  } catch {
    return ''
  }
}

/** A video page whose file was never prerendered still deserves a 200. */
async function serveVideo(context: Context, url: URL): Promise<Response> {
  const response = await context.next()
  if (response.status !== 404) return response
  // The fallback shell is itself under /v/ — never recurse.
  if (url.pathname === '/v/_shell.html') return response

  const assets = context.env.ASSETS
  if (!assets) return response
  const shell = await assets.fetch(new URL('/v/_shell.html', url).toString())
  if (!shell.ok) return response
  const shellHtml = await shell.text()

  // A video published after the last build has no prerendered metadata.
  // Ask the live feed once (cached for a minute): when it knows this id we
  // inject the SAME title/canonical/JSON-LD a build would have written, so
  // new videos are indexable from their first minute — when it knows nothing
  // of the id, the URL genuinely does not exist and Google gets a real 404
  // instead of a soft one. A feed that cannot be reached changes nothing.
  // `/v/<id>/` or `/watch/<id>/<slug>/` — the slug is decoration, never a lookup key.
  let id = ''
  try {
    id = decodeURIComponent(url.pathname.replace(/\/(?:v|watch)\/+/, '').split('/')[0]).replace(/\/+$/, '')
  } catch {
    id = ''
  }
  const origin = feedOrigin(context.env)
  let feed: unknown[] | null = null
  if (origin && id) {
    try {
      const res = await fetch(`${origin}/api/videos`, {
        cf: { cacheTtl: CACHE_TTL_SECONDS, cacheEverything: true },
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(2500),
      } as RequestInit)
      if (res.ok) {
        const data = await res.json()
        feed = Array.isArray(data?.videos) ? data.videos : []
      }
    } catch {
      feed = null
    }
  }

  if (feed) {
    const seoFeed = feed.map((item) => feedToSeoVideo(item as any)).filter(Boolean)
    const match = seoFeed.find((video: any) => video && video.id === id)
    if (match) {
      // VITE_SITE_URL on the Pages project keeps canonicals pointed at the real
      // domain even when the site is also reachable elsewhere — and siteOrigin()
      // makes the answering hostname win if that variable has gone stale, so a
      // half-finished migration cannot print the old host on a page a visitor
      // reached through the new one.
      const siteUrl = siteOrigin(context.env, url)
      const head = buildHead(siteUrl, match, {})
      const related = seoFeed
        .filter((item: any) => item.id !== match.id && (item.category === match.category || (item.tags || []).some((tag: string) => (match.tags || []).includes(tag))))
        .slice()
        .reverse()
        .slice(0, 8)
      const html = applyHead(shellHtml, head, {}).replace(
        /<div id="root"><\/div>/,
        `<div id="root">\n    ${videoBody(match, { related })}\n  </div>`,
      )
      const headers: Record<string, string> = {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'public, max-age=60',
      }
      // buildHead() already wrote the matching `<meta name="robots">`; this is the
      // copy of the same decision that travels as an HTTP header, for the same
      // reason the shell routes need one (see serveStatic). A clip titled
      // `Telegram video` is a page for the person holding the link and not a page
      // for Google — caption it in the dashboard and both flip on the next build.
      if (unusableTitle(match.title)) headers['X-Robots-Tag'] = 'noindex, follow'
      return new Response(context.request.method === 'HEAD' ? null : html, { status: 200, headers })
    }
    // Known feed, unknown id: a real 404 (the app still renders its
    // not-found state from the body).
    return new Response(context.request.method === 'HEAD' ? null : shellHtml, {
      status: 404,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Robots-Tag': 'noindex, follow',
      },
    })
  }

  return new Response(shellHtml, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      // A page rendered from the live feed has no prerendered metadata.
      'X-Robots-Tag': 'noindex, follow',
    },
  })
}

export async function onRequest(context: Context): Promise<Response> {
  const { request, env } = context
  const url = new URL(request.url)

  if (request.method !== 'GET' && request.method !== 'HEAD') return context.next()

  // The dashboard must never bounce — not even on the trailing-slash 308 Pages
  // issues for '/admin'. A 308 is permanent: browsers cache it and replay it
  // without asking the network, so one stale entry can keep a broken redirect
  // on the owner's admin URL forever, no matter what this site ships later.
  // Serving the prerendered file directly (200, no-store) for both variants
  // removes the cacheable hop entirely, and keeps '/admin' loadable even when
  // the Worker is unreachable — this branch runs before any settings read.
  if (ADMIN_PATH.test(url.pathname) && context.env.ASSETS) {
    const shell = await context.env.ASSETS.fetch(new URL('/admin/index.html', url).toString())
    if (shell.ok) {
      return new Response(request.method === 'HEAD' ? null : shell.body, {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Robots-Tag': 'noindex',
        },
      })
    }
  }

  // A request answered on the wrong hostname is a request for a copy of this
  // site. Move it, before anything else spends a lookup on it — this branch costs
  // no Worker request at all, which is the point of putting it here.
  // Categories the owner retired on 2026-12-18 (and Threesome on 2026-12-19). Their /browse/ URLs were indexed
  // (pornstar, hardcore) or submitted, so answer with a permanent redirect to the
  // homepage instead of the app shell or a 404.
  const REMOVED_CATEGORY = /^\/browse\/(cumshot|asmr|creampie|interracial|mature|hardcore|pornstar|threesome)\/?$/
  if (REMOVED_CATEGORY.test(url.pathname)) {
    return new Response(null, {
      status: 301,
      headers: { Location: `${url.origin}/`, 'Cache-Control': 'public, max-age=3600' },
    })
  }

  const moved = canonicalHop(env, url)
  if (moved) {
    return new Response(null, {
      status: 301,
      headers: { Location: moved, 'Cache-Control': 'public, max-age=3600' },
    })
  }

  // A link preview fetch of the in-app route is answered by the video's own
  // page, which carries the Open Graph card. Scoped to preview agents, so no
  // visitor's navigation changes; `no-store` because the answer depends on the
  // User-Agent, and a shared cache must never hand this redirect to a browser.
  const hop = previewHop(request, url)
  if (hop) {
    return new Response(null, {
      status: 302,
      headers: { Location: hop, 'Cache-Control': 'private, no-store', Vary: 'User-Agent' },
    })
  }

  // The fallback template is not a clip's page: it is the file `serveVideo` clones
  // to answer one. Served as what it is, so it picks up the `noindex` header
  // SHELL_ROUTES gives it instead of being treated as a video URL — a crawler that
  // found `/v/_shell.html` would otherwise read a page with no title of its own.
  if (url.pathname === '/v/_shell.html') return serveStatic(context, url)

  if (VIDEO_ANY.test(url.pathname) || WATCH_ANY.test(url.pathname)) return serveVideo(context, url)

  const origin = feedOrigin(env)
  if (!origin) return BROWSE_PATH.test(url.pathname) ? serveBrowseRow(context, url) : serveStatic(context, url)

  if (!isNavigation(request, url.pathname)) return context.next()

  const target = redirectTarget(await readSettings(origin), url)
  if (target) {
    return new Response(null, {
      status: 302,
      headers: {
        Location: target,
        'Cache-Control': 'no-store, max-age=0',
        Vary: 'Accept',
      },
    })
  }

  if (BROWSE_ROW(request, url)) return serveBrowseRow(context, url)

  return serveStatic(context, url)
}
