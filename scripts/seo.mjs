/**
 * Shared SEO primitives for AmateurBae.
 *
 * Two consumers, deliberately the ONLY source of page metadata:
 *   • scripts/prerender.mjs  — build time: writes one static page per video,
 *     the sitemap and robots.txt into dist/.
 *   • functions/_middleware.ts — request time on Cloudflare Pages: a video
 *     published AFTER the last build has no prerendered file, so the
 *     middleware builds the same head from the live feed and injects it.
 *     Indexable immediately; no rebuild race.
 *
 * Pure string/data functions only — no node APIs, no DOM.
 */

// Must equal SITE_NAME in src/lib/site.ts; scripts/verify.mjs fails the build when the two differ.
export const SITE_NAME = 'AmateurBae'

/**
 * The category bar's vocabulary, mirrored from `CATEGORIES` in src/data/seed.ts
 * (a verify check fails if the two drift apart). Kept here because the build
 * cannot import TypeScript.
 */
export const CATEGORY_NAMES = [
  'POV',
  'Amateur',
  'MILF',
  'Blowjob',
  'Big Tits',
  'Big Ass',
  'Latina',
  'Brunette',
  'Anal',
  'Homemade',
  'Big Dick',
  'Lesbian',
  'Ebony',
  'Hotwife',
  'Webcam',
  'Toys',
  '4K Ultra HD',
  'Masturbation',
  'OnlyFans',
]
/** Stable fallback so repeated builds don't churn every <lastmod>. */
export const LAUNCH_DATE = '2026-01-01'
const MAX_DESCRIPTION = 158

export const escapeHtml = (value) =>
  String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')

export const escapeXml = escapeHtml

/**
 * Age-ambiguous wording must never reach a served page, slug, sitemap or
 * structured data, whatever a caption or import wrote into the catalogue.
 * This is a publishing guard, not a rename: the owner's record is unchanged
 * (fix that in the dashboard), but nothing public repeats the wording.
 */
export function sanitizeAgeWording(value) {
  return String(value || '')
    .replace(/\byoung\s*(?:&|and)\s*fresh\b/gi, '')
    .replace(/\bafter[\s-]+school\b/gi, '')
    .replace(/\b(?:teen|teens|teenager|teenagers|underage|schoolgirl|schoolgirls)\b/gi, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .trim()
}

export function sanitizeSeoVideo(video) {
  if (!video) return video
  const tags = (video.tags || []).map((tag) => sanitizeAgeWording(tag)).filter(Boolean)
  // The main label must name a row that still exists. Categories the owner
  // deleted (2026-12-18: Cumshot, ASMR, Creampie, Interracial, Mature,
  // Hardcore, Pornstar; 2026-12-19: Threesome) can still sit in a record's
  // stored `category`, and
  // printing it would label the page — and its VideoObject genre — with a
  // category that has no page. Fall to the first remaining row the clip is
  // filed under, else the Homemade default the feed mapping already uses.
  // Description and tags are deliberately untouched: the owner kept those
  // words as they are.
  const category =
    videoCategoryNames({ ...video, tags })[0] || 'Homemade'
  return {
    ...video,
    title: sanitizeAgeWording(video.title) || video.title,
    description: sanitizeAgeWording(video.description),
    category,
    tags: [...new Set(tags)],
  }
}

export const absoluteUrl = (siteUrl, path) => {
  if (!path) return `${siteUrl}/thumbnails/placeholder.svg`
  if (/^https?:\/\//i.test(path)) return path
  return `${siteUrl}/${String(path).replace(/^(\.\/)+/, '').replace(/^\/+/, '')}`
}

/** Kept in step with `SLUG_MAX` in src/lib/site.ts (verify.mjs pins both). */
const SLUG_MAX = 64

/**
 * Title → words for the URL. This is the build-side mirror of `slugify` in
 * src/lib/site.ts — scripts cannot import from src/, so the two are pinned
 * against the same vectors by scripts/verify.mjs instead. The reason it matters:
 * the page the build writes must sit at the URL the app would generate for the
 * same clip, or every video has two URLs and the prerendered one is never
 * reached from inside the site.
 */
export function videoSlug(title) {
  const words = String(title || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  if (words.length <= SLUG_MAX) return words
  const cut = words.slice(0, SLUG_MAX)
  const back = cut.lastIndexOf('-')
  return (back > 24 ? cut.slice(0, back) : cut).replace(/-+$/g, '')
}

const siteRoot = (siteUrl) => String(siteUrl || '').replace(/\/+$/, '')

/**
 * The canonical URL of a clip: `/watch/<id>/<slug>/`.
 *
 * Takes the whole video (or a bare id, which simply yields the slugless form) so
 * a caller cannot write the canonical URL with one title and the file at another.
 * The id leads because links already posted in Telegram carry nothing but the id,
 * and because a caption is edited — a title change must move the decoration, never
 * break the address.
 */
export const videoPageUrl = (siteUrl, video) => {
  const id = video && typeof video === 'object' ? video.id : video
  const title = video && typeof video === 'object' ? video.title : ''
  const base = `${siteRoot(siteUrl)}/watch/${encodeURIComponent(id)}/`
  const slug = videoSlug(title)
  return slug ? `${base}${encodeURIComponent(slug)}/` : base
}

/**
 * The same path, relative to the deploy root and without a leading slash — what a
 * build-time `<a href>` needs, where the site's `base` tag does the rest. One
 * function, because the file the build writes, the link a crawler reads and the
 * URL the app navigates to have to be the same string.
 */
export const videoHref = (video) => {
  const slug = videoSlug(video && video.title)
  return `watch/${encodeURIComponent(video && video.id)}/${slug ? `${encodeURIComponent(slug)}/` : ''}`
}

/**
 * The old shape, `/v/<id>/`. Still built, still served, never canonical: it is
 * what every link sent before the title entered the URL points at, and its page
 * carries the same `rel=canonical` as the watch page so the two are one document
 * to a crawler instead of two competing copies.
 */
export const legacyVideoUrl = (siteUrl, id) => `${siteRoot(siteUrl)}/v/${encodeURIComponent(id)}/`

/**
 * The date a page claims it changed, for `<lastmod>` and schema.org `uploadDate`.
 *
 * `notAfter` is the clamp, and it is the whole point of the function existing:
 * a date in the future is a claim a crawler can disprove. Google reads
 * `<lastmod>`, sees "next week", and the documented response is to **stop
 * trusting `lastmod` for that sitemap** — which throws away the one field that
 * tells Google which of thousands of URLs to re-crawl first. `uploadDate` in the
 * future is worse still: it is a spam signal on a VideoObject. So the SEO layer
 * never repeats a date that has not happened yet, whoever wrote it.
 *
 * The data is fixed too (`src/data/seed.ts` had nine clips "added" eight days in
 * the future), but the seed is not the only caller: a Worker record carries a
 * `createdAt` from whichever clock ran the bot, and the middleware builds a live
 * page out of it on every request. Clamping in one place is cheaper than trusting
 * two clocks.
 */
export function isoDate(addedAt, notAfter = Date.now()) {
  const raw = String(addedAt || '').trim()
  const parsed = new Date(/^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw}T00:00:00Z` : raw || LAUNCH_DATE)
  const time = Number.isNaN(parsed.getTime()) ? notAfter : Math.min(parsed.getTime(), notAfter)
  return new Date(time).toISOString()
}

export function metaDescription(video) {
  const summary = String(video.description || '')
    .split('\n')[0]
    .replace(/\s+/g, ' ')
    .trim()
  const base = summary
    ? `Watch “${video.title}” on ${SITE_NAME}.`
    : `Watch “${video.title}” on ${SITE_NAME}${video.category ? ` — ${video.category}` : ''}.`
  const text = summary ? `${base} ${summary}` : base
  return text.length > MAX_DESCRIPTION ? `${text.slice(0, MAX_DESCRIPTION - 3).trimEnd()}…` : text
}

/** Mirrors src/lib/video.ts for the two fields the JSON-LD needs. */
export function sourceOf(url) {
  const raw = String(url || '').trim()
  if (!raw) return { kind: 'none', src: '', host: '' }
  try {
    const parsed = new URL(raw)
    const host = parsed.hostname.replace(/^www\./, '').toLowerCase()
    if (host === 't.me' || host === 'telegram.me' || host === 'telegram.dog') return { kind: 'telegram', src: raw, host }
    if (host === 'youtu.be' || host.endsWith('youtube.com')) return { kind: 'youtube', src: raw, host }
    if (host === 'vimeo.com' || host.endsWith('.vimeo.com')) return { kind: 'vimeo', src: raw, host }
    // Embed shape wins over file extension (mirrors src/lib/video.ts): host embed
    // URLs can end in the original filename but serve an HTML player page.
    if (/\/(?:embed|e|player)(?:\/|$)/i.test(parsed.pathname) || host.startsWith('embed.') || host.startsWith('player.')) {
      return { kind: 'embed', src: raw, host }
    }
    if (/\.(mp4|webm|ogg|ogv|mov|m4v)(\?.*)?$/i.test(parsed.pathname)) return { kind: 'file', src: raw, host }
    return { kind: 'page', src: raw, host }
  } catch {
    return { kind: 'none', src: '', host: '' }
  }
}

export function playerUrls(video) {
  const source = sourceOf(video.videoUrl)
  if (source.kind === 'file') return { contentUrl: source.src }
  if (source.kind === 'telegram') {
    const post = /t\.me\/(?:s\/)?([A-Za-z][A-Za-z0-9_]{3,31})\/(\d+)/.exec(source.src)
    if (post) return { embedUrl: `https://t.me/${post[1]}/${post[2]}?embed=1&userpic=false&single=1&dark=1` }
    return { embedUrl: source.src }
  }
  if (source.kind === 'embed' || source.kind === 'youtube' || source.kind === 'vimeo' || source.kind === 'page') {
    return { embedUrl: source.src }
  }
  return {}
}

export function isoDuration(duration) {
  const parts = String(duration || '').split(':').map(Number)
  if (!parts.length || parts.some((part) => !Number.isFinite(part))) return undefined
  const [h, m, s] = parts.length === 3 ? parts : [0, parts[0] ?? 0, parts[1] ?? 0]
  if (!h && !m && !s) return undefined
  return `PT${h ? `${h}H` : ''}${m ? `${m}M` : ''}${s ? `${s}S` : ''}`
}

/**
 * How the browser tab / search snippet labels a clip.
 *
 * Google cuts a title around 60 characters, and a cut mid-sentence teaches
 * nothing. So: keep the brand when it fits, and when it does not, drop the brand
 * rather than the words someone actually searched for.
 */
export function seoTitle(title, limit = 60) {
  const plain = String(title || '').replace(/\s+/g, ' ').trim()
  const full = `${plain} — ${SITE_NAME}`
  if (full.length <= limit) return full
  return plain.length <= limit ? plain : `${plain.slice(0, limit - 1).trimEnd()}…`
}

/**
 * An adult site has to say so, or Google decides for it: `rating=adult` is what
 * crawlers read and the RTA-5042 label is what filters read. Without them
 * SafeSearch classifies the pages from image and text signals alone — a switch
 * nobody controls — and a misclassification either buries the whole host or
 * surfaces it where it does not belong.
 *
 * Both live ONCE, in the shell (index.html), because every page in this build is
 * made from that shell — a prerendered video page, a category page, the fallback
 * the middleware injects, and the app itself. Repeating them per page would put
 * two disagreeing-looking labels in one document, which is how metadata gets
 * ignored. `ADULT_META` is exported so a check can prove the shell still holds
 * both and no page adds a third.
 */
export const ADULT_META = ['<meta name="rating" content="adult" />', '<meta name="RATING" content="RTA-5042-1996-1400-1577-RTA" />']

/**
 * IndexNow: the key that proves the site wants its URLs pushed to Bing, Yandex,
 * Seznam and Naver the moment they change.
 *
 * The bot (`worker/worker.js`) makes the submission; this side only publishes the
 * file the engines fetch. Ownership is proved by that file and nothing else: an
 * engine that cannot read `https://<host>/<key>.txt` rejects every submission with
 * 403, which is why a wrong or missing key fails silently and why verify.mjs pins
 * both halves of the pair — the file this build writes and the key the Worker
 * submits with — against each other rather than trusting a rotation to be done in
 * two dashboards at once.
 *
 * Override with `VITE_INDEXNOW_KEY` (Pages build variable) and give the Worker the
 * same `INDEXNOW_KEY`. The literal below is the committed default so a deploy needs
 * no dashboard step at all; the exposure that trades away is small and named in
 * worker/worker.js — a leaked key can only ask engines to re-crawl OUR own URLs.
 */
export const INDEXNOW_KEY_DEFAULT = '4449eed4c01f1e70ea6479f33ab7a91f'
export const INDEXNOW_KEY_RE = /^[0-9a-f]{8,128}$/

/** The key this build publishes, or '' when the configured value is unusable. */
export function indexNowKey(env = process.env) {
  const raw = String((env && env.VITE_INDEXNOW_KEY) || INDEXNOW_KEY_DEFAULT).trim().toLowerCase()
  return INDEXNOW_KEY_RE.test(raw) ? raw : ''
}

/** The file's name and its exact contents, per the spec (UTF-8, the key alone). */
export function indexNowKeyFile(key) {
  return { path: `${key}.txt`, body: key }
}

/** `Big Tits` → `big-tits`. Same shape the in-app route uses. */
export function categorySlug(name) {
  return String(name || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

/** The URL of a category's own page. Mirrors `/browse/:category` in src/App.tsx. */
export function categoryPageUrl(siteUrl, name) {
  return `${String(siteUrl || '').replace(/\/+$/, '')}/browse/${categorySlug(name)}/`
}

/** Mirrors `videoMatchesCategory` in src/data/seed.ts: category OR a matching tag. */
/**
 * One spelling rule for a category name, identical to `knownCategories()` in
 * src/data/seed.ts: trimmed, lower-cased, runs of whitespace collapsed to one space. That is
 * what lets a record's `Big  Tits` — typed with a doubled space on Telegram — reach the same
 * row as `Big Tits`, while `Couch` still reaches nothing. This maps spellings; it does not
 * guess meanings.
 */
function categoryKey(value) {
  return String(value ?? '').trim().toLowerCase().replace(/\s+/g, ' ')
}

/**
 * Every browse row a clip belongs to, main row first — the build-side mirror of
 * `videoCategories()` in src/data/seed.ts: same inputs, same order, unknown names dropped.
 *
 * The tags are read as well as `categories` because that is the state of every record the bot
 * wrote before this field existed: `#POV #MILF` was always the owner naming rows, it just only
 * reached one of them. So a clip from last month appears in the rows its own hashtags name,
 * with no republish and no rebuild — which is what "make it possible even for old videos"
 * means on the build side.
 */
export function videoCategoryNames(video, names = CATEGORY_NAMES) {
  const known = new Map(
    (Array.isArray(names) ? names : CATEGORY_NAMES)
      .filter((each) => each && each !== 'All')
      .map((each) => [categoryKey(each), each]),
  )
  const out = []
  const seen = new Set()
  for (const value of [
    video?.category,
    ...(Array.isArray(video?.categories) ? video.categories : []),
    ...(Array.isArray(video?.tags) ? video.tags : []),
  ]) {
    const key = categoryKey(value)
    if (!key || key === 'all' || seen.has(key)) continue
    const name = known.get(key)
    if (!name) continue
    seen.add(key)
    out.push(name)
  }
  return out
}

/**
 * The category row's path, written ABSOLUTE (`/browse/<slug>/`).
 *
 * `applyHead` puts a `<base href="/">` in the shell, but this markup is also read by checks and
 * pasted into documents built without one, and a relative path inside /v/<slug>/ resolves
 * against the clip's own directory. Absolute is correct from anywhere and equals what
 * `src/data/seed.ts:browsePath()` produces — verify.mjs pins the two together.
 */
export const categoryHref = (name) => `/browse/${categorySlug(name)}/`

/**
 * Mirrors `videoMatchesCategory` in src/data/seed.ts, through the same helper shape: the clip's
 * main category, its assigned `categories`, and any tag that names a real category. `verify.mjs`
 * runs both sides over the same vectors, because this function decides which prerendered page
 * and which sitemap entry a clip gets.
 */
export function matchesCategory(video, name, names = CATEGORY_NAMES) {
  const needle = categoryKey(name)
  if (!needle || needle === 'all') return true
  return videoCategoryNames(video, names).some((each) => categoryKey(each) === needle)
}

/**
 * Categories worth a page of their own.
 *
 * A listing with one clip in it is a duplicate of that clip's page, and Google
 * reads a run of those as thin doorway pages — which costs the whole host
 * standing, not just the weak page. So a category only ships when it has enough
 * of its own content to answer a search on its own terms.
 */
export function categoryPages(videos, { minVideos = 2, names = CATEGORY_NAMES } = {}) {
  const out = []
  for (const name of names) {
    if (!name || name === 'All') continue
    const slug = categorySlug(name)
    if (!slug) continue
    const list = videos.filter((video) => matchesCategory(video, name, names))
    if (list.length < minVideos) continue
    const lastmod = list.reduce((best, video) => {
      const day = isoDate(video.updatedAt || video.addedAt).slice(0, 10)
      return day > best ? day : best
    }, LAUNCH_DATE)
    out.push({ name, slug, videos: list, lastmod })
  }
  return out
}

/** Unique descriptive copy per category page (body copy, not meta). */
export const CATEGORY_COPY = {
  POV: 'Point-of-view clips shot from one participant\'s perspective, so the camera is their eyes rather than a third person watching.',
  Amateur: 'Non-studio clips filmed by real people on phones, with ordinary lighting and no crew.',
  MILF: 'Clips featuring older, mature performers, filed here so the row is easy to find.',
  Blowjob: 'Oral clips collected in one listing, newest first, each with its own page and preview.',
  'Big Tits': 'Clips filed under this body-type row, newest first, each linking to its own watch page.',
  'Big Ass': 'Clips filed under this body-type row, newest first, each linking to its own watch page.',
  Latina: 'Clips tagged Latina by the owner, collected in one listing with previews and durations.',
  Brunette: 'Clips featuring brunette performers, newest first, each with its own page.',
  Anal: 'Clips tagged anal by the owner, in one listing with durations and previews.',
  Homemade: 'Filmed at home in ordinary rooms, with no set and no editing beyond trimming the ends.',
  'Big Dick': 'Clips filed under this row by the owner, newest first with previews.',
  Lesbian: 'Clips featuring two women, newest first, each with its own page.',
  Ebony: 'Clips tagged ebony by the owner, collected in one listing with previews.',
  Hotwife: 'Clips filed under hotwife by the owner, newest first.',
  Webcam: 'Clips recorded from webcam-style setups, listed with previews and durations.',
  Toys: 'Clips featuring toys, newest first, each with its own page and preview.',
  '4K Ultra HD': 'The higher-resolution end of the catalogue; resolution is recorded per clip.',
  Masturbation: 'Solo clips — one performer, one camera, no partner.',
  OnlyFans: 'Clips from creators who publish on subscription platforms; what is here plays free in your browser.',
}

/**
 * Page <title> / description for a category, phrased around what is actually on
 * the page (count, the newest clips' own words) so twenty-six listings do not
 * become twenty-six copies of one sentence.
 */
export function categoryMeta(page) {
  const count = page.videos.length
  const noun = count === 1 ? 'clip' : 'clips'
  const title = `${page.name} ${count} ${noun} — ${SITE_NAME}`
  const short =
    title.length <= 60 ? title : `${page.name} ${count} ${noun}`.slice(0, 60)
  // Deliberately no source domains: naming pornhub.com/eporner.com here ties these
  // pages to the aggregators Google already treats as redundant copies of this
  // same footage, which is the fastest way to be filed under duplicate content.
  // Built in priority order and dropped whole, never cut mid-phrase: a snippet
  // that ends in "Watermelons Takes On A Huge Cock [Kat…" is worse than a shorter
  // sentence that finishes. Titles are clipped on a word boundary for the same reason.
  const lead = `${count} ${page.name} ${noun} on ${SITE_NAME}, with their own page, preview and age gate. 18+.`
  // A factual differentiator per page: how long the clips run. Category pages
  // otherwise read as one sentence with a word swapped, which is what a doorway
  // page looks like to a human and to a crawler.
  const seconds = page.videos
    .map((video) => video.duration)
    .map((value) => {
      const [m, s] = String(value || '').split(':').map(Number)
      return Number.isFinite(m) && Number.isFinite(s) ? m * 60 + s : 0
    })
    .filter((value) => value > 0)
    .sort((a, b) => a - b)
  const clock = (value) => (value >= 60 ? `${Math.floor(value / 60)}:${String(value % 60).padStart(2, '0')}` : `0:${String(value).padStart(2, '0')}`)
  const span = seconds.length ? ` Runs ${clock(seconds[0])}${seconds.length > 1 && seconds[0] !== seconds[seconds.length - 1] ? `–${clock(seconds[seconds.length - 1])}` : ''}.` : ''
  const newest = page.videos
    .slice()
    .reverse()
    .slice(0, 2)
    .map((video) => {
      const title = String(video.title).trim().replace(/\s+/g, ' ')
      return `“${title.length > 38 ? `${title.slice(0, 37).trimEnd()}…` : title}”`
    })
    .join(' and ')
  const tail = newest ? ` Newest: ${newest}.` : ''
  // Drop whole clauses from the end until it fits; never cut mid-word.
  const description = [`${lead}${span}${tail}`, `${lead}${span}`, lead, `${count} ${page.name} ${noun} on ${SITE_NAME}. 18+.`]
    .find((text) => text.length <= MAX_DESCRIPTION) || `${count} ${page.name} ${noun}. 18+.`
  return {
    title: short,
    description:
      description.length > MAX_DESCRIPTION
        ? `${description.slice(0, MAX_DESCRIPTION - 3).trimEnd()}…`
        : description,
  }
}

/** Category first, then the clip's own tags, deduped, no blanks. */
export function tagListOf(video) {
  return [...new Set([video?.category, ...(video?.tags || [])].map((tag) => String(tag || '').trim()).filter(Boolean))]
}

export function videoJsonLd(siteUrl, video, coverPath = '') {
  const duration = isoDuration(video.duration)
  const views = Number(video.views)
  return {
    '@context': 'https://schema.org',
    '@type': 'VideoObject',
    name: video.title,
    description: metaDescription(video),
    // Prefer the self-hosted preview card when the build made one: it is on
    // our own host, always reachable, and it is the same image the sitemap
    // names — a third-party poster can 404 or block Google's fetcher, which
    // Search Console reports as "Thumbnail could not be reached" and keeps
    // the video out of the video index. Without a card, the catalogue poster
    // URL is emitted exactly as stored, never rewritten to another variant.
    thumbnailUrl: [absoluteUrl(siteUrl, coverPath || video.thumbnail)],
    uploadDate: isoDate(video.updatedAt || video.addedAt),
    url: videoPageUrl(siteUrl, video),
    ...(duration ? { duration } : {}),
    ...playerUrls(video),
    isFamilyFriendly: false,
    inLanguage: 'en',
    // genre/keywords are how a clip gets matched to a search phrase rather than
    // only to its own title; contentRating states in data what the page's
    // `rating` meta states in markup, so the two cannot drift apart silently.
    ...(video.category ? { genre: video.category } : {}),
    ...(tagListOf(video).length ? { keywords: tagListOf(video).join(', ') } : {}),
    contentRating: 'XXX',
    ...(Number.isFinite(views) && views > 0
      ? {
          interactionStatistic: {
            '@type': 'InteractionCounter',
            interactionType: 'https://schema.org/WatchAction',
            userInteractionCount: views,
          },
        }
      : {}),
    publisher: { '@type': 'Organization', name: SITE_NAME },
  }
}

/**
 * The video itself, as Open Graph sees it.
 *
 * A chat app fetching `/v/<id>/` chooses between a *player* card and a plain link
 * on exactly these tags — and the page already publishes this stream as the
 * JSON-LD `contentUrl`, so the tags repeat a URL the page is committed to rather
 * than inventing one. Only a clip with a direct file source qualifies: an iframe
 * of somebody else's embed page is not a video/mp4 you can hand a preview bot,
 * and promising one is how a card ends up broken.
 *
 * `functions/_middleware.ts` builds its heads with `buildHead`, so runtime
 * fallback pages get the same tags from the same code path — one definition, no
 * way for the two to drift.
 */
export function mediaMetaTags(siteUrl, video) {
  // The URL is taken from the page's own structured data, not constructed here.
  // That is the whole point: `og:video` and `contentUrl` describe one file, so the
  // tags can never advertise an endpoint this deployment does not serve (a
  // same-origin /api/… path would be exactly that — Pages has no such route), and
  // an embed or a page link yields nothing because it is not a video file.
  const { contentUrl } = playerUrls(video)
  if (!contentUrl || !/^https:\/\//i.test(contentUrl)) return []
  // No og:video:width/height: the build knows the *card's* pixels, never the
  // clip's. A vertical clip declared as 1200x630 unfurls wrong, which is worse
  // than saying nothing.
  return [
    `<meta property="og:video" content="${escapeHtml(contentUrl)}" />`,
    `<meta property="og:video:secure_url" content="${escapeHtml(contentUrl)}" />`,
    `<meta property="og:video:type" content="video/mp4" />`,
  ]
}

/**
 * The per-video <head> block. `verification` (a GSC token) lands on every page
 * so any URL-prefix property verifies, whatever URL the crawler opens.
 *
 * `cover` is the card the build composed for this video —
 * `{ path, width, height }`, see scripts/preview-card.mjs. With one, `og:image`
 * is that file (big, same-origin, always fetchable) and its REAL dimensions are
 * declared, which is what makes a chat app commit to the large card instead of a
 * small square beside the text. Without one (no sharp in the build, or the
 * poster unreadable) the video's own poster is used and no size is claimed —
 * honest, because claiming a size the bytes do not have is how you end up with
 * no preview at all.
 */
export function buildHead(siteUrl, video, { verification = '', cover = null } = {}) {
  const title = seoTitle(video.title)
  const description = metaDescription(video)
  const tagList = [...new Set([video.category, ...(video.tags || [])].map((tag) => String(tag || '').trim()).filter(Boolean))]
  const coverPath = cover && cover.path ? String(cover.path) : ''
  const image = absoluteUrl(siteUrl, coverPath || video.thumbnail)
  const url = videoPageUrl(siteUrl, video)
  const sized = coverPath
    ? [
        `<meta property="og:image:width" content="${Number(cover.width) || 0}" />`,
        `<meta property="og:image:height" content="${Number(cover.height) || 0}" />`,
        `<meta property="og:image:type" content="image/jpeg" />`,
        `<meta property="og:image:alt" content="${escapeHtml(video.title)}" />`,
        `<meta name="twitter:image:alt" content="${escapeHtml(video.title)}" />`,
      ]
    : []
  const jsonLd = JSON.stringify(videoJsonLd(siteUrl, video, coverPath)).replace(/</g, '\\u003c')
  return [
    `<title>${escapeHtml(title)}</title>`,
    `<meta name="description" content="${escapeHtml(description)}" />`,
    // A clip the crawler cannot tell apart from twenty-eight others is not a page
    // worth a crawl: same rule as sitemapPlan(), same words as the dashboard chip,
    // and `follow` so the player links and the related row stay on the crawl path.
    // Unchanged for a captioned clip — a rename plus a rebuild is the whole fix.
    `<meta name="robots" content="${robotsMetaFor(video)}" />`,
    `<link rel="canonical" href="${escapeHtml(url)}" />`,
    `<meta property="og:type" content="video.other" />`,
    `<meta property="og:site_name" content="${SITE_NAME}" />`,
    `<meta property="og:locale" content="en_US" />`,
    `<meta property="og:title" content="${escapeHtml(video.title)}" />`,
    `<meta property="og:description" content="${escapeHtml(description)}" />`,
    `<meta property="og:image" content="${escapeHtml(image)}" />`,
    ...sized,
    `<meta property="og:url" content="${escapeHtml(url)}" />`,
    ...mediaMetaTags(siteUrl, video),
    ...tagList.slice(0, 12).map((tag) => `<meta property="og:video:tag" content="${escapeHtml(tag)}" />`),
    ...(video.duration
      ? [`<meta name="twitter:label1" content="Length" />`, `<meta name="twitter:data1" content="${escapeHtml(String(video.duration))}" />`]
      : []),
    ...(video.category
      ? [`<meta name="twitter:label2" content="Category" />`, `<meta name="twitter:data2" content="${escapeHtml(String(video.category))}" />`]
      : []),
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${escapeHtml(video.title)}" />`,
    `<meta name="twitter:description" content="${escapeHtml(description)}" />`,
    `<meta name="twitter:image" content="${escapeHtml(image)}" />`,
    `<meta name="twitter:url" content="${escapeHtml(url)}" />`,
    ...(verification ? [`<meta name="google-site-verification" content="${escapeHtml(verification)}" />`] : []),
    `<script type="application/ld+json">${jsonLd}</script>`,
  ].join('\n    ')
}

/**
 * Swap the shell's neutral metadata for a page's own, and add a <base> tag so
 * the relative ./assets URLs keep resolving from nested paths.
 *
 * Everything else the shell holds survives, which is why the site-ownership tokens
 * live in index.html rather than in the builders above: one line there, and every
 * page this function writes inherits it exactly once.
 *
 * Both removals are regexes over the whole document and they do not know that a tag
 * written inside an HTML comment is not a tag. So: **no literal markup inside a
 * comment in index.html.** A `<title>` in prose there matched the title regex and
 * ate everything up to the real title — silently deleting the lines in between,
 * which happened to be where the verification token sat. `verify.mjs` now fails on
 * markup in a template comment instead of trusting the next editor to know this.
 */
export function applyHead(shell, head, { basePath = '/', preconnect = '' } = {}) {
  let html = shell
    .replace(/<meta name="robots"[^>]*>\s*/i, '')
    .replace(/<title>[\s\S]*?<\/title>\s*/i, '')
  if (!/<base\s/i.test(html)) {
    html = html.replace(/<head>/i, `<head>\n    <base href="${basePath}" />`)
  }
  if (preconnect && !/rel=["']preconnect/i.test(html)) {
    html = html.replace(/<\/head>/i, `    ${preconnect}\n  </head>`)
  }
  return html.replace(/<\/head>/i, `\n    ${head}\n  </head>`)
}

/**
 * The home page's `WebSite` entry, with the in-app search declared.
 *
 * `SearchAction` is what makes Google eligible to put a search box under the
 * result. It only pays if the target really runs the query: `/results?q=` is the
 * route the app already serves (src/pages/ResultsPage.tsx reads `q`), so this is
 * a pointer to a page that exists, not a promise the site cannot keep.
 */
export function webSiteJsonLd(siteUrl) {
  const root = `${String(siteUrl || '').replace(/\/+$/, '')}/`
  return {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    name: SITE_NAME,
    url: root,
    inLanguage: 'en',
    contentRating: 'XXX',
    potentialAction: {
      '@type': 'SearchAction',
      target: { '@type': 'EntryPoint', urlTemplate: `${root}results?q={search_term_string}` },
      'query-input': 'required name=search_term_string',
    },
  }
}

/**
 * A category page's data: a CollectionPage (so Google reads this URL as a
 * listing rather than one clip), a BreadcrumbList (the category bar IS the site
 * hierarchy, and it is shown in the app on exactly these pages), and an ItemList
 * of the clip pages inside it.
 */
export function collectionJsonLd(siteUrl, page) {
  const url = categoryPageUrl(siteUrl, page.name)
  const home = `${String(siteUrl || '').replace(/\/+$/, '')}/`
  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'CollectionPage',
        name: `${page.name} — ${SITE_NAME}`,
        description: categoryMeta(page).description,
        url,
        isPartOf: { '@type': 'WebSite', name: SITE_NAME, url: home },
        mainEntity: {
          '@type': 'ItemList',
          numberOfItems: page.videos.length,
          itemListElement: page.videos
            .slice()
            .reverse()
            .map((video, index) => ({
              '@type': 'ListItem',
              position: index + 1,
              url: videoPageUrl(siteUrl, video),
              name: video.title,
            })),
        },
      },
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: SITE_NAME, item: home },
          { '@type': 'ListItem', position: 2, name: page.name, item: url },
        ],
      },
    ],
  }
}

/**
 * Crawler-visible body for a video page: this page's own heading and caption,
 * the same two blocks DirectVideoPage renders after hydration
 * (src/pages/DirectVideoPage.tsx prints the identical `<h1>` and description).
 * Nothing invented, nothing shown only to a crawler — React simply replaces it.
 */
/**
 * Class strings for the markup this file writes INSIDE `<div id="root">`.
 *
 * The build puts real content in the mount point so a crawler that reads the raw
 * document — Bing first, Google before it runs your bundle — finds headings,
 * captions and links instead of an empty div. What the comment above it used to
 * promise, "so a visitor never sees this list", was untrue in time: the HTML paints
 * once it has parsed and the stylesheet has arrived, while React can only replace it
 * after the module bundle has downloaded, parsed and executed. On a cold cache that
 * gap is a few hundred milliseconds of browser-default markup — an oversized heading
 * at the top-left of a WHITE page, because the app's own background comes from a
 * class React adds — on every page of the site. That is the flash of raw HTML this
 * exists to remove.
 *
 * So the prerendered blocks are written in the app's own type scale and surfaces.
 * Each string is copied from the component that renders the same element after mount,
 * and `npm run verify` asserts both halves of that promise: every class emitted here
 * really exists in the shipped stylesheet (a Tailwind content-scan miss shows up
 * nowhere in the build output and only on a screen), and every string still appears
 * in the component it was taken from (a class list that drifts is a layout jump, not
 * a handover).
 *
 * Not cloaking: same text, same links, same heading levels as the app renders at the
 * same URL. Only the presentation of the pre-mount moment changes, and it changes
 * towards what the visitor sees a moment later.
 */
/** Class strings shared between the mounted `HomeCopy.tsx` and the prerendered markup. */
export const STATIC = {
  // src/pages/DirectVideoPage.tsx
  videoMain: 'mx-auto w-full max-w-[1100px] px-3 py-5 sm:px-6 sm:py-10',
  playerBox: 'relative w-full overflow-hidden rounded-2xl bg-black',
  videoH1: 'mt-5 text-pretty text-[19px] font-bold leading-[1.35] tracking-[-0.015em] text-ink sm:text-[24px]',
  videoCaption: 'mt-3 max-w-[70ch] text-[13px] leading-[1.7] text-muted sm:text-[13.5px]',
  videoMeta: 'mt-3 max-w-[70ch] text-[12.5px] leading-relaxed text-faint',
  // src/App.tsx — the catalogue shell (`min-h-screen bg-surface` + its main element)
  shell: 'min-h-screen bg-surface',
  main: 'px-4 pb-24 sm:px-5 xl:px-6',
  // src/components/PageHeading.tsx
  headingH1: 'text-[26px] font-extrabold tracking-[-0.035em] text-ink',
  headingSub: 'mt-1 text-[13.5px] text-muted',
  // src/pages/BrowsePage.tsx — the trail collectionJsonLd() publishes a
  // BreadcrumbList for: same labels, same order, same aria-current.
  crumbNav: 'px-1 pb-1 text-[12.5px] text-muted',
  crumbSep: 'px-1.5',
  crumbHere: 'text-ink',
  // The clip lists have no element to copy: after mount the app draws these as cards.
  // A list is the honest pre-mount shape, so it borrows the app's reading type instead
  // of the browser default — caption-sized, ink-coloured links, the site's own hover.
  list: 'mt-4 space-y-1.5 text-[13.5px] leading-relaxed text-body',
  listLink: 'text-ink transition hover:text-brand-700',
  listNote: 'text-faint',
  // src/components/HomeCopy.tsx — the home page's content block. The class strings live here so the
  // prerendered markup and the mounted page are the same page; verify.mjs fails if the component's
  // own class attributes stop matching what the build emits.
  homeCopy: {
    article: 'mx-auto mt-14 max-w-[72ch] border-t border-line pt-10',
    h1: 'text-[26px] font-extrabold tracking-[-0.035em] text-ink',
    lead: 'mt-2 text-[14px] leading-[1.75] text-muted',
    section: 'mt-9',
    h2: 'text-[19px] font-bold tracking-[-0.02em] text-ink',
    h3: 'mt-5 text-[15px] font-bold text-ink',
    p: 'mt-1.5 text-[13.5px] leading-[1.75] text-body',
    link: 'mt-1.5 inline-block text-[13px] font-semibold text-brand-600 transition hover:text-brand-700',
  },
}


export function videoBody(video, { related = [], basePath = '/' } = {}) {
  const caption = String(video.description || '').replace(/\s+/g, ' ').trim()
  const real = (value) => String(value ?? '').trim().replace(/^[\s\u2013\u2014-]+|[\s\u2013\u2014-]+$/g, '')
  const bits = [video.category, video.duration].map(real).filter((bit) => bit && bit !== 'All')
  const thumb = String(video.thumbnail || '').trim()
  /*
   * Every browse row this clip is filed in, main row first, as links — one paragraph, not two.
   *
   * #101 added "More in <category>" for the main row; this round added the rows beyond it. Those
   * are the same sentence: a clip that is `POV` and `Amateur` has a claim on two pages that are
   * both in sitemap.xml, and Google only counts that claim when something links to it (18 of 251
   * discovered URLs were crawled last round, so a link out of an already-indexed page is the
   * cheapest crawl budget this site has). Linking the main row here also means the row list is
   * never a partial answer to a question the page is already asking.
   */
  const rows = videoCategoryNames(video)
  const rowLinks = rows.length
    ? `<p class="${STATIC.videoMeta}">Filed under ${rows
        .map((name) => `<a class="${STATIC.listLink}" href="${basePath}browse/${categorySlug(name)}/">${escapeHtml(name)}</a>`)
        .join(' \u00b7 ')}</p>`
    : ''
  const rel = (related || []).filter((item) => item && item.id !== video.id).slice(0, 8)

  const relHtml = rel.length
    ? [
        `<nav aria-label="Related clips">`,
        `  <h2 class="${STATIC.headingSub}">Related clips</h2>`,
        `  <ul class="${STATIC.list}">`,
        ...rel.map((item) => {
          const note = [item.category, item.duration].map(real).filter(Boolean).join(' \u00b7 ')
          const img = String(item.thumbnail || '').trim()
            ? `<img src="${escapeHtml(String(item.thumbnail).trim())}" alt="${escapeHtml(String(item.title || '').trim())}" loading="lazy" style="width:96px;height:54px;object-fit:cover;border-radius:8px;vertical-align:middle;margin-right:8px" />`
            : ''
          return `    <li>${img}<a class="${STATIC.listLink}" href="${basePath}${videoHref(item)}">${escapeHtml(String(item.title || '').trim())}</a>${note ? `<span class="${STATIC.listNote}"> \u2014 ${escapeHtml(note)}</span>` : ''}</li>`
        }),
        '  </ul>',
        '</nav>',
      ].join('\n    ')
    : ''
  return [
    `<main class="${STATIC.videoMain}">`,
    playerPlaceholder(video),
    thumb
      ? `<img src="${escapeHtml(thumb)}" alt="${escapeHtml(String(video.title || '').trim())}" loading="lazy" style="max-width:100%;height:auto;border-radius:12px;margin-top:12px" />`
      : '',
    `<h1 class="${STATIC.videoH1}">${escapeHtml(String(video.title || '').trim())}</h1>`,
    caption ? `<p class="${STATIC.videoCaption}">${escapeHtml(caption)}</p>` : '',
    bits.length
      ? `<p class="${STATIC.videoMeta}">${bits.map((bit) => escapeHtml(bit)).join(' \u00b7 ')}</p>`
      : '',
    rowLinks,
    relHtml,
    '</main>',
  ]
    .filter(Boolean)
    .join('\n    ')
}

/**
 * A reserved rectangle where the player will be, or '' when the clip's own ratio is
 * unknown. Guards against a feed row with width/height of 0 (never probed, and the
 * test fixtures) and against a ratio so extreme it can only be bad metadata: a page
 * without a box is better than a screen-tall black rectangle.
 */
function playerPlaceholder(video) {
  const w = Number(video?.width) || 0
  const h = Number(video?.height) || 0
  if (w < 2 || h < 2) return ''
  const ratio = h / w
  if (ratio < 0.3 || ratio > 3) return ''
  return `<div class="${STATIC.playerBox}" style="padding-bottom:${(ratio * 100).toFixed(2)}%" aria-hidden="true"></div>`
}

/** The per-category <head>, same shape as buildHead so the checks are shared. */
export function buildCategoryHead(siteUrl, page, { verification = '' } = {}) {
  const meta = categoryMeta(page)
  const url = categoryPageUrl(siteUrl, page.name)
  const jsonLd = JSON.stringify(collectionJsonLd(siteUrl, page)).replace(/</g, '\\u003c')
  return [
    `<title>${escapeHtml(meta.title)}</title>`,
    `<meta name="description" content="${escapeHtml(meta.description)}" />`,
    `<meta name="robots" content="index, follow, max-image-preview:large" />`,
    `<link rel="canonical" href="${escapeHtml(url)}" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="${SITE_NAME}" />`,
    `<meta property="og:locale" content="en_US" />`,
    `<meta property="og:title" content="${escapeHtml(`${page.name} — ${SITE_NAME}`)}" />`,
    `<meta property="og:description" content="${escapeHtml(meta.description)}" />`,
    `<meta property="og:url" content="${escapeHtml(url)}" />`,
    `<meta name="twitter:card" content="summary" />`,
    `<meta name="twitter:title" content="${escapeHtml(`${page.name} — ${SITE_NAME}`)}" />`,
    `<meta name="twitter:description" content="${escapeHtml(meta.description)}" />`,
    ...(verification ? [`<meta name="google-site-verification" content="${escapeHtml(verification)}" />`] : []),
    `<script type="application/ld+json">${jsonLd}</script>`,
  ].join('\n    ')
}

/**
 * Crawler-visible body for a category page — the same list BrowsePage renders
 * after hydration, as plain links. This is what turns a category from a client
 * route nobody can crawl into an index of clips with real inlinks.
 */
export function categoryBody(page, { basePath = '/' } = {}) {
  const meta = categoryMeta(page)
  const items = page.videos
    .slice()
    .reverse()
    .map((video) => {
      const bits = [video.duration, video.category].filter(Boolean).map((bit) => String(bit).trim()).join(' · ')
      const thumb = String(video.thumbnail || '').trim()
      const img = thumb
        ? `<img src="${escapeHtml(thumb)}" alt="${escapeHtml(String(video.title).trim())}" loading="lazy" style="width:120px;height:68px;object-fit:cover;border-radius:8px;vertical-align:middle;margin-right:8px" />`
        : ''
      return `      <li>${img}<a class="${STATIC.listLink}" href="${basePath}${videoHref(video)}">${escapeHtml(String(video.title).trim())}</a>${
        bits ? `<span class="${STATIC.listNote}"> — ${escapeHtml(bits)}</span>` : ''
      }</li>`
    })
    .join('\n')
  if (!items) return ''
  return [
    // The head declares a BreadcrumbList, and the app draws a trail — but a crawler
    // that reads this file without executing script saw neither. Google's own
    // guidance for breadcrumb markup is that it should describe a trail a visitor
    // can actually see on the page, so the prerendered body carries it too: same
    // labels, same order, same aria-current as src/pages/BrowsePage.tsx.
    `<div class="${STATIC.shell}">`,
    `<main class="${STATIC.main}">`,
    `<nav aria-label="Breadcrumb" class="${STATIC.crumbNav}">`,
    `  <a class="${STATIC.listLink}" href="${basePath}">Home</a>`,
    `  <span aria-hidden="true" class="${STATIC.crumbSep}">›</span>`,
    `  <span aria-current="page" class="${STATIC.crumbHere}">${escapeHtml(page.name)}</span>`,
    '</nav>',
    `<h1 class="${STATIC.headingH1}">${escapeHtml(page.name)}</h1>`,
    `<p class="${STATIC.headingSub}">${escapeHtml(meta.description)}</p>`,
    CATEGORY_COPY[page.name] ? `<p class="${STATIC.headingSub}">${escapeHtml(CATEGORY_COPY[page.name])}</p>` : '',
    `<nav aria-label="Clips in ${escapeHtml(page.name)}">`,
    `  <ul class="${STATIC.list}">`,
    items,
    '  </ul>',
    '</nav>',
    `<p class="${STATIC.list}"><a class="${STATIC.listLink}" href="${basePath}">All clips on ${escapeHtml(SITE_NAME)}</a></p>`,
    '</main>',
    '</div>',
  ].join('\n    ')
}

/**
 * The category bar as links, inside the catalogue page's raw HTML. The app
 * renders the same bar (components/CategoryBar.tsx); this is the copy a crawler
 * reads without executing script, and the reason a category page has inlinks.
 *
 * The cap is the vocabulary's own size, not a round number. It used to be 24 on a list of 27,
 * which silently dropped the three rows at the end of the file — the two added last (Masturbation,
 * OnlyFans) and whatever sat above them — from the only category links a crawler reads without
 * running script. A cap below the vocabulary is how a category exists on the site and not on it.
 */
export function categoryNavHtml(pages, { basePath = '/', limit = CATEGORY_NAMES.length } = {}) {
  const picks = pages.slice(0, limit)
  if (!picks.length) return ''
  const items = picks
    .map(
      (page) =>
        `      <li><a class="${STATIC.listLink}" href="${basePath}browse/${page.slug}/">${escapeHtml(page.name)}</a> <span class="${STATIC.listNote}">(${page.videos.length})</span></li>`,
    )
    .join('\n')
  return [
    '<nav aria-label="Categories">',
    `  <h2 class="${STATIC.headingSub}">Categories</h2>`,
    `  <ul class="${STATIC.list}">`,
    items,
    '  </ul>',
    '</nav>',
  ].join('\n    ')
}

/**
 * sitemap.xml with the Google image extension: the catalogue root first, then
 * every video page. Every video page carries its
 * poster so Image Search can attribute it, and <lastmod> follows the newest
 * of (updated, added) so re-titles/re-posters refresh the crawl signal.
 *
 * `covers` (id → path) points the image entry at the SAME file `og:image` uses,
 * which is also the one our own host serves: a third-party poster can be
 * hotlink-blocked or slow, and Google treats a sitemap image it cannot read as
 * noise.
 */
export function sitemapXml(siteUrl, videos, covers = new Map(), { includeHome = true, categories = [] } = {}) {
  const { keep } = sitemapPlan(videos)
  const entries = keep.map((video) => {
    // Only a real image gets an <image:image> block: the placeholder is a
    // stand-in for the UI, never something to advertise to Image Search.
    const cover = covers.get(video.id)
    const poster = (cover && cover.path) || video.thumbnail
    const thumb = poster ? absoluteUrl(siteUrl, poster) : ''
    const player = playerUrls(video)
    const dur = isoDuration(video.duration)
    const durSec = dur ? String(video.duration).split(':').map(Number).reduce((acc, n) => acc * 60 + (Number.isFinite(n) ? n : 0), 0) : 0
    const videoBlock = thumb
      ? '    <video:video>\n'
        + `      <video:thumbnail_loc>${escapeXml(thumb)}</video:thumbnail_loc>\n`
        + `      <video:title>${escapeXml(video.title)}</video:title>\n`
        + `      <video:description>${escapeXml(metaDescription(video))}</video:description>\n`
        + (player.contentUrl ? `      <video:content_loc>${escapeXml(player.contentUrl)}</video:content_loc>\n` : '')
        + (player.embedUrl ? `      <video:player_loc>${escapeXml(player.embedUrl)}</video:player_loc>\n` : '')
        + (durSec ? `      <video:duration>${durSec}</video:duration>\n` : '')
        + `      <video:publication_date>${isoDate(video.addedAt)}</video:publication_date>\n`
        + '      <video:family_friendly>no</video:family_friendly>\n'
        + '    </video:video>'
      : ''
    return [
      '  <url>',
      `    <loc>${escapeXml(videoPageUrl(siteUrl, video))}</loc>`,
      `    <lastmod>${isoDate(video.updatedAt || video.addedAt).slice(0, 10)}</lastmod>`,
      thumb
        ? '    <image:image>\n'
          + `      <image:loc>${escapeXml(thumb)}</image:loc>\n`
          + `      <image:title>${escapeXml(video.title)}</image:title>\n`
          + '    </image:image>'
        : '',
      videoBlock,
      '  </url>',
    ].filter(Boolean).join('\n')
  }).join('\n')
  // The catalogue root is listed too, and first: it is the one URL a crawler can
  // reach without the sitemap, and it now carries real links to the videos. Its
  // <lastmod> is the newest video's date, which is honestly when that page
  // changed.
  const root = siteUrl.replace(/\/+$/, '')
  const newest = videos.reduce((best, video) => {
    const day = isoDate(video.updatedAt || video.addedAt).slice(0, 10)
    return day > best ? day : best
  }, LAUNCH_DATE)
  const homeEntry = includeHome
    ? ['  <url>', `    <loc>${escapeXml(`${root}/`)}</loc>`, `    <lastmod>${newest}</lastmod>`, '  </url>'].join('\n')
    : ''
  // Category listings are indexable pages with their own content, so they belong
  // in the sitemap: a page reachable only from a JavaScript-rendered bar is a
  // page Google has to guess exists.
  const categoryEntries = categories
    .filter((page) => page && page.slug && page.videos && page.videos.length)
    .map((page) =>
      [
        '  <url>',
        `    <loc>${escapeXml(categoryPageUrl(siteUrl, page.name))}</loc>`,
        `    <lastmod>${page.lastmod || isoDate().slice(0, 10)}</lastmod>`,
        '  </url>',
      ].join('\n'),
    )
    .join('\n')
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1" xmlns:video="http://www.google.com/schemas/sitemap-video/1.1">',
    [homeEntry, categoryEntries, entries].filter(Boolean).join('\n'),
    '</urlset>',
    '',
  ].join('\n')
}

/**
 * ───────────── what is allowed into the index, and how it is said ─────────────
 *
 * Search Console's *Pages* report counts reasons, not pages: a URL lands in
 * "Discovered – currently not indexed" when Google found it and decided not to
 * spend a crawl on it, and in "Duplicate without user-selected canonical" when
 * several URLs say the same thing. Both buckets fill up on their own as a site
 * grows, and on this site they fill up from three specific places:
 *
 *   1. **The app's view modes.** `/shorts`, `/trending`, `/library` … are routes
 *      inside one single-page application. They have no file, so the host answers
 *      them with `dist/index.html` — the *same bytes* as `/`, including that
 *      document's `rel=canonical` (which names `/`) — and they are linked from the
 *      crawler-visible navigation, so Google finds them and rightly files them as
 *      duplicates of the home page.
 *   2. **A clip whose title says nothing.** `Telegram video` ×28, `IMG 5365`, `4`.
 *      The rule and the reasoning live in `src/lib/captions.ts`, which the
 *      dashboard uses to name the backlog; `unusableTitle()` below is the build-side
 *      mirror of it (the build cannot import from `src/`, so `verify.mjs` pins the
 *      two against the same vectors, exactly as it pins `videoSlug` to `slugify`).
 *   3. **Every parameter shape a URL can take.** Google invents them once it sees
 *      one, and this site has none it needs: every real page is a clean path.
 *
 * All three are answered here, in one list, because they are read by three
 * different mechanisms and a mechanism that disagrees with the others is a
 * mechanism that gets ignored.
 */

/**
 * Paths the router serves and the site has no *page* for. `prefix` means "this and
 * everything under it" (`/results?q=…`, `/channel/whatever`), `exact` means this
 * path alone.
 *
 * They stay crawlable on purpose. `noindex` only works if a crawler can reach the
 * page and read the instruction — a `Disallow` instead would leave the URL in
 * Google's index as *Discovered – currently not indexed* with nothing to say why,
 * which is the exact state this list exists to leave behind.
 */
export const SHELL_ROUTES = [
  { path: '/explore', match: 'exact', why: 'the catalogue grid, sorted' },
  { path: '/shorts', match: 'exact', why: 'vertical-clip view of the same clips' },
  { path: '/trending', match: 'exact', why: 'the home rows, reordered' },
  { path: '/results', match: 'prefix', why: 'one page per query string, unbounded' },
  { path: '/channel', match: 'prefix', why: 'per-uploader lists built at runtime' },
  { path: '/subscriptions', match: 'exact', why: 'needs this browser\'s localStorage' },
  { path: '/library', match: 'exact', why: 'needs this browser\'s localStorage' },
  { path: '/history', match: 'exact', why: 'needs this browser\'s localStorage' },
  { path: '/watch-later', match: 'exact', why: 'needs this browser\'s localStorage' },
  { path: '/liked', match: 'exact', why: 'needs this browser\'s localStorage' },
  // The file the middleware clones to answer a video published after the last
  // build. It is not a page about anything; a real video page is `/watch/<id>/…`.
  { path: '/v/_shell.html', match: 'exact', why: 'a template, not a clip' },
  // The dashboard: same answer the prerendered document already gives in its
  // `<meta name="robots">`, said twice because the middleware serves `/admin`
  // itself and a header is the copy that survives.
  { path: '/admin', match: 'prefix', why: 'the dashboard: never an audience', follow: false },
]

/**
 * The robots answer for a path, or '' when the path is a real page.
 *
 * Both `headersTxt()` (the file a static host reads) and
 * `functions/_middleware.ts` (which builds some responses itself, where no header
 * file can reach it) ask this one function, so the list above is the only place the
 * answer is written down.
 */
export function shellRobotsFor(pathname) {
  // A query never changes which document this is, and a caller that hands over
  // `/results?q=x` means the `/results` route. Stripped here so the answer cannot
  // depend on who remembered to parse the URL.
  const path = (String(pathname || '').split('?')[0]).replace(/\/+$/, '') || '/'
  for (const route of SHELL_ROUTES) {
    const base = route.path.replace(/\/+$/, '')
    const hit = route.match === 'prefix' ? path === base || path.startsWith(`${base}/`) : path === base
    if (hit) return route.follow === false ? 'noindex, nofollow' : 'noindex, follow'
  }
  return ''
}

/**
 * The `X-Robots-Tag` answers for the list above, as a Cloudflare Pages `_headers`
 * file (`scripts/prerender.mjs` writes it into `dist/`).
 *
 * A header and not a `<meta>` tag because the shell routes have no document of
 * their own to put one in: `/shorts` *is* `index.html`, and `index.html` must stay
 * indexable as the home page. The HTTP header is the only instrument that can
 * distinguish the two.
 */
export function headersTxt() {
  const blocks = SHELL_ROUTES.map((route) =>
    [
      // A splat is a separate rule in this file's syntax, and Pages has no
      // "and everything under it" operator on one line.
      route.match === 'prefix' ? `${route.path} ${route.path}/*` : route.path,
      `  X-Robots-Tag: ${route.follow === false ? 'noindex, nofollow' : 'noindex, follow'}`,
    ].join('\n'),
  )
  return [
    '# Generated by scripts/prerender.mjs from SHELL_ROUTES in scripts/seo.mjs — do not edit,',
    '# it is overwritten on every build, and the list it comes from is checked by `npm run verify`.',
    '#',
    '# The routes below are the single-page app\'s own view modes. They have no file, so the host',
    '# answers them with the catalogue document, which declares itself the canonical for `/`. Left',
    '# alone, Google crawls all of them, reads them as copies of the home page, and spends the crawl',
    '# budget that the video pages needed. `noindex, follow` keeps them out of the index and keeps',
    '# the links inside them on the crawl path. See docs/google-search-console.md.',
    ...blocks,
    '',
  ].join('\n')
}

/* The three severe cases from src/lib/captions.ts, copied because this file runs in
 * plain node during the build and cannot import TypeScript. `verify.mjs` fails the
 * build if the two lists ever disagree about a test vector. */
const SEO_PLACEHOLDERS = new Set([
  'telegram video',
  'telegram clip',
  'video',
  'clip',
  'new video',
  'untitled',
  'no title',
  'unknown',
  'test',
])
const SEO_FILENAMEISH = /^(?:img|dsc|dscn|mov|mp4|avi|mkv|vid|video|clip)[\s_.-]*[\d\s:._-]*$/i
const SEO_DIGITS_ONLY = /^[\d\s:.,_-]+$/

export function normalizeSeoTitle(title) {
  return String(title || '')
    .toLowerCase()
    .replace(/[\u2011-\u2015]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.!?]+$/, '')
}

/**
 * Why this clip's title cannot win a search result, or '' when it can.
 *
 * Deliberately narrower than the dashboard's rule: a *duplicate* is only a
 * collision inside a list (`videoClusterKeeps()` decides that one below), and an
 * almost-title is still a title. What lands here is the set of cases where the
 * `<title>`, the `og:title` and the sitemap's `<image:title>` all repeat a string
 * that means "nobody captioned this" — the pages a crawler cannot tell apart.
 *
 * Nothing here invents a replacement. The page keeps its real title; it is simply
 * not advertised to a search engine until a person writes something worth
 * ranking, which is the same call `src/lib/captions.ts` documents.
 */
export function unusableTitle(title) {
  const folded = normalizeSeoTitle(title)
  if (!folded) return 'no title at all'
  if (SEO_PLACEHOLDERS.has(folded)) return 'placeholder title'
  if (SEO_FILENAMEISH.test(folded) || SEO_DIGITS_ONLY.test(folded)) return 'looks like a filename'
  if (!/[a-z0-9]/i.test(folded)) return 'only symbols'
  if ((folded.match(/[a-z]/gi) || []).length < 3) return 'too short to rank'
  return ''
}

/** The robots answer for one clip's page: indexable, or usable by a person only. */
export function robotsMetaFor(video) {
  return unusableTitle(video && video.title)
    ? 'noindex, follow'
    : 'index, follow, max-image-preview:large'
}

/**
 * Which clips belong in sitemap.xml, and which the build is withholding.
 *
 * A sitemap is a *promise*: every `<loc>` is a page the site asks Google to spend
 * a crawl on. Listing a clip whose title repeats twenty-eight others breaks the
 * promise on the two counts that matter — the crawl is wasted, and the sitemap as a
 * whole starts reading as bulk-generated. The clips stay live and indexable the
 * moment they are captioned: rename in the dashboard, rebuild, the entry comes back.
 *
 * `withheld` carries the reason in the words the dashboard uses, so the build log
 * and the "Needs a caption" chip tell the same story.
 */
export function sitemapPlan(videos) {
  const keep = []
  const withheld = []
  const seen = new Map()
  for (const video of videos || []) {
    const reason = unusableTitle(video && video.title)
    if (reason) {
      withheld.push({ video, reason })
      continue
    }
    // Two clips with the same *good* title are still one document to Google: send
    // it the newest and hold the rest out of the sitemap (both pages stay live —
    // the collision is a signal to caption the other one, not a reason to hide a
    // page a person might already hold a link to).
    const folded = normalizeSeoTitle(video.title)
    const earlier = seen.get(folded)
    if (earlier) {
      const dayOf = (v) => String(v.updatedAt || v.addedAt || '')
      if (dayOf(video) > dayOf(earlier)) {
        withheld.push({ video: earlier, reason: 'same title as another clip' })
        keep.splice(keep.indexOf(earlier), 1, video)
        seen.set(folded, video)
      } else {
        withheld.push({ video, reason: 'same title as another clip' })
      }
      continue
    }
    seen.set(folded, video)
    keep.push(video)
  }
  return { keep, withheld }
}

export function robotsTxt(siteUrl) {
  const root = siteUrl.replace(/\/+$/, '')
  return [
    'User-agent: *',
    'Allow: /',
    '',
    '# The dashboard. Disallowed as well as noindex (its own <meta> tag, the header',
    '# rule below, and the middleware all say the same): nothing a crawler could want',
    '# is behind it, and the URL should not be crawled at all.',
    'Disallow: /admin',
    '',
    '# Not pages: the app\'s own view modes, answered with the catalogue document',
    '# (see SHELL_ROUTES in scripts/seo.mjs). They stay crawlable so the X-Robots-Tag',
    '# can be read; `Noindex:` is the same instruction for engines that read it and a',
    '# belt for the case where a cache strips the header.',
    ...SHELL_ROUTES.filter((route) => route.path !== '/admin').map((route) => `Noindex: ${route.path}`),
    '',
    '# A parameter is a second copy of a page this site does not need: every real',
    '# page is a clean path, so `?anything` is a duplicate, an in-app state, or a',
    '# tracking parameter Google invented after it found the first one. Blocking the',
    '# shape is what keeps a 27-URL sitemap from becoming a 250-URL crawl.',
    'Disallow: /*?*',
    '',
    'Sitemap: ' + `${root}/sitemap.xml`,
    '',
  ].join('\n')
}

/**
 * Map one Worker-feed item (`GET /api/videos`) into the SEO video shape.
 * Kept as a function so the build and the Pages middleware derive the exact
 * same page for the same record.
 */
export function feedToSeoVideo(v) {
  if (!v || !v.id || !(v.streamUrl || v.sourceUrl)) return null
  const poster = String(v.thumbUrl || '')
  return sanitizeSeoVideo({
    id: String(v.id),
    title: String(v.title || 'Video'),
    tags: Array.isArray(v.tags) ? v.tags.map((tag) => String(tag)) : [],
    // Metadata asks the proxy for the biggest poster it holds (see the Worker's
    // handleMedia): a preview card needs an image large enough to be shown as
    // one. Only our own proxy URL gets the flag — a third-party poster URL is
    // already whatever size the source page advertised, and appending a query
    // to it could break it.
    thumbnail: /\/api\/videos\/[^/]+\/thumb\.jpg$/i.test(poster) ? `${poster}?poster=1` : poster,
    duration: v.durationSec
      ? `${Math.floor(v.durationSec / 60)}:${String(v.durationSec % 60).padStart(2, '0')}`
      : '',
    category: v.category || 'Homemade',
    categories: Array.isArray(v.categories) ? v.categories.map((name) => String(name)) : [],
    description: v.description || '',
    addedAt: new Date(v.createdAt || Date.now()).toISOString().slice(0, 10),
    updatedAt: v.updatedAt || null,
    views: Number(v.views) || 0,
    videoUrl: v.streamUrl || v.sourceUrl,
    // Only for the pre-mount player rectangle (playerPlaceholder above): the box the
    // app will draw has this ratio, and reserving the wrong height is a layout jump
    // dressed up as a fix. Zero stays zero — an unknown ratio draws no box.
    width: Number(v.width) || 0,
    height: Number(v.height) || 0,
  })
}

/**
 * The home page's content block, as HTML.
 *
 * `src/content/home.json` is the single source of this copy: the app renders it as JSX in
 * `src/components/HomeCopy.tsx`, and the build injects this markup into the prerendered
 * `dist/index.html`. A crawler that never runs JavaScript therefore reads the same page a person
 * does — without it, the home page is a brand name and a wall of `<a>` tags around thumbnails, and
 * there is nothing for a "amateur pov videos" query to rank on.
 *
 * `copy` is passed in rather than read here because this module is imported by
 * `functions/_middleware.ts`, which runs on Cloudflare Pages and has no file system.
 *
 * Every `href` is an address this site actually serves — `/browse/<slug>/` is the prerendered
 * category page, the rest are routes declared in `src/App.tsx` — and `scripts/verify.mjs` re-checks
 * each one against the catalogue, because a content block full of links that 404 is worse than none.
 */
export function homeCopyHtml(copy) {
  const esc = escapeHtml
  if (!copy || !Array.isArray(copy.sections)) return ''
  const C = STATIC.homeCopy
  const items = (list) =>
    list
      .map(
        (item) =>
          `<li><h3 class="${C.h3}">${esc(item.h3)}</h3>` +
          `<p class="${C.p}">${esc(item.p)}</p>` +
          `<a class="${C.link}" href="${esc(item.href)}">${esc(item.anchor || item.h3)}</a></li>`,
      )
      .join('')
  const sections = copy.sections
    .map(
      (section) =>
        `<section class="${C.section}"><h2 class="${C.h2}">${esc(section.h2)}</h2>` +
        `<p class="${C.p}">${esc(section.lead)}</p><ul>${items(section.items || [])}</ul></section>`,
    )
    .join('')
  return (
    `<article class="${C.article}">` +
    `<h1 class="${C.h1}">${esc(copy.h1)}</h1>` +
    `<p class="${C.lead}">${esc(copy.lead)}</p>` +
    sections +
    '</article>'
  )
}
