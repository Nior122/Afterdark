import {
  AD_SLOT_NAMES,
  DEFAULT_FUNNEL_URL,
  EMPTY_ADS,
  FEED_ORIGIN,
  normaliseAds,
  normaliseFunnel,
  type AdConfig,
  type SiteMode,
} from './settings'

/**
 * Client for the Worker's admin API (worker/worker.js).
 *
 * Auth is a single bearer token — the `ADMIN_TOKEN` secret the owner sets on
 * the Worker. It is kept in sessionStorage only (never in the bundle, never in
 * a URL), and every request fails closed with a readable message.
 */

export interface AdminVideo {
  id: string
  title: string
  /** The main row: it heads the page title and attributes the uploader. */
  category: string
  /**
   * Every browse page this clip appears on, main one first — the hashtags the owner put on
   * the sheet. Optional because a record written before the field existed carries no key:
   * the Worker DERIVES the list per response (`normalizeCategories`) rather than keeping a
   * second source of truth, and `videoCategories()` in seed.ts is what the site reads.
   */
  categories?: string[]
  tags: string[]
  durationSec: number
  /** Media pixel dimensions when known — the dashboard frames portrait thumbs portrait. */
  width?: number
  height?: number
  kind: 'telegram' | 'link'
  tooLarge?: boolean
  /** Real view count from the Worker's counter (0 until the first view). */
  views: number
  sourceUrl: string | null
  streamUrl: string | null
  thumbUrl: string | null
  description: string
  site?: string
  createdAt: number | null
  updatedAt: number | null
}

/** The rows a record shows, in order, main one first. Never a guess: no rows, no list. */
export function categoriesOf(video: { category?: string; categories?: string[] }): string[] {
  const held = (Array.isArray(video.categories) ? video.categories : [])
    .map((each) => String(each || '').trim())
    .filter(Boolean)
  const primary = String(video.category || '').trim()
  if (primary && !held.some((each) => each.toLowerCase() === primary.toLowerCase())) return [primary, ...held]
  return held.length ? held : primary ? [primary] : []
}

/**
 * The local half of a category save, so the chips in front of the owner are already right
 * while the request is in flight.
 *
 * `category` moves with `categories` because the site reads them through two paths — the
 * card's uploader attribution off `category`, row membership off `categories` — and the clip
 * being edited right now is exactly the one whose stale value is on screen. Saving an empty
 * list is refused rather than filed nowhere.
 */
export function withCategories<T extends { category?: string; categories?: string[] }>(
  video: T,
  categories: string[],
): T {
  const next = categories.map((each) => String(each || '').trim()).filter(Boolean)
  if (!next.length) return video
  return { ...video, categories: next, category: next[0] }
}

/**
 * What a Worker has to be able to do for the dashboard's category controls to be telling the truth.
 * Kept as names, and answered by `WORKER_CAPABILITIES` in worker/worker.js — the two lists are
 * pinned against each other by scripts/verify.mjs, so a capability cannot be claimed on one side only.
 */
export const CATEGORY_CAPABILITY = 'video-categories'
export const BULK_ADD_CAPABILITY = 'bulk-add-categories'
export const MANUAL_EMBED_CAPABILITY = 'manual-embed'

/** Does the Worker this dashboard is talking to claim this ability? Absent means no. */
export function workerHas(settings: AdminSettings | null | undefined, capability: string): boolean {
  return Array.isArray(settings?.capabilities) && settings!.capabilities.includes(capability)
}

/**
 * The message every refused category save carries.
 *
 * It has to name what happened (the rows did not land), why (an old Worker accepts the field and
 * quietly keeps one row), and the one action that fixes it (paste the file, press Deploy) — because
 * the alternative reading of the same screen is "the site is broken", and the owner cannot see that
 * the code they are running is older than the code in the repository.
 */
export function categorySaveRefused(wanted: string[], held: string[], build = ''): AdminError {
  return new AdminError(
    `The Worker did not save these categories: asked for ${wanted.join(', ')} and it kept` +
      ` ${held.length ? held.join(', ') : 'no row at all'}.` +
      ` A Worker older than the multi-category build accepts the field and quietly files the clip in` +
      ` one row, so the chips look right until the next reload.` +
      (build ? ` Your Worker reports build ${build};` : ' Your Worker reports no build stamp,') +
      ' which means it predates this feature — paste worker/worker.js into the Cloudflare Workers' +
      ' dashboard, press Deploy, and save again. Nothing you typed was lost: re-open the clip and' +
      ' the rows you wanted are still in this tab\u2019s copy.',
    0,
  )
}

/** Same refusal, for the bulk bar, where "130 clips" makes the loss louder. */
export function bulkAddRefused(category: string, checked: number): AdminError {
  return new AdminError(
    `The Worker did not add ${checked === 1 ? 'a row' : `${checked} rows`} to the selected clips:` +
      ` none of the ${checked} record${checked === 1 ? ' was' : 's were'} echoed back holding` +
      ` ${category}. Bulk APPEND needs a Worker that can store several categories per clip —` +
      ' paste worker/worker.js into the Cloudflare Workers dashboard and press Deploy.' +
      ' (Bulk MOVE to one category works on older Workers; it just replaces the row instead of' +      ' adding one.)',
    0,
  )
}

/**
 * A category save, verified against the Worker's own echo.
 *
 * `updateVideo`/`updateDraft` answer with the record as stored, which is the only evidence that
 * the field landed. The rows are compared case-insensitively and in order (the first one is the main
 * row), and anything the Worker did not send back is treated as NOT saved: a green "Saved." over a
 * row that reverts on refresh is worse than an error, because the owner then edits the whole backlog
 * believing it took.
 */
export function assertCategoriesSaved<T extends { category?: string; categories?: string[] }>(
  wanted: string[] | undefined,
  returned: T | null | undefined,
  build = '',
): void {
  if (!wanted?.length) return
  const held = categoriesOf(returned || {})
  const same =
    held.length === wanted.length && held.every((name, index) => name.toLowerCase() === String(wanted[index]).toLowerCase())
  if (!same) throw categorySaveRefused(wanted, held, build)
}

export interface AdminDraft {
  id: string
  batchId?: string
  title: string
  category: string
  /** Rows this clip will be published to, main one first — same contract as AdminVideo. */
  categories?: string[]
  tags: string[]
  durationSec: number
  width?: number
  height?: number
  sourceUrl?: string
  thumbUrl: string
  description: string
  site?: string
  pageUrl?: string
  createdAt: number
  /** `telegram` = a file the owner sent (held for review, plays through the bot); absent
   *  or `link` = scraped from a page, or added by hand as an embed. Uploads have no sourceUrl. */
  kind?: string
  /** `embed` = a third-party player URL stored for the click-shielded iframe. */
  sourceKind?: string
  /** What the bot still has to be told before it will publish: the caption the upload
   *  arrived without, or tags. Set by the Worker, cleared by an owner edit. */
  needsCaption?: boolean
  needsTags?: boolean
  fileSize?: number
  source?: string
  updatedAt?: number
}

/**
 * One embed added by hand: the playable player URL plus the owner's own SEO
 * title, description, categories and tags. Nothing here is scraped from the
 * host page — the Worker stores the URL only as the iframe source.
 */
export interface ManualEmbedInput {
  embedUrl: string
  title: string
  description?: string
  categories: string[]
  tags?: string[]
  thumbUrl?: string
  durationSec?: number
  width?: number
  height?: number
  /** Publish immediately instead of holding the record as a review draft. */
  publish?: boolean
}

/** Daily view totals from `vday:<Lagos-date>` buckets — see the Worker's views section. */
export interface KvStats {
  build?: string
  isolateUptimeMs?: number
  totals?: { ops: number; reads: number; writes: number; deletes: number; lists: number }
  routes?: { route: string; requests: number; ops: number; reads: number; writes: number }[]
}

export interface AdminDailyViews {
  /** The Lagos calendar day (YYYY-MM-DD) the `count` belongs to. */
  day: string
  count: number
  yesterday: number
  /** Oldest → newest, up to seven entries (KV keeps one week). */
  history: { day: string; count: number }[]
  /**
   * Is the Worker counting views at all? Off is the shipped default, because a
   * counted view costs KV writes (measured: 4 reads + 3 writes) and the free plan
   * only offers 1,000 writes a day — a few hundred visitors spent the whole budget
   * and left the bot unable to publish. `null` = a Worker deployed before the
   * switch existed, which counted unconditionally.
   */
  counting: boolean | null
}

export interface AdminSettings {
  mode: SiteMode
  modes: SiteMode[]
  /**
   * Which build the Worker says it is (`GET /health` answers the same string). Absent on a Worker
   * old enough not to report it, which is itself the answer to "did my paste take?".
   */
  build?: string
  /**
   * What this Worker build can actually do, by name — `video-categories` (a clip holds several
   * browse rows) and `bulk-add-categories` (bulk selection APPENDS rows instead of only moving).
   *
   * A capability list rather than a date comparison, because the owner deploys by pasting this file
   * into the Cloudflare dashboard and the stamp inside it is the only outward sign of which code is
   * live. Round 87 shipped multi-category filing WITHOUT bumping `WORKER_BUILD`, so a stale paste was
   * indistinguishable from a fresh one: the dashboard accepted the chips, printed "Saved.", and a
   * refresh returned the clip to its old single row. Names beat dates for "does the Worker I am
   * talking to support this?".
   */
  capabilities?: string[]
  redirectUrl: string
  /** The outbound funnel: '' = the owner hid it. See src/lib/settings.tsx. */
  funnelUrl: string
  ads: AdConfig
  slots: string[]
  updatedAt: number | null
  adsUpdatedAt: number | null
  /**
   * What the Worker counted when the LAST ad save arrived: characters per slot. Compared with the
   * box it settles the only question that matters after a paste — the request never got here, or it
   * got here with the code missing. Null on a Worker that predates receipts (and before any save).
   */
  adsReceipt: AdSaveReceipt | null
  /** The last few ad saves this Worker recorded, oldest first. `never` is a length of zero. */
  adsLog: { at: number | null; keys: string[]; chars: Record<string, number> }[]
  /**
   * The Worker's own count of its slots: characters, scripts, and which ones can actually run.
   * Numbers are the point. A copy of the ad code can lose its tags between the Worker and any given
   * screen — a browser extension, a log, a text reader, a support screenshot — and then an ad that
   * is live reads as missing. A character count survives all of that.
   */
  adsServe: AdSlotShapes | null
  funnelUpdatedAt: number | null
  /** What the Worker falls back to when nothing is stored — shown so the field can be reset. */
  funnelDefault: string
  github: boolean
  feedUrl: string
  /** Whether the Worker is writing view counters (see AdminDailyViews.counting). */
  count_views: boolean
}

/** `chars` is per slot, measured on arrival, before anything is stored. */
export type AdSlotShape = { chars: number; scripts: number; runs: boolean; filled: boolean; kind: string }
export type AdSlotShapes = {
  filled: string[]
  live: string[]
  verdicts: Record<string, AdSlotShape>
}

export type AdSaveReceipt = {
  at: number | null
  chars: Record<string, number>
  keys: string[]
  /** What the Worker read back after writing. Equal to `chars` when the save landed. */
  stored?: Record<string, number> | null
  lost?: string[] | null
}

export { AD_SLOT_NAMES, EMPTY_ADS }

const TOKEN_KEY = 'afterdark.admin.v1'

export class AdminError extends Error {
  status: number
  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

export function getToken(): string {
  try {
    return window.sessionStorage.getItem(TOKEN_KEY) ?? ''
  } catch {
    return ''
  }
}

export function setToken(token: string): void {
  try {
    if (token) window.sessionStorage.setItem(TOKEN_KEY, token)
    else window.sessionStorage.removeItem(TOKEN_KEY)
  } catch {
    /* storage blocked — the caller keeps it in memory for this page view */
  }
}

export function adminConfigured(): boolean {
  return Boolean(FEED_ORIGIN)
}

/**
 * Every dashboard call has a deadline. A Worker whose origin accepts the
 * connection but never answers (a sleeping host, a wrong URL that still
 * resolves) would otherwise leave the sign-in button stuck on "Checking…"
 * and every panel on a spinner — the page looks dead even though it loaded
 * fine. With a timer the UI says what failed and what to check instead.
 */
const REQUEST_TIMEOUT_MS = 15_000
/** Scrapes fetch a remote page inside the Worker, which may take its time. */
const SCRAPE_TIMEOUT_MS = 30_000

function timeoutSignal(ms: number): AbortSignal | undefined {
  const owner = typeof AbortSignal === 'undefined' ? undefined : (AbortSignal as unknown as { timeout?: (ms: number) => AbortSignal })
  if (!owner || typeof owner.timeout !== 'function') return undefined
  try {
    return owner.timeout(ms)
  } catch {
    return undefined
  }
}

async function request<T>(path: string, init: RequestInit = {}, timeoutMs = REQUEST_TIMEOUT_MS): Promise<T> {
  if (!FEED_ORIGIN) {
    throw new AdminError(
      'This site has no bot Worker configured, so there is no dashboard data. ' +
        'Set VITE_TELEGRAM_FEED_URL to the Worker origin and rebuild the site.',
      0,
    )
  }
  let response: Response
  try {
    response = await fetch(`${FEED_ORIGIN}/api/admin/${path}`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${getToken()}`,
        ...(init.headers || {}),
      },
      cache: 'no-store',
      signal: timeoutSignal(timeoutMs),
    })
  } catch (cause) {
    const name = (cause as { name?: string } | null)?.name ?? ''
    if (name === 'TimeoutError' || name === 'AbortError') {
      throw new AdminError(
        `The Worker at ${FEED_ORIGIN} did not answer within ${Math.round(timeoutMs / 1000)} s. ` +
          'Check that the Worker is deployed (GET /health should answer) and that this build was made ' +
          'with VITE_TELEGRAM_FEED_URL pointing at it.',
        0,
      )
    }
    throw new AdminError(
      'Could not reach the bot Worker — the request failed before the Worker answered. ' +
        'Check that it is deployed and that VITE_TELEGRAM_FEED_URL matches.',
      0,
    )
  }
  let body: unknown = null
  try {
    body = await response.json()
  } catch {
    body = null
  }
  if (!response.ok) {
    const message =
      (body as { message?: string } | null)?.message ||
      `Request failed (${response.status})`
    throw new AdminError(message, response.status)
  }
  return body as T
}

/** The Worker accepts at most 200 ids per bulk call; chunk anything larger. */
function chunk<T>(items: T[], size = 200): T[][] {
  const out: T[][] = []
  for (let index = 0; index < items.length; index += size) out.push(items.slice(index, index + size))
  return out
}

/**
 * A Worker deployed before the site was last rebuilt answers
 * `/api/admin/settings` with fewer fields than the current UI reads (no
 * `ads`/`slots` before the ad feature, no `adsUpdatedAt`…). The dashboard
 * used to trust those shapes and crash on `settings.ads.enabled` — the
 * ErrorBoundary then replaced the whole dashboard with an error card that
 * looked like the admin page itself was broken. Normalising every
 * settings-shaped reply once, here, keeps the UI readable against any Worker
 * version; the owner just sees defaults until they redeploy the Worker.
 */
/** Settings fields added after the Worker API first shipped, oldest last. */
const SETTINGS_VERSION_FIELDS = ['redirectUrl', 'ads', 'slots', 'adsUpdatedAt', 'count_views', 'funnelUrl'] as const

/**
 * Which of those fields the most recent settings reply was missing. A non-empty
 * list means the deployed Worker predates this dashboard: the banner warns the
 * owner up front, and saveSettings() refuses to pretend a toggle persisted.
 * Recomputed on every settings read.
 */
let missingWorkerFields: string[] = []
/**
 * The stamp the last settings read carried, remembered here so a write can name it in its error
 * without asking the Worker a second time. Empty until settings have been read (or on a Worker that
 * reports no stamp at all) — and empty is itself the signal that the paste predates the marker.
 */
let lastWorkerBuild = ''
/** The build the connected Worker last reported ('' = it does not say). */
export function workerBuild(): string {
  return lastWorkerBuild
}

export function workerMissingFields(): readonly string[] {
  return missingWorkerFields
}

/** Compare two funnel answers ignoring the trailing slash a URL parser may add. */
function sameFunnel(a: string, b: string): boolean {
  const cut = (value: string) => String(value || '').trim().replace(/\/+$/, '').toLowerCase()
  return cut(a) === cut(b)
}

function normaliseShapes(value: unknown): AdSlotShapes | null {
  if (!value || typeof value !== 'object') return null
  const shapes = value as Partial<AdSlotShapes>
  const verdicts: Record<string, AdSlotShape> = {}
  for (const [slot, v] of Object.entries(shapes.verdicts || {})) {
    if (!v || typeof v !== 'object') continue
    verdicts[slot] = {
      chars: Number((v as AdSlotShape).chars) || 0,
      scripts: Number((v as AdSlotShape).scripts) || 0,
      runs: Boolean((v as AdSlotShape).runs),
      filled: Boolean((v as AdSlotShape).filled),
      kind: String((v as AdSlotShape).kind || ''),
    }
  }
  return {
    filled: Array.isArray(shapes.filled) ? shapes.filled : [],
    live: Array.isArray(shapes.live) ? shapes.live : [],
    verdicts,
  }
}

/** Absent, malformed or from an older Worker → null. Never a guess. */
function normaliseReceipt(value: unknown): AdSaveReceipt | null {
  if (!value || typeof value !== 'object') return null
  const receipt = value as Partial<AdSaveReceipt>
  const chars: Record<string, number> = {}
  for (const slot of AD_SLOT_NAMES) {
    const count = (receipt.chars as Record<string, unknown> | undefined)?.[slot]
    if (typeof count === 'number' && Number.isFinite(count)) chars[slot] = count
  }
  return { at: Number(receipt.at) || null, chars, keys: Array.isArray(receipt.keys) ? receipt.keys : [] }
}

function normaliseSettings(raw: unknown): AdminSettings {
  const source = (raw && typeof raw === 'object' ? raw : {}) as Partial<AdminSettings>
  missingWorkerFields = SETTINGS_VERSION_FIELDS.filter((field) => !(field in source))
  if (typeof (source as { build?: unknown }).build === 'string') {
    lastWorkerBuild = String((source as { build?: string }).build)
  }
  return {
    mode: source.mode === 'direct' ? 'direct' : 'public',
    modes: Array.isArray(source.modes) && source.modes.length ? source.modes : ['public', 'direct'],
    build: typeof source.build === 'string' ? source.build : '',
    // No key at all means an older Worker — so an empty list, which reads as "it cannot", which is
    // the honest default: everything this list names was added after the last Worker many sites run.
    capabilities: Array.isArray(source.capabilities)
      ? source.capabilities.map((each) => String(each || '')).filter(Boolean)
      : [],
    redirectUrl: typeof source.redirectUrl === 'string' ? source.redirectUrl : '',
    // An absent field is an older Worker (the banner below says so), not a hidden funnel:
    // normaliseFunnel keeps the shipped default for exactly that case.
    funnelUrl: normaliseFunnel(source.funnelUrl),
    ads: normaliseAds(source.ads),
    slots: Array.isArray(source.slots) && source.slots.length ? source.slots : [...AD_SLOT_NAMES],
    updatedAt: Number(source.updatedAt) || null,
    adsUpdatedAt: Number(source.adsUpdatedAt) || null,
    adsReceipt: normaliseReceipt(source.adsReceipt),
    adsServe: normaliseShapes(source.adsServe),
    adsLog: Array.isArray(source.adsLog)
      ? source.adsLog
          .filter((entry) => entry && typeof entry === 'object')
          .slice(-5)
          .map((entry) => ({
            at: Number(entry.at) || null,
            keys: Array.isArray(entry.keys) ? entry.keys : [],
            chars: entry.chars && typeof entry.chars === 'object' ? entry.chars : {},
          }))
      : [],
    funnelUpdatedAt: Number(source.funnelUpdatedAt) || null,
    funnelDefault: typeof source.funnelDefault === 'string' && source.funnelDefault ? source.funnelDefault : DEFAULT_FUNNEL_URL,
    github: Boolean(source.github),
    feedUrl: typeof source.feedUrl === 'string' ? source.feedUrl : '',
    // Absent means an older Worker — and an older Worker really does count, so
    // the dashboard must not claim the switch is off when it cannot see it.
    count_views: source.count_views !== false,
  }
}

/**
 * POST a settings patch, then read the settings back and confirm the Worker
 * actually persisted it. An older Worker happily answers a POST while ignoring
 * fields it has never heard of (ads, redirect…), so the toggle would flip back
 * a refresh later and the owner reads that as the site ignoring the dashboard.
 * A save that did not stick must look like a failed save.
 */
/**
 * JSON → UTF-8 bytes → base64. The Worker stores the decoded result verbatim, so what lands in
 * KV is exactly what was pasted; the encoding only protects the request on the way there. A
 * settings POST whose body contains `<script src=…>` is the shape a web-application firewall is
 * built to intercept, and an intercepted request never reaches the Worker at all — which is what
 * made a complete Adsterra paste look saved and serve nothing, while a plain-text save in the
 * very same box worked.
 */
function encodeAdPayload(ads: Partial<AdConfig>): string {
  const bytes = new TextEncoder().encode(JSON.stringify(ads))
  let binary = ''
  // Chunked: String.fromCharCode(...bytes) over a 20 KB slot set risks the argument-count limit.
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return btoa(binary)
}

async function saveSettings(
  body: Record<string, unknown>,
  verify: (settings: AdminSettings) => boolean,
  what: string,
  hint = '',
): Promise<{ ok: true } & AdminSettings> {
  const posted = normaliseSettings(await request<Partial<AdminSettings>>('settings', {
    method: 'POST',
    body: JSON.stringify(body),
  }))
  if (verify(posted)) return { ok: true as const, ...posted }
  // The POST echo did not acknowledge the change. Give the Worker one fresh
  // read (KV can lag across regions for a moment) — and only call it a failed
  // save when that disagrees too. An old Worker that never knew the field in
  // the first place fails both checks and reports honestly.
  let fresh: AdminSettings | null = null
  try {
    fresh = normaliseSettings(await request<Partial<AdminSettings>>('settings'))
  } catch {
    fresh = null
  }
  if (fresh && verify(fresh)) return { ok: true as const, ...fresh }
  throw new AdminError(
    `The Worker did not save the ${what}: it answered, but its reply still holds the old value. ` +
      'This Worker build predates that control — redeploy worker/worker.js (run `wrangler deploy` ' +
      'in the worker/ directory). The bot commands (/mode, /redirect) keep working meanwhile.' + hint,
    0,
  )
}

export const admin = {
  settings: async () => normaliseSettings(await request<Partial<AdminSettings>>('settings')),
  setMode: (mode: SiteMode) => saveSettings({ mode }, (s) => s.mode === mode, 'site mode'),
  /** Empty string turns the home-page redirect off. */
  setRedirect: (redirectUrl: string) =>
    saveSettings({ redirectUrl }, (s) => s.redirectUrl === redirectUrl.trim(), 'home-page redirect'),
  /**
   * The funnel the WhatsApp button and the play gate open. Send a URL, `'off'` to hide both,
   * or `'default'` to go back to the built-in link. Verified against what the Worker echoes
   * back, resolved the same way a reader resolves it — a Worker stores the sentinels and
   * answers the meaning, so comparing the raw POST body would report a successful save as a
   * failed one every time the owner hides their own funnel.
   */
  setFunnel: (funnelUrl: string) => {
    const wanted = String(funnelUrl || '').trim()
    const lower = wanted.toLowerCase()
    return saveSettings({ funnelUrl: wanted || 'off' }, (s) => {
      const expected = lower === '' || lower === 'off' || lower === 'none'
        ? ''
        : lower === 'default'
          ? s.funnelDefault
          : wanted
      return sameFunnel(s.funnelUrl, expected)
    }, 'funnel link')
  },
  /**
   * Switch real view counting on/off (Stats tab). Off is the default: a counted
   * view is a KV write, and the free plan's 1,000 writes a day are the reason the
   * bot stops working when traffic arrives.
   */
  setCountViews: (on: boolean) =>
    saveSettings({ count_views: on }, (s) => s.count_views === on, 'view counting'),
  /** Partial ad update: send only the slots that changed, plus `enabled`. */
  setAds: (ads: Partial<AdConfig>) =>
    saveSettings({ ads_b64: encodeAdPayload(ads) }, (s) => {
      const record = s.ads as unknown as Record<string, unknown>
      return Object.entries(ads).every(([key, value]) => JSON.stringify(record[key]) === JSON.stringify(value))
    }, 'ad settings',
      // The one failure mode that is not the Worker's fault, and the only one the owner cannot
      // see from the box: the request never arrived. Say so, and name the character count the
      // Worker does hold, because "it looks saved" is what cost this diagnosis an hour.
      (() => {
        const typed = Object.entries(ads)
          .filter(([key]) => key !== 'enabled' && key !== 'preview' && key !== 'slotsOn' && key !== 'popArm')
          .map(([key, value]) => `${key}: ${String(value || '').length} chars`)
        return typed.length ? ` (sent ${typed.join(', ')})` : ''
      })()),
  clearAds: async (enabled = false) => ({
    ok: true as const,
    ...normaliseSettings(await request<Partial<AdminSettings>>('ads/clear', {
      method: 'POST',
      body: JSON.stringify({ enabled }),
    })),
  }),
  // `heal: true` is the dashboard's Refresh button: it asks the Worker to run its
  // self-heal now instead of waiting out the throttle window (worker.js calls that
  // pass `reconcileIndex`, and it is the one read that scales with catalogue size).
  videos: async (opts?: { heal?: boolean }) => {
    const raw = await request<{ videos: AdminVideo[]; total: number; viewsTotal?: number }>(
      `videos${opts?.heal ? '?heal=1' : ''}`,
    )
    // Normalise so the table can sort/read `views` even against a Worker
    // deployed before view counting existed.
    const videos = (raw.videos || []).map((video) => ({ ...video, views: Number(video.views) || 0 }))
    return {
      videos,
      total: raw.total ?? videos.length,
      viewsTotal: Number(raw.viewsTotal) || videos.reduce((sum, video) => sum + video.views, 0),
    }
  },
  /**
   * Today's real-view total. Tolerates a Worker that predates the endpoint:
   * the caller only ever shows numbers, and an empty day is honest.
   */
  dailyViews: async (): Promise<AdminDailyViews> => {
    const raw = await request<Partial<AdminDailyViews>>('views/daily')
    return {
      day: typeof raw.day === 'string' ? raw.day : '',
      count: Number(raw.count) || 0,
      yesterday: Number(raw.yesterday) || 0,
      history: Array.isArray(raw.history)
        ? raw.history.map((entry) => ({ day: String(entry?.day || ''), count: Number(entry?.count) || 0 }))
        : [],
      counting: typeof raw.counting === 'boolean' ? raw.counting : null,
    }
  },
  /**
   * `video` is the record as the Worker stored it. The dashboard applies it to the
   * row it already has instead of refetching the whole catalogue, which used to be
   * the single most expensive thing an owner could do in this admin (one rename
   * cost ~913 KV reads: the save, then a full list refresh).
   */
  /**
   * What this Worker instance has spent in KV, route by route (`GET /api/admin/kv-stats`).
   * Free to call: the numbers are counted in the Worker's memory, so asking costs no
   * KV operation at all. Older Workers answer 404 — the card then says so.
   */
  kvStats: async (): Promise<KvStats | null> => {
    try {
      const raw = await request<Partial<KvStats>>('kv-stats')
      return raw && Array.isArray(raw.routes) ? (raw as KvStats) : null
    } catch {
      return null
    }
  },
  /**
   * Edit one published clip, and PROVE the category rows landed.
   *
   * Two things happen here that a bare PATCH did not:
   *
   * - `category` travels with `categories`. The Worker keeps the two in step and so must the
   *   request: on a Worker new enough to hold several rows the pair is redundant, and on an older one
   *   the main row still moves instead of nothing at all changing.
   * - The echo is checked. `worker/worker.js` answers a save with the record as it stored it, which
   *   is the only evidence available, and the owner's report this exists for was "I set the
   *   categories, it says Saved, and when I refresh it goes back to its default category" — a
   *   200 from a Worker that never heard of the field looked identical to a save.
   */
  updateVideo: async (
    id: string,
    patch: Partial<Pick<AdminVideo, 'title' | 'category' | 'categories' | 'description' | 'tags'>>,
  ) => {
    const wanted = Array.isArray(patch.categories) && patch.categories.length ? patch.categories : null
    const saved = await request<{ ok: true; video?: Partial<AdminVideo> }>(
      `videos/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(wanted ? { ...patch, category: patch.category || wanted[0], categories: wanted } : patch),
      },
    )
    assertCategoriesSaved(wanted ?? undefined, saved.video, lastWorkerBuild)
    return saved
  },
  deleteVideo: (id: string) =>
    request<{ ok: true }>(`videos/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  /** Bulk delete: one call per 200 ids; ids gone mid-flight come back in `missing`. */
  bulkDeleteVideos: async (ids: string[]) => {
    const deleted: string[] = []
    const missing: string[] = []
    for (const part of chunk(ids)) {
      const result = await request<{ ok: true; deleted: string[]; missing: string[] }>('videos/bulk-delete', {
        method: 'POST',
        body: JSON.stringify({ ids: part }),
      })
      deleted.push(...result.deleted)
      missing.push(...result.missing)
    }
    return { ok: true as const, deleted, missing }
  },
  /** Bulk recategorise; same chunking as the delete. */
  // `videos` is the set of saved rows, echoed so the dashboard can adopt them
  // instead of re-listing the catalogue (one KV read per clip you do not need).
  //
  // `category` MOVES the clip — its main row changes, which is what this endpoint has
  // always done. `addCategories` ADDS rows and leaves each clip's main row where it was:
  // that is how 130 old clips gain a second category without each one losing the first.
  bulkPatchVideos: async (ids: string[], patch: { category?: string; addCategories?: string[] }) => {
    const updated: string[] = []
    const missing: string[] = []
    const videos: AdminVideo[] = []
    const adding = patch.addCategories?.length ? patch.addCategories : null
    for (const part of chunk(ids)) {
      const result = await request<{ ok: true; updated: string[]; missing: string[]; videos?: AdminVideo[] }>(
        'videos/bulk-patch',
        { method: 'POST', body: JSON.stringify({ ids: part, ...patch }) },
      )
      updated.push(...result.updated)
      missing.push(...result.missing)
      if (Array.isArray(result.videos)) videos.push(...result.videos)
      // APPEND is the newer half of this endpoint. A Worker that never heard of `addCategories`
      // answers 200 with `updated` full and changes nothing, and the owner reads that as a hundred
      // and thirty clips filed and a refresh later finds none of them. The echo decides: every saved
      // row it sends back has to hold the row we asked for. (MOVE needs no check — `category` is the
      // field every build since the beginning has honoured.)
      if (adding && updated.length) {
        const echoed = new Map(videos.map((video) => [video.id, video]))
        const withoutRow = part.filter((id) => {
          const row = echoed.get(id)
          if (!row) return true
          const held = categoriesOf(row).map((name) => name.toLowerCase())
          return !adding.every((name) => held.includes(name.toLowerCase()))
        })
        if (withoutRow.length) throw bulkAddRefused(adding.join(' + '), withoutRow.length)
      }
    }
    return { ok: true as const, updated, missing, videos }
  },
  drafts: async () => {
    // Same version tolerance as settings: a malformed/absent list renders as
    // empty rather than taking the dashboard down.
    const raw = await request<{ drafts?: AdminDraft[] }>('drafts')
    return { drafts: Array.isArray(raw.drafts) ? raw.drafts : [] }
  },
  scrape: (url: string) =>
    request<{
      ok: true
      drafts: AdminDraft[]
      /** Videos skipped because the same source URL is already published or drafted. */
      duplicates?: number
      site?: string
      pageTitle?: string
    }>('scrape', {
      method: 'POST',
      body: JSON.stringify({ url }),
    }, SCRAPE_TIMEOUT_MS),
  /**
   * Add an embed with hand-written metadata — no scrape, no host-page fetch.
   * The reply is verified the same way a category save is: the stored record
   * must echo the rows that were asked for, main row first.
   */
  createManualEmbed: async (input: ManualEmbedInput) => {
    const saved = await request<{ ok: true; draft: AdminDraft | null; video: AdminVideo | null }>(
      'drafts/manual',
      { method: 'POST', body: JSON.stringify(input) },
    )
    assertCategoriesSaved(input.categories, saved.video || saved.draft, lastWorkerBuild)
    return saved
  },
  /** Discard the given drafts — or every pending draft when ids are omitted. */
  discardDrafts: (ids?: string[]) =>
    request<{ ok: true; discarded: string[] }>('drafts/discard-all', {
      method: 'POST',
      body: JSON.stringify(ids?.length ? { ids } : {}),
    }),
  // The same fields the bot asks for, so a clip held at 2am can be finished from a browser.
  /** The draft twin of `updateVideo`, verified the same way: a held upload whose rows the Worker
   *  did not store must not reach Publish looking filed. */
  updateDraft: async (
    id: string,
    patch: Partial<Pick<AdminDraft, 'title' | 'category' | 'categories' | 'description' | 'tags'>>,
  ) => {
    const wanted = Array.isArray(patch.categories) && patch.categories.length ? patch.categories : null
    const saved = await request<{ ok: true; draft: AdminDraft }>(`drafts/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(wanted ? { ...patch, category: patch.category || wanted[0], categories: wanted } : patch),
    })
    assertCategoriesSaved(wanted ?? undefined, saved.draft, lastWorkerBuild)
    return saved
  },
  // `video` is the freshly published row: the dashboard inserts it instead of
  // re-listing the whole catalogue. Absent on an older Worker, where the caller
  // falls back to prepending whatever it has.
  publishDraft: (id: string) =>
    request<{ ok: true; video?: Partial<AdminVideo> }>(
      `drafts/${encodeURIComponent(id)}/publish`,
      { method: 'POST', body: '{}' },
    ),
  discardDraft: (id: string) =>
    request<{ ok: true }>(`drafts/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  // `videos` carries the whole published rows so the dashboard can adopt them;
  // without it the owner would need a Refresh (a full list = N KV reads) to see them.
  publishAllDrafts: (ids?: string[]) =>
    request<{ ok: true; published: { id: string; title: string }[]; videos?: AdminVideo[] }>(
      'drafts/publish-all',
      { method: 'POST', body: JSON.stringify(ids ? { ids } : {}) },
    ),
  /**
   * Where the site's own origin is known from: the SITE_URL Worker variable, what the
   * dashboard stored here, or nothing. `setSite` is the only writer, and it needs the
   * admin token. The Worker never infers this from a request header, because an
   * attacker-controlled origin would end up as a link in an owner-facing bot message.
   */
  site: async () => {
    const raw = await request<{ site?: string; source?: 'variable' | 'stored' | 'unset' }>('site')
    return { site: raw.site || '', source: raw.source || 'unset' }
  },
  setSite: (url: string) =>
    request<{ ok: true; site: string; source: 'stored' }>('site', { method: 'POST', body: JSON.stringify({ url }) }),
  rebuild: () =>
    request<{ ok: true; message: string }>('rebuild', { method: 'POST', body: '{}' }),
}
