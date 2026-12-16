import { asset } from '../lib/asset'
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import {
  ALL_CHANNELS,
  CATEGORIES,
  knownCategories,
  RECOMMENDED_ADS,
  SEED_VIDEOS,
  TRENDING_ADS,
  type Ad,
  type Video,
} from '../data/seed'
import { fetchTelegramFeed } from './telegramFeed'
import { sortByNewest, videoAddedAt } from './catalogue'
import { msUntilNextBucket, reshuffleBucket, seededShuffle } from './reshuffle'
import { guessThumbnail, resolveSource, timeAgo } from './video'

export interface NewVideoInput {
  title: string
  videoUrl: string
  channelId: string
  /** The main row. `categories`, when given, decides it — first one is the main one. */
  category: string
  /**
   * Every browse page this clip should appear on, main row first. Optional because the
   * store's own records are the same shape as the catalogue's (`Video.categories`), and a
   * clip created before multi-category has no key at all rather than an empty one.
   */
  categories?: string[]
  duration?: string
  thumbnail?: string
  description?: string
  tags?: string[]
  protectedEmbed?: boolean
}

export interface HistoryEntry {
  id: string
  at: number
}

interface PersistedState {
  userVideos: Video[]
  watchLater: string[]
  liked: string[]
  history: HistoryEntry[]
  subscriptions: string[]
}

interface StoreValue extends PersistedState {
  /** False until the optional bot feed request has settled. */
  ready: boolean
  ads: Ad[]
  allVideos: Video[]
  addVideo: (input: NewVideoInput) => Video
  removeVideo: (id: string) => void
  updateVideo: (id: string, patch: Partial<Video>) => void
  toggleWatchLater: (id: string) => void
  toggleLike: (id: string) => void
  recordHistory: (id: string) => void
  clearHistory: () => void
  toggleSubscription: (channelId: string) => void
  isSubscribed: (channelId: string) => boolean
  getVideo: (id: string) => Video | Ad | undefined
}

const STORAGE_KEY = 'gridwatch.store.v1'

const DEFAULT_STATE: PersistedState = {
  userVideos: [],
  watchLater: SEED_VIDEOS.map((v) => v.id),
  liked: [],
  history: [],
  subscriptions: ['pov-central'],
}

function loadState(): PersistedState {
  if (typeof window === 'undefined') return DEFAULT_STATE
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return DEFAULT_STATE
    const parsed = JSON.parse(raw) as Partial<PersistedState>
    // Normalise videos saved before the adult rebrand: any category outside
    // the current adult taxonomy is moved to POV so an obsolete label cannot
    // resurface from localStorage.
    const adultCategories = new Set<string>(CATEGORIES.filter((category) => category !== 'All'))
    const userVideos = (Array.isArray(parsed.userVideos) ? parsed.userVideos : []).map((video) => {
      const primary = adultCategories.has(video.category) ? video.category : 'POV'
      // The row LIST is repaired with the main row, not left as it was saved. A clip stored before
      // the vocabulary changed (or with a name since dropped) would otherwise keep claiming browse
      // pages that no longer exist while `category` quietly says something else — and the two are
      // read by different parts of the site: the card's credit off `category`, the browse rows off
      // `categories`. `knownCategories` is the same rule the Worker and the feed use, so a stale
      // label drops out and the main row always leads.
      const rows = knownCategories([...(video.categories || []), primary])
      return { ...video, category: primary, categories: rows.length ? rows : [primary] }
    })
    // Drop saved/liked/history references to videos that no longer exist
    // (e.g. catalogue entries removed from seed.ts), so returning browsers
    // do not keep ghost counts or broken collections.
    const validVideoIds = new Set(
      [...SEED_VIDEOS, ...RECOMMENDED_ADS, ...TRENDING_ADS, ...userVideos].map((v) => v.id),
    )
    const isKnownId = (id: string) => validVideoIds.has(id) || id.startsWith('tg-')
    const validChannelIds = new Set(ALL_CHANNELS.map((channel) => channel.id))
    const savedSubscriptions = Array.isArray(parsed.subscriptions)
      ? parsed.subscriptions.filter((id) => validChannelIds.has(id))
      : undefined
    return {
      userVideos,
      watchLater: Array.isArray(parsed.watchLater)
        ? parsed.watchLater.filter((id) => isKnownId(id))
        : DEFAULT_STATE.watchLater,
      liked: Array.isArray(parsed.liked)
        ? parsed.liked.filter((id) => isKnownId(id))
        : DEFAULT_STATE.liked,
      history: Array.isArray(parsed.history)
        ? parsed.history.filter((entry) => entry && isKnownId(entry.id))
        : DEFAULT_STATE.history,
      subscriptions:
        savedSubscriptions && savedSubscriptions.length > 0
          ? savedSubscriptions
          : Array.isArray(parsed.subscriptions) && parsed.subscriptions.length === 0
            ? []
            : DEFAULT_STATE.subscriptions,
    }
  } catch {
    return DEFAULT_STATE
  }
}

const StoreContext = createContext<StoreValue | null>(null)

export function StoreProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<PersistedState>(loadState)
  const [remoteVideos, setRemoteVideos] = useState<Video[]>([])

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
    } catch {
      /* storage may be unavailable — the app still works in memory */
    }
  }, [state])

  const [feedReady, setFeedReady] = useState(false)
  useEffect(() => {
    let cancelled = false
    void fetchTelegramFeed().then((videos) => {
      if (cancelled) return
      setRemoteVideos(videos)
      setFeedReady(true)
    })
    return () => {
      cancelled = true
    }
  }, [])

  const ads = useMemo(() => [...RECOMMENDED_ADS, ...TRENDING_ADS], [])
  // Catalogue rotation: the list order reshuffles on a fixed two-minute
  // window (lib/reshuffle). The bucket — not a per-visitor random — drives
  // the shuffle, so everyone sees the same order until the next boundary,
  // and an open tab flips exactly when a fresh page load would.
  const [shuffleBucket, setShuffleBucket] = useState(() => reshuffleBucket())
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    const arm = () => {
      timer = setTimeout(() => {
        setShuffleBucket(reshuffleBucket())
        arm()
      }, msUntilNextBucket())
    }
    arm()
    // A tab returning from the background re-syncs to the current window.
    const resync = () => setShuffleBucket(reshuffleBucket())
    document.addEventListener('visibilitychange', resync)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', resync)
    }
  }, [])
  const allVideos = useMemo(() => {
    const seen = new Set<string>()
    const merged: Video[] = []
    for (const video of [...state.userVideos, ...remoteVideos, ...SEED_VIDEOS]) {
      if (seen.has(video.id)) continue
      seen.add(video.id)
      merged.push(video)
    }
    const ordered = sortByNewest(merged).map((video) => {
      const timestamp = videoAddedAt(video)
      return timestamp === null ? video : { ...video, publishedAt: timeAgo(timestamp) }
    })
    return seededShuffle(ordered, shuffleBucket)
  }, [state.userVideos, remoteVideos, shuffleBucket])

  const addVideo = useCallback((input: NewVideoInput) => {
    const source = resolveSource(input.videoUrl)
    const id = `u-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
    const video: Video = {
      id,
      title: input.title.trim() || 'Untitled video',
      videoUrl: input.videoUrl.trim(),
      thumbnail:
        input.thumbnail?.trim() ||
        source.poster ||
        guessThumbnail(input.videoUrl) ||
        asset("/thumbnails/placeholder.svg"),
      duration: input.duration?.trim() || '—',
      views: '', // no fabricated count: see lib/video.ts viewsRank
      publishedAt: 'Just now',
      addedAt: new Date().toISOString(),
      channelId: input.channelId,
      category: input.category,
      // Kept in step with `category` rather than left undefined: this record is what the
      // browse pages and the sitemap are built from for as long as it lives in this browser.
      categories: input.categories?.length ? input.categories : [input.category],
      description: input.description?.trim() || undefined,
      tags: input.tags?.map((tag) => tag.trim()).filter(Boolean),
      // Generic and Telegram embeds are click-shielded by default so their
      // internal title/logo links cannot take viewers off AmateurBae.
      protectedEmbed:
        input.protectedEmbed ?? (source.kind === 'embed' || source.kind === 'telegram'),
    }
    setState((prev) => ({ ...prev, userVideos: [video, ...prev.userVideos] }))
    return video
  }, [])

  const removeVideo = useCallback((id: string) => {
    setState((prev) => ({
      ...prev,
      userVideos: prev.userVideos.filter((v) => v.id !== id),
      watchLater: prev.watchLater.filter((v) => v !== id),
      liked: prev.liked.filter((v) => v !== id),
      history: prev.history.filter((h) => h.id !== id),
    }))
  }, [])

  const updateVideo = useCallback((id: string, patch: Partial<Video>) => {
    setState((prev) => ({
      ...prev,
      userVideos: prev.userVideos.map((v) => (v.id === id ? { ...v, ...patch } : v)),
    }))
  }, [])

  const toggleWatchLater = useCallback((id: string) => {
    setState((prev) => ({
      ...prev,
      watchLater: prev.watchLater.includes(id)
        ? prev.watchLater.filter((v) => v !== id)
        : [id, ...prev.watchLater],
    }))
  }, [])

  const toggleLike = useCallback((id: string) => {
    setState((prev) => ({
      ...prev,
      liked: prev.liked.includes(id)
        ? prev.liked.filter((v) => v !== id)
        : [id, ...prev.liked],
    }))
  }, [])

  const recordHistory = useCallback((id: string) => {
    setState((prev) => {
      const next = prev.history.filter((h) => h.id !== id)
      return { ...prev, history: [{ id, at: Date.now() }, ...next].slice(0, 60) }
    })
  }, [])

  const clearHistory = useCallback(() => {
    setState((prev) => ({ ...prev, history: [] }))
  }, [])

  const toggleSubscription = useCallback((channelId: string) => {
    setState((prev) => ({
      ...prev,
      subscriptions: prev.subscriptions.includes(channelId)
        ? prev.subscriptions.filter((c) => c !== channelId)
        : [...prev.subscriptions, channelId],
    }))
  }, [])

  const isSubscribed = useCallback(
    (channelId: string) => state.subscriptions.includes(channelId),
    [state.subscriptions],
  )

  const getVideo = useCallback(
    (id: string) => allVideos.find((v) => v.id === id) ?? ads.find((a) => a.id === id),
    [allVideos, ads],
  )

  const value = useMemo<StoreValue>(
    () => ({
      ...state,
      ready: feedReady,
      ads,
      allVideos,
      addVideo,
      removeVideo,
      updateVideo,
      toggleWatchLater,
      toggleLike,
      recordHistory,
      clearHistory,
      toggleSubscription,
      isSubscribed,
      getVideo,
    }),
    [
      state,
      ads,
      allVideos,
      addVideo,
      removeVideo,
      updateVideo,
      toggleWatchLater,
      toggleLike,
      recordHistory,
      clearHistory,
      toggleSubscription,
      isSubscribed,
      getVideo,
      feedReady,
    ],
  )

  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>
}

export function useStore(): StoreValue {
  const ctx = useContext(StoreContext)
  if (!ctx) throw new Error('useStore must be used inside <StoreProvider>')
  return ctx
}
