/**
 * Public location of this deployment.
 *
 * `VITE_SITE_URL` is baked in at build time (Cloudflare Pages / GitHub Actions
 * environment variable) and is the single source of truth for canonical URLs,
 * Open Graph tags, the sitemap and robots.txt. It may include a sub-path, e.g.
 * `https://nior122.github.io/Faceverify` — no trailing slash.
 *
 * Unset, the app falls back to the current GitHub Pages location (the repo was
 * renamed from Faceverify to Afterdark) or, on localhost, to the local origin.
 */
const DEFAULT_SITE_URL = 'https://nior122.github.io/Afterdark'

const configured = ((import.meta.env.VITE_SITE_URL as string | undefined) ?? '').trim()

const isLocalHost =
  typeof window !== 'undefined' &&
  /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])$/i.test(window.location.hostname)

export const SITE_URL = (configured || (isLocalHost ? window.location.origin : DEFAULT_SITE_URL)).replace(
  /\/+$/,
  '',
)

/**
 * The site's visible name: the wordmark, the `<title>` suffix, the OG site name, the JSON-LD
 * `WebSite.name`, the hashtag the watch page prints. It is deliberately ONE string — this repo used
 * to carry the brand in eleven places, which is how a rename becomes a half-done job.
 *
 * Two things it is NOT, both on purpose:
 *   · the browser storage keys stay `afterdark.*` (src/lib/admin.ts, age.ts, settings.tsx,
 *     theme.tsx, views.ts, telegramFeed.ts). Renaming those resets every visitor's 18+ answer and
 *     theme and logs the owner out of the dashboard, for no SEO benefit whatsoever.
 *   · the avatar/uploader hash seeds stay 'afterdark' (src/lib/avatars.ts:216, :256 and
 *     src/lib/uploader.ts:26). They pick a channel's avatar and page by hashing the seed with the
 *     video id — change the seed and every clip on the site silently changes face and channel.
 * `scripts/verify.mjs` asserts both, so a future find-and-replace cannot do it quietly.
 */
export const SITE_NAME = 'AmateurBae'

/** The brand as a hashtag: `#amateurbae`. Same source of truth as SITE_NAME. */
export const SITE_HASHTAG = SITE_NAME.toLowerCase().replace(/[^a-z0-9]/g, '')

/**
 * Names this site used before 2026-12-13. They are not typos to delete: clips published while the
 * brand was AfterDark carry it inside their stored description ("… Added to AfterDark."), and the
 * Worker rewrites that on the way out. This is the same rule for the browser, because `/api/videos`
 * is cached at Cloudflare's edge and the live Worker is whatever was pasted last — so an old name can
 * still arrive here, and it has no business being printed on a page after the rename.
 */
export const LEGACY_SITE_NAMES = ['AfterDark', 'Afterdark'] as const

/** Replace retired brand names with the current one. Idempotent; leaves other text exactly alone. */
export function brandText(text: string | undefined): string {
  let out = text || ''
  for (const legacy of LEGACY_SITE_NAMES) out = out.split(legacy).join(SITE_NAME)
  return out
}

/**
 * Words for the URL, from a clip's title. Mirrored by `videoSlug()` in
 * scripts/seo.mjs (the build cannot import from src/) and `verify.mjs` pins the
 * two against the same vectors, because a slug that differs between the build and
 * the browser means every prerendered page sits at a URL the app would never
 * generate — a duplicate URL for every clip, silently.
 *
 * Rules: lowercase, accents folded, anything that is not a letter or digit
 * becomes a single hyphen, no leading/trailing hyphen, at most 64 characters cut
 * on a word boundary. Titles here are AI captions and full of punctuation, so
 * the collapse is doing real work: `A woman shares an intimate moment — on a bed`
 * → `a-woman-shares-an-intimate-moment-on-a-bed`.
 */
export function slugify(title: string): string {
  const words = String(title || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  if (words.length <= SLUG_MAX) return words
  const cut = words.slice(0, SLUG_MAX)
  const back = cut.lastIndexOf('-')
  return (back > 24 ? cut.slice(0, back) : cut).replace(/-+$/g, '')
}

const SLUG_MAX = 64

/**
 * The canonical path of a video: `/watch/<id>/<slug>/`.
 *
 * The id leads for two reasons. Every link already sent out (Telegram posts,
 * bookmarks, chat history) is a `/watch/<id>` or `/v/<id>` URL, and a title is
 * not stable — a caption is regenerated, the owner renames a clip, and the URL
 * must not then 404. With the id first the slug is decoration: any slug, or
 * none, reaches the same clip, and the page rewrites its own address bar to the
 * current title (see `useCanonicalSlug` in WatchPage).
 */
export function watchPath(id: string, title = ''): string {
  const base = `/watch/${encodeURIComponent(id)}/`
  const slug = slugify(title)
  return slug ? `${base}${slug}/` : base
}

/** Absolute canonical URL of a video. */
export function watchUrl(id: string, title = ''): string {
  return `${SITE_URL}${watchPath(id, title)}`
}

/**
 * Legacy standalone path, still served: `/v/<id>/`.
 *
 * Every link the bot posted before the title entered the URL points here, and
 * the prerendered file for it is what those old shares unfurl with. It is an
 * alias now — its `rel=canonical` names the watch URL — never the other way
 * round, so nothing in the site asks for `/v/` any more.
 */
export function videoPath(id: string): string {
  return `/v/${encodeURIComponent(id)}/`
}

function normalisePath(path: string): string {
  return path.replace(/^(\.\/)+/, '').replace(/^\/+/, '')
}

/** Absolute URL for a site path (`/v/abc/`) or a public asset (`thumbnails/x.svg`). */
export function absoluteUrl(path: string): string {
  if (/^(https?:)?\/\//i.test(path) || path.startsWith('data:')) return path
  return `${SITE_URL}/${normalisePath(path)}`
}

/** Absolute URL of a video's own page. Alias shape — prefer `watchUrl`. */
export function videoUrl(id: string): string {
  return `${SITE_URL}${videoPath(id)}`
}

/**
 * The link to hand to another person: the clip's canonical page,
 * `/watch/<id>/<slug>/`, on the host the visitor is actually using and under the
 * deployment's sub-path.
 *
 * This URL previews. Chat bots (WhatsApp, Telegram, iMessage, Discord, Facebook)
 * never run JavaScript, so a card needs `<meta property="og:*">` in the raw HTML —
 * which is why scripts/prerender.mjs writes a real file at this exact path (and
 * why the slug has to come from the same `slugify` the build uses: a link to
 * `/watch/<id>/wrong-slug/` is a different document to a crawler).
 *
 * SITE_URL is not used here on purpose: it is baked at build time and can name a
 * different host, or a stale one, while the visitor is clearly reading the site
 * from this origin.
 */
export function shareUrl(id: string, title = ''): string {
  if (typeof window === 'undefined') return watchUrl(id, title)
  return `${window.location.origin}${deployBase()}${watchPath(id, title).replace(/^\/+/, '')}`
}

/**
 * Where a link from before the clean-URL change has to go, or '' when this URL is
 * not an old app route.
 *
 * `example.com/#/watch/tg-1` cannot be left to the router: a BrowserRouter ignores
 * the fragment, so the visitor would read the home grid at what looks like a broken
 * link. The rewrite happens in main.tsx before anything mounts. A fragment that is
 * not a path (`#top`, a player's `#t=40`) is left exactly as it is.
 */
export function legacyHashTarget(hash: string, base = '/'): string {
  const match = /^#(\/[^?#]*)(\?[^#]*)?$/.exec(String(hash || ''))
  if (!match) return ''
  const path = match[1].replace(/^\/+/, '').replace(/\/+$/, '')
  if (!path) return ''
  return `${base}${path}/${match[2] || ''}`
}

/**
 * Directory the app is mounted at: `/` at a domain root, `/Afterdark/` on
 * GitHub Pages. Taken from the `<base href>` the prerender step injects (which
 * is derived from VITE_SITE_URL), falling back to Vite's BASE_URL.
 */
export function deployBase(): string {
  if (typeof document !== 'undefined') {
    const tag = document.querySelector('base')?.getAttribute('href')
    if (tag) {
      try {
        const path = new URL(tag, window.location.origin).pathname
        return path.endsWith('/') ? path : `${path}/`
      } catch {
        /* fall through to BASE_URL */
      }
    }
  }
  const base = import.meta.env.BASE_URL || '/'
  return base.endsWith('/') ? base : `${base}/`
}

/** Path of the admin dashboard on this deployment. */
export function adminPath(): string {
  return `${deployBase()}admin/`
}
