
import { watchPath } from '../lib/site'
import { asset } from '../lib/asset'
import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { Check, Film, Image as ImageIcon, Link2, Loader2, X } from 'lucide-react'
import CategorySelect from './CategorySelect'
import { useEscape } from '../lib/hooks'
import { useStore } from '../lib/store'
import { fetchTelegramPoster, guessThumbnail, parseDuration, resolveSource, telegramPost } from '../lib/video'

interface CreateModalProps {
  open: boolean
  onClose: () => void
}

// The category vocabulary lives in the picker (components/CategorySelect.tsx), which reads
// it from the same seed the browse pages and the Worker do — this dialog used to keep its own
// copy of that list in a <select>, and a select is why a clip could only ever have one row.

export default function CreateModal({ open, onClose }: CreateModalProps) {
  const { addVideo } = useStore()
  const navigate = useNavigate()

  const [videoUrl, setVideoUrl] = useState('')
  const [title, setTitle] = useState('')
  const [thumbnail, setThumbnail] = useState('')
  const [duration, setDuration] = useState('')
  // The rows this clip will be filed under, main row first. `categories[0]` is what the
  // card credits an uploader with, so the order is the owner's decision, not a detail.
  const [categories, setCategories] = useState<string[]>(['POV'])
  const [error, setError] = useState('')
  const [fetching, setFetching] = useState(false)
  const [fetchedPoster, setFetchedPoster] = useState('')

  const source = useMemo(() => resolveSource(videoUrl), [videoUrl])
  const previewThumb =
    thumbnail.trim() || fetchedPoster || source.poster || guessThumbnail(videoUrl) || asset('/thumbnails/placeholder.svg')

  useEscape(onClose, open)

  useEffect(() => {
    if (!open) return
    const original = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = original
    }
  }, [open])

  useEffect(() => {
    if (!open) {
      setVideoUrl('')
      setTitle('')
      setThumbnail('')
      setDuration('')
      setCategories(['POV'])
      setError('')
      setFetchedPoster('')
    }
  }, [open])

  /**
   * Auto-detect the real thumbnail for public Telegram posts: when the pasted
   * link resolves to a post, look up its poster image and use it for the
   * preview (and therefore the saved video) unless a custom thumbnail is set.
   */
  const telegramPath = useMemo(() => telegramPost(videoUrl)?.postPath ?? null, [videoUrl])
  useEffect(() => {
    setFetchedPoster('')
    if (!open || !telegramPath) return
    let cancelled = false
    const timer = window.setTimeout(() => {
      void fetchTelegramPoster(`https://t.me/${telegramPath}`).then((poster) => {
        if (!cancelled && poster) setFetchedPoster(poster)
      })
    }, 500)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [open, telegramPath])

  /** Best-effort title autofill for YouTube links (no key, no storage). */
  async function lookupMetadata() {
    const raw = videoUrl.trim()
    if (!raw || title) return
    if (source.kind !== 'youtube') return
    setFetching(true)
    try {
      const response = await fetch(`https://noembed.com/embed?url=${encodeURIComponent(raw)}`)
      const data = (await response.json()) as { title?: string }
      if (data.title) setTitle(data.title)
    } catch {
      /* offline or blocked — the user can type the title */
    } finally {
      setFetching(false)
    }
  }

  if (!open) return null

  function submit(event: FormEvent) {
    event.preventDefault()
    const rawUrl = videoUrl.trim()

    if (!rawUrl) {
      setError('Paste a video link to continue.')
      return
    }
    let valid = false
    try {
      const parsed = new URL(rawUrl)
      valid = parsed.protocol === 'http:' || parsed.protocol === 'https:'
    } catch {
      valid = false
    }
    if (!valid) {
      setError('That does not look like a valid URL. It should start with http:// or https://')
      return
    }
    if (!title.trim()) {
      setError('Give your video a title.')
      return
    }

    const created = addVideo({
      title,
      videoUrl: rawUrl,
      channelId: '',
      category: categories[0],
      categories,
      duration: parseDuration(duration) ?? duration.trim() ?? '',
      thumbnail: previewThumb,
    })

    onClose()
    navigate(watchPath(created.id, created.title))
  }

  return (
    <div className="fixed inset-0 z-[60] flex items-end justify-center bg-black/50 p-0 backdrop-blur-[2px] sm:items-center sm:p-6">
      <button type="button" className="absolute inset-0 cursor-default" onClick={onClose} aria-label="Close dialog" />

      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="create-title"
        className="relative z-10 max-h-[92vh] w-full max-w-[600px] overflow-y-auto rounded-t-2xl bg-surface shadow-[0_30px_80px_-20px_rgba(0,0,0,0.45)] dark:bg-panel dark:shadow-[0_30px_80px_-20px_rgba(0,0,0,0.85)] sm:rounded-2xl"
      >
        <div className="flex items-center justify-between border-b border-line px-5 py-4 sm:px-6">
          <div>
            <h2 id="create-title" className="text-[17px] font-bold tracking-[-0.01em]">
              Add a video
            </h2>
            <p className="text-[12.5px] text-muted">Paste an adult video link — no upload or storage needed.</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="grid h-9 w-9 place-items-center rounded-full text-muted transition hover:bg-raise hover:text-ink"
            aria-label="Close"
          >
            <X size={20} />
          </button>
        </div>

        <form onSubmit={submit} className="px-5 pb-6 pt-5 sm:px-6">
          <div className="flex gap-3 rounded-xl border border-line bg-panel p-3">
            <div className="relative aspect-video w-[132px] shrink-0 overflow-hidden rounded-lg bg-field">
              <img src={previewThumb} alt="" className="h-full w-full object-cover" />
              {duration && (
                <span className="absolute bottom-1 right-1 rounded bg-black/80 px-1 py-[2px] text-[10px] font-semibold text-white">
                  {parseDuration(duration) ?? duration}
                </span>
              )}
            </div>
            <div className="min-w-0 flex-1 py-0.5">
              <p className="line-clamp-2 text-[13.5px] font-semibold leading-snug text-ink">
                {title.trim() || 'Your video title appears here'}
              </p>
              <p className="mt-1.5 text-[11.5px] font-medium text-brand-600">
                {source.kind === 'youtube'
                  ? 'YouTube link detected'
                  : source.kind === 'vimeo'
                    ? 'Vimeo link detected'
                    : source.kind === 'file'
                      ? 'Direct video file detected'
                      : source.kind === 'telegram'
                        ? 'Public Telegram post detected'
                        : source.kind === 'embed'
                        ? 'Embeddable player detected'
                        : source.kind === 'page'
                          ? 'External page link'
                          : 'Waiting for a link…'}
              </p>
            </div>
          </div>

          <div className="mt-5 space-y-4">
            <div>
              <label htmlFor="video-url" className="mb-1.5 flex items-center gap-1.5 text-[13px] font-semibold text-ink">
                <Link2 size={15} className="text-brand-600" />
                Video URL
                <span className="text-brand-600">*</span>
              </label>
              <input
                id="video-url"
                value={videoUrl}
                onChange={(event) => {
                  setVideoUrl(event.target.value)
                  setError('')
                }}
                onBlur={() => void lookupMetadata()}
                placeholder="https://t.me/yourchannel/123 or https://example.com/embed/…"
                autoFocus
                spellCheck={false}
                className="h-11 w-full rounded-lg border border-line bg-surface px-3 text-[14px] text-ink placeholder:text-faint transition focus:border-brand-500 focus:ring-4 focus:ring-brand-100"
              />
              <p className="mt-1.5 text-[11.5px] leading-relaxed text-muted">
                Public Telegram posts, YouTube, Vimeo, direct MP4/WebM files and embed links (<code className="rounded bg-raise px-1">/embed/…</code>)
                play inline. Private Telegram and other page links only show a preview.
              </p>
            </div>

            <div>
              <label htmlFor="video-title" className="mb-1.5 flex items-center gap-1.5 text-[13px] font-semibold text-ink">
                <Film size={15} className="text-brand-600" />
                Title
                <span className="text-brand-600">*</span>
                {fetching && <Loader2 size={13} className="animate-spin text-muted" />}
              </label>
              <input
                id="video-title"
                value={title}
                onChange={(event) => {
                  setTitle(event.target.value)
                  setError('')
                }}
                placeholder="e.g. Amateur POV homemade video"
                className="h-11 w-full rounded-lg border border-line bg-surface px-3 text-[14px] text-ink placeholder:text-faint transition focus:border-brand-500 focus:ring-4 focus:ring-brand-100"
              />
            </div>

            <div>
              <label htmlFor="video-thumb" className="mb-1.5 flex items-center gap-1.5 text-[13px] font-semibold text-ink">
                <ImageIcon size={15} className="text-brand-600" />
                Thumbnail URL <span className="font-normal text-muted">(optional)</span>
              </label>
              <input
                id="video-thumb"
                value={thumbnail}
                onChange={(event) => setThumbnail(event.target.value)}
                placeholder="Leave empty to auto-detect"
                spellCheck={false}
                className="h-11 w-full rounded-lg border border-line bg-surface px-3 text-[14px] text-ink placeholder:text-faint transition focus:border-brand-500 focus:ring-4 focus:ring-brand-100"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <span className="mb-1.5 block text-[13px] font-semibold text-ink">
                  Categories{' '}
                  <span className="font-normal text-muted">(the first is the main one)</span>
                </span>
                {/*
                  The same chips editor the owner dashboard uses, so a clip added from a
                  link can be filed in more than one browse row at the moment it is created
                  instead of needing a second edit afterwards. A single <select> could only
                  ever hold one value, which is the whole reason this dialog used to need a
                  follow-up trip to /admin.
                */}
                <CategorySelect value={categories} onChange={setCategories} />
              </div>
              <div>
                <label htmlFor="video-duration" className="mb-1.5 block text-[13px] font-semibold text-ink">
                  Duration <span className="font-normal text-muted">(optional)</span>
                </label>
                <input
                  id="video-duration"
                  value={duration}
                  onChange={(event) => setDuration(event.target.value)}
                  placeholder="8:31"
                  className="h-11 w-full rounded-lg border border-line bg-surface px-3 text-[14px] text-ink placeholder:text-faint transition focus:border-brand-500 focus:ring-4 focus:ring-brand-100"
                />
              </div>
            </div>
          </div>

          {error && (
            <p className="mt-4 rounded-lg bg-red-50 px-3 py-2 text-[12.5px] font-medium text-red-600">{error}</p>
          )}

          <div className="mt-6 flex items-center justify-between gap-3 border-t border-line pt-4">
            <p className="flex items-center gap-1.5 text-[11.5px] text-muted">
              <Check size={14} className="text-emerald-600" />
              Saved in this browser only
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="h-10 rounded-full px-4 text-[13.5px] font-semibold text-ink transition hover:bg-raise"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="h-10 rounded-full bg-gradient-to-r from-brand-500 to-brand-700 px-5 text-[13.5px] font-semibold text-white shadow-[0_6px_16px_-8px_rgba(190,18,60,0.9)] transition hover:brightness-105 active:scale-[0.98]"
              >
                Add video
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  )
}
