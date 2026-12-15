import { CATEGORIES, filterRetiredTags, knownCategories, stripRetiredHashtagsFromText, type Video } from '../data/seed'
import { brandText } from './site'
import { asset } from './asset'
import { channelForVideo } from './uploader'
import { formatViews, timeAgo } from './video'

/**
 * Optional Telegram bot feed.
 *
 * When `VITE_TELEGRAM_FEED_URL` points at the bot Worker (worker/worker.js,
 * see docs/telegram-bot-setup.md), videos the owner forwards to the bot are
 * fetched from its public `/api/videos` feed and merged into the catalogue.
 * Telegram-file videos stream through the Worker's proxy (`.../stream.mp4`,
 * which the URL resolver treats as a native file), so the bot token and raw
 * Telegram file links never reach the browser. Videos the owner scraped from a
 * web page come with their own `sourceUrl` (an embed/player or page link) and
 * are link-only, like the seeded catalogue. With the variable unset (default),
 * this resolves to an empty list and the site behaves exactly as before.
 */

interface FeedVideo {
  id: string
  title?: string
  category?: string
  /** Every browse row the clip belongs to, primary first. Absent from a Worker that
   *  predates multi-category, and from a clip the owner never filed twice — in which
   *  case the app falls back to `category` plus the hashtags in `tags`. */
  categories?: string[]
  tags?: string[]
  durationSec?: number
  createdAt?: number
  /** Telegram-file videos stream through the Worker proxy. */
  streamUrl?: string
  /** Scraped/link videos play from their original source instead. */
  sourceUrl?: string
  thumbUrl?: string | null
  description?: string
  site?: string
  /** Real view count from the Worker (0 until the first view is reported). */
  views?: number
  /** Media pixel dimensions, when known — height > width renders the card portrait. */
  width?: number
  height?: number
}

const FEED_BASE = (import.meta.env.VITE_TELEGRAM_FEED_URL as string | undefined)?.replace(
  /\/+$/,
  '',
)

function formatDurationSec(totalSec?: number): string {
  const s = Math.max(0, Math.round(totalSec || 0))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
    : `${m}:${String(sec).padStart(2, '0')}`
}

/**
 * Grid images without the Worker.
 *
 * The Worker's `/api/videos/:id/thumb.jpg` is what a card shows, so a grid of 24
 * clips used to cost 24 Worker requests per page view — by far the largest
 * request line on a visit, and the free plan's 100,000/day is an account-wide
 * ceiling the bot shares. `scripts/preview-card.mjs` now cuts the same poster into
 * a small static file at build time (`/thumbs/<id>.jpg`), which Cloudflare serves
 * as a free, unlimited, edge-cached asset. `dist/thumbs/index.json` says which ids
 * got one; the feed maps those ids to the static file and leaves every other video
 * on the Worker exactly as before. One extra asset request per browser session,
 * zero Worker requests.
 */
const THUMB_INDEX_KEY = 'afterdark.thumbs.v1'

let staticThumbs: Set<string> | null = null

async function loadStaticThumbs(): Promise<Set<string>> {
  if (staticThumbs) return staticThumbs
  try {
    const stored = window.sessionStorage.getItem(THUMB_INDEX_KEY)
    if (stored) {
      const parsed: unknown = JSON.parse(stored)
      if (Array.isArray(parsed)) {
        staticThumbs = new Set(parsed.filter((id): id is string => typeof id === 'string'))
        return staticThumbs
      }
    }
  } catch {
    /* storage blocked or an old shape — fall through and read the build's index */
  }
  try {
    const response = await fetch(asset('thumbs/index.json'))
    if (!response.ok) throw new Error(String(response.status))
    const list: unknown = await response.json()
    const ids = Array.isArray(list) ? list.filter((id): id is string => typeof id === 'string') : []
    staticThumbs = new Set(ids)
    try {
      window.sessionStorage.setItem(THUMB_INDEX_KEY, JSON.stringify(ids))
    } catch {
      /* nothing to persist — the in-memory set still covers this page load */
    }
    return staticThumbs
  } catch {
    // No index (an older build, a preview without cards, offline): every video
    // keeps the Worker thumb, which is the behaviour this site had before.
    staticThumbs = new Set()
    return staticThumbs
  }
}

/** The grid image for one video: static file when the build made one. */
function thumbFor(id: string, workerThumb: string | null | undefined, thumbs: Set<string> | null): string {
  if (thumbs?.has(id)) return asset(`thumbs/${encodeURIComponent(id)}.jpg`)
  return workerThumb || asset('/thumbnails/placeholder.svg')
}

/** Exported for the feed-contract check in scripts/feed-check.mjs. */
export function mapFeedVideo(v: FeedVideo, thumbs: Set<string> | null = null): Video {
  const declaredCategory =
    v.category && v.category !== 'All' && (CATEGORIES as readonly string[]).includes(v.category)
      ? v.category
      : undefined
  const duration = formatDurationSec(v.durationSec)
  // When the bot did not tag a category, inherit the assigned channel's niche
  // so the listing lands in the right browse row. channelForVideo is a pure
  // hash of the id, so this is stable across reloads.
  const category =
    declaredCategory ??
    channelForVideo({ id: v.id, channelId: '', category: '' }).category
  /**
   * Every row this clip claims, primary first, unknown names dropped.
   *
   * The owner assigns categories as hashtags on Telegram, so the feed carries the list
   * from this build on. `tags` are folded in on purpose: a clip published by an older
   * Worker — or before the field existed — already has `#MILF` in its tags, and that
   * hashtag was always the owner naming a row. So editing an old video is not the only
   * way an old video gets a second category; the edge-cached feed cannot make one clip
   * appear in three rows and the next one appear in one.
   */
  const categories = knownCategories([category, ...(v.categories || []), ...(v.tags || [])])
  // Scraped videos carry their own description; only fill in the generic line
  // when the source had nothing to say. The generic line names nothing about
  // where the file lives — no 'Source: Telegram' text on viewer-facing pages.
  const description =
    v.description?.trim() || `${category} · ${duration}.`
  // Only a REAL count is ever displayed. Build 2026-12-11.2 removed the derived
  // placeholder (src/lib/stats.ts): a fabricated audience number on a public page is
  // a claim the site cannot support, it is what made "0 views" look broken, and it is
  // the wrong thing to have near Google's structured data. No count = no number shown.
  const counted = typeof v.views === 'number' && v.views > 0 ? v.views : null
  return {
    id: v.id,
    title: v.title?.trim() || 'Telegram video',
    thumbnail: thumbFor(v.id, v.thumbUrl, thumbs),
    duration,
    views: counted !== null ? formatViews(counted) : '',
    publishedAt: v.createdAt ? timeAgo(v.createdAt) : 'Just now',
    addedAt: v.createdAt && Number.isFinite(v.createdAt) && Number.isFinite(new Date(v.createdAt).getTime())
      ? new Date(v.createdAt).toISOString()
      : undefined,
    channelId: '',
    category,
    // The full list. `category` above stays the primary (cards, uploader attribution and
    // the watch page's first chip read position 0 of this array — see `videoCategories`).
    categories,
    videoUrl: v.streamUrl || v.sourceUrl,
    // The Worker prunes the retired tags now; this is the site's own copy of that rule. The feed
    // is cached at the edge and the live Worker is whatever was pasted last, so a retired tag can
    // still arrive here — and that is no reason to print it on a page. The caption agent used to
    // write them into the description text too, so the text is cleaned as well as the list.
    description: brandText(stripRetiredHashtagsFromText(description)),
    tags: filterRetiredTags(v.tags?.length ? v.tags : [category]),
    // Link videos are third-party pages/players: keep them click-shielded so a
    // viewer cannot be navigated off the site by the embedded player.
    protectedEmbed: Boolean(v.sourceUrl),
    // Portrait upload (vertical phone clip): cards frame it 9:16 and poster
    // facades letterbox, so the scene stays visible instead of cropped.
    isPortrait: Boolean(v.width && v.height && v.height > v.width),
  }
}

export async function fetchTelegramFeed(): Promise<Video[]> {
  if (!FEED_BASE) return []
  try {
    // Both are cheap and independent: the feed from the Worker (1 request per page
    // load, it IS the site), the thumb index from Pages (free, and cached in
    // sessionStorage so a session reads it once).
    const [response, thumbs] = await Promise.all([
      fetch(`${FEED_BASE}/api/videos`),
      loadStaticThumbs(),
    ])
    if (!response.ok) return []
    const data = (await response.json()) as { videos?: FeedVideo[] }
    if (!Array.isArray(data.videos)) return []
    return data.videos
      .filter((v) => v?.id && (v.streamUrl || v.sourceUrl))
      .map((v) => mapFeedVideo(v, thumbs))
  } catch {
    return []
  }
}

/** Test seam: forget the session's thumb index (the suites run many mounts). */
export function resetStaticThumbIndex(): void {
  staticThumbs = null
}
