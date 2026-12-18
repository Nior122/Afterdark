/**
 * Build-time preview cards — the image a chat app shows when a link is pasted.
 *
 * Why this file exists: a preview is only drawn BIG by WhatsApp, Telegram and
 * friends when the image itself is big and at least roughly 300×200. Below that
 * the apps drop the card to a small square thumb beside the text — which is
 * exactly what a clip coming from Telegram looks like: its video thumbnail is
 * pinned at 180×320, and the Bot API has no larger one for a video. The site's
 * grid also wants that small file, so nothing is fixed by resizing there.
 *
 * So the build composes each poster into a real card once, writes it next to the
 * pages and points `og:image` (and the sitemap's image) at it. The layout is the
 * "blurred pad" one tube sites and social platforms use: the whole frame stays
 * visible — nothing important is cropped — on a background made of the same
 * frame blown up, blurred and dimmed, so it reads as one picture, not black bars.
 *
 * The canvas follows the clip, because that is what decides how large the frame
 * looks inside the fixed-width card a chat app draws:
 *
 *   landscape / square source → 1200×630 (the ratio the apps reserve for a card)
 *   vertical source           → 1000×1000 (a tall card gets cropped by the apps;
 *                               a square shows ~2.5× more of the clip than 16:9)
 *
 * The title is NOT burned in: the apps put `og:title` under the image themselves,
 * which is where it belongs.
 *
 * `sharp` is an OPTIONAL dependency: if it is not installed (or cannot install on
 * the build host) the whole step is skipped, every page keeps its plain poster URL
 * and claims no dimensions. A missing nicety must never fail a deploy.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/** Widescreen card: the ratio WhatsApp/Telegram/Facebook reserve for a preview. */
export const WIDE_WIDTH = 1200
export const WIDE_HEIGHT = 630
/** Square card for vertical clips: biggest frame the apps will show uncropped. */
export const SQUARE_SIZE = 1000
/** Keep the file small: crawlers fetch it for every shared link. */
export const MAX_BYTES = 220_000
/** Below this in either edge, chat apps stop drawing the image large. */
export const MIN_CARD_EDGE = 300

/**
 * Grid thumb width. A card box is roughly 160-320 CSS px wide, so 320 covers a
 * 2x display; anything larger is bytes nobody sees.
 *
 * Why the build makes these at all: the Worker answers the grid's images today,
 * which means ONE WORKER REQUEST PER VISIBLE CARD — the single largest request
 * cost of a page view, and the free plan's 100,000/day is an account-wide
 * ceiling. A file under /thumbs/ is a Pages static asset instead: free,
 * unlimited, cached at the edge, and served without touching the Worker.
 */
export const THUMB_WIDTH = 320
export const THUMB_MAX_BYTES = 40_000

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._~-]{2,}$/

/** sharp is a native optional dependency — resolve it once, tolerate its absence. */
export async function loadSharp() {
  try {
    const module = await import('sharp')
    return module.default || module
  } catch {
    return null
  }
}

/** Absolute http(s)/data URL a poster can be fetched from at build time. */
function fetchable(url) {
  const raw = String(url || '')
  return /^https?:\/\//i.test(raw) || /^data:image\//i.test(raw)
}

/** Which canvas this poster should be laid out on, and its edges. */
/**
 * Pixel size straight out of the JPEG bytes, no library.
 *
 * Every claim this build makes about a card — `og:image:width`, the sitemap's
 * `<image:width>`, the "is it big enough for a chat app to draw it large" rule —
 * has to be checked against the file that will actually be served, not against
 * the size the compositor was asked for. A truncated or non-JPEG buffer returns
 * null, which callers treat as "say nothing about dimensions".
 */
export function jpegSize(bytes) {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null
  let i = 2
  while (i + 9 < bytes.length) {
    if (bytes[i] !== 0xff) { i += 1; continue }
    const marker = bytes[i + 1]
    const length = (bytes[i + 2] << 8) | bytes[i + 3]
    // SOF0..SOF15 carry the frame size; C4 (DHT), C8 (JPGA) and CC (DAC) do not.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: (bytes[i + 5] << 8) | bytes[i + 6], width: (bytes[i + 7] << 8) | bytes[i + 8] }
    }
    i += 2 + length
  }
  return null
}

/**
 * Chroma sampling straight out of the JPEG's own SOF header: "4:4:4", "4:2:2",
 * "4:2:0" — or null when the file is not a readable JPEG.
 *
 * Encoders default to 4:2:0, which throws away half the colour resolution on
 * both axes. On a photo that is invisible; on a card made of thin bright
 * letterforms over a dark field it draws a seam through the stems — the wordmark
 * arrived with a line down the middle of its "e" until this was measured. The
 * only way to know what a build shipped is to read what it shipped.
 */
export function jpegChroma(bytes) {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null
  for (let i = 2; i + 8 < bytes.length; ) {
    if (bytes[i] !== 0xff) { i += 1; continue }
    const marker = bytes[i + 1]
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      // SOF payload: precision(i+4), height(i+5), width(i+7), Nf(i+9), then
      // per component id / horizontal+vertical sampling factors / quant table.
      const components = bytes[i + 9]
      if (!components) return null
      const factors = []
      for (let c = 0; c < components; c += 1) {
        const at = i + 10 + c * 3
        if (at + 2 >= bytes.length) return null
        factors.push(bytes[at + 1])
      }
      const h = (factors[0] >> 4) & 0x0f
      const v = factors[0] & 0x0f
      if (h === 1 && v === 1) return '4:4:4'
      if (h === 2 && v === 1) return '4:2:2'
      if (h === 2 && v === 2) return '4:2:0'
      if (h === 1 && v === 2) return '4:4:0'
      if (h === 4 && v === 1) return '4:1:1'
      return `${h}:${v}`
    }
    i += 2 + ((bytes[i + 2] << 8) | bytes[i + 3])
  }
  return null
}

export function cardCanvasFor(width, height) {
  return width > height ? { width: WIDE_WIDTH, height: WIDE_HEIGHT } : { width: SQUARE_SIZE, height: SQUARE_SIZE }
}

/**
 * One poster → one card. Returns `{ bytes, width, height }`, or null when the
 * bytes are not a readable image: the caller then leaves that video's metadata on
 * its poster, which is honest and still previews — just smaller.
 */
export async function composeCard(sharp, bytes) {
  if (!bytes || !bytes.length) return null
  const meta = await sharp(bytes).metadata().catch(() => null)
  if (!meta || !meta.width || !meta.height) return null
  const { width, height } = cardCanvasFor(meta.width, meta.height)
  const background = { r: 12, g: 9, b: 14 } // the site's ink, so the pad is on-brand
  const base = sharp(bytes)
    .resize(width, height, { fit: 'cover', position: 'centre' })
    .blur(24)
    .modulate({ brightness: 0.55 })
  // The frame itself, uncropped and centred; `inside` keeps its aspect ratio. The
  // light sharpen is what keeps a 4x upscale from looking like a watercolour.
  const foreground = await sharp(bytes)
    .resize(width, height, { fit: 'inside' })
    .sharpen({ sigma: 0.6 })
    .png()
    .toBuffer()
  const composed = base.composite([{ input: foreground, gravity: 'centre' }]).flatten({ background })
  let out = await composed.jpeg({ quality: 78, progressive: true }).toBuffer()
  if (out.length > MAX_BYTES) out = await composed.jpeg({ quality: 60, progressive: true }).toBuffer()
  if (out.length > MAX_BYTES) out = await composed.resize(Math.round(width * 0.75), Math.round(height * 0.75), { fit: 'inside' }).jpeg({ quality: 58, progressive: true }).toBuffer()
  const finalMeta = await sharp(out).metadata()
  return { bytes: out, width: finalMeta.width, height: finalMeta.height }
}

/**
 * What the build must be able to forget: if this string for a video matches what
 * the previous build recorded, the card it wrote is still correct and can be
 * copied back from the CDN instead of being rebuilt from the Worker.
 *
 * The poster URL is part of it, so a re-scraped or replaced image invalidates the
 * card; so does any `updatedAt` change (a metadata repair, a re-publish).
 */
export function cardStamp(video) {
  return `${(video && video.updatedAt) || ''}|${(video && video.thumbnail) || ''}`
}

/**
 * Copy an already-built card (and its thumb) out of the live deployment.
 *
 * Why bother, when rebuilding is simpler: the poster lives behind the Worker
 * (`/api/videos/<id>/thumb.jpg`), so every card a build composes is one PAID
 * Worker request — and the build runs on every push, every publish and a nightly
 * schedule, with nobody visiting the site. Your own CDN is not: `/previews/…` and
 * `/thumbs/…` are static Pages assets, free, unlimited and fast, and
 * `public/_routes.json` already keeps them out of Pages Functions. Reusing the
 * bytes turns the build's largest autonomous request source into free ones.
 *
 * Anything less than a complete, readable answer returns false, and the caller
 * falls back to composing from the poster — so a first build, a preview
 * deployment, a renamed host or an offline CDN all behave exactly like before.
 */
export async function reuseCard({ fetchImpl, base, id, needThumb, timeoutMs = 8_000 }) {
  if (!fetchImpl || !base || !id) return null
  const urls = [`${base}/previews/${encodeURIComponent(id)}.jpg`]
  if (needThumb) urls.push(`${base}/thumbs/${encodeURIComponent(id)}.jpg`)
  const blobs = []
  for (const url of urls) {
    try {
      const response = await fetchImpl(url, {
        signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(timeoutMs) : undefined,
        headers: { Accept: 'image/*', 'User-Agent': 'afterdark-build' },
      })
      if (!response.ok) return null
      const bytes = new Uint8Array(await response.arrayBuffer())
      if (!bytes.length) return null
      blobs.push(bytes)
    } catch {
      return null
    }
  }
  return { card: blobs[0], thumb: blobs.length > 1 ? blobs[1] : null }

}

/**
 * One poster → one small grid thumb, from the SAME bytes the card was cut from,
 * so the Worker is asked for the poster exactly once per video per build no
 * matter how many files come out of it. Aspect ratio kept (the grid frames the
 * clip itself), never enlarged, and a second pass at a lower quality when the
 * first is still heavy. Returns null for anything unreadable — the caller then
 * leaves that video on the Worker's thumb, which is what happens today.
 */
export async function composeThumb(sharp, bytes, { width = THUMB_WIDTH, maxBytes = THUMB_MAX_BYTES } = {}) {
  if (!bytes || !bytes.length) return null
  const meta = await sharp(bytes).metadata().catch(() => null)
  if (!meta || !meta.width) return null
  const edge = Math.max(64, Math.min(width, meta.width))
  let out = await sharp(bytes).rotate().resize(edge).jpeg({ quality: 68, progressive: true }).toBuffer()
  if (out.length > maxBytes) {
    out = await sharp(bytes).rotate().resize(edge).jpeg({ quality: 52, progressive: true }).toBuffer()
  }
  const finalMeta = await sharp(out).metadata().catch(() => null)
  return { bytes: out, width: finalMeta?.width || edge, height: finalMeta?.height }
}

/**
 * Writes `dist/previews/<id>.jpg` (and, when `thumbDir` is given,
 * `dist/thumbs/<id>.jpg`) for every video whose poster can be read, and returns
 * `id → { path, width, height }` for the metadata to point at. The path is
 * site-relative on purpose: it follows whatever origin the page is served from.
 *
 * `concurrency` is small because the posters are other people's servers: a build
 * that hammers them looks like an attack, and gets blocked.
 */
export async function buildPreviewCards({
  sharp: sharpLib,
  videos,
  outDir,
  publicDir = '/previews',
  fetchImpl = fetch,
  concurrency = 3,
  timeoutMs = 8_000,
  deadlineMs = 90_000,
  thumbDir = null,
  thumbPublicDir = '/thumbs',
  prevCards = null,
  reuseBase = '',
  log = () => {},
} = {}) {
  const covers = new Map()
  const thumbs = []
  const stats = { made: 0, skipped: 0, thumbCount: 0, reused: 0 }
  const sharp = sharpLib || (await loadSharp())
  if (!sharp) {
    // Name the cause. An empty manifest with sharp present means the posters were
    // unreachable, which is a different fix than a missing native module.
    log('sharp is not installed — video previews keep using the source poster')
    return { covers, thumbs, ...stats, skipped: videos.length, noSharp: true }
  }

  await mkdir(outDir, { recursive: true })
  if (thumbDir) await mkdir(thumbDir, { recursive: true })
  // An id the previous build already carded can be copied from the CDN even when
  // its poster is unreachable right now — which is the normal state of a poster
  // host that is slow, rate-limiting us, or simply gone.
  const reusable = (video) => {
    const prev = prevCards && prevCards[String(video?.id || '')]
    return Boolean(
      prev && reuseBase && prev.u === cardStamp(video) && prev.w && prev.h,
    )
  }
  const queue = videos.filter(
    (video) => SAFE_ID.test(String(video?.id || '')) && (reusable(video) || fetchable(video.thumbnail)),
  )
  stats.skipped += videos.length - queue.length

  // A build must never be held hostage by somebody else's image host: past the
  // deadline the rest are skipped and the pages keep their posters. Cloudflare
  // Pages and the GitHub workflow both fail a deploy that runs too long, and a
  // missing nicety is not worth a site that stops updating.
  const deadline = Date.now() + deadlineMs
  let timedOut = 0
  let cursor = 0
  async function worker() {
    while (cursor < queue.length) {
      if (Date.now() > deadline) {
        timedOut += 1
        stats.skipped += queue.length - cursor
        cursor = queue.length
        log('preview cards stopped early: the build deadline was reached')
        return
      }
      const video = queue[cursor++]
      const id = String(video.id)
      // Reuse first: a card the last build already made is copied from the CDN,
      // which never touches the Worker.
      const prev = prevCards && prevCards[id]
      if (prev && reuseBase && prev.u === cardStamp(video) && prev.w && prev.h) {
        const copied = await reuseCard({
          fetchImpl,
          base: reuseBase,
          id,
          needThumb: Boolean(thumbDir) && prev.t === 1,
        })
        if (copied) {
          try {
            await writeFile(join(outDir, `${id}.jpg`), Buffer.from(copied.card))
            covers.set(id, { path: `${publicDir}/${id}.jpg`, width: prev.w, height: prev.h })
            stats.reused += 1
            if (copied.thumb && thumbDir) {
              await writeFile(join(thumbDir, `${id}.jpg`), Buffer.from(copied.thumb))
              thumbs.push(id)
              stats.thumbCount += 1
            }
            continue
          } catch {
            /* a write that fails is no worse than a card that was never there */
          }
        }
      }
      try {
        let response = await fetchImpl(video.thumbnail, {
          signal: AbortSignal.timeout(timeoutMs),
          headers: { Accept: 'image/*', 'User-Agent': 'afterdark-build' },
        })
        if (!response.ok) {
          // Some poster hosts refuse a build-bot user agent or a request with
          // no referer, which leaves the video with no self-hosted card and
          // its structured data pointing at a thumbnail Google also cannot
          // reach. One retry dressed as a browser from the poster's own
          // origin is the difference between a card and a GSC error.
          let referer = ''
          try { referer = `${new URL(video.thumbnail).origin}/` } catch { /* keep blank */ }
          response = await fetchImpl(video.thumbnail, {
            signal: AbortSignal.timeout(timeoutMs),
            headers: {
              Accept: 'image/avif,image/webp,image/*,*/*;q=0.8',
              'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
              ...(referer ? { Referer: referer } : {}),
            },
          })
        }
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const bytes = new Uint8Array(await response.arrayBuffer())
        const card = await composeCard(sharp, bytes)
        if (!card) throw new Error('not a readable image')
        await writeFile(join(outDir, `${id}.jpg`), card.bytes)
        covers.set(id, { path: `${publicDir}/${id}.jpg`, width: card.width, height: card.height })
        stats.made += 1
        if (thumbDir) {
          const thumb = await composeThumb(sharp, bytes)
          if (thumb) {
            await writeFile(join(thumbDir, `${id}.jpg`), thumb.bytes)
            thumbs.push(id)
            stats.thumbCount += 1
          }
        }
      } catch (error) {
        stats.skipped += 1
        log(`preview card skipped for ${id}: ${error && error.message ? error.message : error}`)
      }
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, queue.length || 1)) }, worker))
  if (timedOut) stats.timedOut = true
  return { covers, thumbs, ...stats }
}
