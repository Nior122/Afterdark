import { Link, useInRouterContext } from 'react-router-dom'
import { asset } from '../lib/asset'
import { SITE_NAME } from '../lib/site'

/**
 * The brand, as the owner drew it.
 *
 * Until now this component *was* the wordmark: a gradient tile with a play triangle, and the site
 * name set in Inter 800. The artwork replaces both — `public/logo.png` for the full banner,
 * `public/logo-mark.png` (the figure alone) where a banner will not fit.
 *
 * The black plate behind it is load-bearing, not styling. The wordmark's letters are pure white on a
 * transparent background, and the site follows the visitor's OS theme, so a light-mode header is
 * `bg-surface`: white. On white, "Amateur" and ".com" are invisible and the header reads "Bae". The
 * plate is why the artwork can be used as-is in both themes, and it matches how the logo is
 * presented everywhere else — the browser tab and the home-screen icon have the same field baked in,
 * because those are drawn by software that never runs this CSS (`scripts/make-logo-assets.mjs`).
 *
 * It is a link home, but it is also used by the age gate, which renders *before* any router exists —
 * so it must survive having no router around it. Rendering a <Link> outside a router throws and
 * blanks the page (that was a real bug), hence the context check.
 */
const PLATE = 'flex shrink-0 items-center justify-center overflow-hidden rounded-xl bg-black'
const ARTWORK = 'h-full w-auto max-w-full object-contain'

export default function BrandLogo({ compact = false }: { compact?: boolean }) {
  const inRouter = useInRouterContext()
  const className = 'flex shrink-0 items-center gap-2 rounded-lg outline-offset-4'
  const content = (
    <>
      <span className={compact ? `${PLATE} h-9 w-9 p-1` : `${PLATE} h-10 px-1.5 py-1`}>
        <img
          src={asset(compact ? '/logo-mark.png' : '/logo.png')}
          alt={SITE_NAME}
          width={compact ? 320 : 900}
          height={compact ? 320 : 280}
          className={ARTWORK}
          draggable={false}
        />
      </span>
      {!compact && (
        <span className="rounded-md bg-brand-600 px-1.5 py-1 text-[10px] font-extrabold leading-none tracking-normal text-white">
          18+
        </span>
      )}
    </>
  )

  if (!inRouter) {
    // No router yet (age gate): a plain, non-clickable brand is correct — there is nowhere to
    // navigate to before the gate is passed.
    return (
      <span className={className} aria-label={SITE_NAME}>
        {content}
      </span>
    )
  }

  return (
    <Link to="/" className={className} aria-label={`${SITE_NAME} home`}>
      {content}
    </Link>
  )
}
