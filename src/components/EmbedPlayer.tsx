import { useEffect, useRef, useState } from 'react'
import { LoaderCircle, Lock, LockOpen, Play } from 'lucide-react'

interface EmbedPlayerProps {
  src: string
  title: string
  poster: string
  duration?: string
  protectedEmbed?: boolean
  /** Vertical media: letterbox the poster instead of cropping the scene away. */
  isPortrait?: boolean
}

/**
 * Clean, click-shielded player for third-party embeds (e.g. `…/embed/<id>/`).
 *
 * No instructional text is rendered over the video. The protection stays,
 * invisibly:
 *
 * 1. Poster facade over a preloaded frame — the iframe loads behind our
 *    poster as soon as the page opens, so pressing play reveals an already
 *    loaded player instead of a blank/black frame while the host boots
 *    (owner-reported "blankness", 2026-12-22). The poster is opaque and
 *    covers the whole frame until activation, so the first click still can
 *    never reach (or leave through) the host player. If the viewer presses
 *    play before the frame has loaded, the poster stays up with a spinner
 *    until it has — never a blank screen.
 * 2. No sandbox attribute — free hosts (Streamtape, verified 2026-12-22)
 *    refuse to play at all ("Client blocked!") in a sandboxed frame, even
 *    with popups allowed. The cropped credit strip + invisible shield below
 *    are what keep the host's title link unclickable instead.
 * 3. Cropped credit strip — the iframe is shifted up (and made taller by the
 *    same amount) so the source player's title/"hosted by" strip sits above
 *    the visible frame, while its bottom playback controls stay aligned.
 *    An invisible shield also covers that title area so it is not clickable.
 *    The hover lock control extends the shield to the whole player.
 */
export default function EmbedPlayer({ src, title, poster, duration, isPortrait }: EmbedPlayerProps) {
  const [activated, setActivated] = useState(false)
  const [frameReady, setFrameReady] = useState(false)
  const [clicksLocked, setClicksLocked] = useState(false)
  const readyTimer = useRef<number | null>(null)

  // A new video in the same box starts covered again; its frame preloads
  // behind the poster like the first.
  useEffect(() => {
    setActivated(false)
    setFrameReady(false)
    setClicksLocked(false)
  }, [src])

  useEffect(
    () => () => {
      if (readyTimer.current !== null) window.clearTimeout(readyTimer.current)
    },
    [],
  )

  function handleFrameLoad() {
    // The host player paints its own poster a beat after the document load
    // event; holding our poster a moment longer hides that black gap.
    if (readyTimer.current !== null) window.clearTimeout(readyTimer.current)
    readyTimer.current = window.setTimeout(() => setFrameReady(true), 900)
  }

  const revealed = activated && frameReady

  return (
    <div className="group/embed absolute inset-0 overflow-hidden bg-black">
      <iframe
        src={src}
        title={title}
        onLoad={handleFrameLoad}
        // Shifted up by the height of the source player's title/credit strip
        // (and extended by the same amount) so that strip is cropped out of
        // the visible frame while the bottom controls remain aligned.
        className="absolute left-0 top-[-44px] h-[calc(100%+44px)] w-full sm:top-[-54px] sm:h-[calc(100%+54px)]"
        allow="autoplay; fullscreen; encrypted-media; picture-in-picture"
        // Origin-only referrer: free hosts check the embedding site and block
        // no-referrer frames as abuse; the full watch URL is never sent.
        referrerPolicy="strict-origin-when-cross-origin"
        allowFullScreen
      />

      {/* Invisible shield over the (cropped) title/credit area. */}
      <div
        aria-hidden="true"
        data-testid="embed-title-shield"
        className="absolute inset-x-0 top-0 z-10 h-[44px] sm:h-[54px]"
        onClick={(event) => event.preventDefault()}
        onContextMenu={(event) => event.preventDefault()}
      />

      {/* Full shield: the whole video becomes non-clickable. */}
      {clicksLocked && revealed && (
        <div
          aria-hidden="true"
          data-testid="embed-full-shield"
          className="absolute inset-0 z-10"
          onClick={(event) => event.preventDefault()}
          onContextMenu={(event) => event.preventDefault()}
        />
      )}

      {revealed && (
        <button
          type="button"
          onClick={() => setClicksLocked((locked) => !locked)}
          aria-pressed={clicksLocked}
          aria-label={clicksLocked ? 'Unlock player clicks' : 'Lock player clicks'}
          title={clicksLocked ? 'Unlock player clicks' : 'Lock player clicks'}
          className={[
            'absolute right-3 top-3 z-20 grid h-8 w-8 place-items-center rounded-full bg-black/45 text-white backdrop-blur-sm transition hover:bg-black/65 focus-visible:opacity-100',
            clicksLocked ? 'opacity-100' : 'opacity-0 group-hover/embed:opacity-100',
          ].join(' ')}
        >
          {clicksLocked ? <Lock size={14} /> : <LockOpen size={14} />}
        </button>
      )}

      {/* Poster facade: covers the preloading frame until play is pressed
          and the host player has painted, so no blank frame ever shows. */}
      {!revealed && (
        <button
          type="button"
          onClick={() => setActivated(true)}
          aria-label={`Play ${title}`}
          className="absolute inset-0 z-30 block h-full w-full bg-black"
        >
          <img
            src={poster}
            alt=""
            referrerPolicy="no-referrer"
            className={`absolute inset-0 h-full w-full ${
              isPortrait ? 'object-contain' : 'object-cover'
            }`}
          />
          <span className="absolute inset-0 flex items-center justify-center">
            <span className="grid h-16 w-16 place-items-center rounded-full bg-black/55 text-white backdrop-blur-sm transition group-hover/embed:scale-105 group-hover/embed:bg-brand-600">
              {activated ? (
                <LoaderCircle size={28} className="animate-spin" />
              ) : (
                <Play size={28} className="translate-x-[2px] fill-white" />
              )}
            </span>
          </span>

          {/* Timestamp on the facade, mirroring the card badge. */}
          {duration && duration !== '0:00' && (
            <span className="absolute bottom-2 right-2 rounded-[5px] bg-black/80 px-1.5 py-[3px] text-[11px] font-semibold leading-none text-white">
              {duration}
            </span>
          )}
        </button>
      )}
    </div>
  )
}
