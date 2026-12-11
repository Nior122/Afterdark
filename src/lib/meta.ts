import type { Video } from '../data/seed'
import { absoluteUrl, SITE_NAME, watchUrl } from './site'
import { resolveSource } from './video'

/**
 * Per-video document metadata.
 *
 * Prerendered `/v/<id>/` pages already carry these tags (scripts/prerender.mjs
 * writes them at build time). This module re-applies them in the browser so a
 * page reached another way (dev server, a link added after the build) is still
 * correct, and so the neutral fallback page can drop them again.
 */

const OG_LOCALE = 'en_US'

function longDate(addedAt?: string): string {
  const value = addedAt?.trim()
  // Feed videos carry their publish date; anything else falls back to today so
  // the required `uploadDate` is always a valid ISO timestamp.
  const parsed = value ? new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00Z` : value) : new Date()
  return Number.isNaN(parsed.getTime()) ? new Date().toISOString() : parsed.toISOString()
}

/** One-line, unique description built from the title plus the short summary. */
export function metaDescriptionFor(video: Video): string {
  const summary = (video.description ?? '')
    .split('\n')[0]
    .replace(/\s+/g, ' ')
    .trim()
  const base = summary
    ? `Watch “${video.title}” on ${SITE_NAME}.`
    : `Watch “${video.title}” on ${SITE_NAME}${video.category ? ` — ${video.category}` : ''}.`
  const text = summary ? `${base} ${summary}` : base
  return text.length > 158 ? `${text.slice(0, 155).trimEnd()}…` : text
}

/**
 * Tab title, same rule as `seoTitle` in scripts/seo.mjs: keep the brand while it
 * fits the ~60 characters a search result shows, and when it does not, drop the
 * brand rather than cut the words someone searched for. The build and the browser
 * must agree, or the same page has two titles depending on how it was loaded.
 */
export function pageTitleFor(video: Video): string {
  const plain = (video.title ?? '').trim().replace(/\s+/g, ' ')
  const full = `${plain} — ${SITE_NAME}`
  if (full.length <= 60) return full
  return plain.length <= 60 ? plain : `${plain.slice(0, 59).trimEnd()}…`
}

/** `30:59` or `1:02:03` → `PT30M59S` / `PT1H2M3S`; anything else is no duration. */
export function isoDuration(value?: string): string | undefined {
  const parts = String(value ?? '')
    .split(':')
    .map((part) => Number(part))
  if (parts.length < 2 || parts.some((part) => !Number.isFinite(part) || part < 0)) return undefined
  const [h, m, sec] = parts.length === 3 ? parts : [0, parts[0], parts[1]]
  if (!h && !m && !sec) return undefined
  return `PT${h ? `${h}H` : ''}${m ? `${m}M` : ''}${sec ? `${sec}S` : ''}`
}

/** Category first, then the clip's own tags — the build's `tagListOf`, mirrored. */
function tagListFor(video: Video): string[] {
  const tags = [video.category, ...(video.tags ?? [])]
    .map((tag) => String(tag ?? '').trim())
    .filter(Boolean)
  return [...new Set(tags)]
}

/** schema.org VideoObject for a video, as a plain object. */
export function videoJsonLd(video: Video): Record<string, unknown> {
  const image = absoluteUrl(video.thumbnail)
  const pageUrl = watchUrl(video.id, video.title)
  const source = resolveSource(video.videoUrl)
  const data: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': 'VideoObject',
    name: video.title,
    description: metaDescriptionFor(video),
    thumbnailUrl: [image],
    uploadDate: longDate(video.addedAt),
    url: pageUrl,
    isFamilyFriendly: false,
    inLanguage: 'en',
    // Same fields scripts/seo.mjs writes, so the raw HTML and the rendered DOM of
    // the same page tell schema.org the same story.
    genre: video.category || undefined,
    keywords: tagListFor(video).join(', ') || undefined,
    contentRating: 'XXX',
    publisher: { '@type': 'Organization', name: SITE_NAME },
  }
  const duration = isoDuration(video.duration)
  if (duration) data.duration = duration
  // Only a real count: the seeded catalogue carries display strings like "1.2M",
  // which are not measurements and must never be published as structured data.
  const views = Number(video.views)
  if (Number.isFinite(views) && views > 0) {
    data.interactionStatistic = {
      '@type': 'InteractionCounter',
      interactionType: 'https://schema.org/WatchAction',
      userInteractionCount: views,
    }
  }
  if (source.kind === 'file') data.contentUrl = source.src
  else if (source.src) data.embedUrl = source.src
  return data
}

function upsertMeta(attribute: 'name' | 'property', key: string, content: string): void {
  let element = document.head.querySelector<HTMLMetaElement>(`meta[${attribute}="${key}"]`)
  if (!element) {
    element = document.createElement('meta')
    element.setAttribute(attribute, key)
    document.head.appendChild(element)
  }
  element.setAttribute('content', content)
}

function removeMeta(attribute: 'name' | 'property', key: string): void {
  document.head.querySelector(`meta[${attribute}="${key}"]`)?.remove()
}

function upsertCanonical(href: string): void {
  let link = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]')
  if (!link) {
    link = document.createElement('link')
    link.rel = 'canonical'
    document.head.appendChild(link)
  }
  link.href = href
}

function upsertJsonLd(video: Video): void {
  let script = document.head.querySelector<HTMLScriptElement>('script[type="application/ld+json"]')
  if (!script) {
    script = document.createElement('script')
    script.type = 'application/ld+json'
    document.head.appendChild(script)
  }
  script.textContent = JSON.stringify(videoJsonLd(video))
}

export function applyVideoMeta(video: Video): void {
  const title = pageTitleFor(video)
  const description = metaDescriptionFor(video)
  const image = absoluteUrl(video.thumbnail)
  // The canonical address carries the clip's title, which is what a search result
  // URL shows a person. Same rule as the build (videoPageUrl in scripts/seo.mjs)
  // and the same function pair as the app's own links — if these three ever
  // disagree, every video has two URLs and the prerendered one is the one nobody
  // links to.
  const canonical = watchUrl(video.id, video.title)

  document.title = title
  upsertMeta('name', 'description', description)
  upsertMeta('name', 'robots', 'index, follow, max-image-preview:large')
  upsertCanonical(canonical)

  upsertMeta('property', 'og:type', 'video.other')
  upsertMeta('property', 'og:site_name', SITE_NAME)
  upsertMeta('property', 'og:locale', OG_LOCALE)
  upsertMeta('property', 'og:title', video.title)
  upsertMeta('property', 'og:description', description)
  upsertMeta('property', 'og:image', image)
  upsertMeta('property', 'og:url', canonical)
  // The clip's own tags, so a share card and a crawler see the same words the page
  // is about (build side: buildHead writes the identical list). Rewritten whole
  // each time, because navigating between clips must not stack two videos' tags.
  document.head.querySelectorAll('meta[property="og:video:tag"]').forEach((node) => node.remove())
  for (const tag of tagListFor(video).slice(0, 12)) {
    const element = document.createElement('meta')
    element.setAttribute('property', 'og:video:tag')
    element.content = tag
    document.head.appendChild(element)
  }

  upsertMeta('name', 'twitter:card', 'summary_large_image')
  upsertMeta('name', 'twitter:title', video.title)
  upsertMeta('name', 'twitter:description', description)
  upsertMeta('name', 'twitter:image', image)
  upsertMeta('name', 'twitter:url', canonical)

  upsertJsonLd(video)
}

/** Neutral page: no indexable content, nothing pointing at a video. */
export function applyNeutralMeta(): void {
  document.title = SITE_NAME
  upsertMeta('name', 'description', `${SITE_NAME} — this page does not exist.`)
  upsertMeta('name', 'robots', 'noindex, nofollow')
  document.head.querySelector('link[rel="canonical"]')?.remove()
  for (const [attribute, key] of [
    ['property', 'og:type'],
    ['property', 'og:title'],
    ['property', 'og:description'],
    ['property', 'og:image'],
    ['property', 'og:url'],
    ['name', 'twitter:card'],
    ['name', 'twitter:title'],
    ['name', 'twitter:description'],
    ['name', 'twitter:image'],
    ['name', 'twitter:url'],
  ] as const) {
    removeMeta(attribute, key)
  }
  document.head.querySelectorAll('meta[property="og:video:tag"]').forEach((node) => node.remove())
  document.head.querySelector('script[type="application/ld+json"]')?.remove()
}
