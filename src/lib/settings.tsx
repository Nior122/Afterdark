import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'

/**
 * Site configuration, owned by the Worker and read at runtime.
 *
 *   mode        'public' = normal tube catalogue; 'direct' = every video opens
 *               only from its own /v/<id>/ link, home page is a neutral page
 *               (or a redirect, see `redirectUrl`).
 *   redirectUrl where the home page sends visitors while `mode` is 'direct'
 *               (enforced by functions/_middleware.ts as a real 302).
 *   ads         owner-pasted ad code per slot, plus an on/off switch.
 *
 * Everything is fetched from `GET /api/settings`, so the owner can change any
 * of it from the Telegram bot or the dashboard without a rebuild.
 */

export type SiteMode = 'public' | 'direct'

export const AD_SLOT_NAMES = ['header', 'native', 'sidebar', 'footer', 'video', 'popunder'] as const
export type AdSlotName = (typeof AD_SLOT_NAMES)[number]

/**
 * How often the global (popunder / interstitial) script is handed to the page. The site is a
 * single-page app, so "once per page load" and "once per visit" are the same thing here — which
 * is why the popunder appeared once and then never again while the display banners kept working.
 * `visit` is that old behaviour, `clip` (the default) arms again when a new clip is opened, and
 * `page` arms on every path change. What none of them can do is beat the network's own
 * per-visitor cap: that counter lives in a cookie on the network's side.
 */
export const AD_POP_ARM_MODES = ['visit', 'clip', 'page'] as const
export type AdPopArm = (typeof AD_POP_ARM_MODES)[number]

export interface AdConfig {
  /** Global switch — nothing renders while this is off. */
  enabled: boolean
  /** Per-slot switch: a slot shows only when `enabled` and its own flag are on. */
  slotsOn: Record<AdSlotName, boolean>
  /** Outline mode: sites draw dashed boxes where slots sit, running no ad code. */
  preview: boolean
  /** Arming cadence for `popunder` — see AD_POP_ARM_MODES. */
  popArm: AdPopArm
  header: string
  native: string
  sidebar: string
  footer: string
  video: string
  popunder: string
}

export const EMPTY_ADS: AdConfig = {
  enabled: false,
  slotsOn: { header: true, native: true, sidebar: true, footer: true, video: true, popunder: true },
  preview: false,
  popArm: 'clip',
  header: '',
  native: '',
  sidebar: '',
  footer: '',
  video: '',
  popunder: '',
}

const FEED_BASE = (import.meta.env.VITE_TELEGRAM_FEED_URL as string | undefined)?.replace(
  /\/+$/,
  '',
)

const CACHE_KEY = 'afterdark.mode.v1'

/**
 * The owner's outbound funnel: the URL the "Text WhatsApp" button opens and the play gate
 * opens on a viewer's first press. It was a constant in `WhatsAppCta.tsx` — one edit and a
 * rebuild per change — and now it is a setting, so this is the fallback for the case where
 * no answer exists yet: no Worker configured, an unreachable Worker, a Worker old enough to
 * have never heard of the field, or a session cache written before it existed.
 *
 * Parity with `DEFAULT_FUNNEL_URL` in worker/worker.js is gated in verify.mjs, because the
 * Worker resolves the same three states (absent / off / URL) server-side and the two copies
 * drifting would mean a visitor's page and the dashboard disagree about the funnel.
 */
export const DEFAULT_FUNNEL_URL = 'https://asiaso.org/4/65f2307646f602430f34834500ac67c9'

/** '' = the owner hid it: no button, and the play gate plays on the first press. */
export function normaliseFunnel(value: unknown): string {
  if (value === undefined || value === null) return DEFAULT_FUNNEL_URL
  const raw = String(value).trim()
  if (raw.toLowerCase() === 'default') return DEFAULT_FUNNEL_URL
  if (raw.toLowerCase() === 'off' || raw.toLowerCase() === 'none') return ''
  return raw
}

export interface SiteSettings {
  mode: SiteMode
  redirectUrl: string
  funnelUrl: string
  ads: AdConfig
  /** false = the Worker is not counting views, so do not ask it to. */
  countViews: boolean
}

/** Last known mode, so a reload does not flash the wrong layout. */
export function cachedMode(): SiteMode | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.sessionStorage.getItem(CACHE_KEY)
    return raw === 'direct' || raw === 'public' ? raw : null
  } catch {
    return null
  }
}

export function normaliseAds(value: unknown): AdConfig {
  // Copy the per-slot defaults too: EMPTY_ADS.slotsOn is shared otherwise.
  const ads: AdConfig = { ...EMPTY_ADS, slotsOn: { ...EMPTY_ADS.slotsOn } }
  if (!value || typeof value !== 'object') return ads
  const record = value as Record<string, unknown>
  ads.enabled = Boolean(record.enabled)
  ads.preview = Boolean(record.preview)
  // Anything unknown (including a Worker that has never heard of the field) keeps the default
  // rather than silently dropping back to once-per-visit.
  ads.popArm = (AD_POP_ARM_MODES as readonly string[]).includes(String(record.popArm))
    ? (record.popArm as AdPopArm)
    : EMPTY_ADS.popArm
  const slotsOn = (record.slotsOn && typeof record.slotsOn === 'object' ? record.slotsOn : {}) as Record<string, unknown>
  for (const slot of AD_SLOT_NAMES) {
    const text = record[slot]
    ads[slot] = typeof text === 'string' ? text : ''
    // Workers from before per-slot toggles default every slot to on.
    ads.slotsOn[slot] = typeof slotsOn[slot] === 'boolean' ? slotsOn[slot] : true
  }
  return ads
}

/**
 * The mode read is one Worker request per page load. Within a browsing session
 * that is noise — the owner flips a mode a few times a month — so the answer is
 * kept for SETTINGS_TTL_MS and a load inside the window costs nothing. Every
 * refresh the provider itself triggers (the visible-tab heartbeat, and the moment
 * the tab comes back to the foreground) passes `force`, so the page is never
 * showing a stale mode to someone who is looking at it.
 */
const SETTINGS_CACHE_KEY = 'afterdark.settings.v2'
const SETTINGS_TTL_MS = 10 * 60 * 1000

function readSettingsCache(): SiteSettings | null {
  try {
    const raw = window.sessionStorage.getItem(SETTINGS_CACHE_KEY)
    if (!raw) return null
    const at = Number(raw.split('|')[0])
    if (!Number.isFinite(at) || Date.now() - at > SETTINGS_TTL_MS) return null
    const parsed = JSON.parse(raw.slice(raw.indexOf('|') + 1)) as SiteSettings
    if (parsed?.mode !== 'public' && parsed?.mode !== 'direct') return null
    // Entries written before the counting switch existed carry no flag: treat them
    // as 'ask', never as a reason to stop counting.
    // An entry cached by the build before the funnel existed keeps the shipped default —
    // never '' — or a returning owner's tab would hide their own button for one session.
    return {
      ...parsed,
      ads: normaliseAds(parsed.ads),
      funnelUrl: normaliseFunnel(parsed.funnelUrl),
      countViews: parsed.countViews !== false,
    }
  } catch {
    return null
  }
}

function writeSettingsCache(settings: SiteSettings): void {
  try {
    window.sessionStorage.setItem(SETTINGS_CACHE_KEY, `${Date.now()}|${JSON.stringify(settings)}`)
  } catch {
    /* storage blocked or full — the next load asks the Worker as it used to */
  }
}

export async function fetchSiteSettings(force = false): Promise<SiteSettings | null> {
  if (!FEED_BASE) {
    return {
      mode: 'public', redirectUrl: '', funnelUrl: DEFAULT_FUNNEL_URL,
      ads: { ...EMPTY_ADS }, countViews: true,
    }
  }
  if (!force) {
    const cached = readSettingsCache()
    if (cached) return cached
  }
  try {
    const response = await fetch(`${FEED_BASE}/api/settings`, { cache: 'no-store' })
    if (!response.ok) return null
    const data = (await response.json()) as {
      mode?: string
      redirectUrl?: unknown
      funnelUrl?: unknown
      ads?: unknown
      count_views?: unknown
    }
    if (data.mode !== 'direct' && data.mode !== 'public') return null
    try {
      window.sessionStorage.setItem(CACHE_KEY, data.mode)
    } catch {
      /* storage blocked — the in-memory value is still correct */
    }
    const settings: SiteSettings = {
      mode: data.mode,
      redirectUrl: typeof data.redirectUrl === 'string' ? data.redirectUrl : '',
      // Only an absent field falls back: a Worker that says `funnelUrl: ''` has been told to
      // hide the button, and that decision has to reach the page.
      funnelUrl: normaliseFunnel(data.funnelUrl),
      ads: normaliseAds(data.ads),
      // Only an explicit false stops the asks; a Worker that never heard of the
      // switch does count views, and its numbers must keep arriving.
      countViews: data.count_views !== false,
    }
    writeSettingsCache(settings)
    return settings
  } catch {
    return null
  }
}

/**
 * Is the Worker counting views? Answered from the settings this tab already
 * fetched, because the reason for asking is to make FEWER requests: a video page
 * that fires a POST the Worker is only going to refuse is a wasted round trip
 * (and, before the counting switch, it was 4 KV reads + 3 writes per play).
 *
 * Anything unknown answers `true` — no cache yet, an older Worker without the
 * flag, storage blocked. The counter must never stop because a switch could not
 * be read; it stops because the Worker said so.
 */
export function viewCountingEnabled(): boolean {
  try {
    return readSettingsCache()?.countViews !== false
  } catch {
    return true
  }
}

/** Kept for callers that only care about the mode. */
export async function fetchSiteMode(): Promise<SiteMode | null> {
  return (await fetchSiteSettings())?.mode ?? null
}

/** What the browser-side read of the Worker's public settings route concluded. */
export interface SettingsProbe {
  /**
   * `ok`          — the page can read it (Worker build 2026-12-11.4 or newer)
   * `cors`        — the Worker ANSWERED, but the browser may not read the body: the route
   *                 has no Access-Control-Allow-Origin. This is what "ads are on in the
   *                 dashboard, empty on the site" actually means.
   * `stale`       — readable, but the reply carries no `ads`: a Worker predating the slots
   * `unreachable` — nothing answered this browser (wrong host, asleep, or blocked here)
   * `unset`       — this site build has no Worker URL baked in, so pages read no settings
   */
  state: 'ok' | 'cors' | 'stale' | 'unreachable' | 'unset'
  /** What the Worker called itself, when the body could be read. */
  build: string
  /**
   * The hostname that answered, as the Worker saw its own URL. A build stamp cannot tell two
   * deployments apart when both run the same code — one of them holding the ad code and one of
   * them empty, which is precisely the situation this whole investigation died on.
   */
  host: string
  message: string
  /**
   * The ad decisions a visitor's page actually received, read from the public route — NOT
   * from what the dashboard has saved. Comparing the two is what separates "the site was
   * told to show this" from "the ad network served this visitor nothing", and it is the
   * only way to see the difference without opening DevTools on a second device.
   */
  ads: {
    enabled: boolean
    preview: boolean
    slots: { name: string; chars: number; on: boolean }[]
  } | null
}

/**
 * Can a browser read this Worker's PUBLIC settings route?
 *
 * The site fetches `/api/settings` from another origin, so the answer only exists if the
 * Worker sends `Access-Control-Allow-Origin` — and until build 2026-12-11.4 it did not.
 * The dashboard could not tell, because it reads `/api/admin/settings`, which always had
 * CORS: the owner saw "Ads on · code saved" while every visitor's page rendered no slot.
 * This runs the exact request a visitor's page makes.
 *
 * A cross-origin fetch the browser rejects and one that never reached a server look
 * identical inside `catch` (both are a plain "Failed to fetch"), so the probe asks a second
 * time with `mode: 'no-cors'`. An opaque response still proves the Worker ANSWERED, which
 * is the difference between "redeploy the Worker" and "check the URL". Never throws — the
 * caller renders the state.
 */
export async function probePublicSettings(fetchImpl: typeof fetch = fetch): Promise<SettingsProbe> {
  const base = FEED_BASE
  if (!base) {
    return {
      state: 'unset',
      build: '',
      host: '',
      message: 'this site build has no Worker URL (VITE_TELEGRAM_FEED_URL), so pages read no settings at all',
      ads: null,
    }
  }
  const url = `${base}/api/settings`
  try {
    const response = await fetchImpl(url, {
      headers: { accept: 'application/json' },
      cache: 'no-store',
    })
    if (!response.ok) {
      return {
        state: 'unreachable',
        build: '',
        host: '',
        message: `the Worker answered ${response.status} for /api/settings`,
        ads: null,
      }
    }
    const body = (await response.json()) as { mode?: unknown; ads?: unknown; build?: unknown; host?: unknown }
    if (typeof body?.mode !== 'string') {
      return { state: 'unreachable', build: '', host: '', message: 'the settings answer carried no mode', ads: null }
    }
    const build = typeof body.build === 'string' ? body.build : ''
    if (!body.ads || typeof body.ads !== 'object') {
      return {
        state: 'stale',
        build,
        host: typeof body.host === 'string' ? body.host : '',
        message: 'the Worker answers /api/settings, but its reply carries no ad slots',
        ads: null,
      }
    }
    // normaliseAds is the same function the site itself renders slots from, so this table
    // describes the visitor's page rather than the raw JSON.
    const delivered = normaliseAds(body.ads)
    return {
      state: 'ok',
      build: build || 'unknown (this Worker predates the build stamp on the settings route)',
      host: typeof body.host === 'string' ? body.host : '',
      message: '',
      ads: {
        enabled: delivered.enabled,
        preview: delivered.preview,
        slots: AD_SLOT_NAMES.map((name) => ({
          name,
          chars: String(delivered[name] || '').trim().length,
          on: delivered.slotsOn[name],
        })),
      },
    }
  } catch {
    // Nothing readable — but did a Worker answer at all?
    try {
      await fetchImpl(url, { mode: 'no-cors', cache: 'no-store' })
      return {
        state: 'cors',
        build: '',
        host: '',
        message: 'the Worker answered, but this browser is not allowed to read the body: '
          + 'that route is missing Access-Control-Allow-Origin',
        ads: null,
      }
    } catch {
      return {
        state: 'unreachable',
        build: '',
        host: '',
        message: `nothing at ${base} answered this browser for /api/settings`,
        ads: null,
      }
    }
  }
}

interface SettingsValue {
  /** null while the first request is in flight. */
  mode: SiteMode | null
  isDirect: boolean
  redirectUrl: string
  /** '' = hidden by the owner. Seeded with DEFAULT_FUNNEL_URL so no page ever loses it. */
  funnelUrl: string
  ads: AdConfig
  refresh: () => Promise<void>
}

const SettingsContext = createContext<SettingsValue | null>(null)

export function SettingsProvider({ children }: { children: ReactNode }) {
  const [mode, setMode] = useState<SiteMode | null>(() => cachedMode())
  const [redirectUrl, setRedirectUrl] = useState('')
  const [funnelUrl, setFunnelUrl] = useState(DEFAULT_FUNNEL_URL)
  const [ads, setAds] = useState<AdConfig>(() => ({ ...EMPTY_ADS }))

  // `force` defaults to true because every caller except the first mount is a
  // deliberate "tell me now" (the heartbeat, the tab becoming visible, a mode
  // switch the UI just made). The boot read is the one place a fresh answer from
  // this same tab is the right answer, and the only one allowed to use it.
  const refresh = useCallback(async (force = true) => {
    const next = await fetchSiteSettings(force)
    if (next) {
      setMode(next.mode)
      setRedirectUrl(next.redirectUrl)
      setFunnelUrl(next.funnelUrl)
      setAds(next.ads)
      return
    }
    // Unreachable Worker: keep the cached mode, never guess 'direct'.
    setMode((current) => current ?? 'public')
  }, [])

  useEffect(() => {
    void refresh(false)
    // Pick up a switch made in the bot/dashboard without a hard reload.
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refresh()
    }
    document.addEventListener('visibilitychange', onVisible)
    // A slow heartbeat, and only while the tab is in the foreground: a left-open
    // background tab would otherwise ask the Worker for the mode every five
    // minutes all night (288 requests/day per tab) for a page nobody is reading.
    // `onVisible` already catches a switch the moment the visitor returns.
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refresh()
    }, 5 * 60 * 1000)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      window.clearInterval(timer)
    }
  }, [refresh])

  const value = useMemo<SettingsValue>(
    () => ({ mode, isDirect: mode === 'direct', redirectUrl, funnelUrl, ads, refresh }),
    [mode, redirectUrl, funnelUrl, ads, refresh],
  )

  return <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>
}

export function useSiteSettings(): SettingsValue {
  const ctx = useContext(SettingsContext)
  if (!ctx) throw new Error('useSiteSettings must be used inside <SettingsProvider>')
  return ctx
}

export const FEED_ORIGIN = FEED_BASE ?? ''
