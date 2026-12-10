import { FEED_ORIGIN, viewCountingEnabled } from './settings'

/**
 * View reporting for the Worker's counter (`POST /api/videos/:id/view`).
 *
 * Off by default on free plans only if the owner asks for it (see VIEWS_DISABLED).
 * The page fires once per video id per BROWSER SESSION (the ids it already
 * reported are remembered in sessionStorage); the Worker dedupes per
 * browser session using a random id kept in sessionStorage — a reload counts
 * as the same session, a new browser session (or device) counts again, and
 * nothing identifying the visitor is ever stored. Both video pages
 * (`/v/<id>/`, standalone, and the catalogue's `/watch/:id`) call this, so
 * views land in KV in either site mode. Without a Worker configured
 * (`VITE_TELEGRAM_FEED_URL` unset) this is a no-op and the site behaves
 * exactly as before — the counter is fire-and-forget either way: a failure
 * must never disturb the player.
 */

/**
 * `VITE_VIEWS=off` (a Pages/GitHub build variable, no Worker change and no
 * re-paste) stops the site from reporting views at all: no POST, so no Worker
 * request and no KV write per play. Counts already in KV stay there and keep
 * showing up in the pages' `UserPlays` — the switch only stops the meter, which
 * is the point on a free plan where every request is a budget line. Anything
 * else about the site is untouched: feeds, pages, previews, the dashboard.
 */
const VIEWS_DISABLED = /^(?:0|off|false|no|none)$/i.test(
  String((import.meta.env.VITE_VIEWS as string | undefined) ?? '').trim(),
)

const SESSION_KEY = 'afterdark.session.v1'

/** Module fallback when storage is blocked, so one page load = one session. */
let memorySession = ''

function makeSessionId(): string {
  const random =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 20)
      : Math.random().toString(36).slice(2, 12) + Date.now().toString(36)
  return `s-${random}`.slice(0, 64)
}

function sessionId(): string {
  try {
    const stored = window.sessionStorage.getItem(SESSION_KEY)
    if (stored && /^[A-Za-z0-9_-]{6,64}$/.test(stored)) return stored
    const fresh = makeSessionId()
    window.sessionStorage.setItem(SESSION_KEY, fresh)
    return fresh
  } catch {
    if (!memorySession) memorySession = makeSessionId()
    return memorySession
  }
}

/** Ids reported during this page load — guards React StrictMode's double effect. */
const reported = new Set<string>()

/**
 * Ids already counted for THIS browser session, kept across page loads.
 *
 * The Worker dedupes by session id, so a second POST for the same clip buys
 * nothing: it is answered `{ counted: false }` after three KV reads. Reloading a
 * clip, tabbing back to it, or watching twice in one sitting is normal behaviour
 * and used to be one Worker request each — which is how a "quiet" day still
 * spends quota. Skipping the request is free money here: the recorded view is
 * identical either way.
 */
const COUNTED_KEY = 'afterdark.viewed.v1'
const COUNTED_MAX = 50 // one session never becomes a list of thousands

function countedThisSession(id: string): boolean {
  try {
    const raw = window.sessionStorage.getItem(COUNTED_KEY)
    const list: unknown = raw ? JSON.parse(raw) : []
    return Array.isArray(list) && list.includes(id)
  } catch {
    return false // storage blocked or corrupt — fall back to per-page-load only
  }
}

function markCounted(id: string, keep: boolean): void {
  try {
    const raw = window.sessionStorage.getItem(COUNTED_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : []
    const list = (Array.isArray(parsed) ? parsed : []).filter((item): item is string => typeof item === 'string')
    const next = (keep ? [...list, id] : list.filter((item) => item !== id)).slice(-COUNTED_MAX)
    window.sessionStorage.setItem(COUNTED_KEY, JSON.stringify(next))
  } catch {
    /* storage blocked — the in-memory Set still guards this page load */
  }
}

export function reportVideoView(id: string): void {
  if (VIEWS_DISABLED) return
  // The Worker no longer counts views unless the owner switches it on (each
  // counted view is a KV write, and 1,000 writes a day is the whole free plan).
  // It would answer a POST for free, but there is no reason to send one, so the
  // flag from /api/settings stops it here — see `viewCountingEnabled`.
  if (!viewCountingEnabled()) return
  if (!FEED_ORIGIN || !id || reported.has(id)) return
  if (countedThisSession(id)) {
    reported.add(id)
    return
  }
  reported.add(id)
  markCounted(id, true)
  try {
    void fetch(`${FEED_ORIGIN}/api/videos/${encodeURIComponent(id)}/view`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session: sessionId() }),
      // Survives navigating away right after opening a video.
      keepalive: true,
    })
      .then((response) => {
        // A Worker that refused for a server-side reason must not leave the id
        // marked: the next page load is allowed to try again. A 404 (a
        // build-time catalogue id this Worker never heard of) stays marked, so
        // we stop asking about a video that does not exist here.
        if (response.status >= 500) markCounted(id, false)
      })
      .catch(() => {
        /* offline or blocked — unmark so a later load in this session can count */
        markCounted(id, false)
      })
  } catch {
    /* a browser without fetch would be a different problem entirely */
  }
}
