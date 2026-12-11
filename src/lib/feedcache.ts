import { FEED_ORIGIN } from './settings'

/**
 * Reading the feed cache back from the inside.
 *
 * `worker/worker.js` answers every `GET /api/videos` with two markers:
 * `X-Feed-Cache` (this container's 60 s memo) and `X-Edge-Cache` (Cloudflare's edge
 * cache, `caches.default`). Whether that second layer actually holds on a
 * `*.workers.dev` hostname is not something the repository can know — the Cloudflare
 * docs only promise nothing for the dashboard editor and Playground previews — so it
 * has to be measured from a browser that reached the running Worker.
 *
 * Two requests do it: `?fresh=1` skips both caches and writes the entry, then a plain
 * request either reads it back (`edge hit`) or works again (`edge miss`). Neither
 * touches KV beyond the one catalogue read the memo would have needed anyway, and a
 * wrong answer costs nothing: this is a gauge, not a control.
 */
export interface FeedCacheProbe {
  /** `hit` | `miss` | `off` from the per-instance memo. */
  feed: string
  /** `hit` | `miss` | `off` | `bypass` | `unavailable` from `caches.default`. */
  edge: string
  /** What the Worker declared, e.g. `public, max-age=60`. */
  cacheControl: string
  /** Clips in the answer, so an empty catalogue cannot read as a healthy cache. */
  videos: number
  at: string
}

export function feedCacheTarget(): string {
  return String(FEED_ORIGIN || '').replace(/\/+$/, '')
}

/**
 * @param fetchImpl injectable, because the DOM suite has to answer these two requests
 *   from a fixture instead of a live Worker.
 */
export async function readFeedCacheMarkers(fetchImpl: typeof fetch = fetch): Promise<FeedCacheProbe> {
  const base = feedCacheTarget()
  if (!base) {
    throw new Error('This build has no Worker URL (VITE_TELEGRAM_FEED_URL), so there is nothing to probe.')
  }
  const headers = { accept: 'application/json' }
  // The bypass first: it guarantees the entry exists before the request that looks for it.
  await fetchImpl(`${base}/api/videos?fresh=1`, { headers }).catch(() => null)
  const res = await fetchImpl(`${base}/api/videos`, { headers })
  let videos = 0
  try {
    const body = (await res.json()) as { videos?: unknown }
    videos = Array.isArray(body?.videos) ? body.videos.length : 0
  } catch {
    /* a response we cannot parse still tells us what the caches said */
  }
  return {
    feed: res.headers.get('x-feed-cache') || '',
    edge: res.headers.get('x-edge-cache') || '',
    cacheControl: res.headers.get('cache-control') || '',
    videos,
    at: new Date().toISOString(),
  }
}
