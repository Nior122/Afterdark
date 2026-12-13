/**
 * The Google Tag (Tag Manager container), loaded by the app instead of pasted in the page.
 *
 * Three reasons this lives here rather than in `index.html`:
 *
 *   1. **It must not run before the visitor has said they are 18+.** A tag in the document head fires
 *      while the age gate is still on screen, which means Google receives a pageview for an adult page
 *      from somebody who may have been about to click "I am under 18 — leave". The gate's answer is a
 *      browser flag (`src/lib/age.ts`), so the only honest place to hang the load is after that flag is
 *      set. This is not a consent banner and does not pretend to be one: it delays tracking until the
 *      adult-visibility question is answered, which is the decision this site actually asks.
 *   2. **The dashboard is not an audience.** `/admin/` is built from the same shell, so a head-pasted
 *      tag counted the owner's own editing sessions as pageviews. `analyticsAllowed()` refuses it.
 *   3. **Exactly one copy, enforced rather than hoped.** The loader is single-flight and refuses to
 *      insert a second container when one is already in the document — so a stray paste in the
 *      template, or a call from two places in the app, cannot double-count a pageview.
 *
 * What it costs, said plainly: a visitor who never answers the gate is not counted at all, and a
 * crawler that runs no JavaScript never sees the tag. Google's own "test installation" check loads the
 * page without clicking anything, so it will report "Google tag wasn't detected" — that is the expected
 * result of gating, not a broken install. Verify the property with a DNS `TXT` record instead
 * (`docs/google-search-console.md` §2); it needs nothing from the page.
 */

import { hasAcceptedAge } from './age'
import { deployBase } from './site'

/** The container Google gave for this property. One paste, in this file. */
export const GTM_CONTAINER_ID = 'GTM-W6T6FPK6'

/**
 * Flip to `true` only if you need Google's install test to pass: it loads the tag on the gate page
 * itself, which tracks people before they have confirmed they are adults. Leave it false.
 */
export const TRACK_BEFORE_AGE_GATE = false

const TAG_NEEDLE = 'googletagmanager.com/gtm.js'

let requested = false

/**
 * The dashboard is owner-only: it has no audience and must never report a pageview. Resolved the same
 * way `src/Root.tsx` decides which tree to mount, so the two cannot disagree about what `/admin` is on
 * a sub-path deploy (the GitHub Pages build lives under `/Afterdark/`).
 */
function isDashboard(): boolean {
  const base = deployBase()
  const path = String(window.location?.pathname || '')
  const relative = (path.startsWith(base) ? path.slice(base.length) : path).replace(/^\/+/, '')
  return relative === 'admin' || relative.startsWith('admin/')
}

export function analyticsAllowed(): boolean {
  if (typeof window === 'undefined' || !window.document) return false
  if (isDashboard()) return false
  if (TRACK_BEFORE_AGE_GATE) return true
  // Storage blocked or nothing answered: not accepted, so not tracked.
  return hasAcceptedAge()
}

/**
 * Insert the container. Returns whether it actually loaded, which is also what the checks assert.
 * Safe to call from anywhere, any number of times: the first accepted call wins.
 */
export function loadGoogleTag(): boolean {
  if (requested || !analyticsAllowed()) return false
  requested = true
  const already = [...window.document.querySelectorAll('script[src]')].some((node) =>
    (node.getAttribute('src') || '').includes(TAG_NEEDLE))
  if (already) return false

  // The bootstrap has to exist before gtm.js runs, or the container finds no dataLayer to read.
  const bootstrap = window.document.createElement('script')
  bootstrap.textContent = 'window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag("js",new Date());'
  window.document.head.appendChild(bootstrap)

  const tag = window.document.createElement('script')
  tag.async = true
  tag.src = `https://www.googletagmanager.com/gtm.js?id=${GTM_CONTAINER_ID}`
  window.document.head.appendChild(tag)
  return true
}

/** Test seam: forget that the tag was loaded, so a scenario can watch the single-flight rule work. */
export function resetGoogleTagForTests(): void {
  requested = false
}
