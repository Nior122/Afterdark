import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  ExternalLink,
  Eye,
  Film,
  Gauge,
  Globe,
  Layers,
  Link,
  Loader2,
  LogOut,
  Megaphone,
  Pencil,
  RefreshCw,
  Save,
  Search,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react'
import { CATEGORIES } from '../data/seed'
import CategorySelect from '../components/CategorySelect'
import {
  admin,
  adminConfigured,
  AdminError,
  categoriesOf,
  getToken,
  setToken,
  withCategories,
  CATEGORY_CAPABILITY,
  BULK_ADD_CAPABILITY,
  MANUAL_EMBED_CAPABILITY,
  workerHas,
  workerMissingFields,
  type AdminDailyViews,
  type KvStats,
  type AdminDraft,
  type AdminSettings,
  type AdminVideo,
} from '../lib/admin'
import { captionHint, captionIssues, captionReason } from '../lib/captions'
import { readFeedCacheMarkers, type FeedCacheProbe } from '../lib/feedcache'
import { applyNeutralMeta } from '../lib/meta'
import { SITE_NAME, adminPath, deployBase, watchPath, watchUrl } from '../lib/site'
import {
  AD_POP_ARM_MODES,
  AD_SLOT_NAMES,
  DEFAULT_FUNNEL_URL,
  EMPTY_ADS,
  FEED_ORIGIN,
  probePublicSettings,
  useSiteSettings,
  type AdPopArm,
  type SettingsProbe,
  type AdConfig,
  type AdSlotName,
} from '../lib/settings'
import { describeAdCode } from '../lib/adcode'

/**
 * Owner dashboard.
 *
 * A web page mirror of everything the Telegram bot can do: switch the site
 * mode, manage published videos (rename / recategorise / delete, in bulk or
 * one by one), add an embed by hand with owner-written metadata, scrape links into drafts
 * (one at a time or up to 20 at once),
 * review and publish them, and trigger a rebuild. It talks to the Worker's
 * admin API with the `ADMIN_TOKEN` the owner set there; the token is held in
 * sessionStorage for this tab only. Everything it changes lives in KV and is
 * read at runtime by the site — no rebuild to apply.
 */

type Tab = 'videos' | 'add' | 'drafts' | 'ads'
type SortKey = 'views' | 'newest' | 'title'

const CATEGORY_OPTIONS = [...CATEGORIES]
/** Videos per page in the bulk-management table. */
const VIDEOS_PAGE_SIZE = 20
/** Private Telegram targets the scraper could never read — rejected locally. */
const PRIVATE_TG_LINK = /^https?:\/\/(?:www\.)?(?:t\.me|telegram\.dog)\/(?:c\/\d+|joinchat\/|\+)/i

/** Per-URL status flow of the bulk scrape, matching the Worker's responses. */
const MAX_SCRAPE_URLS = 20
type ScrapeStatus = 'queued' | 'scraping' | 'scraped' | 'blocked' | 'duplicate'
interface ScrapeRow {
  url: string
  status: ScrapeStatus
  /** Drafts created (scraped) or skipped (duplicate). */
  count: number
  message: string
}

function formatDuration(totalSec: number): string {
  const s = Math.max(0, Math.round(totalSec || 0))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
    : `${m}:${String(sec).padStart(2, '0')}`
}

/** The slot's own name as the panel spells it in its heading, so a sentence about a slot reads
 * like the box it describes rather than like the API field behind it. */
const AD_SLOT_TITLES: Record<string, string> = {
  header: 'Header',
  native: 'Native',
  sidebar: 'Sidebar',
  footer: 'Footer',
  video: 'Video page',
  popunder: 'Popunder',
}
const adSlotTitle = (slot: string) => AD_SLOT_TITLES[slot] || slot

function relative(timestamp: number | null): string {
  if (!timestamp) return '—'
  const days = Math.round((Date.now() - timestamp) / 86400000)
  if (days <= 0) return 'today'
  if (days === 1) return 'yesterday'
  if (days < 30) return `${days}d ago`
  return new Date(timestamp).toLocaleDateString()
}

export default function AdminPage() {
  const { refresh: refreshMode } = useSiteSettings()
  const [token, setTokenState] = useState(() => getToken())
  const [signedIn, setSignedIn] = useState(false)
  const [checking, setChecking] = useState(false)
  const [settings, setSettings] = useState<AdminSettings | null>(null)
  const [videos, setVideos] = useState<AdminVideo[]>([])
  const [viewsTotal, setViewsTotal] = useState(0)
  const [daily, setDaily] = useState<AdminDailyViews | null>(null)
  const [drafts, setDrafts] = useState<AdminDraft[]>([])
  const [tab, setTab] = useState<Tab>('videos')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState('')
  const [redirectDraft, setRedirectDraft] = useState('')
  // Drafted separately from `settings.funnelUrl` so a background refresh cannot overwrite a
  // URL someone is mid-way through typing, exactly like the ad code above.
  const [funnelDraft, setFunnelDraft] = useState(DEFAULT_FUNNEL_URL)
  const [funnelDirty, setFunnelDirty] = useState(false)
  const [adDraft, setAdDraft] = useState<AdConfig>(() => ({ ...EMPTY_ADS }))
  // Unsaved ad edits must not be overwritten by a background refresh.
  const [adsDirty, setAdsDirty] = useState(false)
  const countingOff = useRef(false)
  // What the Worker instance has spent in KV. Free to read: counted in memory.
  const [kvStats, setKvStats] = useState<KvStats | null>(null)
  // SITE_URL is a Worker variable, so a domain move can leave the bot unable to link
  // to the site. The dashboard can fix that from where it is actually served.
  const [siteKnown, setSiteKnown] = useState<{ site: string; source: 'variable' | 'stored' | 'unset' } | null>(null)
  // The answer to "is the feed cache actually holding?" lives in two response headers, and
  // the only place they can be read is a request from a browser that reached the Worker.
  const [feedCache, setFeedCache] = useState<FeedCacheProbe | null>(null)
  // The site reads its settings (ads, mode, the counting switch) from the Worker's PUBLIC
  // route, cross-origin. That route is the one place a missing Access-Control-Allow-Origin
  // turns "everything says on" into "nothing renders" — and only this page can see both
  // halves, because the dashboard itself talks to the admin route, which has always had CORS.
  const [publicRead, setPublicRead] = useState<SettingsProbe | null>(null)
  // Narrowed once, so the slot chips below can read it inside their map callback.
  const delivered = publicRead?.state === 'ok' ? publicRead.ads : null
  const deliveredBuild = publicRead?.state === 'ok' ? publicRead.build : ''

  useEffect(() => {
    applyNeutralMeta()
    document.title = `${SITE_NAME} — dashboard`
  }, [])

  /** Ask, from this browser, whether a visitor's page can read the same settings. */
  useEffect(() => {
    if (!signedIn) {
      setPublicRead(null)
      return
    }
    let alive = true
    void (async () => {
      const probe = await probePublicSettings()
      if (alive) setPublicRead(probe)
    })()
    return () => {
      alive = false
    }
  }, [signedIn])

  /** After a redeploy, the answer is a button press away — no signing out, no guessing. */
  const recheckSettings = useCallback(async () => {
    setBusy('settings-probe')
    setPublicRead(await probePublicSettings())
    setBusy('')
  }, [])

  /** The one place that asks for the whole catalogue. Returns what it got. */
  const refreshVideos = useCallback(async () => {
    const next = await admin.videos({ heal: true })
    setVideos(next.videos)
    setViewsTotal(next.viewsTotal)
    return next.videos.length
  }, [])

  const refreshDrafts = useCallback(async () => {
    const next = await admin.drafts()
    setDrafts(next.drafts)
  }, [])

  // Latest list, for the handlers that must not run inside a state updater.
  const videosRef = useRef<AdminVideo[]>([])
  useEffect(() => {
    videosRef.current = videos
  }, [videos])

  /**
   * Keep the list in step WITHOUT re-reading it.
   *
   * Every save used to end with `refreshVideos()`, i.e. a request for the entire
   * catalogue. The Worker answers that from `snap:v1` in a handful of reads, but a
   * cold catalogue read is one KV get per clip: 903 operations measured at ~300
   * clips, and 5,005 at a full window, fifteen renamed titles being a fifth to a half
   * of a day's free budget spent by the owner alone with no visitor anywhere. The
   * dashboard is not allowed to do that any more: an edit patches the row it has, a
   * delete drops it, and a full re-read is a button the owner presses.
   *
   * The merge order matters. The patch the owner typed is the baseline; the record
   * the Worker echoes back wins for the fields the server owns (`updatedAt`, and a
   * title it cleaned). Fields the server does not return — notably `views`, which the
   * list computes separately and the raw record does not carry — are left alone, so a
   * rename never blanks a row's count.
   */
  const EDITED_FIELDS = ['title', 'category', 'categories', 'description', 'tags'] as const
  const applyVideoEdit = useCallback(
    (
      id: string,
      patch: Partial<AdminVideo>,
      returned?: Partial<AdminVideo> | null,
      // 'prepend' inserts a row this tab has never seen (a publish, or an upload that
      // landed in Telegram while the dashboard was open) instead of dropping it.
      insert?: 'prepend',
    ) => {
      setVideos((prev) => {
        if (!prev.some((video) => video.id === id)) {
          if (insert !== 'prepend') return prev
          return [{ id, ...patch, ...(returned || {}) } as AdminVideo, ...prev]
        }
        return prev.map((video) => {
          if (video.id !== id) return video
          const fromServer: Partial<AdminVideo> = {}
          for (const key of EDITED_FIELDS) {
            if (returned && returned[key] !== undefined) {
              (fromServer as Record<string, unknown>)[key] = returned[key]
            }
          }
          return { ...video, ...patch, ...fromServer, updatedAt: returned?.updatedAt ?? Date.now() }
        })
      })
    },
    // EDITED_FIELDS is a literal defined beside this callback; React needs no dep.
    [],
  )
  /** Adopt whole records the server handed back (bulk edits, bulk publish). */
  const applyVideosFromServer = useCallback((records?: AdminVideo[]) => {
    if (!records?.length) return
    setVideos((prev) => {
      const byId = new Map(records.map((video) => [video.id, video]))
      const merged = prev.map((video) => {
        const fresh = byId.get(video.id)
        if (!fresh) return video
        byId.delete(video.id)
        return { ...video, ...fresh, id: video.id }
      })
      return byId.size ? [...byId.values(), ...merged] : merged
    })
  }, [])

  const removeVideosLocally = useCallback((ids: string[]) => {
    const gone = new Set(ids)
    if (!gone.size) return
    // Read the rows from a ref rather than inside the state updater: dropping a
    // clip changes two pieces of state (the list and the total), and a setState
    // call inside another updater is not something React promises to run once.
    const removedViews = videosRef.current
      .filter((video) => gone.has(video.id))
      .reduce((sum, video) => sum + (video.views || 0), 0)
    setVideos((prev) => prev.filter((video) => !gone.has(video.id)))
    setViewsTotal((total) => Math.max(0, total - removedViews))
  }, [])
  const applyVideoCategoriesLocally = useCallback((ids: string[], categories: string[]) => {
    const moved = new Set(ids)
    if (!moved.size || !categories.length) return
    setVideos((prev) =>
      prev.map((video) =>
        moved.has(video.id) ? { ...withCategories(video, categories), updatedAt: Date.now() } : video,
      ),
    )
  }, [])

  const loadAll = useCallback(async () => {
    const [nextSettings, nextVideos, nextDrafts, nextDaily, nextKv, nextSite] = await Promise.all([
      admin.settings(),
      admin.videos(),
      admin.drafts(),
      // A Worker predating the endpoint must never break the dashboard.
      admin.dailyViews().catch(() => null),
      admin.kvStats().catch(() => null),
      admin.site().catch(() => null),
    ])
    setSettings(nextSettings)
    setDaily(nextDaily)
    setVideos(nextVideos.videos)
    setViewsTotal(nextVideos.viewsTotal)
    setDrafts(nextDrafts.drafts)
    setKvStats(nextKv)
    setSiteKnown(nextSite)
    setRedirectDraft(nextSettings.redirectUrl || '')
    setFunnelDraft((current) => (funnelDirty ? current : nextSettings.funnelUrl))
    setAdDraft((current) => (adsDirty ? current : { ...EMPTY_ADS, ...nextSettings.ads }))
  }, [adsDirty, funnelDirty])

  const signIn = useCallback(
    async (value: string) => {
      setChecking(true)
      setError('')
      try {
        setToken(value)
        await loadAll()
        setTokenState(value)
        setSignedIn(true)
      } catch (cause) {
        setToken('')
        setSignedIn(false)
        setError(cause instanceof AdminError ? cause.message : 'Could not reach the bot Worker.')
      } finally {
        setChecking(false)
      }
    },
    [loadAll],
  )

  useEffect(() => {
    if (token) void signIn(token)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // 'Views today' advances on its own: while the dashboard is open the daily
  // bucket is re-read every minute, and the reset countdown moves with it.
  useEffect(() => {
    if (!signedIn) return
    // With counting switched off the daily bucket cannot move, so the tab stops
    // reading it. Seven KV reads a minute, forever, for a number that is defined
    // to stay still is how an open dashboard tab spends a day's quota by itself.
    // Flipping the switch on the card below re-reads immediately.
    const tick = () => {
      if (countingOff.current) return
      void admin.dailyViews().then(setDaily).catch(() => {})
    }
    // Foreground only. This one tick is the loudest thing the site does when no
    // one is visiting: a dashboard tab left open in the background asked the
    // Worker once a minute — 1,440 requests and the same number of KV reads per
    // day, forever. Returning to the tab re-reads immediately instead, so the
    // card is fresh exactly when it is being looked at.
    const onVisible = () => {
      if (document.visibilityState === 'visible') tick()
    }
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') tick()
    }, 60_000)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [signedIn])

  // The minute tick reads this instead of `daily` (the effect must not restart
  // on every poll, and `daily` would be a stale value inside that closure).
  useEffect(() => {
    countingOff.current = daily?.counting === false
  }, [daily])

  /** Runs an action with the shared busy/error/notice plumbing; true on success. */
  const run = useCallback(
    async (label: string, action: () => Promise<void>): Promise<boolean> => {
      setBusy(label)
      setError('')
      setNotice('')
      try {
        await action()
        return true
      } catch (cause) {
        setError(cause instanceof AdminError ? cause.message : String(cause))
        return false
      } finally {
        setBusy('')
      }
    },
    [],
  )

  const switchMode = (mode: 'public' | 'direct') =>
    run('mode', async () => {
      const result = await admin.setMode(mode)
      setSettings((current) => (current ? { ...current, mode: result.mode } : current))
      await refreshMode()
      setNotice(
        mode === 'direct'
          ? 'Direct-link mode is on: the home page and menus are hidden, and each video is reachable only by its own link.'
          : 'Public catalogue is back, with the home feed and related videos.',
      )
    })

  const saveRedirect = () =>
    run('redirect', async () => {
      const result = await admin.setRedirect(redirectDraft.trim())
      setSettings(result)
      setRedirectDraft(result.redirectUrl || '')
      setNotice(
        result.redirectUrl
          ? 'Redirect saved. It applies whenever the site is in direct-link mode.'
          : 'Redirect cleared. In direct-link mode the home page shows a neutral 18+ page.',
      )
    })

  const saveFunnel = (value: string) =>
    run('funnel', async () => {
      const result = await admin.setFunnel(value)
      setSettings(result)
      setFunnelDraft(result.funnelUrl)
      setFunnelDirty(false)
      setNotice(
        result.funnelUrl
          ? `Funnel link saved. The WhatsApp button and the first play-gate press now open:\n${result.funnelUrl}`
          : 'Funnel link hidden: no WhatsApp button, and the play gate plays the clip on the first press.',
      )
    })

  const saveAds = () =>
    run('ads', async () => {
      // `popArm` is deliberately NOT part of this payload. The arming cadence is a newer
      // Worker field, and setAds verifies that every key it sent came back — sending it here
      // would make saving ad CODE fail on a Worker that predates the switch, which is the
      // exact thing the owner must still be able to do before they re-paste.
      const { popArm: _arm, ...code } = adDraft
      const result = await admin.setAds(code)
      setSettings(result)
      setAdDraft({ ...EMPTY_ADS, ...result.ads })
      setAdsDirty(false)
      setNotice(
        result.ads.enabled
          ? 'Ad code saved and switched on. Reload the site to see it.'
          : 'Ad code saved. Switch ads on when you are ready for them to show.',
      )
    })

  /**
   * Show the Worker's answer in the boxes instead of the owner's typing. `loadAll` deliberately
   * leaves a dirty draft alone — unsaved work must not vanish on a refresh — so this is the one
   * button that says "throw away what is typed and show me what is stored". It exists because a
   * full-looking panel and an empty site are both true at once when a save never arrived, and it
   * cost the owner an hour of pasting to find that out.
   */
  const rereadAds = () =>
    run('ads-reread', async () => {
      setAdsDirty(false)
      const nextSettings = await admin.settings()
      setSettings(nextSettings)
      setAdDraft({ ...EMPTY_ADS, ...nextSettings.ads })
      setNotice(
        nextSettings.adsUpdatedAt
          ? `Boxes replaced with what your Worker holds. It last recorded an ad save ${relative(nextSettings.adsUpdatedAt)}.`
          : 'Boxes replaced with what your Worker holds — and it has never recorded an ad save. Nothing typed in those boxes has reached the site.',
      )
    })

  const toggleAds = () =>
    run('ads-toggle', async () => {
      const result = await admin.setAds({ enabled: !(settings?.ads.enabled ?? false) })
      setSettings(result)
      setAdDraft({ ...EMPTY_ADS, ...result.ads })
      setAdsDirty(false)
      setNotice(result.ads.enabled ? 'Ads are ON across the site.' : 'Ads are OFF. Your code is kept.')
    })

  /** Per-slot enable — applied immediately, like the global switch. */
  const toggleAdSlot = (slot: AdSlotName) =>
    run(`ads-slot:${slot}`, async () => {
      const next = { ...adDraft.slotsOn, [slot]: !adDraft.slotsOn[slot] }
      const result = await admin.setAds({ slotsOn: next })
      setSettings(result)
      setAdDraft((current) => ({ ...current, slotsOn: result.ads.slotsOn }))
      setNotice(
        result.ads.slotsOn[slot]
          ? `Slot “${slot}” is enabled (while ads are on).`
          : `Slot “${slot}” is hidden even while ads are on.`,
      )
    })

  /** How often the global (popunder) script is handed to the page. */
  const setPopArm = (popArm: AdPopArm) =>
    run(`ads-arm:${popArm}`, async () => {
      const result = await admin.setAds({ popArm })
      setSettings(result)
      setAdDraft((current) => ({ ...current, popArm: result.ads.popArm }))
      setNotice(
        popArm === 'visit'
          ? 'Popunder arms once per visit, however many clips are opened.'
          : popArm === 'page'
            ? 'Popunder arms on every page change — the network sees the most asks from this one.'
            : 'Popunder arms again each time a new clip is opened.',
      )
    })

  /** Dashed-outline placement preview across the live site; runs no ad code. */
  const toggleAdPreview = () =>
    run('ads-preview', async () => {
      const result = await admin.setAds({ preview: !adDraft.preview })
      setSettings(result)
      setAdDraft((current) => ({ ...current, preview: result.ads.preview }))
      setNotice(
        result.ads.preview
          ? 'Preview outlines are ON: every slot is drawn as a dashed box on the site, and no ad code executes. Reload an open tab to see it.'
          : 'Preview outlines are off — live slots render their ad code again.',
      )
    })

  const clearAds = () =>
    run('ads-clear', async () => {
      const result = await admin.clearAds(false)
      setSettings(result)
      setAdDraft({ ...EMPTY_ADS, ...result.ads })
      setAdsDirty(false)
      setNotice('All ad slots cleared.')
    })

  function updateAd(slot: AdSlotName, value: string) {
    setAdDraft((current) => ({ ...current, [slot]: value }))
    setAdsDirty(true)
  }

  async function handleSignIn(event: FormEvent) {
    event.preventDefault()
    await signIn(token.trim())
  }

  function signOut() {
    setToken('')
    setTokenState('')
    setSignedIn(false)
    setSettings(null)
    setVideos([])
    setViewsTotal(0)
    setDrafts([])
    setNotice('')
    setError('')
  }

  if (!adminConfigured()) {
    return (
      <Shell>
        <Notice tone="warn">
          No bot Worker is configured for this build. Set <Code>VITE_TELEGRAM_FEED_URL</Code> to your
          worker origin and rebuild the site — the dashboard then reads videos and drafts from it.
        </Notice>
      </Shell>
    )
  }

  if (!signedIn) {
    return (
      <Shell>
        <form onSubmit={handleSignIn} className="mx-auto mt-10 w-full max-w-sm rounded-2xl border border-line bg-panel p-6">
          <div className="flex items-center gap-2 text-[15px] font-bold text-ink">
            <ShieldCheck size={18} className="text-brand-600" /> Owner sign-in
          </div>
          <p className="mt-2 text-[12.5px] leading-relaxed text-muted">
            Enter the <Code>ADMIN_TOKEN</Code> you set on the Worker. It stays in this tab only.
          </p>
          <input
            type="password"
            value={token}
            onChange={(event) => setTokenState(event.target.value)}
            placeholder="ADMIN_TOKEN"
            autoFocus
            className="mt-4 h-11 w-full rounded-lg border border-line bg-surface px-3 text-[14px] text-ink"
          />
          {error && <p className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-[12.5px] font-medium text-red-600">{error}</p>}
          <button
            type="submit"
            disabled={checking || !token.trim()}
            className="mt-4 flex h-11 w-full items-center justify-center gap-2 rounded-full bg-brand-600 text-[13.5px] font-semibold text-white disabled:opacity-50"
          >
            {checking ? <Loader2 size={16} className="animate-spin" /> : null}
            {checking ? 'Checking…' : 'Sign in'}
          </button>
        </form>
      </Shell>
    )
  }

  return (
    <Shell>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-[20px] font-extrabold tracking-[-0.02em] text-ink">Dashboard</h1>
          <p className="text-[12.5px] text-muted">
            {videos.length} published · {viewsTotal.toLocaleString()} view{viewsTotal === 1 ? '' : 's'} ·{' '}
            {drafts.length} draft{drafts.length === 1 ? '' : 's'} ·{' '}
            <a className="text-brand-600 hover:underline" href={adminPath()}>
              {adminPath().replace(/^\/+/, '')}
            </a>
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => run('rebuild', async () => {
              const result = await admin.rebuild()
              setNotice(result.message)
            })}
            disabled={busy === 'rebuild'}
            className="flex h-9 items-center gap-1.5 rounded-full bg-raise px-3.5 text-[12.5px] font-semibold text-ink hover:bg-sunken"
          >
            {busy === 'rebuild' ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
            Rebuild site
          </button>
          <button
            type="button"
            onClick={signOut}
            className="flex h-9 items-center gap-1.5 rounded-full bg-raise px-3.5 text-[12.5px] font-semibold text-ink hover:bg-sunken"
          >
            <LogOut size={14} /> Sign out
          </button>
        </div>
      </div>

      {error && <Notice tone="error">{error}</Notice>}
      {notice && <Notice tone="ok">{notice}</Notice>}

      {/* The bot cannot link to the site until the Worker knows its origin, and a
          domain move is exactly when that gets forgotten. Say so once, here. */}
      <FeedCacheCard
        probe={feedCache}
        busy={busy === 'cacheprobe'}
        onProbe={() =>
          void run('cacheprobe', async () => {
            setFeedCache(await readFeedCacheMarkers())
          })
        }
      />

      <SiteLinkCard
        site={siteKnown}
        busy={busy === 'site'}
        onLink={() =>
          void run('site', async () => {
            const next = await admin.setSite(window.location.origin)
            setSiteKnown({ site: next.site, source: 'stored' })
            setNotice(`The bot will link to ${next.site} from now on.`)
          })
        }
      />

      {/* Daily views — counts real (deduped) views and resets at 12:00 AM Lagos time. */}
      <DailyViewsCard
        daily={daily}
        kvStats={kvStats}
        busy={busy === 'counting'}
        onSetCounting={(on) =>
          void run('counting', async () => {
            const next = await admin.setCountViews(on)
            setSettings(next)
            setDaily(await admin.dailyViews())
            setNotice(
              on
                ? 'View counting is on: every new view is a KV write. Watch the free plan\'s daily budget '
                  + '(1,000 writes) while traffic grows.'
                : 'View counting is off. Nothing is written per visit, and the site keeps showing its '
                  + 'placeholder counts on every card — the numbers above are the last ones taken.',
            )
          })
        }
      />

      {/* Mode switch */}
      <section className="mt-5 rounded-2xl border border-line bg-panel p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-1.5 text-[14px] font-bold text-ink">
              <Globe size={15} className="text-brand-600" /> Site mode
            </h2>
            <p className="mt-1 max-w-xl text-[12.5px] leading-relaxed text-muted">
              {settings?.mode === 'direct'
                ? 'Direct links only — no home page, no menus, no related videos. Google/Bing discover pages through sitemap.xml.'
                : 'Public catalogue — home feed, categories, search and related videos are visible.'}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <span className={`text-[12px] font-semibold ${settings?.mode === 'direct' ? 'text-brand-600' : 'text-muted'}`}>
              {settings?.mode === 'direct' ? 'Direct links only' : 'Public catalogue'}
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={settings?.mode === 'direct'}
              aria-label="Toggle direct-link mode"
              onClick={() => switchMode(settings?.mode === 'direct' ? 'public' : 'direct')}
              disabled={busy === 'mode' || !settings}
              className={`relative h-7 w-12 shrink-0 rounded-full transition disabled:opacity-50 ${
                settings?.mode === 'direct' ? 'bg-brand-600' : 'bg-faint'
              }`}
            >
              <span
                className={`absolute top-1 h-5 w-5 rounded-full bg-white shadow transition-all ${
                  settings?.mode === 'direct' ? 'left-6' : 'left-1'
                }`}
              />
            </button>
          </div>
        </div>
        {settings?.mode === 'direct' && (
          <p className="mt-3 rounded-lg bg-brand-50 px-3 py-2 text-[12px] text-brand-700">
            Videos added after the last build are not in <Code>sitemap.xml</Code> yet — press{' '}
            <strong>Rebuild site</strong> to add them.
          </p>
        )}

        {/* Home-page redirect: what happens to every non-video URL in direct mode */}
        <div className="mt-4 border-t border-line pt-4">
          <label htmlFor="redirect-url" className="flex items-center gap-1.5 text-[13px] font-semibold text-ink">
            <ExternalLink size={14} className="text-brand-600" /> Home-page redirect
          </label>
          <p className="mt-1 text-[12.5px] leading-relaxed text-muted">
            While the site is in <strong>direct-link</strong> mode, anyone opening the bare domain (or any
            page that is not a video link) is sent here with a real 302. Video links, the dashboard,
            sitemap and robots are never redirected. Leave it empty to show the neutral 18+ page instead.
          </p>
          <div className="mt-2 flex flex-col gap-2 sm:flex-row">
            <input
              id="redirect-url"
              type="url"
              inputMode="url"
              placeholder="https://example.com/offer"
              value={redirectDraft}
              onChange={(event) => setRedirectDraft(event.target.value)}
              className="h-10 w-full rounded-lg border border-line bg-surface px-3 text-[13px] text-ink outline-none focus:border-brand-500"
            />
            <div className="flex shrink-0 gap-2">
              <button
                type="button"
                onClick={saveRedirect}
                disabled={busy === 'redirect'}
                className="flex h-10 items-center gap-1.5 rounded-lg bg-action px-3.5 text-[12.5px] font-semibold text-on-action disabled:opacity-50"
              >
                {busy === 'redirect' ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}
                Save
              </button>
              <button
                type="button"
                onClick={() => {
                  setRedirectDraft('')
                  void run('redirect', async () => {
                    const result = await admin.setRedirect('')
                    setSettings(result)
                    setNotice('Redirect cleared — direct mode shows the neutral 18+ page.')
                  })
                }}
                disabled={busy === 'redirect' || !settings?.redirectUrl}
                className="h-10 rounded-lg border border-line px-3 text-[12.5px] font-semibold text-muted disabled:opacity-40"
              >
                Clear
              </button>
            </div>
          </div>
          <p className="mt-1.5 text-[11.5px] text-muted">
            Active: {settings?.redirectUrl ? <span className="font-semibold text-ink">{settings.redirectUrl}</span> : 'off'}
          </p>
        </div>
      </section>

      {workerMissingFields().length > 0 && (
        <Notice tone="warn">
          <span className="font-semibold">This Worker predates the dashboard.</span> Its settings reply has no{' '}
          <Code>{workerMissingFields().join(', ')}</Code> — those toggles are shown with defaults and saving them
          may not stick. Redeploy <Code>worker/worker.js</Code> (<Code>wrangler deploy</Code> in the{' '}
          <Code>worker/</Code> directory); bot commands keep working meanwhile.
        </Notice>
      )}

      {/* Tabs */}
      <div className="mt-6 flex items-center gap-2 border-b border-line pb-2">
        {(['videos', 'add', 'drafts', 'ads'] as Tab[]).map((name) => (
          <button
            key={name}
            type="button"
            onClick={() => setTab(name)}
            className={`rounded-full px-3.5 py-1.5 text-[12.5px] font-semibold capitalize ${
              tab === name ? 'bg-action text-on-action' : 'text-muted hover:bg-raise hover:text-ink'
            }`}
          >
            {name === 'drafts'
              ? `Drafts (${drafts.length})`
              : name === 'add'
                ? 'Add from link'
                : name === 'ads'
                  ? `Ads${settings?.ads.enabled ? ' ✓' : ''}`
                  : `Videos (${videos.length})`}
          </button>
        ))}
      </div>

      {tab === 'videos' && <WorkerCategoryNote settings={settings} />}
      {tab === 'videos' && (
        <VideoManager
          videos={videos}
          viewsTotal={viewsTotal}
          canAppend={workerHas(settings, BULK_ADD_CAPABILITY)}
          onRefresh={() => void run('refresh', async () => {
            const count = await refreshVideos()
            setNotice(`Re-read ${count} video${count === 1 ? '' : 's'} from your Worker.`)
          })}
          busy={busy}
          onSave={(id, patch) =>
            run(`save:${id}`, async () => {
              const saved = await admin.updateVideo(id, patch)
              applyVideoEdit(id, patch, saved.video)
              setNotice('Saved.')
            })
          }
          onDelete={(id) =>
            run(`delete:${id}`, async () => {
              await admin.deleteVideo(id)
              removeVideosLocally([id])
              setNotice('Deleted.')
            })
          }
          onBulkDelete={(ids) =>
            run('bulk-delete', async () => {
              const result = await admin.bulkDeleteVideos(ids)
              removeVideosLocally([...result.deleted, ...result.missing])
              setNotice(
                `Deleted ${result.deleted.length} video${result.deleted.length === 1 ? '' : 's'}` +
                  (result.missing.length ? ` · ${result.missing.length} were already gone` : '') +
                  '.',
              )
            })
          }
          onBulkCategory={(ids, category, mode) =>
            run('bulk-category', async () => {
              // Two different intentions, one bar: MOVE refiles the clip (its main row and
              // its uploader credit change), ADD gives every selected clip another row and
              // leaves each one's existing rows exactly as they were. Getting this wrong on
              // 130 clips is not recoverable, so the button says which one it is doing.
              const result = await admin.bulkPatchVideos(
                ids,
                mode === 'add' ? { addCategories: [category] } : { category },
              )
              // Adopt the saved rows when the Worker sends them; otherwise patch in place.
              // Either way: no full re-list.
              if (result.videos.length) applyVideosFromServer(result.videos)
              else if (mode === 'move') applyVideoCategoriesLocally([...result.updated, ...result.missing], [category])
              setNotice(
                mode === 'add'
                  ? `Added ${result.updated.length} video${result.updated.length === 1 ? '' : 's'} to ${category}`
                  : `Moved ${result.updated.length} video${result.updated.length === 1 ? '' : 's'} to ${category}` +
                    ' (their old category is gone)'
              )
              if (result.missing.length) setNotice((prev) => `${prev} · ${result.missing.length} were already gone`)
            })
          }
        />
      )}

      {tab === 'add' && (
        <ManualEmbedPanel
          canManualEmbed={workerHas(settings, MANUAL_EMBED_CAPABILITY)}
          onAdded={async (result) => {
            // Insert the one row the Worker just created; never re-list the
            // whole catalogue to learn that one clip exists.
            if (result.video) applyVideoEdit(result.video.id, result.video, undefined, 'prepend')
            else await refreshDrafts()
          }}
          setTab={setTab}
          notify={setNotice}
          fail={setError}
        />
      )}

      {tab === 'add' && (
        <ScrapePanel
          onRefresh={async () => {
            await refreshDrafts()
            await refreshVideos()
          }}
          setTab={setTab}
          notify={setNotice}
          fail={setError}
        />
      )}

      {tab === 'ads' && (
        <section className="mt-4 rounded-2xl border border-line bg-panel p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="flex items-center gap-1.5 text-[14px] font-bold text-ink">
                <Megaphone size={15} className="text-brand-600" /> Ad code
              </h2>
              <p className="mt-1 max-w-2xl text-[12.5px] leading-relaxed text-muted">
                Paste each network's code into the slot where it should appear. It is injected exactly as
                given, in both modes — popunders, native units, banners, iframes. Slots reserve their
                height, so the page does not jump when an ad loads.
              </p>
              <p className="mt-1 max-w-2xl text-[12.5px] leading-relaxed text-muted">
                <strong>There are three switches here and no others:</strong> Ads on/off (the whole site),
                a per-slot enable (hide one network without touching the others) and Preview outlines
                (dashed boxes where the slots sit, while <em>no</em> ad code runs). There is
                <strong> no priority setting</strong> — this site never chooses between networks. Each
                enabled slot simply runs the code you pasted into it and the network decides what to
                send back. A “Priority” control is in your ad network's own zone or campaign screen, and
                that same screen is where a <strong>per-visitor frequency cap</strong> lives: it is the
                usual reason a popunder or social bar appears once and then stays silent until the
                visitor's cookies are cleared. Nothing on this site limits how often an ad may show.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
              <div className="flex items-center gap-2">
                <span className={`text-[12px] font-semibold ${settings?.ads.enabled ? 'text-brand-600' : 'text-muted'}`}>
                  {settings?.ads.enabled ? 'Ads on' : 'Ads off'}
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={Boolean(settings?.ads.enabled)}
                  aria-label="Toggle ads"
                  onClick={toggleAds}
                  disabled={busy === 'ads-toggle'}
                  className={`relative h-7 w-12 shrink-0 rounded-full transition disabled:opacity-50 ${
                    settings?.ads.enabled ? 'bg-brand-600' : 'bg-faint'
                  }`}
                >
                  <span
                    className={`absolute top-1 h-5 w-5 rounded-full bg-white shadow transition-all ${
                      settings?.ads.enabled ? 'left-6' : 'left-1'
                    }`}
                  />
                </button>
              </div>
              <div className="flex items-center gap-2">
                <span className={`text-[12px] font-semibold ${settings?.ads.preview ? 'text-amber-600' : 'text-muted'}`}>
                  {settings?.ads.preview ? 'Preview on' : 'Preview off'}
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={Boolean(settings?.ads.preview)}
                  aria-label="Toggle slot preview outlines"
                  onClick={toggleAdPreview}
                  disabled={busy === 'ads-preview'}
                  className={`relative h-7 w-12 shrink-0 rounded-full transition disabled:opacity-50 ${
                    settings?.ads.preview ? 'bg-amber-500' : 'bg-faint'
                  }`}
                >
                  <span
                    className={`absolute top-1 h-5 w-5 rounded-full bg-white shadow transition-all ${
                      settings?.ads.preview ? 'left-6' : 'left-1'
                    }`}
                  />
                </button>
              </div>
            </div>
          </div>
          {publicRead && (
            <div
              className={`mt-3 rounded-lg border px-3 py-2 text-[12px] leading-relaxed ${
                publicRead.state === 'ok'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                  : 'border-red-200 bg-red-50 text-red-700'
              }`}
            >
              {publicRead.state === 'ok' ? (
                <>
                  <strong>A visitor&rsquo;s page can read these settings.</strong> Worker build{' '}
                  <Code>{publicRead.build}</Code> answers <Code>/api/settings</Code> cross-origin, so the
                  slots on the live site get this code.
                </>
              ) : (
                <>
                  <strong>
                    {publicRead.state === 'cors'
                      ? 'Pages on your site cannot read these settings.'
                      : publicRead.state === 'stale'
                        ? 'This Worker predates the ad slots.'
                        : publicRead.state === 'unset'
                          ? 'This site build has no Worker URL at all.'
                          : 'The Worker did not answer the settings route.'}
                  </strong>{' '}
                  {publicRead.message}. The dashboard reaches the same Worker over{' '}
                  <Code>/api/admin/settings</Code>
                  {kvStats?.build ? <> and it reports build <Code>{kvStats.build}</Code></> : null}, so
                  nothing about your saved code or these switches is wrong &mdash; the site simply never
                  receives it. Every ad slot renders empty and <Code>/mode</Code> has no visible effect,
                  however this tab is switched.
                  {publicRead.state === 'unreachable' ? (
                    <>
                      {' '}Open <Code>{FEED_ORIGIN}/health</Code> in this browser: if that fails too, the
                      URL baked into the site (<Code>{FEED_ORIGIN || 'none'}</Code>) is not the Worker you
                      deployed.
                    </>
                  ) : null}
                  {publicRead.state === 'cors' || publicRead.state === 'stale' ? (
                    <>
                      {' '}Fix: paste the current <Code>worker/worker.js</Code> into the Worker &rarr; Code
                      &rarr; Deploy (build 2026-12-11.4 or newer sends{' '}
                      <Code>Access-Control-Allow-Origin</Code> on that route), then reload this page.
                    </>
                  ) : null}
                </>
              )}{' '}
              <button
                type="button"
                onClick={recheckSettings}
                disabled={busy === 'settings-probe'}
                className="ml-1 rounded-full border border-current px-2 py-0.5 text-[11px] font-semibold disabled:opacity-50"
              >
                {busy === 'settings-probe' ? 'Checking…' : 'Re-check now'}
              </button>
            </div>
          )}
          {delivered && (
            <div className="mt-3 rounded-lg border border-line bg-surface px-3 py-2.5">
              <p className="text-[12px] font-semibold text-ink">What a visitor&rsquo;s page was actually told</p>
              <p className="mt-0.5 text-[11.5px] leading-relaxed text-muted">
                Read back from the public route a visitor&rsquo;s browser uses
                {deliveredBuild ? <> &middot; Worker build <Code>{deliveredBuild}</Code></> : null} &mdash;
                not from what this tab has saved.{' '}
                {delivered.enabled
                  ? 'Ads are ON there.'
                  : 'Ads are OFF there, so no slot renders and the popunder never loads.'}
                {delivered.preview ? ' Preview outlines are ON: the site draws boxes and runs no ad code.' : ''}
              </p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {delivered.slots.map((slot) => (
                  <span
                    key={slot.name}
                    className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                      !slot.chars
                        ? 'bg-faint text-muted'
                        : slot.on && delivered.enabled
                          ? 'bg-emerald-100 text-emerald-700'
                          : 'bg-amber-100 text-amber-700'
                    }`}
                  >
                    {slot.name} &middot;{' '}
                    {slot.chars ? `${slot.chars.toLocaleString()} chars` : 'empty'} &middot;{' '}
                    {!slot.chars
                      ? 'nothing pasted'
                      : !slot.on
                        ? 'slot hidden'
                        : delivered.enabled
                          ? 'will render'
                          : 'code held, ads off'}
                  </span>
                ))}
              </div>
              <p className="mt-2 text-[11.5px] leading-relaxed text-muted">
                A slot marked <strong>will render</strong> that shows nothing on a live page means the
                site asked and the network answered with nothing &mdash; a per-visitor cap (their cookie,
                cleared by “clear cache”), a blocked request (uBlock, Brave, DNS filter) or a zone that
                needs traffic to fill. Compare in a private window before changing anything here. The
                live DOM says the same thing: every rendered slot carries{' '}
                <Code>data-ad-slot</Code> and <Code>data-ad-state="on"</Code>.
              </p>
            </div>
          )}
          <div className="mt-3 rounded-lg border border-line bg-surface px-3 py-2.5">
            <p className="text-[12px] font-semibold text-ink">How often the popunder script runs</p>
            <p className="mt-0.5 text-[11.5px] leading-relaxed text-muted">
              The site never reloads the page between clips, so a script that runs &ldquo;once per page
              load&rdquo; really runs once per <em>visit</em>. Pick what your network should see.
              None of these three can beat the network&rsquo;s own per-visitor cap — that counter is a
              cookie on their side, and a capped visitor gets nothing however often you ask.
            </p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {(AD_POP_ARM_MODES as readonly AdPopArm[]).map((mode) => {
                const active = (settings?.ads.popArm ?? adDraft.popArm) === mode
                return (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => void setPopArm(mode)}
                    disabled={busy === `ads-arm:${mode}` || active}
                    className={`rounded-full px-3 py-1 text-[11.5px] font-semibold transition disabled:opacity-60 ${
                      active ? 'bg-action text-on-action' : 'bg-raise text-ink hover:bg-sunken'
                    }`}
                  >
                    {mode === 'visit'
                      ? 'Once per visit'
                      : mode === 'clip'
                        ? 'Once per opened clip'
                        : 'Every page change'}
                    {busy === `ads-arm:${mode}` ? '…' : ''}
                  </button>
                )
              })}
            </div>
            <p className="mt-1.5 text-[11px] leading-relaxed text-muted">
              {settings?.ads.popArm === 'page'
                ? 'Arming on every route change is the option most likely to be read as fraud — a network may cap or mute the zone for it.'
                : settings?.ads.popArm === 'visit'
                  ? 'Quietest option: one ask per visit, even across a long browsing session.'
                  : 'What a multi-page site used to do: a reload per click meant a fresh ask per clip.'}
            </p>
          </div>
          {settings?.ads.preview && (
            <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-[12px] leading-relaxed text-amber-700">
              <strong>Preview outlines are on.</strong> Open pages draw a dashed box wherever each slot
              sits (labelled with the slot's state), and <em>no ad code executes</em>. Switch the preview
              off when the layout is right.
            </p>
          )}

          <div className="mt-4 grid gap-4">
            {(
              [
                ['header', 'Header banner', 'Full-width leaderboard under the site header.'],
                ['native', 'Native / in-feed', 'Between sections at the end of the content column.'],
                ['sidebar', 'Sidebar', 'In the left navigation, under the links.'],
                ['footer', 'Footer', 'Above the footer, on every page.'],
                ['video', 'Video page', 'Under the player on every opened clip, in both modes.'],
                ['popunder', 'Popunder / interstitial', 'One global script. Arms on page load and again per the cadence switch below (opened clip by default).'],
              ] as [AdSlotName, string, string][]
            ).map(([slot, label, hint]) => (
              <div key={slot}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label htmlFor={`ad-${slot}`} className="text-[12.5px] font-semibold text-ink">
                    {label}
                  </label>
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={adDraft.slotsOn[slot]}
                      aria-label={`Enable the ${slot} slot`}
                      onClick={() => toggleAdSlot(slot)}
                      disabled={busy === `ads-slot:${slot}` || !adDraft[slot].trim()}
                      className="flex items-center gap-1.5 text-[11.5px] font-semibold disabled:opacity-40"
                      title={
                        adDraft[slot].trim()
                          ? 'Show or hide this slot on the site (saved immediately)'
                          : 'This slot has no code yet — paste some to enable the switch'
                      }
                    >
                      <span
                        className={`relative block h-5 w-9 shrink-0 rounded-full transition ${
                          adDraft.slotsOn[slot] ? 'bg-brand-600' : 'bg-faint'
                        }`}
                      >
                        <span
                          className={`absolute top-0.5 block h-4 w-4 rounded-full bg-white shadow transition-all ${
                            adDraft.slotsOn[slot] ? 'left-[18px]' : 'left-0.5'
                          }`}
                        />
                      </span>
                      <span className={adDraft.slotsOn[slot] ? 'text-brand-600' : 'text-muted'}>
                        {adDraft.slotsOn[slot] ? 'shown' : 'hidden'}
                      </span>
                    </button>
                    <span
                      className="text-[11px] text-muted"
                      data-ad-verdict={describeAdCode(adDraft[slot]).kind}
                    >
                      {adDraft[slot].trim()
                        ? `${adDraft[slot].length} chars · ${describeAdCode(adDraft[slot]).note}`
                        : 'empty'}
                    </span>
                  </div>
                </div>
                <p className="mt-0.5 text-[11.5px] text-muted">{hint}</p>
                <textarea
                  id={`ad-${slot}`}
                  value={adDraft[slot]}
                  onChange={(event) => updateAd(slot, event.target.value)}
                  rows={slot === 'popunder' ? 3 : 3}
                  spellCheck={false}
                  placeholder={slot === 'popunder' ? '<script src="…"></script>' : '<script>…</script> or <iframe …>'}
                  className="mt-1.5 w-full resize-y rounded-lg border border-line bg-surface px-3 py-2 font-mono text-[11.5px] leading-relaxed text-ink outline-none focus:border-brand-500"
                />
              </div>
            ))}
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={saveAds}
              disabled={busy === 'ads'}
              className="flex h-10 items-center gap-1.5 rounded-lg bg-action px-4 text-[12.5px] font-semibold text-on-action disabled:opacity-50"
            >
              {busy === 'ads' ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}
              Save ad code
            </button>
            <button
              type="button"
              onClick={clearAds}
              disabled={busy === 'ads-clear'}
              className="flex h-10 items-center gap-1.5 rounded-lg border border-line px-3 text-[12.5px] font-semibold text-muted disabled:opacity-40"
            >
              <Trash2 size={13} /> Clear all slots
            </button>
            <button
              type="button"
              onClick={() => void rereadAds()}
              disabled={busy === 'ads-reread'}
              title="Discard what is typed in these boxes and load the code your Worker actually holds"
              className="flex h-10 items-center gap-1.5 rounded-lg border border-line px-3 text-[12.5px] font-semibold text-muted disabled:opacity-40"
            >
              {busy === 'ads-reread' ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
              Show what is stored
            </button>
            {adsDirty && (
              <span className="text-[11.5px] font-semibold text-brand-700" data-ads-dirty>
                Unsaved changes in these boxes
              </span>
            )}
            <span className="ml-auto text-[11.5px] text-muted">
              {settings?.slots?.length ?? AD_SLOT_NAMES.length} slots · 20 KB per slot
            </span>
          </div>

          {(() => {
            // One line for the whole tab: what a visitor's page will actually run. This is the
            // answer to "I turned ads on and nothing appears", which no per-slot count gives —
            // four newlines in a slot is "code saved" and "nothing served" at the same time.
            const verdicts = AD_SLOT_NAMES.map((slot) => ({
              slot,
              code: adDraft[slot],
              ...describeAdCode(adDraft[slot]),
            }))
            const live = verdicts.filter((v) => v.filled && v.runs && adDraft.slotsOn[v.slot])
            const dead = verdicts.filter((v) => v.filled && !v.runs)
            if (!adDraft.enabled) {
              return (
                <p className="mt-3 rounded-lg bg-sunken px-3 py-2 text-[12px] text-muted">
                  Ads are switched off site-wide, so nothing below runs.
                </p>
              )
            }
            return (
              <p className="mt-3 rounded-lg bg-sunken px-3 py-2 text-[12px] leading-relaxed text-muted" data-ads-summary>
                <strong className="text-ink">
                  {live.length
                    ? `In these boxes: ${live.map((v) => adSlotTitle(v.slot)).join(', ')} will serve once saved.`
                    : 'Nothing in these boxes will serve.'}
                </strong>
                {dead.length > 0 && (
                  <>
                    {' '}
                    Saved but not runnable:{' '}
                    {dead.map((v) => (
                      <span key={v.slot} className="mr-1 text-amber-700">
                        {v.slot} — {v.note}.{' '}
                      </span>
                    ))}
                  </>
                )}
                {!live.length && !dead.length && ' No slot holds any code yet.'}
              </p>
            )
          })()}

          {(() => {
            /**
             * What the Worker ACTUALLY holds, written from the settings it answered with — not from
             * the boxes. This is the line that ends an argument that cost the owner hours: the panel
             * was full of pasted script, every count on it was true, and the site still served no
             * banner, because a box and a saved slot are two different places and nothing on the
             * screen compared them.
             */
            const stored = { ...EMPTY_ADS, ...(settings?.ads || {}) } as typeof EMPTY_ADS & Record<string, string>
            // Counted by the Worker itself, in the answer that carried the code. When the two
            // disagree, the tags were lost between there and here — and that is a fact about this
            // screen, not about the site. It is the difference between a day of chasing a missing
            // paste and five seconds of reading a number.
            const shapes = settings?.adsServe || null
            const slotRuns = (slot: string) => (shapes
              ? Boolean(shapes.verdicts[slot]?.runs)
              : describeAdCode(stored[slot]).runs)
            const storedLive = AD_SLOT_NAMES.filter(
              (slot) => slotRuns(slot) && stored.slotsOn[slot] !== false,
            )
            const notStored = AD_SLOT_NAMES.filter(
              (slot) => describeAdCode(adDraft[slot]).runs && !describeAdCode(stored[slot]).runs,
            )
            const storedChars = AD_SLOT_NAMES.reduce(
              (sum, slot) => sum + (shapes ? Number(shapes.verdicts[slot]?.chars) || 0 : String(stored[slot] || '').trim().length),
              0,
            )
            const stripped = shapes
              ? AD_SLOT_NAMES.filter(
                  (slot) => Number(shapes.verdicts[slot]?.scripts) > 0
                    && describeAdCode(stored[slot]).scripts === 0,
                )
              : []
            return (
              <div
                className={`mt-2 rounded-lg px-3 py-2 text-[12px] leading-relaxed ${
                  notStored.length ? 'bg-amber-50 text-amber-800' : 'bg-sunken text-muted'
                }`}
                data-ads-onsite={notStored.length ? 'mismatch' : 'ok'}
              >
                <strong className="text-ink">On the site right now: </strong>
                {storedLive.length
                  ? `a visitor gets an ad in ${storedLive.map(adSlotTitle).join(', ')} (${shapes ? 'your Worker counts' : 'this page counts'} ${storedChars} characters).`
                  : storedChars > 0
                    ? `no ad renders — ${storedChars} characters are saved but none of it is a script, an iframe, an image or a link.`
                    : 'no ad code is saved at all, so a visitor sees no banner anywhere.'}
                {stripped.length > 0 && (
                  <div data-ads-tags>
                    <strong data-ad-tags-strip>
                      Your Worker counts scripts in {stripped.map(adSlotTitle).join(', ')} that this page was
                      not given
                    </strong>
                    {' — the code is on the site, and the text got lost between there and this screen. Nothing '
                      + 'here needs saving: check the answer at '}
                    <Code>{settings?.feedUrl ? `${settings.feedUrl.replace(/^https?:\/\//, '').replace(/\/$/, '')}/api/settings` : '/api/settings'}</Code>
                    {' in your own browser.'}
                  </div>
                )}
                {notStored.length > 0 && (
                  <>
                    {' '}
                    <strong data-ads-unsaved>
                      {notStored.map(adSlotTitle).join(', ')}{' '}
                      {notStored.length === 1 ? 'holds' : 'hold'} code in the box above that is NOT on
                      the site
                    </strong>
                    {' — press Save ad code. If you pressed it and this line still says that, the save is not '
                      + 'reaching your Worker: the error under the button says how it failed.'}
                  </>
                )}
                {' '}
                {(() => {
                  /**
                   * Which address this answer came from. Build numbers alone could not settle the
                   * last day: two deployments can run the same build with different contents, and
                   * every screenshot of a green card in the world looks identical from there.
                   */
                  if (!settings?.feedUrl) return null
                  let host = ''
                  try {
                    host = new URL(settings.feedUrl).host
                  } catch {
                    return null
                  }
                  return <>{`Talking to ${host} · `}</>
                })()}
                Last ad save your Worker recorded:{' '}
                <strong data-ads-saved-at>
                  {!settings
                    ? 'unknown (still loading)'
                    : settings.adsUpdatedAt
                      ? relative(settings.adsUpdatedAt)
                      : 'never'}
                </strong>
                {settings && !settings.adsUpdatedAt
                  ? ' — no paste has ever reached this Worker, whatever the boxes say.'
                  : ''}
                {settings?.adsReceipt && (() => {
                  // Three different failures, and they need three different sentences: the slot
                  // arrived empty (something between the browser and the Worker dropped the body),
                  // the slot was never in the request (the panel posted a different patch), or the
                  // save is older than the typing (nothing was pressed since).
                  const carried = settings.adsReceipt?.chars || {}
                  const arrived = (slot: string) => typeof carried[slot] === 'number'
                  const emptied = notStored.filter((slot) => arrived(slot) && carried[slot] === 0)
                  const unlisted = notStored.filter((slot) => !arrived(slot))
                  const list = AD_SLOT_NAMES.filter(arrived).map(
                    (slot) => `${adSlotTitle(slot)} ${carried[slot]}${
                      // The Worker reads its own write back now, so an accepted save and a stored
                      // save are two separate claims on this line instead of one identical-looking one.
                      typeof settings.adsReceipt?.stored?.[slot] === 'number' &&
                        settings.adsReceipt.stored[slot] !== carried[slot]
                        ? `→${settings.adsReceipt.stored[slot]}`
                        : ''
                    }`,
                  )
                  if (!list.length && !notStored.length) return null
                  return (
                    <div className="mt-1" data-ads-receipt={emptied.length || unlisted.length ? 'lost' : 'ok'}>
                      Your last save carried {list.length ? list.join(' · ') : 'no ad code at all'} —{' '}
                      {emptied.length
                        ? `and ${emptied.map(adSlotTitle).join(', ')} arrived empty, which is a request that lost its body on the way, not a paste you forgot to make`
                        : unlisted.length
                          ? `${unlisted.map(adSlotTitle).join(', ')} was not part of that request at all`
                          : 'that is what reached the Worker'}
                      .
                    </div>
                  )
                })()}
              </div>
            )
          })()}

          <div className="mt-4 rounded-xl border border-line bg-surface p-3">
            <label htmlFor="funnel-url" className="text-[12.5px] font-semibold text-ink">
              Funnel link (the outbound button, not an ad slot)
            </label>
            <p className="mt-0.5 text-[11.5px] leading-relaxed text-muted">
              The URL the <strong>Text WhatsApp</strong> button opens and the play gate opens on a
              viewer's first press of any video. This used to be a constant in the bundle, so
              changing it meant editing code and rebuilding; it is one save now, and it takes
              effect on the next settings read (about 10 minutes for an open tab, instantly on
              refresh). Hiding it removes the button and lets the gate play on the first press.
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <input
                id="funnel-url"
                type="url"
                value={funnelDraft}
                onChange={(event) => {
                  setFunnelDraft(event.target.value)
                  setFunnelDirty(true)
                }}
                placeholder={DEFAULT_FUNNEL_URL}
                spellCheck={false}
                className="min-w-[260px] flex-1 rounded-lg border border-line bg-panel px-3 py-2 font-mono text-[11.5px] text-ink outline-none focus:border-brand-500"
              />
              <button
                type="button"
                onClick={() => void saveFunnel(funnelDraft)}
                disabled={busy === 'funnel' || !funnelDraft.trim()}
                className="flex h-10 items-center gap-1.5 rounded-lg bg-action px-3 text-[12.5px] font-semibold text-on-action disabled:opacity-50"
              >
                {busy === 'funnel' ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}
                Save link
              </button>
              <button
                type="button"
                onClick={() => void saveFunnel('default')}
                disabled={busy === 'funnel'}
                className="flex h-10 items-center rounded-lg border border-line px-3 text-[12.5px] font-semibold text-muted disabled:opacity-40"
              >
                Reset to built-in
              </button>
              <button
                type="button"
                onClick={() => void saveFunnel('off')}
                disabled={busy === 'funnel' || !settings?.funnelUrl}
                className="flex h-10 items-center rounded-lg border border-line px-3 text-[12.5px] font-semibold text-muted disabled:opacity-40"
              >
                Hide it
              </button>
            </div>
            <p className="mt-1.5 text-[11.5px] text-muted" data-funnel-state={settings?.funnelUrl ? 'set' : 'hidden'}>
              {settings?.funnelUrl
                ? settings.funnelUrl === settings.funnelDefault || settings.funnelUrl === DEFAULT_FUNNEL_URL
                  ? `Live: the built-in link (${settings.funnelUrl})`
                  : `Live: ${settings.funnelUrl}`
                : 'Live: hidden — no button on the site, and the play gate plays on the first press.'}
              {settings?.funnelUpdatedAt ? ` · saved ${new Date(settings.funnelUpdatedAt).toLocaleString()}` : ''}
            </p>
          </div>

          <p className="mt-3 rounded-lg bg-brand-50 px-3 py-2 text-[12px] leading-relaxed text-brand-700">
            A slot renders only when <strong>both</strong> switches are on: the global toggle and the
            slot's own <em>shown/hidden</em> switch. Ads also show on video links in direct mode; the
            <em> preview outlines</em> switch above draws each slot's placement instead of running its
            code. The dashboard itself stays ad-free so you always have a page that loads without
            third-party scripts. The bot can switch everything on or off with <Code>/ads on</Code> /{' '}
            <Code>/ads off</Code>.
          </p>
        </section>
      )}

      {tab === 'drafts' && (
        <DraftList
          drafts={drafts}
          busy={busy}
          onPublish={(id) =>
            run(`publish:${id}`, async () => {
              const published = await admin.publishDraft(id)
              // Drafts are a short list, so re-read them. The catalogue is not, so
              // insert the one row the server just created instead of paying a whole
              // list (N KV reads) to learn that one clip exists.
              applyVideoEdit(id, published.video || {}, undefined, 'prepend')
              await refreshDrafts()
              setNotice('Published.')
            })
          }
          onDiscard={(id) =>
            run(`discard:${id}`, async () => {
              await admin.discardDraft(id)
              await refreshDrafts()
              setNotice('Draft discarded.')
            })
          }
          onSave={(id, patch) =>
            run(`draft:${id}`, async () => {
              await admin.updateDraft(id, patch)
              await refreshDrafts()
              setNotice('Draft updated.')
            })
          }
          onPublishAll={() =>
            run('publish-all', async () => {
              const result = await admin.publishAllDrafts()
              applyVideosFromServer(result.videos)
              await refreshDrafts()
              setNotice(`Published ${result.published.length} video${result.published.length === 1 ? '' : 's'}.`)
            })
          }
          onDiscardAll={() =>
            run('discard-all', async () => {
              const result = await admin.discardDrafts()
              await refreshDrafts()
              setNotice(`Discarded ${result.discarded.length} draft${result.discarded.length === 1 ? '' : 's'}. Nothing was published.`)
            })
          }
        />
      )}
    </Shell>
  )
}

/* ------------------------------ video manager ----------------------------- */

/**
 * Published videos with real view counts. Search, category filter and
 * sorting (views / newest / title) all run client-side over the admin list;
 * checkbox selection drives the bulk bar (delete, recategorise). Each row
 * carries its thumbnail, views, added date, a copy-link and an open-page
 * action, plus the existing inline rename / category / delete controls.
 */
function VideoManager({
  videos,
  viewsTotal,
  busy,
  onSave,
  onDelete,
  onBulkDelete,
  onBulkCategory,
  onRefresh,
  canAppend,
}: {
  videos: AdminVideo[]
  viewsTotal: number
  busy: string
  /** Whether the connected Worker can hold several browse rows, so one bulk verb can be labelled
   *  honestly before the owner points it at 130 clips. */
  canAppend: boolean
  onSave: (id: string, patch: { title?: string; category?: string; categories?: string[] }) => Promise<boolean>
  onDelete: (id: string) => Promise<boolean>
  onBulkDelete: (ids: string[]) => Promise<boolean>
  onBulkCategory: (ids: string[], category: string, mode: 'add' | 'move') => Promise<boolean>
  /** Re-read the catalogue. Everything else here updates the rows in place. */
  onRefresh: () => void
}) {
  const [query, setQuery] = useState('')
  const [categoryFilter, setCategoryFilter] = useState('')
  const [sort, setSort] = useState<SortKey>('newest')
  const [page, setPage] = useState(1)
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [editing, setEditing] = useState<string | null>(null)
  const [draftTitle, setDraftTitle] = useState('')
  const [confirming, setConfirming] = useState<string | null>(null)
  const [bulkCategory, setBulkCategory] = useState('')
  // 'add' cannot destroy anything, so it is the default; 'move' replaces each clip's main
  // row, and with it the uploader credit that comes from it. Before multi-category that was
  // the only thing this bar could do, and it did it to everything selected.
  const [bulkMode, setBulkMode] = useState<'add' | 'move'>('add')
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false)
  const [copiedId, setCopiedId] = useState('')

  // Which rows need a human-written caption, and the chip that narrows the list to
  // them. `captionBacklog` is the number of renames standing between the current
  // index and one Google can tell apart — see docs/google-search-console.md. The
  // rule itself lives in src/lib/captions.ts and only ever FLAGS: inventing a
  // caption here would be guessing at content.
  const [onlyCaptions, setOnlyCaptions] = useState(false)
  const captionFlags = useMemo(
    () => new Map(videos.map((video) => [video.id, captionIssues(video, videos)])),
    [videos],
  )
  const captionBacklog = useMemo(
    () => [...captionFlags.values()].filter((flags) => flags.length > 0).length,
    [captionFlags],
  )

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const list = videos.filter((video) => {
      // Membership, not just the main row: filtering by MILF has to show the clip the owner
      // tagged `#MILF` while filing it under POV, or the filter miscounts every page that a
      // clip reaches through its second category.
      if (categoryFilter && !categoriesOf(video).includes(categoryFilter)) return false
      if (onlyCaptions && !captionFlags.get(video.id)?.length) return false
      if (!needle) return true
      return [video.id, video.title, video.category, video.site || '', (video.tags || []).join(' ')]
        .join(' ')
        .toLowerCase()
        .includes(needle)
    })
    return list.sort((a, b) => {
      if (sort === 'views') return b.views - a.views || (b.createdAt || 0) - (a.createdAt || 0)
      if (sort === 'title') return a.title.localeCompare(b.title)
      return (b.createdAt || 0) - (a.createdAt || 0)
    })
  }, [videos, query, categoryFilter, sort, onlyCaptions, captionFlags])

  const pageCount = Math.max(1, Math.ceil(filtered.length / VIDEOS_PAGE_SIZE))
  const current = Math.min(page, pageCount)
  const rows = filtered.slice((current - 1) * VIDEOS_PAGE_SIZE, current * VIDEOS_PAGE_SIZE)
  const selectedIds = useMemo(() => [...selected], [selected])
  const allFilteredSelected = filtered.length > 0 && filtered.every((video) => selected.has(video.id))

  function toggle(id: string) {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function toggleAllFiltered() {
    setSelected((prev) => {
      if (filtered.every((video) => prev.has(video.id))) return new Set()
      const next = new Set(prev)
      for (const video of filtered) next.add(video.id)
      return next
    })
  }

  async function copyLink(video: AdminVideo) {
    // The canonical URL, title included — the same string the site's own share
    // button produces, so what the owner pastes in Telegram is what a visitor
    // ends up reading. (`/v/<id>/` still answers, for links already sent.)
    const link = watchUrl(video.id, video.title)
    try {
      await navigator.clipboard.writeText(link)
    } catch {
      window.prompt('Copy this link', link)
    }
    setCopiedId(video.id)
    window.setTimeout(() => setCopiedId(''), 1600)
  }

  async function bulkDelete() {
    const ok = await onBulkDelete(selectedIds)
    if (ok) {
      setSelected(new Set())
      setConfirmBulkDelete(false)
    }
  }

  async function bulkRecategorise() {
    if (!bulkCategory) return
    const ok = await onBulkCategory(selectedIds, bulkCategory, bulkMode)
    if (ok) {
      setSelected(new Set())
      setBulkCategory('')
    }
  }

  if (!videos.length) {
    return (
      <p className="mt-4 rounded-2xl border border-line bg-panel p-6 text-[13px] text-muted">
        Nothing published by the bot yet. Forward a video to the bot, or add some from links.
      </p>
    )
  }

  const openHref = (video: AdminVideo) =>
    `${deployBase().replace(/\/$/, '')}${watchPath(video.id, video.title)}`

  return (
    <div className="mt-4">
      {/* Toolbar: search, filters, sorting, totals */}
      <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-line bg-panel p-3">
        <div className="relative min-w-[200px] flex-1">
          <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-faint" />
          <input
            value={query}
            onChange={(event) => {
              setQuery(event.target.value)
              setPage(1)
            }}
            placeholder="Search title, id, tag or site…"
            aria-label="Search videos"
            className="h-9 w-full rounded-lg border border-line bg-surface pl-8 pr-3 text-[12.5px] text-ink outline-none focus:border-brand-500"
          />
        </div>
        <select
          value={categoryFilter}
          aria-label="Filter by category"
          onChange={(event) => {
            setCategoryFilter(event.target.value)
            setPage(1)
          }}
          className="h-9 rounded-lg border border-line bg-surface px-2 text-[12.5px] text-ink"
        >
          <option value="">All categories</option>
          {CATEGORY_OPTIONS.map((category) => (
            <option key={category} value={category}>
              {category}
            </option>
          ))}
        </select>
        <select
          value={sort}
          aria-label="Sort videos"
          onChange={(event) => {
            setSort(event.target.value as SortKey)
            setPage(1)
          }}
          className="h-9 rounded-lg border border-line bg-surface px-2 text-[12.5px] text-ink"
        >
          <option value="newest">Newest first</option>
          <option value="views">Most views</option>
          <option value="title">Title A–Z</option>
        </select>
        <button
          type="button"
          onClick={() => {
            setOnlyCaptions((prev) => !prev)
            setPage(1)
          }}
          aria-pressed={onlyCaptions}
          title={
            captionBacklog
              ? `${captionBacklog} clip${captionBacklog === 1 ? '' : 's'} titled the same as another clip, or with a placeholder. Google cannot index 28 pages that share one title.`
              : 'Every published clip has a distinct, readable title.'
          }
          className={
            'inline-flex h-9 items-center gap-1.5 rounded-lg border px-2.5 text-[12px] font-semibold transition-colors ' +
            (onlyCaptions
              ? 'border-brand-500 bg-brand-500/12 text-brand-600'
              : 'border-line bg-surface text-muted hover:text-ink')
          }
        >
          <Pencil size={13} />
          Needs a caption
          <span className="rounded bg-raise px-1.5 py-0.5 font-mono text-[10.5px] text-body">{captionBacklog}</span>
        </button>
        <button
          type="button"
          onClick={() => void onRefresh()}
          disabled={busy === 'refresh'}
          data-refresh-videos=""
          title="Re-read the whole catalogue from the Worker. Saves do NOT need this — they update the row in place — but a clip published from Telegram while this tab was open will only show up after it."
          className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 text-[12px] font-semibold text-muted transition-colors hover:text-ink disabled:opacity-50"
        >
          {busy === 'refresh' ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
          Refresh
        </button>
        <p className="ml-auto text-[11.5px] text-muted">
          {filtered.length === videos.length
            ? `${videos.length} video${videos.length === 1 ? '' : 's'}`
            : `${filtered.length} of ${videos.length}`}{' '}
          · <Eye size={11} className="inline -mt-0.5" />{' '}
          <span className="font-semibold text-ink">{viewsTotal.toLocaleString()}</span> views total
        </p>
      </div>

      {/* Bulk bar */}
      {selected.size > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-brand-200 bg-brand-50 px-3 py-2">
          <Layers size={14} className="text-brand-600" />
          <span className="text-[12px] font-bold text-brand-700">{selected.size} selected</span>
          <select
            value={bulkMode}
            aria-label="What to do with the category chosen next"
            onChange={(event) => setBulkMode(event.target.value as 'add' | 'move')}
            className="h-8 rounded-md border border-line bg-surface px-2 text-[12px] text-ink"
          >
            {/* The verb is only a promise if the Worker behind it can keep the row the clip is
                already in. Say which Worker is answering, in the control, not only after the click. */}
            <option value="add">{canAppend ? 'Add to' : 'Add to \u00b7 Worker too old'}</option>
            <option value="move">Move to (replaces)</option>
          </select>
          <select
            value={bulkCategory}
            aria-label="Category for the selection"
            onChange={(event) => setBulkCategory(event.target.value)}
            className="h-8 rounded-md border border-line bg-surface px-2 text-[12px] text-ink"
          >
            <option value="">category…</option>
            {CATEGORY_OPTIONS.map((category) => (
              <option key={category} value={category}>
                {category}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => void bulkRecategorise()}
            disabled={!bulkCategory || busy === 'bulk-category'}
            title={
              bulkMode === 'add'
                ? 'Put the selected clips on this browse page too, keeping the category each one is already in'
                : 'Refile the selected clips: the category they are in now, and the uploader credit that comes with it, is replaced'
            }
            className="flex h-8 items-center gap-1.5 rounded-full bg-brand-600 px-3 text-[11.5px] font-semibold text-white disabled:opacity-50"
          >
            {busy === 'bulk-category' ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} />}
            {bulkMode === 'add' ? 'Add' : 'Move'}
          </button>
          {confirmBulkDelete ? (
            <>
              <button
                type="button"
                onClick={() => void bulkDelete()}
                disabled={busy === 'bulk-delete'}
                className="flex h-8 items-center gap-1.5 rounded-full bg-red-600 px-3 text-[11.5px] font-semibold text-white disabled:opacity-50"
              >
                {busy === 'bulk-delete' ? <Loader2 size={12} className="animate-spin" /> : <Trash2 size={12} />}
                Confirm delete {selected.size}
              </button>
              <button
                type="button"
                onClick={() => setConfirmBulkDelete(false)}
                className="h-8 rounded-full px-2 text-[11.5px] font-semibold text-muted hover:text-ink"
              >
                Keep
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmBulkDelete(true)}
              className="flex h-8 items-center gap-1.5 rounded-full border border-red-200 px-3 text-[11.5px] font-semibold text-red-600 hover:bg-red-50"
            >
              <Trash2 size={12} /> Delete…
            </button>
          )}
          <button
            type="button"
            onClick={() => setSelected(new Set())}
            className="ml-auto text-[11.5px] font-semibold text-muted hover:text-ink"
          >
            Clear selection
          </button>
        </div>
      )}

      {/* Rows */}
      <div className="mt-3 divide-y divide-line rounded-2xl border border-line bg-panel">
        <label className="flex items-center gap-3 bg-raise/50 px-3 py-2 text-[11px] font-semibold uppercase tracking-wide text-muted">
          <input
            type="checkbox"
            checked={allFilteredSelected}
            onChange={toggleAllFiltered}
            aria-label="Select all shown videos"
            className="h-4 w-4 accent-brand-600"
          />
          {allFilteredSelected ? 'Deselect all' : 'Select all'}
          {filtered.length !== videos.length && <span className="font-normal normal-case">({filtered.length} shown)</span>}
        </label>

        {rows.map((video) => {
          const isEditing = editing === video.id
          // Portrait media keeps its shape in the dashboard too: an uncropped
          // letterboxed thumb instead of a 96px-wide crop of the middle band.
          const portrait = (video.width ?? 0) > 0 && (video.height ?? 0) > (video.width ?? 0)
          return (
            <div key={video.id} className="flex flex-wrap items-start gap-3 p-3">
              <input
                type="checkbox"
                checked={selected.has(video.id)}
                onChange={() => toggle(video.id)}
                aria-label={`Select ${video.title}`}
                className="mt-3 h-4 w-4 shrink-0 accent-brand-600"
              />
              {video.thumbUrl ? (
                <img
                  src={video.thumbUrl}
                  alt=""
                  loading="lazy"
                  referrerPolicy="no-referrer"
                  className={`${
                    portrait ? 'h-24 w-14' : 'h-14 w-24'
                  } shrink-0 rounded-lg bg-raise ${portrait ? 'object-contain' : 'object-cover'}`}
                />
              ) : (
                <span
                  className={`grid ${
                    portrait ? 'h-24 w-14' : 'h-14 w-24'
                  } shrink-0 place-items-center rounded-lg bg-raise text-muted`}
                >
                  <Film size={16} />
                </span>
              )}

              <div className="min-w-[200px] flex-1">
                {isEditing ? (
                  <input
                    value={draftTitle}
                    onChange={(event) => setDraftTitle(event.target.value)}
                    autoFocus
                    className="h-8 w-full rounded-md border border-line bg-surface px-2 text-[13px] text-ink"
                  />
                ) : (
                  <p className="text-[13.5px] font-semibold leading-snug text-ink">{video.title}</p>
                )}
                {captionFlags.get(video.id)?.length ? (
                  <p className="mt-1 flex flex-wrap items-center gap-x-1.5 text-[11px] leading-snug">
                    <span className="rounded bg-brand-600/12 px-1.5 py-0.5 font-semibold text-brand-600">
                      {captionReason(video, videos, captionFlags.get(video.id))}
                    </span>
                    {captionHint(video) ? (
                      <span className="text-faint" title="What this clip already says about itself">
                        {captionHint(video)}
                      </span>
                    ) : null}
                  </p>
                ) : null}
                <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-muted">
                  <span className="rounded bg-raise px-1.5 py-0.5 font-mono text-[10.5px]">{video.id}</span>
                  <span>{video.kind === 'link' ? 'link' : 'telegram'}</span>
                  {video.durationSec ? <span>{formatDuration(video.durationSec)}</span> : null}
                  <span className="inline-flex items-center gap-1">
                    <Eye size={11} />
                    {video.views.toLocaleString()} view{video.views === 1 ? '' : 's'}
                  </span>
                  <span title={video.createdAt ? new Date(video.createdAt).toLocaleString() : undefined}>
                    added {relative(video.createdAt)}
                  </span>
                  {video.tooLarge && <span className="text-amber-600">too large for the feed</span>}
                  {video.sourceUrl && (
                    <a
                      href={video.sourceUrl}
                      target="_blank"
                      rel="noreferrer noopener"
                      className="inline-flex items-center gap-0.5 text-brand-600 hover:underline"
                    >
                      source <ExternalLink size={10} />
                    </a>
                  )}
                </p>
              </div>

              <div className="flex items-center gap-2">
                <CategorySelect
                  className="max-w-[210px] justify-end"
                  value={categoriesOf(video)}
                  onChange={(categories) => void onSave(video.id, { categories })}
                />
                {isEditing ? (
                  <>
                    <IconButton
                      label="Save title"
                      onClick={() => {
                        const title = draftTitle.trim()
                        if (title) void onSave(video.id, { title })
                        setEditing(null)
                      }}
                    >
                      <Save size={15} />
                    </IconButton>
                    <IconButton label="Cancel" onClick={() => setEditing(null)}>
                      <X size={15} />
                    </IconButton>
                  </>
                ) : (
                  <IconButton
                    label="Rename"
                    onClick={() => {
                      setEditing(video.id)
                      setDraftTitle(video.title)
                    }}
                  >
                    <Pencil size={15} />
                  </IconButton>
                )}
                <IconButton label="Copy link to this video page" onClick={() => void copyLink(video)}>
                  {copiedId === video.id ? <Check size={15} className="text-emerald-600" /> : <Copy size={15} />}
                </IconButton>
                <a
                  href={openHref(video)}
                  target="_blank"
                  rel="noreferrer noopener"
                  title="Open video page"
                  aria-label={`Open ${video.title} in a new tab`}
                  className="grid h-8 w-8 place-items-center rounded-full bg-raise text-ink hover:bg-sunken"
                >
                  <ExternalLink size={15} />
                </a>

                {confirming === video.id ? (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        void onDelete(video.id)
                        setConfirming(null)
                        setSelected((prev) => {
                          const next = new Set(prev)
                          next.delete(video.id)
                          return next
                        })
                      }}
                      className="h-8 rounded-full bg-red-600 px-3 text-[11.5px] font-semibold text-white"
                    >
                      {busy === `delete:${video.id}` ? 'Deleting…' : 'Delete'}
                    </button>
                    <IconButton label="Keep" onClick={() => setConfirming(null)}>
                      <X size={15} />
                    </IconButton>
                  </>
                ) : (
                  <IconButton label="Delete" onClick={() => setConfirming(video.id)} danger>
                    <Trash2 size={15} />
                  </IconButton>
                )}
              </div>
            </div>
          )
        })}

        {!rows.length && (
          <p className="p-6 text-center text-[12.5px] text-muted">
            No videos match this search and filter.
          </p>
        )}

        {pageCount > 1 && (
          <div className="flex items-center justify-between bg-raise/50 px-3 py-2 text-[11.5px] text-muted">
            <span>
              page {current} of {pageCount} · showing {rows.length}
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                aria-label="Previous page"
                disabled={current <= 1}
                onClick={() => setPage(current - 1)}
                className="grid h-7 w-7 place-items-center rounded-full bg-surface hover:bg-sunken disabled:opacity-40"
              >
                <ChevronLeft size={14} />
              </button>
              <button
                type="button"
                aria-label="Next page"
                disabled={current >= pageCount}
                onClick={() => setPage(current + 1)}
                className="grid h-7 w-7 place-items-center rounded-full bg-surface hover:bg-sunken disabled:opacity-40"
              >
                <ChevronRight size={14} />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

/* ------------------------------ manual embed ------------------------------- */

/**
 * “Add embed video” — the no-scrape route.
 *
 * The owner uploads the file to a third-party host (Streamtape, Doodstream…)
 * and pastes only its embed/player URL here, together with the SEO title,
 * description, categories and tags written for AmateurBae. Nothing is
 * fetched from the host page and nothing is copied from it: the Worker stores
 * the URL as the iframe source, and the watch page plays it through the
 * click-shielded EmbedPlayer — playback stays on this site, with no redirect
 * and no clickable source link. Add as a draft to review it first, or publish
 * straight away.
 */
function ManualEmbedPanel({
  canManualEmbed,
  onAdded,
  setTab,
  notify,
  fail,
}: {
  canManualEmbed: boolean
  onAdded: (result: { draft: AdminDraft | null; video: AdminVideo | null }) => Promise<void>
  setTab: (tab: Tab) => void
  notify: (message: string) => void
  fail: (message: string) => void
}) {
  const [embedUrl, setEmbedUrl] = useState('')
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [categories, setCategories] = useState<string[]>(['Amateur'])
  const [tags, setTags] = useState('')
  const [thumbUrl, setThumbUrl] = useState('')
  const [duration, setDuration] = useState('')
  const [portrait, setPortrait] = useState(false)
  const [action, setAction] = useState('')

  const inputClass =
    'w-full rounded-lg border border-line bg-surface px-3 py-2 text-[13px] text-ink outline-none focus:border-brand-500 disabled:opacity-50'
  const labelClass = 'block text-[11.5px] font-semibold uppercase tracking-wide text-muted'

  async function submit(publish: boolean) {
    if (action) return
    const url = embedUrl.trim()
    if (
      !/^https:\/\//i.test(url)
      || (!/\/(?:embed|e|player)(?:\/|$)/i.test(url) && !/\.(?:mp4|webm|ogg|mov|m4v)(?:\?|$)/i.test(url))
    ) {
      fail('Paste the host’s embed URL (…/e/VIDEO_ID) or its direct video link (…/clip.mp4), not its watch page.')
      return
    }
    if (!title.trim()) {
      fail('Write the SEO title first — a manual embed is never titled from the host page.')
      return
    }
    if (!categories.length) {
      fail('Choose at least one existing category for this video.')
      return
    }
    setAction(publish ? 'publish' : 'draft')
    try {
      const result = await admin.createManualEmbed({
        embedUrl: url,
        title: title.trim(),
        description: description.trim(),
        categories,
        tags: tags.split(/[,\n]/).map((tag) => tag.replace(/^#+/, '').trim()).filter(Boolean),
        thumbUrl: thumbUrl.trim() || undefined,
        durationSec: parseManualDurationInput(duration),
        width: portrait ? 720 : 1280,
        height: portrait ? 1280 : 720,
        publish,
      })
      await onAdded(result).catch(() => {})
      setEmbedUrl('')
      setTitle('')
      setDescription('')
      setTags('')
      setThumbUrl('')
      setDuration('')
      if (result.video) {
        notify(`Published “${result.video.title}” — it plays embedded on AmateurBae, with no source link.`)
      } else {
        notify(`Added “${result.draft?.title || title.trim()}” as a draft for review. Nothing is public yet.`)
        setTab('drafts')
      }
    } catch (cause) {
      fail(cause instanceof AdminError ? cause.message : String(cause))
    } finally {
      setAction('')
    }
  }

  return (
    <section className="mt-4 rounded-2xl border border-line bg-panel p-4" data-manual-embed="">
      <h2 className="flex items-center gap-1.5 text-[14px] font-bold text-ink">
        <Film size={15} className="text-brand-600" /> Add embed / direct video (no scrape)
      </h2>
      <p className="mt-1 max-w-3xl text-[12.5px] leading-relaxed text-muted">
        Paste the third-party host’s <strong>embed URL</strong> or its <strong>direct video link</strong>{' '}
        (…/clip.mp4) and write the SEO title, description, categories and tags yourself. Nothing is
        scraped or copied from the host — the video plays on AmateurBae, with no redirect and no
        clickable outside link. A direct link plays in the site’s own player straight from the host,
        so it never spends Worker/KV budget per view.
      </p>
      {!canManualEmbed && (
        <p
          data-manual-embed="missing"
          className="mt-3 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2.5 text-[12.5px] leading-relaxed text-amber-900"
        >
          <strong>Manual embeds are not live on your Worker yet.</strong> Redeploy{' '}
          <Code>worker/worker.js</Code> from the repository (Cloudflare dashboard → Workers → your bot
          → Code → paste → Deploy), then reload this page — <Code>/health</Code> should name the{' '}
          <Code>manual-embed</Code> feature.
        </p>
      )}
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <label className="block sm:col-span-2">
          <span className={labelClass}>Embed or direct video URL</span>
          <input
            value={embedUrl}
            onChange={(event) => setEmbedUrl(event.target.value)}
            disabled={!canManualEmbed || action !== ''}
            spellCheck={false}
            placeholder="https://example.com/e/VIDEO_ID or https://example.com/clip.mp4"
            aria-label="Embed or direct video URL"
            className={`${inputClass} mt-1 font-mono text-[12px]`}
          />
        </label>
        <label className="block sm:col-span-2">
          <span className={labelClass}>SEO title ({title.trim().length}/180)</span>
          <input
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            disabled={!canManualEmbed || action !== ''}
            maxLength={180}
            placeholder="Write the title Google should see"
            aria-label="SEO title"
            className={`${inputClass} mt-1`}
          />
        </label>
        <label className="block sm:col-span-2">
          <span className={labelClass}>Description</span>
          <textarea
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            disabled={!canManualEmbed || action !== ''}
            rows={3}
            maxLength={1200}
            placeholder="A short, honest description with the words viewers search for — no links."
            aria-label="Description"
            className={`${inputClass} mt-1 resize-y leading-relaxed`}
          />
        </label>
        <div className="sm:col-span-2">
          <span className={labelClass}>Categories (first chip is the main row)</span>
          <CategorySelect
            value={categories}
            onChange={setCategories}
            disabled={!canManualEmbed || action !== ''}
            className="mt-1.5"
          />
        </div>
        <label className="block">
          <span className={labelClass}>Tags (comma separated)</span>
          <input
            value={tags}
            onChange={(event) => setTags(event.target.value)}
            disabled={!canManualEmbed || action !== ''}
            placeholder="amateur, homemade, pov"
            aria-label="Tags"
            className={`${inputClass} mt-1`}
          />
        </label>
        <label className="block">
          <span className={labelClass}>Duration (mm:ss, optional)</span>
          <input
            value={duration}
            onChange={(event) => setDuration(event.target.value)}
            disabled={!canManualEmbed || action !== ''}
            placeholder="12:34"
            aria-label="Duration"
            className={`${inputClass} mt-1`}
          />
        </label>
        <label className="block">
          <span className={labelClass}>Thumbnail URL (optional)</span>
          <input
            value={thumbUrl}
            onChange={(event) => setThumbUrl(event.target.value)}
            disabled={!canManualEmbed || action !== ''}
            spellCheck={false}
            placeholder="https://…/poster.jpg"
            aria-label="Thumbnail URL"
            className={`${inputClass} mt-1 font-mono text-[12px]`}
          />
        </label>
        <label className="flex items-end gap-2 pb-1 text-[12.5px] font-medium text-muted">
          <input
            type="checkbox"
            checked={portrait}
            onChange={(event) => setPortrait(event.target.checked)}
            disabled={!canManualEmbed || action !== ''}
            className="h-4 w-4"
          />
          Portrait / vertical video
        </label>
      </div>
      {thumbUrl.trim() && (
        <img
          src={thumbUrl.trim()}
          alt=""
          referrerPolicy="no-referrer"
          className="mt-3 h-24 w-40 rounded-lg border border-line object-cover"
        />
      )}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void submit(false)}
          disabled={!canManualEmbed || action !== ''}
          className="flex h-10 items-center gap-2 rounded-full border border-line bg-surface px-5 text-[13px] font-semibold text-ink disabled:opacity-50"
        >
          {action === 'draft' ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />}
          Add as draft
        </button>
        <button
          type="button"
          onClick={() => void submit(true)}
          disabled={!canManualEmbed || action !== ''}
          className="flex h-10 items-center gap-2 rounded-full bg-brand-600 px-5 text-[13px] font-semibold text-white disabled:opacity-50"
        >
          {action === 'publish' ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} />}
          Publish now
        </button>
        <span className="text-[11.5px] text-muted">Existing videos and their titles are never touched.</span>
      </div>
    </section>
  )
}

/** "12:34" / "1:02:03" / "754" -> seconds; undefined when blank or unreadable (the Worker re-checks). */
function parseManualDurationInput(value: string): number | undefined {
  const text = value.trim()
  if (!text) return undefined
  if (/^\d+$/.test(text)) return Number(text)
  const match = /^(?:(\d{1,2}):)?([0-5]?\d):([0-5]\d)$/.exec(text)
  if (!match) return undefined
  return Number(match[1] || 0) * 3600 + Number(match[2]) * 60 + Number(match[3])
}

/* ------------------------------- bulk scrape -------------------------------- */

/**
 * “Add from link” as a bulk job: paste up to 20 URLs (one per line) or a
 * single gallery URL, and each entry is scraped sequentially through the same
 * Worker endpoint the bot uses. Per URL the panel shows queued → scraping →
 * scraped (with the draft count), blocked (the page refused us) or duplicate
 * (its source is already on the site or in drafts). When the run ends, publish
 * everything that came in, review it draft by draft, or discard the batch —
 * the drafts themselves stay owned by the review flow either way.
 */
function ScrapePanel({
  onRefresh,
  setTab,
  notify,
  fail,
}: {
  onRefresh: () => Promise<void>
  setTab: (tab: Tab) => void
  notify: (message: string) => void
  fail: (message: string) => void
}) {
  const [input, setInput] = useState('')
  const [rows, setRows] = useState<ScrapeRow[]>([])
  const [running, setRunning] = useState(false)
  const [finished, setFinished] = useState(false)
  const [action, setAction] = useState('')
  const collected = useRef<string[]>([])

  const urls = useMemo(() => parseScrapeUrls(input), [input])
  const targets = urls.slice(0, MAX_SCRAPE_URLS)
  const overflow = Math.max(0, urls.length - targets.length)

  function updateRow(index: number, patch: Partial<ScrapeRow>) {
    setRows((prev) => prev.map((row, position) => (position === index ? { ...row, ...patch } : row)))
  }

  async function start() {
    if (!targets.length || running) return
    setRunning(true)
    setFinished(false)
    collected.current = []
    setRows(targets.map((url) => ({ url, status: 'queued', count: 0, message: '' })))
    let draftCount = 0
    let scraped = 0
    let duplicates = 0
    let blocked = 0
    for (const [index, url] of targets.entries()) {
      // Private links fail before the Worker call: an unreachable or older
      // Worker used to burn its entire fetch budget on t.me/c/… URLs, which
      // are member-only pages no scraper can read — ever.
      if (PRIVATE_TG_LINK.test(url)) {
        blocked += 1
        updateRow(index, {
          status: 'blocked',
          message:
            'private Telegram link — only channel members can open it. Make the channel public, RE-COPY the post link (it should read t.me/<name>/<id> now — old /c/ links stay member-only), or paste a direct file/embed link.',
        })
        continue
      }
      updateRow(index, { status: 'scraping' })
      try {
        const result = await admin.scrape(url)
        const made = result.drafts.length
        collected.current.push(...result.drafts.map((draft) => draft.id))
        draftCount += made
        if (made) {
          scraped += 1
          updateRow(index, {
            status: 'scraped',
            count: made,
            message: [result.site, result.duplicates ? `${result.duplicates} duplicate${result.duplicates === 1 ? '' : 's'} skipped` : '']
              .filter(Boolean)
              .join(' · '),
          })
        } else {
          duplicates += 1
          updateRow(index, {
            status: 'duplicate',
            count: result.duplicates || 0,
            message: 'everything here is already on the site or in drafts',
          })
        }
      } catch (cause) {
        blocked += 1
        updateRow(index, {
          status: 'blocked',
          message: cause instanceof AdminError ? cause.message : String(cause),
        })
      }
    }
    await onRefresh().catch(() => {})
    setRunning(false)
    setFinished(true)
    notify(
      `Bulk scrape done: ${scraped} scraped (${draftCount} draft${draftCount === 1 ? '' : 's'}), ${duplicates} duplicate, ${blocked} blocked. Nothing is public until published.`,
    )
  }

  function reset() {
    setRows([])
    setFinished(false)
    collected.current = []
    setInput('')
  }

  const summary = useMemo(() => {
    const scraped = rows.filter((row) => row.status === 'scraped').length
    const duplicates = rows.filter((row) => row.status === 'duplicate').length
    const blocked = rows.filter((row) => row.status === 'blocked').length
    return { scraped, duplicates, blocked, done: rows.filter((row) => row.status !== 'queued' && row.status !== 'scraping').length }
  }, [rows])

  async function publishBatch() {
    setAction('publish')
    try {
      const result = await admin.publishAllDrafts(collected.current)
      await onRefresh()
      notify(`Published ${result.published.length} video${result.published.length === 1 ? '' : 's'} from this batch.`)
      reset()
    } catch (cause) {
      fail(cause instanceof AdminError ? cause.message : String(cause))
    } finally {
      setAction('')
    }
  }

  async function discardBatch() {
    setAction('discard')
    try {
      const result = await admin.discardDrafts(collected.current)
      await onRefresh()
      notify(`Discarded ${result.discarded.length} draft${result.discarded.length === 1 ? '' : 's'} — nothing was published.`)
      reset()
    } catch (cause) {
      fail(cause instanceof AdminError ? cause.message : String(cause))
    } finally {
      setAction('')
    }
  }

  return (
    <section className="mt-4 rounded-2xl border border-line bg-panel p-4">
      <h2 className="flex items-center gap-1.5 text-[14px] font-bold text-ink">
        <Search size={15} className="text-brand-600" /> Scrape links in bulk
      </h2>
      <p className="mt-1 text-[12.5px] leading-relaxed text-muted">
        One URL per line — up to <strong>{MAX_SCRAPE_URLS}</strong> — or a single gallery page, which
        turns into one draft per video found on it. URLs are scraped one after another so a blocked
        page never aborts the rest. Nothing is published until you confirm it.
      </p>
      <textarea
        value={input}
        onChange={(event) => setInput(event.target.value)}
        rows={5}
        spellCheck={false}
        placeholder={'https://example.com/video/abc\nhttps://example.com/gallery/latest'}
        aria-label="URLs to scrape, one per line"
        className="mt-3 w-full resize-y rounded-lg border border-line bg-surface px-3 py-2 font-mono text-[12px] leading-relaxed text-ink outline-none focus:border-brand-500"
      />
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void start()}
          disabled={running || !targets.length}
          className="flex h-10 items-center gap-2 rounded-full bg-brand-600 px-5 text-[13px] font-semibold text-white disabled:opacity-50"
        >
          {running ? <Loader2 size={15} className="animate-spin" /> : <Search size={15} />}
          {running ? `Scraping ${summary.done}/${targets.length}…` : `Scrape ${targets.length || ''} link${targets.length === 1 ? '' : 's'}`}
        </button>
        <span className="text-[11.5px] text-muted">
          {urls.length
            ? `${targets.length} URL${targets.length === 1 ? '' : 's'} ready${overflow ? ` · ${overflow} over the limit are skipped` : ''}`
            : 'paste at least one http(s) link'}
        </span>
      </div>

      {rows.length > 0 && (
        <ul className="mt-3 divide-y divide-line rounded-xl border border-line">
          {rows.map((row, index) => (
            <li key={`${row.url}-${index}`} className="flex flex-wrap items-center gap-2 px-3 py-2">
              <code className="max-h-4 min-w-[200px] flex-1 overflow-hidden text-ellipsis whitespace-nowrap text-[11.5px] text-muted" title={row.url}>
                {row.url}
              </code>
              <ScrapeStatusChip status={row.status} count={row.count} />
              {row.message && <span className="max-w-full truncate text-[11px] text-muted">{row.message}</span>}
            </li>
          ))}
        </ul>
      )}

      {finished && collected.current.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl bg-raise px-3 py-2">
          <span className="text-[12px] font-semibold text-ink">
            {collected.current.length} draft{collected.current.length === 1 ? '' : 's'} from this batch
          </span>
          <button
            type="button"
            onClick={() => void publishBatch()}
            disabled={action !== ''}
            className="flex h-9 items-center gap-1.5 rounded-full bg-brand-600 px-4 text-[12.5px] font-semibold text-white disabled:opacity-50"
          >
            {action === 'publish' ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />}
            Publish all
          </button>
          <button
            type="button"
            onClick={() => setTab('drafts')}
            disabled={action !== ''}
            className="h-9 rounded-full bg-surface px-4 text-[12.5px] font-semibold text-ink disabled:opacity-50"
          >
            Review each
          </button>
          <button
            type="button"
            onClick={() => void discardBatch()}
            disabled={action !== ''}
            className="flex h-9 items-center gap-1.5 rounded-full border border-line px-4 text-[12.5px] font-semibold text-red-600 disabled:opacity-50"
          >
            {action === 'discard' ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />}
            Discard batch
          </button>
        </div>
      )}
    </section>
  )
}

function parseScrapeUrls(value: string): string[] {
  const seen = new Set<string>()
  for (const piece of value.split(/\s+/)) {
    const url = piece.trim().replace(/[,;]+$/, '')
    if (url && /^https?:\/\//i.test(url)) seen.add(url)
  }
  return [...seen]
}

const SCRAPE_STATUS_STYLE: Record<ScrapeStatus, string> = {
  queued: 'bg-raise text-muted',
  scraping: 'bg-brand-100 text-brand-700',
  scraped: 'bg-emerald-100 text-emerald-700',
  duplicate: 'bg-amber-100 text-amber-700',
  blocked: 'bg-red-100 text-red-600',
}

function ScrapeStatusChip({ status, count }: { status: ScrapeStatus; count: number }) {
  const label =
    status === 'scraped'
      ? `scraped · ${count}`
      : status === 'duplicate'
        ? count
          ? `duplicate · ${count}`
          : 'duplicate'
        : status === 'scraping'
          ? 'scraping…'
          : status
  return (
    <span
      className={`flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-bold uppercase tracking-wide ${SCRAPE_STATUS_STYLE[status]}`}
      data-scrape-status={status}
    >
      {status === 'scraping' && <Loader2 size={10} className="animate-spin" />}
      {label}
    </span>
  )
}

/* -------------------------------- pieces ---------------------------------- */

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-surface px-4 py-6 sm:px-6">
      <div className="mx-auto w-full max-w-[1000px]">{children}</div>
    </div>
  )
}

function Code({ children }: { children: React.ReactNode }) {
  return <code className="rounded bg-raise px-1 py-0.5 text-[11.5px]">{children}</code>
}

function Notice({ tone, children }: { tone: 'ok' | 'error' | 'warn'; children: React.ReactNode }) {
  const styles =
    tone === 'ok'
      ? 'bg-emerald-50 text-emerald-700'
      : tone === 'error'
        ? 'bg-red-50 text-red-600'
        : 'bg-amber-50 text-amber-700'
  return <p className={`mt-3 rounded-lg px-3 py-2 text-[12.5px] font-medium ${styles}`}>{children}</p>
}

/**
 * Shown above the two lists whose edits depend on a Worker that can hold several rows per clip.
 *
 * Why a note and not a silent retry: the owner's report was "the videos are not saving after adding
 * or editing them to different categories — when I refresh it goes back to its default category".
 * Nothing was broken in the site. The Worker they are running is older than the feature, so it took
 * the save, ignored the field it had never heard of, and the dashboard said "Saved." anyway. The
 * chips themselves are now verified against the Worker's echo (see `assertCategoriesSaved`), and this
 * says the same thing before they spend an afternoon on a backlog that will not land.
 */
function WorkerCategoryNote({ settings }: { settings: AdminSettings | null }) {
  if (workerHas(settings, CATEGORY_CAPABILITY)) return null
  const build = settings?.build
  return (
    <p
      data-worker-categories="missing"
      className="mb-3 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2.5 text-[12.5px] leading-relaxed text-amber-900"
    >
      <strong>Multiple categories per clip are not live on your Worker yet.</strong> This dashboard
      talks to{' '}
      <Code>{build ? `build ${build}` : 'a Worker that reports no build stamp'}</Code>, which is older
      than the build that stores more than one browse row per clip. Category chips will look saved and
      then fall back to a single row on the next reload. Fix: open the Cloudflare dashboard → Workers →
      your bot → <strong>Code</strong>, paste the whole of{' '}
      <Code>worker/worker.js</Code> from the repository, press <strong>Deploy</strong>, then reload this
      page — <Code>/health</Code> should answer a build dated <Code>2026-12-16</Code> or newer. Nothing
      you have typed here is lost; the clips keep whatever your Worker already stored.
    </p>
  )
}

/** The chips editor for one clip's categories lives in components/CategorySelect.tsx. */
function DraftList({
  drafts,
  busy,
  onPublish,
  onDiscard,
  onSave,
  onPublishAll,
  onDiscardAll,
}: {
  drafts: AdminDraft[]
  busy: string
  onPublish: (id: string) => void
  onDiscard: (id: string) => void
  onSave: (id: string, patch: { title?: string; category?: string; categories?: string[]; description?: string; tags?: string[] }) => void
  onPublishAll: () => void
  onDiscardAll: () => void
}) {
  const [editing, setEditing] = useState<string | null>(null)
  const [draftTitle, setDraftTitle] = useState('')
  const [draftDescription, setDraftDescription] = useState('')
  const [draftTags, setDraftTags] = useState('')
  const batches = useMemo(() => new Set(drafts.map((draft) => draft.batchId)).size, [drafts])
  const uploads = useMemo(() => drafts.filter((draft) => draft.kind === 'telegram').length, [drafts])
  const captionFlags = useMemo(
    () => new Map(drafts.map((draft) => [draft.id, captionIssues(draft, drafts)])),
    [drafts],
  )
  const untitled = [...captionFlags.values()].filter((flags) => flags.length > 0).length

  if (!drafts.length) {
    return (
      <p className="mt-4 rounded-2xl border border-line bg-panel p-6 text-[13px] text-muted">
        No drafts waiting. A video sent to the Telegram bot and a link pasted into{' '}
        <strong>Add from link</strong> both land here first — nothing is published until you confirm
        it. (The bot can also be switched back to instant publishing with the Worker variable{' '}
        <code>UPLOAD_REVIEW=off</code>.)
      </p>
    )
  }

  return (
    <div className="mt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[12.5px] text-muted">
          {drafts.length} draft{drafts.length === 1 ? '' : 's'}
          {batches > 1 ? ` in ${batches} batches` : ''}
          {uploads ? ` · ${uploads} from Telegram` : ''} · nothing is public until published
          {untitled ? (
            <>
              {' · '}
              <span className="font-semibold text-brand-600">
                {untitled} still {untitled === 1 ? 'has' : 'have'} no real title — Publish all would send them into
                the index sharing one
              </span>
            </>
          ) : null}
        </p>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onDiscardAll}
            disabled={busy === 'discard-all'}
            className="flex h-9 items-center gap-1.5 rounded-full border border-line px-4 text-[12.5px] font-semibold text-red-600 disabled:opacity-50"
          >
            <Trash2 size={14} /> Discard all
          </button>
          <button
            type="button"
            onClick={onPublishAll}
            disabled={busy === 'publish-all'}
            className="flex h-9 items-center gap-1.5 rounded-full bg-brand-600 px-4 text-[12.5px] font-semibold text-white disabled:opacity-50"
          >
            {busy === 'publish-all' ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}
            Publish all
          </button>
        </div>
      </div>

      <div className="mt-3 divide-y divide-line rounded-2xl border border-line bg-panel">
        {drafts.map((draft) => {
          const isEditing = editing === draft.id
          const portrait = (draft.width ?? 0) > 0 && (draft.height ?? 0) > (draft.width ?? 0)
          // An upload has no source URL: it is a file the owner sent, waiting for the
          // caption/tags the file arrived without. The bot asked in Telegram, but nobody
          // is always at their phone, so the same fields are editable here.
          const uploaded = draft.kind === 'telegram'
          const waiting = uploaded && (draft.needsCaption || draft.needsTags)
          return (
            <div key={draft.id} className="flex flex-wrap items-start gap-3 p-3">
              {draft.thumbUrl ? (
                <img
                  src={draft.thumbUrl}
                  alt=""
                  referrerPolicy="no-referrer"
                  className={`${
                    portrait ? 'h-20 w-14' : 'h-14 w-20'
                  } shrink-0 rounded-lg bg-raise ${portrait ? 'object-contain' : 'object-cover'}`}
                />
              ) : (
                <span
                  className={`grid ${
                    portrait ? 'h-20 w-14' : 'h-14 w-20'
                  } shrink-0 place-items-center rounded-lg bg-raise text-muted`}
                >
                  <Film size={16} />
                </span>
              )}

              <div className="min-w-[200px] flex-1">
                {isEditing ? (
                  <div className="space-y-1.5">
                    <input
                      value={draftTitle}
                      onChange={(event) => setDraftTitle(event.target.value)}
                      autoFocus
                      placeholder="Title"
                      className="h-8 w-full rounded-md border border-line bg-surface px-2 text-[13px] text-ink"
                    />
                    <textarea
                      value={draftDescription}
                      onChange={(event) => setDraftDescription(event.target.value)}
                      rows={2}
                      placeholder="Description (links are stripped on save)"
                      className="w-full rounded-md border border-line bg-surface px-2 py-1.5 text-[12.5px] leading-relaxed text-ink"
                    />
                    <input
                      value={draftTags}
                      onChange={(event) => setDraftTags(event.target.value)}
                      placeholder="Tags: words or #hashtags, spaces or commas"
                      className="h-8 w-full rounded-md border border-line bg-surface px-2 text-[12.5px] text-ink"
                    />
                  </div>
                ) : (
                  <p className="text-[13.5px] font-semibold leading-snug text-ink">{draft.title}</p>
                )}
                {!isEditing && draft.tags?.length ? (
                  <p className="mt-0.5 truncate text-[11px] text-muted">
                    {draft.tags.map((tag) => `#${tag.replace(/\s+/g, '_')}`).join(' ')}
                  </p>
                ) : null}
                {waiting ? (
                  <p className="mt-1 text-[11px] font-semibold text-amber-600">
                    {draft.needsCaption ? 'No caption yet' : 'No tags yet'} — this clip came from Telegram
                    and the bot is waiting for the {draft.needsCaption ? 'caption' : 'tags'}
                    {draft.needsCaption ? ' (line 1 title, later lines description, #hashtags tags)' : ''}.
                    Publishing it as-is is possible; it just is not what the owner asked for.
                  </p>
                ) : captionFlags.get(draft.id)?.length ? (
                  <p className="mt-1 text-[11px] font-semibold text-brand-600">
                    {captionReason(draft, drafts, captionFlags.get(draft.id))} — title it before publishing
                  </p>
                ) : null}
                <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-muted">
                  {uploaded ? <span>{draft.source === 'channel' ? '📺 channel upload' : '📲 Telegram upload'}</span> : draft.source === 'manual-embed' ? <span>🎬 manual embed</span> : draft.source === 'manual-direct' ? <span>🎬 manual direct</span> : null}
                  {draft.site && <span>{draft.site}</span>}
                  {draft.durationSec ? <span>{formatDuration(draft.durationSec)}</span> : null}
                  {draft.sourceUrl ? (
                    <a
                      href={draft.sourceUrl}
                      target="_blank"
                      rel="noreferrer noopener"
                      className="inline-flex max-w-[320px] items-center gap-0.5 truncate text-brand-600 hover:underline"
                    >
                      {draft.sourceUrl} <ExternalLink size={10} />
                    </a>
                  ) : null}
                </p>
                {draft.description && (
                  <p className="mt-1 line-clamp-2 text-[11.5px] leading-relaxed text-muted">{draft.description}</p>
                )}
              </div>

              <div className="flex items-center gap-2">
                <CategorySelect
                  className="max-w-[210px] justify-end"
                  value={categoriesOf(draft)}
                  onChange={(categories) => onSave(draft.id, { categories })}
                />
                {isEditing ? (
                  <>
                    <IconButton
                      label="Save caption, description and tags"
                      onClick={() => {
                        // Mirrors the bot: one reply, three fields. An untouched box is not
                        // a request to clear the field, so only changed ones are sent.
                        const patch: { title?: string; description?: string; tags?: string[] } = {}
                        const title = draftTitle.trim()
                        if (title && title !== draft.title) patch.title = title
                        const description = draftDescription.trim()
                        if (description !== (draft.description || '')) patch.description = description
                        const tags = draftTags
                          .split(/[\s,;]+/)
                          .map((tag) => tag.replace(/^#+/, '').trim())
                          .filter(Boolean)
                        if (draftTags.trim() && tags.join('|') !== (draft.tags || []).join('|')) patch.tags = tags
                        if (Object.keys(patch).length) onSave(draft.id, patch)
                        setEditing(null)
                      }}
                    >
                      <Save size={15} />
                    </IconButton>
                    <IconButton label="Cancel" onClick={() => setEditing(null)}>
                      <X size={15} />
                    </IconButton>
                  </>
                ) : (
                  <IconButton
                    label="Edit caption, description and tags"
                    onClick={() => {
                      setEditing(draft.id)
                      setDraftTitle(draft.title)
                      setDraftDescription(draft.description || '')
                      setDraftTags((draft.tags || []).join(', '))
                    }}
                  >
                    <Pencil size={15} />
                  </IconButton>
                )}
                <button
                  type="button"
                  onClick={() => onPublish(draft.id)}
                  disabled={busy === `publish:${draft.id}`}
                  className="h-8 rounded-full bg-emerald-600 px-3 text-[11.5px] font-semibold text-white disabled:opacity-50"
                >
                  {busy === `publish:${draft.id}` ? 'Publishing…' : 'Publish'}
                </button>
                <IconButton label="Discard" onClick={() => onDiscard(draft.id)} danger>
                  <Trash2 size={15} />
                </IconButton>
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

function IconButton({
  label,
  onClick,
  children,
  danger = false,
}: {
  label: string
  onClick: () => void
  children: React.ReactNode
  danger?: boolean
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      aria-label={label}
      className={`grid h-8 w-8 place-items-center rounded-full bg-raise hover:bg-sunken ${
        danger ? 'text-red-600' : 'text-ink'
      }`}
    >
      {children}
    </button>
  )
}

/** Milliseconds until the next 00:00 West Africa Time (UTC+1 — Nigeria has no DST, so the boundary is fixed at 23:00 UTC). */
function msUntilLagosMidnight(nowMs = Date.now()): number {
  const shifted = nowMs + 3_600_000
  return 86_400_000 - (shifted % 86_400_000)
}

function formatCountdown(ms: number): string {
  const totalMinutes = Math.max(0, Math.floor(ms / 60_000))
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  return `${hours}h ${String(minutes).padStart(2, '0')}m`
}

/**
 * SITE_URL as the Worker actually resolves it: the variable, what this dashboard stored,
 * or nothing. Only rendered when there is something the owner can act on, because a
 * correctly configured site should not be nagged at.
 */
function SiteLinkCard({
  site,
  busy = false,
  onLink,
}: {
  site: { site: string; source: 'variable' | 'stored' | 'unset' } | null
  busy?: boolean
  onLink?: () => void
}) {
  if (!site) return null
  const here = typeof window !== 'undefined' ? window.location.origin : ''
  const mismatch = site.source !== 'unset' && !!site.site && !!here && site.site !== here
  if (!mismatch && site.source !== 'unset') return null
  return (
    <section
      className="mt-4 rounded-2xl border border-line bg-panel p-4"
      data-site-link=""
      data-site-source={site.source}
    >
      <p className="text-[13px] font-bold text-ink">
        {site.source === 'unset'
          ? 'The bot cannot link to your site yet'
          : `The bot links to ${site.site}, not to ${here}`}
      </p>
      <p className="mt-1.5 text-[12.5px] leading-relaxed text-muted">
        {site.source === 'unset'
          ? 'SITE_URL is a Worker variable, so nothing about a domain move updates it on its own. Until the Worker knows this origin, the /admin link the bot sends the owner is plain text instead of a button.'
          : 'SITE_URL is a Worker variable and the origin stored here is a fallback. Whichever of the two you fix, the bot messages change on the next one.'}
      </p>
      {onLink && (
        <p className="mt-2.5">
          <button
            type="button"
            onClick={onLink}
            disabled={busy || !here}
            data-site-link-button=""
            className="flex h-8 items-center gap-1.5 rounded-full bg-raise px-3 text-[12px] font-semibold text-ink hover:bg-sunken disabled:opacity-50"
          >
            {busy ? <Loader2 size={13} className="animate-spin" /> : <Link size={13} />}
            Link this domain{here ? ` (${here})` : ''}
          </button>
        </p>
      )}
    </section>
  )
}

/**
 * One click, two requests: a `?fresh=1` that fills the entry, then a plain one that either
 * reads it back (`X-Edge-Cache: hit`) or does not (`miss`). Whether Cloudflare's edge cache
 * holds anything on a `*.workers.dev` hostname is not knowable from this repository — it is
 * knowable from here, and the difference decides whether the 60 s freshness is being paid
 * for by KV reads or by nothing at all.
 */
function FeedCacheCard({
  probe,
  busy = false,
  onProbe,
}: {
  probe: FeedCacheProbe | null
  busy?: boolean
  onProbe?: () => void
}) {
  const verdict = probe
    ? probe.edge === 'hit'
      ? 'The edge cache is holding: a cold instance read the entry back instead of the catalogue.'
      : probe.edge === 'off'
        ? 'Edge caching is switched off on the Worker (FEED_EDGE_CACHE=off), so every cold instance reads the catalogue once per 60 s window.'
        : probe.edge === 'unavailable'
          ? 'This runtime did not give the Worker a cache to use, so only the per-instance memo is in play.'
          : `The edge entry did not come back on the second request. Nothing is broken — the per-instance memo ` +
            `still answers ${probe.feed || 'nothing'} — but on this hostname the cold-instance saving is not being made.`
    : ''
  return (
    <section className="mt-4 rounded-2xl border border-line bg-panel p-4" data-feed-cache="" data-edge-cache={probe?.edge || 'unchecked'}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-[13px] font-bold text-ink">Feed cache</p>
        <button
          type="button"
          onClick={onProbe}
          disabled={busy}
          data-feed-cache-probe=""
          className="flex h-8 items-center gap-1.5 rounded-full bg-raise px-3 text-[12px] font-semibold text-ink hover:bg-sunken disabled:opacity-50"
        >
          {busy ? <Loader2 size={13} className="animate-spin" /> : <Gauge size={13} />}
          Check the cache
        </button>
      </div>
      {probe ? (
        <>
          <p className="mt-1.5 text-[12.5px] leading-relaxed text-muted" data-feed-cache-verdict="">
            {verdict}
          </p>
          <p className="mt-1.5 text-[11.5px] text-faint" data-feed-cache-markers="">
            instance {probe.feed || '?'} · edge {probe.edge || '?'} · {probe.cacheControl || 'no cache-control'}
            {probe.videos ? ` · ${probe.videos.toLocaleString()} clips` : ''}
          </p>
        </>
      ) : (
        <p className="mt-1.5 text-[12.5px] leading-relaxed text-muted">
          Not measured yet. The Worker answers every feed request with two headers that say which cache
          served it; this sends one bypassing request and one normal one and reads them back. Costs two
          feed requests, nothing in KV.
        </p>
      )}
    </section>
  )
}

function DailyViewsCard({
  daily,
  kvStats = null,
  busy = false,
  onSetCounting,
}: {
  daily: AdminDailyViews | null
  kvStats?: KvStats | null
  busy?: boolean
  onSetCounting?: (on: boolean) => void
}) {
  const count = daily?.count ?? 0
  const yesterday = daily?.yesterday ?? 0
  const history = daily?.history ?? []
  const max = Math.max(1, ...history.map((entry) => entry.count))
  const delta = count - yesterday
  // null = the deployed Worker predates the switch (it counted, always).
  const counting = daily?.counting ?? null
  return (
    <section
      className="mt-5 rounded-2xl border border-line bg-panel p-4"
      data-daily-views=""
      data-view-counting={counting === false ? 'off' : counting === true ? 'on' : 'unknown'}
    >
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h2 className="flex items-center gap-1.5 text-[14px] font-bold text-ink">
            <Eye size={15} className="text-brand-600" /> Views today
          </h2>
          <p className="mt-2 flex flex-wrap items-baseline gap-2">
            <span className="text-[30px] font-extrabold leading-none tracking-[-0.03em] text-ink">
              {daily ? count.toLocaleString() : '\u2014'}
            </span>
            {daily && delta !== 0 && (
              <span className={`text-[12px] font-semibold ${delta > 0 ? 'text-emerald-600' : 'text-rose-500'}`}>
                {delta > 0 ? `+${delta}` : String(delta)} vs yesterday
              </span>
            )}
          </p>
          <p className="mt-1.5 text-[12px] leading-relaxed text-muted">
            {counting === false ? (
              <>
                <span className="font-semibold text-ink">View counting is off.</span> A counted view is a KV
                write and the free plan gives 1,000 a day, so nothing is recorded per visit — the numbers above
                are the last ones taken. Every card on the site still shows a view count (a placeholder, the one
                the pages have always fallen back to).{' '}
              </>
            ) : (
              <>
                Real (deduplicated) views across every video · resets in {formatCountdown(msUntilLagosMidnight())}
                , at 12:00 AM Lagos time (WAT)
                {daily && yesterday > 0 ? ` · yesterday ${yesterday.toLocaleString()}` : ''}{' '}
              </>
            )}
          </p>
          {kvStats && (
            <p className="mt-2 text-[11.5px] leading-relaxed text-muted" data-kv-stats="">
              <span className="font-semibold text-ink">
                {(kvStats.totals?.ops ?? 0).toLocaleString()} KV operations
              </span>{' '}
              spent by this Worker instance
              {kvStats.isolateUptimeMs
                ? ` in its ${kvStats.isolateUptimeMs < 60_000 ? 'first minute' : `${Math.floor(kvStats.isolateUptimeMs / 60_000)} min`}`
                : ''}
              {kvStats.routes?.length
                ? ` · biggest: ${kvStats.routes.slice(0, 2).map((entry) => `${entry.route} (${entry.ops})`).join(', ')}`
                : ''}
              {' · '}
              <span className="text-[11px]">
                one container, not the whole account — but the shape is the answer: dashboard reads, feed reads, or a bot loop
              </span>
            </p>
          )}
          {counting !== null && onSetCounting && (
            <p className="mt-2">
              <button
                type="button"
                onClick={() => onSetCounting(counting === false)}
                disabled={busy}
                data-counting-toggle=""
                className="flex h-8 items-center gap-1.5 rounded-full bg-raise px-3 text-[12px] font-semibold text-ink hover:bg-sunken disabled:opacity-50"
              >
                {busy ? <Loader2 size={13} className="animate-spin" /> : <Eye size={13} />}
                {counting === false ? 'Turn view counting on' : 'Turn view counting off'}
              </button>
            </p>
          )}
          {!daily && (
            <p className="mt-1.5 text-[12px] leading-relaxed text-amber-600" data-daily-views-stale="">
              Nothing to read from your Worker yet — the daily buckets live in it, so this stays an em-dash
              until the current <code className="font-mono text-[11px]">worker/worker.js</code> is deployed
              (dashboard → Deploy, or <code className="font-mono text-[11px]">wrangler deploy</code> in{' '}
              <code className="font-mono text-[11px]">worker/</code>). Views count from the moment it is live.
            </p>
          )}
        </div>
        <div className="flex items-end gap-1.5" role="img" aria-label="Views per day, last seven days">
          {history.length === 0
            ? Array.from({ length: 7 }, (_, index) => (
                <span key={index} className="h-1 w-6 rounded-t bg-raise" data-daily-bar="" />
              ))
            : history.map((entry) => (
                <span
                  key={entry.day}
                  data-daily-bar=""
                  title={`${entry.day} · ${entry.count.toLocaleString()} view${entry.count === 1 ? '' : 's'}`}
                  className={`w-6 rounded-t ${entry.day === daily?.day ? 'bg-brand-600' : 'bg-brand-200'}`}
                  style={{ height: `${Math.max(3, Math.round((entry.count / max) * 44))}px` }}
                />
              ))}
        </div>
      </div>
    </section>
  )
}
