/**
 * The consent signal for the Google Tag.
 *
 * The container itself is pasted in `index.html` — deliberately, and not because the earlier
 * runtime-loading idea was wrong. It was undetectable: Google's "test installation" check loads the
 * document and never clicks the 18+ gate, so a tag that waits for a click might as well not be
 * installed, and the same applies to every tool that reads HTML without running JavaScript.
 *
 * So the gate moved down a layer, to where Google designed it to sit. The paste in the head sets
 * `gtag('consent', 'default', { analytics_storage: 'denied', ad_storage: 'denied' })`, which means the
 * container loads but starts with measurement switched off; this module is what switches it on, and it
 * is called only once the visitor has answered "I am 18 or older". Loading a script and measuring a
 * person are two different requests to Google, and only the second one needs the answer.
 *
 * The dashboard is not part of any of this: `scripts/prerender.mjs` removes the whole tag block from
 * the admin document, so `/admin/` has no container to grant in the first place.
 */

/**
 * Tell Google this visitor confirmed they are an adult.
 *
 * Called from the age gate's effect, which runs for a returning visitor on mount, for a new visitor on
 * the tap, and again if another tab answers the gate — so this has to be safe to call more than once.
 * Consent updates are idempotent by design (they set state, they do not count events), which is why
 * there is no single-flight flag here: suppressing a repeat could leave a page that never grants.
 *
 * Both call shapes are handled because the paste and this module are independent: `gtag()` exists when
 * the container script ran, and when an extension blocked it the queue is still the right place to
 * write — a blocked `googletagmanager.com` means no measurement either way, and nothing here may throw.
 */
export function grantAnalyticsConsent(): void {
  if (typeof window === 'undefined' || !window.document) return
  const w = window as Window & {
    gtag?: (...args: unknown[]) => void
    dataLayer?: unknown[]
  }
  if (typeof w.gtag === 'function') {
    w.gtag('consent', 'update', { analytics_storage: 'granted' })
    return
  }
  w.dataLayer = w.dataLayer || []
  w.dataLayer.push(['consent', 'update', { analytics_storage: 'granted' }])
}
