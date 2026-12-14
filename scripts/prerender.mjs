/**
 * Post-build step: static HTML for every video, plus sitemap.xml / robots.txt.
 *
 * The site is one app with two personalities (a runtime mode switch), and the
 * files below serve both:
 *
 * Run it through `npm run build`, never on its own twice: it reads `dist/index.html` as the shell it
 * injects into, so a second pass over the same `dist/` stacks a second canonical and a second robots
 * tag on the page. `scripts/verify.mjs` counts exactly one of each, which is the check that catches it.
 *
 *   dist/watch/<id>/<slug>/index.html
 *                            the canonical page per video: the title is in the URL,
 *                            in the `<title>`, in the JSON-LD and in the sitemap.
 *   dist/v/<id>/index.html   the same page at the old address (every link already in
 *                            Telegram points there) — same head, canonical above,
 *                            unique title, description, Open Graph/Twitter tags and a
 *                            schema.org VideoObject block. The app is bundled inside,
 *                            so the player still works.
 *   dist/admin/index.html    the owner dashboard (noindex, not linked anywhere)
 *   dist/index.html          the catalogue page — INDEXABLE, and the only static
 *                            crawl path into the video pages: it carries plain
 *                            links to them inside #root, where the app replaces
 *                            them on mount (see CRAWL_LINK_LIMIT)
 *   dist/404.html            same shell, for unknown paths on static hosts
 *   dist/sitemap.xml         the indexable video URLs + <lastmod> + poster (image
 *                            ext.) — clipped by sitemapPlan() so a page that cannot
 *                            be told apart from its neighbours is not advertised
 *   dist/robots.txt          allow all crawlers, keep /admin out, say which paths are
 *                            not pages, point at the sitemap
 *   dist/_headers            X-Robots-Tag: noindex, follow for the app's view modes
 *                            (/shorts, /results …) — the same SHELL_ROUTES list, and
 *                            the only instrument that can tell them from `/`, because
 *                            the host answers all of them with this one document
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
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadCatalogue } from './load-catalogue.mjs'
import { buildPreviewCards, jpegSize } from './preview-card.mjs'
import {
  SITE_NAME,
  applyHead,
  buildCategoryHead,
  buildHead,
  categoryBody,
  categoryNavHtml,
  STATIC,
  categoryPages,
  escapeHtml,
  feedToSeoVideo,
  headersTxt,
  homeCopyHtml,
  INDEXNOW_KEY_DEFAULT,
  indexNowKey,
  indexNowKeyFile,
  robotsTxt,
  sanitizeSeoVideo,
  sitemapPlan,
  sitemapXml,
  videoBody,
  videoHref,
  webSiteJsonLd,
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

/**
 * Why the built pages can survive living below the deploy root.
 *
 * `vite.config.ts` sets `base: './'` so one build serves a domain root, a GitHub
 * Pages sub-path or any other host without a rebuild — which means every emitted
 * page asks for `./assets/index.js` and `./favicon.svg` RELATIVE TO THE DOCUMENT.
 * Resolved from `/v/<id>/` that is `/v/<id>/assets/index.js`: not an asset, a 404,
 * and the SPA never boots.
 *
 * `applyHead` is what prevents that. It injects `<base href="${basePath}" />`
 * (`/` at a domain root, `/Afterdark/` on a sub-path host) into every page it
 * writes, so the browser resolves `./assets/…` from the deploy root at any depth.
 * The tag is load-bearing: remove it and every prerendered page renders as
 * unstyled text while still reporting flawless Open Graph — preview tooling does
 * not run JavaScript, so no crawler-side check would ever notice. That asymmetry
 * is why `scripts/verify.mjs` asserts the tag, its value, and that the asset URLs
 * each page asks for really exist once the base is applied.
 */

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

/**
 * The home page's words are in `src/content/home.json` — the same file
 * `src/components/HomeCopy.tsx` renders in the app. Until now the indexable home was a brand name and
 * twenty-four thumbnail links: nothing for a query like "amateur pov videos" to rank on. Reading the
 * file here instead of duplicating the sentences keeps the crawler's page and the human's page the
 * same page, which is what `scripts/verify.mjs` then checks.
 */
const HOME_COPY = JSON.parse(readFileSync(join(root, 'src/content/home.json'), 'utf8'))
const HOME_TITLE = HOME_COPY.h1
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

// 121-160 characters, brand in the first five words, no invented counts — verify.mjs re-measures it.
// The same string becomes og:description and twitter:description on the home card.
const NEUTRAL_DESCRIPTION = HOME_COPY.description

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
const COVER_FILE = join(root, 'public', 'og-cover.jpg')
const hasCover = existsSync(COVER_FILE)
const COVER_URL = `${SITE_URL}/og-cover.jpg`
/** Measured from the file, so the tags cannot drift from the JPEG they describe. */
const coverSize = hasCover ? jpegSize(readFileSync(COVER_FILE)) : null
const COVER_ALT = `${SITE_NAME} — every clip has its own page. 18+ only.`

/** The card every non-video page shows when it is pasted into a chat. */
const SITE_CARD = [
  `<meta name="description" content="${escapeHtml(NEUTRAL_DESCRIPTION)}" />`,
  `<meta property="og:type" content="website" />`,
  `<meta property="og:site_name" content="${SITE_NAME}" />`,
  `<meta property="og:title" content="${SITE_NAME}" />`,
  `<meta property="og:description" content="${escapeHtml(NEUTRAL_DESCRIPTION)}" />`,
  `<meta property="og:url" content="${escapeHtml(`${SITE_URL}/`)}" />`,
  ...(hasCover ? [`<meta property="og:image" content="${escapeHtml(COVER_URL)}" />`] : []),
  // Only as complete as the file allows: a wrong width/height pair is worse than
  // none, and a card with no image must not claim either.
  ...(hasCover && coverSize
    ? [
        `<meta property="og:image:width" content="${coverSize.width}" />`,
        `<meta property="og:image:height" content="${coverSize.height}" />`,
        `<meta property="og:image:type" content="image/jpeg" />`,
        `<meta property="og:image:alt" content="${escapeHtml(COVER_ALT)}" />`,
      ]
    : []),
  `<meta name="twitter:card" content="${hasCover && coverSize ? 'summary_large_image' : 'summary'}" />`,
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
/**
 * The home page declares the site itself: name, URL, and the search the app
 * already runs at `/results?q=`. That is what makes a sitelinks search box
 * possible, and it belongs on one page only — the root.
 */
const HOME_JSONLD = `<script type="application/ld+json">${JSON.stringify(
  webSiteJsonLd(SITE_URL),
).replace(/</g, '\\u003c')}</script>`

const HOME_HEAD = [
  `<title>${escapeHtml(HOME_TITLE)}</title>`,
  `<meta name="robots" content="index, follow, max-image-preview:large" />`,
  `<link rel="canonical" href="${escapeHtml(`${SITE_URL}/`)}" />`,
  ...SITE_CARD,
  ...(VERIFICATION ? [`<meta name="google-site-verification" content="${escapeHtml(VERIFICATION)}" />`] : []),
  HOME_JSONLD,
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
const CRAWL_LINK_LIMIT = 48

/**
 * Where a clip's page lives, relative to the deploy root: `watch/<id>/<slug>/`.
 * One place, because the file path written below and the `<a href>` a crawler
 * reads must agree with what the app navigates to (`watchPath` in
 * src/lib/site.ts) — three ways to spell one URL is how a site ends up with two.
 */
const watchHref = videoHref

/**
 * Plain text links, INSIDE `<div id="root">`, for the crawler that reads the raw HTML
 * (which is how it discovers links before, or without, executing script) — a real path
 * into every video page.
 *
 * "React replaces it on mount, so a visitor never sees it" is not true in time: the
 * document paints once it has parsed and the stylesheet has loaded, the bundle has not
 * even downloaded at that point. So this markup carries the app's own classes (STATIC
 * in scripts/seo.mjs) and nothing else changes — still text only, no thumbnails, since
 * the age gate lives inside the app and nothing visual belongs in front of it.
 */
function crawlLinks(videos) {
  const picks = videos.slice().reverse().slice(0, CRAWL_LINK_LIMIT)
  if (!picks.length) return ''
  const items = picks
    .map((video) => {
      const bits = [video.category, video.duration].filter(Boolean).map((bit) => escapeHtml(bit)).join(' · ')
      return `      <li><a class="${STATIC.listLink}" href="${basePath}${watchHref(video)}">${escapeHtml(video.title)}</a>${
        bits ? `<span class="${STATIC.listNote}"> — ${bits}</span>` : ''
      }</li>`
    })
    .join('\n')
  // Same shell and column App.tsx paints, so the handover does not move the text:
  // min-h-screen bg-surface is what makes a cold load read as "the site, loading"
  // rather than as raw markup — see the doc comment on STATIC in scripts/seo.mjs.
  return [
    `<div class="${STATIC.shell}">`,
    `<main class="${STATIC.main}">`,
    // The content block from the build's own JSON. Its <h1> is the document's only H1, so the
    // brand-name heading and its subtitle are replaced rather than duplicated underneath it.
    homeCopyHtml(HOME_COPY),
    '<nav aria-label="Latest clips">',
    `  <ul class="${STATIC.list}">`,
    items,
    '  </ul>',
    '</nav>',
    categoryNavHtml ? '' : '',
    '</main>',
    '</div>',
  ]
    .filter((line) => line !== '')
    .join('\n    ')
}

/**
 * Server-written markup inside the mount point, app in charge afterwards. It is there
 * for the crawler reading the raw document — and, unavoidably, for the human who is
 * looking at the screen while the bundle downloads, which is the longer of the two.
 * So it is written with the app's own classes: the pre-mount moment should look like
 * the page, not like markup. Every block written this way is content the app itself
 * renders at the same URL — never a second version of the page for machines only.
 */
function withStaticBody(html, inner) {
  if (!inner) return html
  return html.replace(/<div id="root"><\/div>/, `<div id="root">\n    ${inner}\n  </div>`)
}

/** Crawl links + the category index, on the catalogue page. */
function withCrawlLinks(html, videos, categories = []) {
  const inner = [crawlLinks(videos), categoryNavHtml(categories, { basePath })].filter(Boolean).join('\n    ')
  return withStaticBody(html, inner)
}

/** A video page's own heading and caption, the two blocks DirectVideoPage shows. */
function withVideoBody(html, video, related = []) {
  return withStaticBody(html, videoBody(video, { related, basePath }))
}

/**
 * A category gets a page only if it has enough clips to answer a search on its
 * own terms — a one-clip listing is a copy of that clip's page, and a run of
 * those reads as doorway pages, which costs the host standing rather than the
 * weak page's. The route already exists in the app (`/browse/:category`).
 */
const MIN_CATEGORY_CLIPS = 2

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
    videos.push(sanitizeSeoVideo(video))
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
  // The previous build's cards, read from the live site (free static asset).
  // Reusing them is the difference between "every build asks the Worker for one
  // request per clip" and "only clips that actually changed do" — and a build runs
  // on every push, every publish and a nightly schedule, with nobody visiting.
  // `VITE_CARD_REUSE=off` (Pages/GitHub build variable) disables it entirely.
  const reuseOn = !/^(?:0|off|false|no)$/i.test(String(process.env.VITE_CARD_REUSE || '').trim())
  let prevCards = null
  if (reuseOn) {
    try {
      const stateUrl = `${String(SITE_URL).replace(/\/+$/, '')}/previews/state.json`
      const seen = await fetch(stateUrl, {
        signal: AbortSignal.timeout(8000),
        headers: { Accept: 'application/json', 'User-Agent': 'afterdark-build' },
      })
      if (seen.ok) {
        const parsed = await seen.json()
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) prevCards = parsed
      }
    } catch {
      /* no previous state (first build, a preview host, offline CI): build them all */
    }
  }
  const { covers, thumbs, made, skipped, reused, noSharp } = await buildPreviewCards({
    videos: cardVideos,
    outDir: join(dist, 'previews'),
    thumbDir: join(dist, 'thumbs'),
    prevCards,
    reuseBase: reuseOn ? SITE_URL : '',
    log: (message) => console.warn(`    ${message}`),
  })
  // Which ids got a small grid thumb. The app reads this once per session BEFORE
  // it maps the feed, so a listed video's <img> points at the static file (free,
  // unlimited, never a Worker request) and an unlisted one keeps the Worker's
  // thumb. Absent or unreadable is a normal state: it means "behave as before".
  // What this build shipped, so the next one can copy it from the CDN instead of
  // asking the Worker again. Site-relative on purpose, like the covers map.
  const thumbSet = new Set(thumbs)
  const cardState = {}
  const stampOf = (video) => `${video.updatedAt || ''}|${video.thumbnail || ''}`
  for (const [id, cover] of covers) {
    const video = videos.find((item) => String(item.id) === id)
    cardState[id] = {
      u: video ? stampOf(video) : '',
      w: cover.width,
      h: cover.height,
      t: thumbSet.has(id) ? 1 : 0,
    }
  }
  await writeFile(join(dist, 'previews', 'state.json'), JSON.stringify(cardState), 'utf8')
  await mkdir(join(dist, 'thumbs'), { recursive: true })
  await writeFile(join(dist, 'thumbs', 'index.json'), JSON.stringify(thumbs), 'utf8')

  // The stamp the site was built against, as a plain static file. The nightly
  // deploy reads this off the live site and compares it with the Worker's own
  // /health: if nothing was published in between, there is nothing to rebuild.
  // Without it a scheduled deploy costs the same as a publish.
  let shippedBuild = ''
  if (FEED_URL) {
    try {
      const health = await fetch(`${FEED_URL}/health`, {
        signal: AbortSignal.timeout(8000),
        headers: { 'User-Agent': 'afterdark-build' },
      })
      if (health.ok) shippedBuild = (/build\s+([\d.\-]+)/.exec(await health.text()) || [])[1] || ''
    } catch {
      /* an unreachable Worker means an empty stamp, i.e. "build again tomorrow" */
    }
  }
  await writeFile(
    join(dist, 'publish-stamp.json'),
    JSON.stringify({ build: shippedBuild, at: new Date().toISOString() }),
    'utf8',
  )
  if (reused) console.log(`✓ reused ${reused} card(s) from the live site — free asset requests, 0 Worker requests for those clips`)
  if (made) {
    console.log(`✓ composed ${made} preview card(s) (1200×630, or 1000×1000 for vertical clips) + ${thumbs.length} grid thumb(s) — chat previews, and the grid loads without the Worker`)
  } else if (skipped) {
    console.warn(noSharp
      ? `⚠️  no preview cards: sharp did not install in this build environment — previews keep the source poster`
      : `⚠️  no preview cards: ${skipped} poster(s) unreachable or too small, ${reused || 0} reused — previews keep the source poster`)
  }
  if (CARD_LIMIT > 0 && videos.length > cardVideos.length) {
    console.log(`· cards capped at the newest ${CARD_LIMIT}: ${videos.length - cardVideos.length} older clip(s) keep the Worker thumb`)
  }

  // Say out loud whether the grid-thumb saving is actually in this deployment.
  // Without these files the site behaves exactly as before (every grid image is a
  // Worker request), and the deploy log is the only place that truth appears.
  {
    const total = videos.length
    if (!FEED_URL) {
      console.warn('⚠️  VITE_TELEGRAM_FEED_URL is not set in this build: no Worker poster was fetched, so this deployment ships no grid thumbs. Every card image still costs a Worker request per view — that saving is inert until the build runs with the feed configured.')
    } else if (thumbs.length === 0) {
      console.warn(`⚠️  0/${total} grid images are free static files — every card image still costs a Worker request per view. Nothing is broken; the saving simply is not live yet.`)
    } else {
      console.log(`✓ ${thumbs.length}/${total} grid images are free static files in this deployment; ${total - thumbs.length} still fall back to the Worker per view`)
    }
  }

  // What the sitemap actually advertises to Image Search. A clip only gets a
  // self-hosted card inside VITE_PREVIEW_LIMIT (and only if sharp installed on
  // this host); everything else points at the source CDN, which Google can read
  // but a hotlink-blocking host cannot serve. Saying the number out loud is the
  // difference between a coverage decision and a surprise — docs/domain-migration.md
  // §11 explains the lever (raise the limit and rebuild, never edit the sitemap).
  {
    const own = videos.filter((video) => covers.get(video.id)?.path).length
    const line = `✓ sitemap images: ${own}/${videos.length} self-hosted /previews cards, ${videos.length - own} still name a third-party source host`
    if (own === 0) console.warn(`⚠️  ${line.replace('✓', '')} — no clip has a card on this deployment (no sharp, or VITE_PREVIEW_LIMIT=0): Image Search depends on hosts you do not control`)
    else console.log(line)
  }

  for (const video of videos) {
    const related = videos
      .filter((item) => item.id !== video.id && (item.category === video.category || (item.tags || []).some((tag) => (video.tags || []).includes(tag))))
      .slice()
      .reverse()
      .slice(0, 8)
    const page = withVideoBody(withHead(shell, headFor(video, covers)), video, related)
    // The canonical page: /watch/<id>/<slug>/. A real file, so the URL answers 200
    // on a host with no rewrite rules at all, and the crawler reads the title in
    // the path, in the `<title>`, in the JSON-LD and in the sitemap — same words.
    const canonical = join(dist, ...watchHref(video).split('/').filter(Boolean), 'index.html')
    await mkdir(dirname(canonical), { recursive: true })
    await writeFile(canonical, page, 'utf8')
    // The old shape, kept for every link already sent out. Same head, so its
    // rel=canonical names the page above: one document to Google, two addresses
    // for a person holding a link from last month.
    const dir = join(dist, 'v', video.id)
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'index.html'), page, 'utf8')
  }

  const categories = categoryPages(videos, { minVideos: MIN_CATEGORY_CLIPS })
  for (const page of categories) {
    const dir = join(dist, 'browse', page.slug)
    await mkdir(dir, { recursive: true })
    await writeFile(
      join(dir, 'index.html'),
      withStaticBody(
        withHead(shell, buildCategoryHead(SITE_URL, page, { verification: VERIFICATION })),
        categoryBody(page, { basePath }),
      ),
      'utf8',
    )
  }

/**
 * Delete the Google Tag block from one document.
 *
 * The block is delimited by two empty marker comments in index.html, not by a pattern matched against
 * the script itself, because the paste belongs to Google and its shape is theirs to change. Refusing to
 * write the admin page when the markers are missing is deliberate: a silent no-op there would start
 * counting the owner's own sessions as traffic, and that is a number nobody looks at twice.
 */
function dropGoogleTag(html, where) {
  const begin = '<!-- google-tag:begin -->'
  const end = '<!-- google-tag:end -->'
  if (!html.includes(begin) || !html.includes(end)) {
    throw new Error(
      `prerender: the Google Tag markers are missing from the ${where} shell — add them back around the paste in index.html, or this build cannot exclude the dashboard`,
    )
  }
  return html.replace(
    new RegExp(`\\s*${begin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\s\\S]*?${end.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*`, ''),
    '\n    ',
  )
}

  // The owner dashboard gets its own file so /admin/ is a 200, not a 404.
  //
  // And it is the ONE document built without the analytics tag. The dashboard is not an audience: the
  // owner is an accepted visitor, so consent mode would grant tracking and every editing session would
  // land in the report as a pageview. Deleting the block here (rather than in the app) means the served
  // HTML simply has no container to load — nothing to forget to call.
  await mkdir(join(dist, 'admin'), { recursive: true })
  await writeFile(
    join(dist, 'admin', 'index.html'),
    withHead(dropGoogleTag(shell, 'admin document'), `<title>${SITE_NAME} — dashboard</title>\n    <meta name="robots" content="noindex, nofollow" />`),
    'utf8',
  )

  // The sitemap is a promise about quality, not a list of everything that exists:
  // a `<loc>` for a clip titled `Telegram video` asks Google to spend one of its
  // scarce crawls on a page that cannot be told apart from twenty-eight others.
  // sitemapPlan() keeps those out (and out of the count below), which is also why
  // the number printed here can be smaller than the number of video pages built —
  // the page stays live for anyone holding a link, and comes back to the sitemap
  // the moment the clip is captioned in the dashboard and the site is rebuilt.
  const plan = sitemapPlan(videos)
  await writeFile(join(dist, 'sitemap.xml'), sitemapXml(SITE_URL, videos, covers, { categories }), 'utf8')
  await writeFile(join(dist, 'robots.txt'), robotsTxt(SITE_URL), 'utf8')
  // The header rules for the paths that are not pages. `_redirects` hands
  // /shorts, /results, /library … the catalogue document, so only an HTTP header can
  // tell them apart from `/` — and `functions/_middleware.ts` stamps the same list
  // from scripts/seo.mjs for the responses it builds itself.
  await writeFile(join(dist, '_headers'), headersTxt(), 'utf8')

  if (plan.withheld.length) {
    const counts = plan.withheld.reduce((all, item) => {
      all[item.reason] = (all[item.reason] || 0) + 1
      return all
    }, {})
    console.log(
      `⚠️  sitemap: ${plan.withheld.length} of ${videos.length} clip(s) withheld — ${Object.entries(counts)
        .map(([reason, count]) => `${count} ${reason}`)
        .join(', ')}\n    they are still built and still open for anyone with the link; caption them in /admin (the\n    "Needs a caption" filter) and this line goes away on the next build`,
    )
  }

  // IndexNow ownership file. The bot submits URLs with the same key; an engine that
  // cannot read this file answers every submission with 403 and says nothing else,
  // so it is written on every build and named in the deploy log.
  {
    const key = indexNowKey()
    if (!key) {
      console.warn('⚠️  VITE_INDEXNOW_KEY is set but is not a hex key — no ownership file shipped, so IndexNow submissions will be rejected (403). Clear the variable to use the committed key.')
    } else {
      const file = indexNowKeyFile(key)
      await writeFile(join(dist, file.path), file.body, 'utf8')
      console.log(`✓ indexnow: ${file.path} published at the site root — the bot submits with this key (${key.slice(0, 6)}…${key.slice(-4)})${
        key === INDEXNOW_KEY_DEFAULT
          ? ''
          : '\n   ⚠️  that is NOT the committed default: set INDEXNOW_KEY to the same value on the Worker or Bing answers 403'
      }`)
    }
  }

  // The catalogue page is the crawl path; the unknown-path fallback stays
  // neutral — noindex (but follow), listing nothing.
  await writeFile(join(dist, 'index.html'), withCrawlLinks(withHead(shell, HOME_HEAD), videos, categories), 'utf8')
  await writeFile(join(dist, '404.html'), withHead(shell, NOT_FOUND_HEAD), 'utf8')

  // A video page for an id that has no prerendered file (posted after this
  // build). functions/_middleware.ts serves this file with a 200 — rebuilt
  // with the video's live metadata so it is INDEXABLE immediately instead of
  // waiting for the next build — and the app renders the video from the feed.
  await mkdir(join(dist, 'v'), { recursive: true })
  await writeFile(join(dist, 'v', '_shell.html'), withHead(shell, SHELL_HEAD), 'utf8')

  console.log(
    `✓ prerendered ${videos.length} video page(s) + ${categories.length} category page(s) (${categories
      .map((page) => page.name)
      .join(', ') || 'none with 2+ clips'}) + the catalogue page, admin page, robots.txt, _headers
      and sitemap.xml (${
      plan.keep.length + categories.length + 1
    } URL${plan.keep.length === 0 ? '' : 's'}) for ${SITE_URL}`,
  )
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
