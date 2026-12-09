/**
 * Post-build step: static HTML for every video, plus sitemap.xml / robots.txt.
 *
 * The site is one app with two personalities (a runtime mode switch), and the
 * files below serve both:
 *
 *   dist/v/<id>/index.html   one page per video, 200, with a unique title,
 *                            description, canonical, Open Graph/Twitter tags and
 *                            a schema.org VideoObject block. The app is bundled
 *                            inside, so the player still works.
 *   dist/admin/index.html    the owner dashboard (noindex, not linked anywhere)
 *   dist/index.html          the catalogue page — INDEXABLE, and the only static
 *                            crawl path into the video pages: it carries plain
 *                            links to them inside #root, where the app replaces
 *                            them on mount (see CRAWL_LINK_LIMIT)
 *   dist/404.html            same shell, for unknown paths on static hosts
 *   dist/sitemap.xml         every video URL + <lastmod> + poster (image ext.)
 *   dist/robots.txt          allow all crawlers, keep /admin out, point at the
 *                            sitemap
 *
 * Video pages and the sitemap are generated from the catalogue plus the bot
 * feed at build time, so a freshly published video needs a rebuild before its
 * static page exists — the dashboard's "Rebuild site" button (and the Worker's
 * automatic rebuild trigger, docs/google-search-console.md) covers that, and
 * on Cloudflare Pages the middleware already serves a live, indexable page in
 * the meantime (same head, from scripts/seo.mjs).
 *
 * Environment:
 *   VITE_SITE_URL                 canonical origin (set this for a real domain)
 *   VITE_TELEGRAM_FEED_URL        bot feed, merged into pages + sitemap
 *   VITE_GOOGLE_SITE_VERIFICATION Google Search Console token → meta tag on
 *                                 every page (verify whichever URL is opened)
 *
 * Run by `npm run build`; can also be run on its own after a build.
 */
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadCatalogue } from './load-catalogue.mjs'
import { buildPreviewCards } from './preview-card.mjs'
import {
  SITE_NAME,
  applyHead,
  buildHead,
  escapeHtml,
  feedToSeoVideo,
  robotsTxt,
  sitemapXml,
} from './seo.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const dist = join(root, 'dist')

/** Fallback matching the live deployment; set VITE_SITE_URL for a real domain. */
const FALLBACK_SITE_URL = 'https://nior122.github.io/Afterdark'
const configuredSiteUrl = (process.env.VITE_SITE_URL || '').trim()
const SITE_URL = (configuredSiteUrl || FALLBACK_SITE_URL).replace(/\/+$/, '')
if (!configuredSiteUrl) {
  console.warn(
    `⚠️  VITE_SITE_URL is not set — canonical URLs, Open Graph URLs and sitemap.xml will use\n` +
      `    ${FALLBACK_SITE_URL}\n` +
      `    Set VITE_SITE_URL to the domain the site is served from before submitting it to search engines.`,
  )
}

const FEED_URL = (process.env.VITE_TELEGRAM_FEED_URL || '').replace(/\/+$/, '')
const VERIFICATION = (process.env.VITE_GOOGLE_SITE_VERIFICATION || '').trim()

/** Path prefix of the deployment ("/" at a domain root, "/Afterdark/" on Pages). */
const basePath = (() => {
  try {
    const path = new URL(SITE_URL).pathname.replace(/\/+$/, '')
    return `${path}/`
  } catch {
    return '/'
  }
})()

/** Warm up the crawler's connection to the feed origin the app calls. */
const PRECONNECT = (() => {
  if (!FEED_URL) return ''
  let origin = ''
  try {
    origin = new URL(FEED_URL).origin
  } catch {
    origin = ''
  }
  if (!origin) return ''
  return `<link rel="preconnect" href="${escapeHtml(origin)}" crossorigin />`
})()

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._~-]{2,}$/

const headFor = (video, covers) =>
  buildHead(SITE_URL, video, { verification: VERIFICATION, cover: covers.get(video.id) || null })
const withHead = (shell, head) => applyHead(shell, head, { basePath, preconnect: PRECONNECT })

const NEUTRAL_TITLE = `<title>${SITE_NAME}</title>`

/**
 * The head `functions/_middleware.ts` injects a video's own tags into. It must
 * hold nothing that buildHead() also writes: applyHead() replaces <title> and
 * the robots tag only, so a leftover og:* here would be read INSTEAD of the
 * video's title and caption on a page for a video published after the build.
 */
const SHELL_HEAD = [
  NEUTRAL_TITLE,
  `<meta name="robots" content="noindex, follow" />`,
  ...(VERIFICATION ? [`<meta name="google-site-verification" content="${escapeHtml(VERIFICATION)}" />`] : []),
].join('\n    ')

const NEUTRAL_DESCRIPTION = `${SITE_NAME} — every clip has its own page, with its own thumbnail and its caption. 18+ only.`

/**
 * A preview card for the site itself.
 *
 * A chat app that is handed the home page (or a `#/watch/<id>` link, whose hash
 * never reaches the server) has nothing to show: no og:title, no image, no
 * description — a bare URL. These tags give that paste a labelled card. The
 * the preview only — the head that carries it decides index vs noindex.
 *
 * `public/og-cover.jpg` is the image. It is optional on purpose: with the file
 * present the card is branded, without it the card is text-only, and either way
 * no specific video is named here (that is a video page's job, and the home page
 * must keep listing none).
 */
const hasCover = existsSync(join(root, 'public', 'og-cover.jpg'))
const COVER_URL = `${SITE_URL}/og-cover.jpg`

/** The card every non-video page shows when it is pasted into a chat. */
const SITE_CARD = [
  `<meta name="description" content="${escapeHtml(NEUTRAL_DESCRIPTION)}" />`,
  `<meta property="og:type" content="website" />`,
  `<meta property="og:site_name" content="${SITE_NAME}" />`,
  `<meta property="og:title" content="${SITE_NAME}" />`,
  `<meta property="og:description" content="${escapeHtml(NEUTRAL_DESCRIPTION)}" />`,
  `<meta property="og:url" content="${escapeHtml(`${SITE_URL}/`)}" />`,
  ...(hasCover ? [`<meta property="og:image" content="${escapeHtml(COVER_URL)}" />`] : []),
  `<meta name="twitter:card" content="${hasCover ? 'summary_large_image' : 'summary'}" />`,
  `<meta name="twitter:title" content="${escapeHtml(SITE_NAME)}" />`,
  `<meta name="twitter:description" content="${escapeHtml(NEUTRAL_DESCRIPTION)}" />`,
  ...(hasCover ? [`<meta name="twitter:image" content="${escapeHtml(COVER_URL)}" />`] : []),
]

/**
 * The catalogue page — INDEXABLE, and the site's crawl path.
 *
 * It used to be `noindex, follow` on the theory that a shell which renders
 * client-side would only duplicate the video pages. In practice that is the tag
 * Search Console reports as "Excluded by 'noindex' tag" on the URL people
 * actually share (the root, and every `#/watch/<id>` link — the hash never
 * reaches the server, so those are this same document), and with a
 * JavaScript-only body there was no other link into the site but the sitemap.
 * So the root is a page like any other now: canonical, indexable, and carrying
 * real links (below).
 */
const HOME_HEAD = [
  `<title>${SITE_NAME} — short clips, each with its own page</title>`,
  `<meta name="robots" content="index, follow, max-image-preview:large" />`,
  `<link rel="canonical" href="${escapeHtml(`${SITE_URL}/`)}" />`,
  ...SITE_CARD,
  ...(VERIFICATION ? [`<meta name="google-site-verification" content="${escapeHtml(VERIFICATION)}" />`] : []),
].join('\n    ')

/** Unknown paths: the same card, kept out of the index. */
const NOT_FOUND_HEAD = [
  NEUTRAL_TITLE,
  `<meta name="robots" content="noindex, follow" />`,
  ...SITE_CARD,
  ...(VERIFICATION ? [`<meta name="google-site-verification" content="${escapeHtml(VERIFICATION)}" />`] : []),
].join('\n    ')

/**
 * How many videos the static page links to. A cap keeps the entry page about the
 * site rather than a dump of everything, and the newest are the ones worth
 * crawling first — the rest are reachable from those pages and from sitemap.xml.
 */
const CRAWL_LINK_LIMIT = 24

/**
 * Plain text links, INSIDE `<div id="root">`: React replaces the root's children
 * when it mounts, so a visitor never sees this list — while a crawler reading the
 * raw HTML (which is how it discovers links before, or without, executing script)
 * gets a real path into every video page. Text only, no thumbnails: the age gate
 * lives inside the app, so nothing visual is exposed in front of it.
 */
function crawlLinks(videos) {
  const picks = videos.slice().reverse().slice(0, CRAWL_LINK_LIMIT)
  if (!picks.length) return ''
  const items = picks
    .map((video) => {
      const bits = [video.category, video.duration].filter(Boolean).map((bit) => escapeHtml(bit)).join(' · ')
      return `      <li><a href="${basePath}v/${encodeURIComponent(video.id)}/">${escapeHtml(video.title)}</a>${
        bits ? `<span> — ${bits}</span>` : ''
      }</li>`
    })
    .join('\n')
  return [
    `<h1>${escapeHtml(SITE_NAME)}</h1>`,
    `<p>${escapeHtml(NEUTRAL_DESCRIPTION)}</p>`,
    '<nav aria-label="Latest clips">',
    '    <ol>',
    items,
    '    </ol>',
    '  </nav>',
  ].join('\n    ')
}

/** Put the crawl links inside the mount point, leaving the app in charge after. */
function withCrawlLinks(html, videos) {
  const inner = crawlLinks(videos)
  if (!inner) return html
  return html.replace(/<div id="root"><\/div>/, `<div id="root">\n    ${inner}\n  </div>`)
}

/**
 * Bot-published videos, so they get their own page and sitemap entry too.
 * Three tries: a hiccup at build time must not silently drop every feed URL
 * from the sitemap (Google treats vanishing URLs far worse than late ones).
 */
async function loadFeed() {
  if (!FEED_URL) return []
  let lastError = null
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await fetch(`${FEED_URL}/api/videos`, {
        signal: AbortSignal.timeout(15000),
        headers: { Accept: 'application/json', 'User-Agent': 'afterdark-build' },
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const data = await response.json()
      if (!Array.isArray(data?.videos)) throw new Error('unexpected feed shape')
      return data.videos.map(feedToSeoVideo).filter(Boolean)
    } catch (error) {
      lastError = error
      if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, 1500 * attempt))
    }
  }
  console.warn(
    `⚠️  Could not read the Telegram feed at build time (${lastError?.message || lastError}); continuing with the committed catalogue.`,
  )
  return []
}

async function main() {
  const shell = await readFile(join(dist, 'index.html'), 'utf8')
  const catalogue = await loadCatalogue()
  const feedVideos = await loadFeed()

  const videos = []
  const seen = new Set()
  for (const video of [...catalogue, ...feedVideos]) {
    const id = String(video?.id || '')
    if (!ID_PATTERN.test(id)) {
      console.warn(`⚠️  Skipping video with an unusable id: ${JSON.stringify(video?.id)}`)
      continue
    }
    if (seen.has(id) || !video.title) continue
    seen.add(id)
    videos.push(video)
  }

  // Big preview cards first: the page metadata has to point at the file the
  // build is about to write, and a card that could not be made simply leaves
  // that video on its poster (see scripts/preview-card.mjs for why this exists).
  // Every card costs ONE fetch of the Worker's poster, and the build runs on every
  // publish plus a nightly backstop — so a large catalogue can spend a meaningful
  // slice of the free Worker allowance with nobody visiting the site. Cap it with
  // VITE_PREVIEW_LIMIT (repo/Pages variable, 0 or unset = no cap): the NEWEST
  // clips keep their cards and thumbs, older ones fall back to the Worker thumb
  // exactly as before, and their pages keep whatever card a previous build made.
  const CARD_LIMIT = Math.max(0, Number(process.env.VITE_PREVIEW_LIMIT || process.env.PREVIEW_CARD_LIMIT || 0) || 0)
  const cardVideos = CARD_LIMIT > 0 ? videos.slice(-CARD_LIMIT) : videos
  const { covers, thumbs, made, skipped } = await buildPreviewCards({
    videos: cardVideos,
    outDir: join(dist, 'previews'),
    thumbDir: join(dist, 'thumbs'),
    log: (message) => console.warn(`    ${message}`),
  })
  // Which ids got a small grid thumb. The app reads this once per session BEFORE
  // it maps the feed, so a listed video's <img> points at the static file (free,
  // unlimited, never a Worker request) and an unlisted one keeps the Worker's
  // thumb. Absent or unreadable is a normal state: it means "behave as before".
  await mkdir(join(dist, 'thumbs'), { recursive: true })
  await writeFile(join(dist, 'thumbs', 'index.json'), JSON.stringify(thumbs), 'utf8')
  if (made) {
    console.log(`✓ composed ${made} preview card(s) (1200×630, or 1000×1000 for vertical clips) + ${thumbs.length} grid thumb(s) — chat previews, and the grid loads without the Worker`)
  } else if (skipped) {
    console.warn(`⚠️  no preview cards (${skipped} poster(s) unusable or sharp missing) — video previews keep the source poster`)
  }
  if (CARD_LIMIT > 0 && videos.length > cardVideos.length) {
    console.log(`· cards capped at the newest ${CARD_LIMIT}: ${videos.length - cardVideos.length} older clip(s) keep the Worker thumb`)
  }

  for (const video of videos) {
    const dir = join(dist, 'v', video.id)
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'index.html'), withHead(shell, headFor(video, covers)), 'utf8')
  }

  // The owner dashboard gets its own file so /admin/ is a 200, not a 404.
  await mkdir(join(dist, 'admin'), { recursive: true })
  await writeFile(
    join(dist, 'admin', 'index.html'),
    withHead(shell, `<title>${SITE_NAME} — dashboard</title>\n    <meta name="robots" content="noindex, nofollow" />`),
    'utf8',
  )

  await writeFile(join(dist, 'sitemap.xml'), sitemapXml(SITE_URL, videos, covers), 'utf8')
  await writeFile(join(dist, 'robots.txt'), robotsTxt(SITE_URL), 'utf8')

  // The catalogue page is the crawl path; the unknown-path fallback stays
  // neutral — noindex (but follow), listing nothing.
  await writeFile(join(dist, 'index.html'), withCrawlLinks(withHead(shell, HOME_HEAD), videos), 'utf8')
  await writeFile(join(dist, '404.html'), withHead(shell, NOT_FOUND_HEAD), 'utf8')

  // A video page for an id that has no prerendered file (posted after this
  // build). functions/_middleware.ts serves this file with a 200 — rebuilt
  // with the video's live metadata so it is INDEXABLE immediately instead of
  // waiting for the next build — and the app renders the video from the feed.
  await mkdir(join(dist, 'v'), { recursive: true })
  await writeFile(join(dist, 'v', '_shell.html'), withHead(shell, SHELL_HEAD), 'utf8')

  console.log(
    `✓ prerendered ${videos.length} video page(s) + the catalogue page, admin page, sitemap.xml (${videos.length + 1} URL${videos.length === 0 ? '' : 's'}) and robots.txt for ${SITE_URL}`,
  )
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
