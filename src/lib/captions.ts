/**
 * Which published clips are not worth indexing *as titled*.
 *
 * The live sitemap says why: dozens of clips carry the identical title
 * `Telegram video`, and the rest `IMG 5365`, `4`, `🥵🥵`,
 * `video 2025 03 05 10 4`. Google reads the `<title>`/`og:title` and the
 * sitemap's `<image:title>`, and when 28 URLs claim the same one it has nothing
 * to distinguish them with — the usual verdict is *Duplicate without user-selected
 * canonical* or *Discovered – currently not indexed*, and no amount of markup
 * argues with that.
 *
 * The fix is in the data, not the code: a human writes a caption per clip. This
 * module exists so the dashboard can say **which** clips need one, in the list the
 * owner already works in, and to hand back whatever the record already knows
 * (`description`, source site, date) so writing the caption does not start with
 * opening the clip.
 *
 * Deliberately absent: **invented titles.** Nothing here guesses a caption from a
 * filename, a timestamp or the thumbnail. A wrong description on an adult page is
 * worse than a plain one — it is the kind of thing that makes a crawler decide the
 * whole host is low-effort. The rule only ever flags; a person renames.
 */

/** A title that arrives with no information in it, in any of its common shapes. */
export type CaptionFlag = 'empty' | 'placeholder' | 'filename' | 'symbol-only' | 'too-short' | 'duplicate'

export interface CaptionSubject {
  id: string
  title: string
  description?: string
  site?: string | null
  sourceUrl?: string | null
  createdAt?: number | null
  addedAt?: string
}

/**
 * Whole-title strings that mean "nobody titled this". Matched exactly, after
 * normalising — never as a substring, because "Telegram video of a couple…" is a
 * real title that starts with the same two words.
 */
const PLACEHOLDERS = new Set([
  'telegram video',
  'telegram clip',
  'video',
  'clip',
  'new video',
  'untitled',
  'no title',
  'unknown',
  'test',
])

/** `IMG 5365`, `DSC_0142`, `Mov 1234`, `video 2026 11 04 15 4`, `4`, `12:34`. */
const FILENAMEISH = /^(?:img|dsc|dscn|mov|mp4|avi|mkv|vid|video|clip)[\s_.-]*[\d\s:._-]*$/i
const DIGITS_ONLY = /^[\d\s:.,_-]+$/

/** Case- and whitespace-folded, trailing punctuation dropped: what Google sees as one string. */
export function normalizeTitle(title: string): string {
  return String(title || '')
    .toLowerCase()
    .replace(/[\u2011-\u2015]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.!?]+$/, '')
}

const letters = (value: string) => (value.match(/[a-z]/gi) || []).length

/**
 * Everything wrong with this clip's title, given the whole catalogue.
 * A clean, unique title returns an empty array — most rows should not be flagged.
 */
export function captionIssues(video: CaptionSubject, all: CaptionSubject[]): CaptionFlag[] {
  const raw = String(video.title ?? '')
  const title = normalizeTitle(raw)
  const flags: CaptionFlag[] = []
  if (!title) flags.push('empty')
  else if (PLACEHOLDERS.has(title)) flags.push('placeholder')
  else if (FILENAMEISH.test(title) || DIGITS_ONLY.test(title)) flags.push('filename')
  else if (!/[a-z0-9]/i.test(title)) flags.push('symbol-only')
  else if (letters(title) < 3) flags.push('too-short')

  // A duplicate is only a problem in a list, so it needs the whole set — and it
  // is reported on top of whatever else is wrong, because "Telegram video" ×28 is
  // both a placeholder AND a collision, and the owner should see one row per clip.
  if (title) {
    const clash = all.reduce((count, other) => (normalizeTitle(other.title) === title ? count + 1 : count), 0)
    if (clash > 1) flags.push('duplicate')
  }
  return flags
}

export function needsCaption(video: CaptionSubject, all: CaptionSubject[]): boolean {
  return captionIssues(video, all).length > 0
}

/**
 * One line the owner can read instead of the clip: why this row is flagged, in
 * the order that matters (the collision count first, because that is the number
 * that changes as they work the list).
 */
export function captionReason(video: CaptionSubject, all: CaptionSubject[], flags = captionIssues(video, all)): string {
  if (!flags.length) return ''
  const parts: string[] = []
  for (const flag of flags) {
    if (flag === 'duplicate') {
      const clash = all.reduce((count, other) => (normalizeTitle(other.title) === normalizeTitle(video.title) ? count + 1 : count), 0)
      parts.push(`same title as ${clash - 1} other${clash - 1 === 1 ? '' : 's'}`)
    } else if (flag === 'empty') parts.push('no title at all')
    else if (flag === 'placeholder') parts.push('placeholder title')
    else if (flag === 'filename') parts.push('looks like a filename')
    else if (flag === 'symbol-only') parts.push('only symbols')
    else if (flag === 'too-short') parts.push('too short to rank')
  }
  return parts.join(' · ')
}

const BOILERPLATE = /the source did not provide|described by the submitter as ai-generated/i

/**
 * What this clip already says about itself, minus the sentences the importer
 * writes when there was nothing to say. Empty string means the owner genuinely
 * has to look at the clip.
 */
export function captionHint(video: CaptionSubject): string {
  const description = String(video.description || '').trim()
  if (description && !BOILERPLATE.test(description)) return description
  const site = String(video.site || '').replace(/^www\./, '')
  const when = videoDate(video)
  const tail = [site, when].filter(Boolean).join(' · ')
  return tail ? `Source: ${tail}` : ''
}

function videoDate(video: CaptionSubject): string {
  const at = video.createdAt ?? (video.addedAt ? Date.parse(video.addedAt) : NaN)
  if (!Number.isFinite(at)) return ''
  return new Date(at).toISOString().slice(0, 10)
}

/** How many clips in the list need a caption — the dashboard's chip count. */
export function captionBacklog(all: CaptionSubject[]): number {
  return all.reduce((count, video) => (needsCaption(video, all) ? count + 1 : count), 0)
}
