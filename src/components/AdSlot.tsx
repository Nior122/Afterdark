import { useEffect, useRef } from 'react'
import { useLocation } from 'react-router-dom'
import { useSiteSettings, type AdSlotName } from '../lib/settings'

/** Reserved height per slot, so an ad never shifts the layout when it arrives. */
const RESERVED_HEIGHT: Record<Exclude<AdSlotName, 'popunder'>, string> = {
  header: 'min-h-[90px]',
  native: 'min-h-[120px]',
  sidebar: 'min-h-[250px]',
  footer: 'min-h-[90px]',
  video: 'min-h-[90px]',
}

interface Props {
  slot: Exclude<AdSlotName, 'popunder'>
  className?: string
}

/**
 * One ad unit. The owner pastes raw ad code (a network's <script> or an
 * <iframe>) into the dashboard; it is injected here.
 *
 * `innerHTML` deliberately does not execute <script> tags, so each one is
 * replaced by a fresh <script> element — that is the standard way to run
 * third-party ad tags. The slot reserves its height up front (no layout shift).
 * A slot shows only when the global switch AND its own per-slot switch are on
 * and it holds code; otherwise it renders nothing — except in preview mode,
 * where every slot is drawn as a dashed outline (with its current state) and
 * no ad code executes, so placement can be checked before going live. All of
 * it comes from the runtime settings, so toggling needs no rebuild.
 */
export default function AdSlot({ slot, className = '' }: Props) {
  const { ads } = useSiteSettings()
  const active = ads.enabled && ads.slotsOn[slot]
  const hasCode = String(ads[slot] || '').trim().length > 0
  const preview = ads.preview
  const code = !preview && active ? String(ads[slot] || '').trim() : ''
  const host = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const element = host.current
    if (!element) return
    element.innerHTML = ''
    if (!code) return

    const template = document.createElement('template')
    template.innerHTML = code
    // Capture the inert scripts before they are moved into the page.
    const inert = Array.from(template.content.querySelectorAll('script'))
    element.appendChild(template.content)

    for (const old of inert) {
      const script = document.createElement('script')
      for (const attribute of Array.from(old.attributes)) {
        script.setAttribute(attribute.name, attribute.value)
      }
      script.text = old.textContent || ''
      old.replaceWith(script)
    }
  }, [code])

  if (preview) {
    return (
      <div
        className={`flex w-full max-w-full items-center justify-center rounded-xl border-2 border-dashed border-amber-400/90 bg-amber-400/10 px-3 ${RESERVED_HEIGHT[slot]} ${className}`}
        data-ad-preview={slot}
        role="note"
        aria-label={`Ad slot preview: ${slot}`}
      >
        <span className="rounded-full bg-amber-400/95 px-2.5 py-1 text-[10.5px] font-bold uppercase tracking-wide text-black">
          Ad slot · {slot} · {hasCode ? (active ? 'on' : 'off') : 'empty'}
        </span>
      </div>
    )
  }

  if (!code) return null

  return (
    <div
      className={`flex w-full max-w-full items-center justify-center overflow-hidden ${RESERVED_HEIGHT[slot]} ${className}`}
      data-ad-slot={slot}
      // 'on' = the visitor's page was told to run this slot. Anything else and the slot is
      // empty by policy, not by failure — which is the difference between a settings problem
      // and an ad network that capped this visitor. Readable in DevTools without the console.
      data-ad-state="on"
      data-ad-chars={String(code.length)}
      aria-label="Advertisement"
      role="complementary"
    >
      <div ref={host} className="w-full max-w-full overflow-hidden text-center" />
    </div>
  )
}

/**
 * Which view the global script was last given. A module variable, not component state,
 * because React StrictMode mounts every effect twice and an ad network that sees its script
 * load twice in one page view treats that as fraud.
 *
 * It used to be a plain `true` once it had fired — and on a single-page app that meant the
 * popunder ran on the visitor's first page and then never again for the rest of the visit,
 * however many clips they opened. That is the "shows once and stops" behaviour the owner ran
 * into: the ad was not being blocked, the site simply stopped asking. The rule now is one
 * arm per **opened clip**, which is what a multi-page tube site was doing with a full
 * reload per click. The network's own per-visitor cap still applies on top of this.
 */
let armedFor = ''

/** The clip this path is showing, or '' when it is not a clip page. */
function openedClip(pathname: string): string {
  const match = /^\/(?:watch|v)\/([^/]+)/.exec(pathname)
  return match ? match[1] : ''
}

/**
 * What counts as "a new view" for the global script, under each cadence. The dashboard switch
 * picks between them because the right answer depends on what the network will tolerate: an
 * ad tag that loads on every route change looks like fraud, and one that loads per document
 * looks like a broken ad on a site nobody ever reloads.
 */
/**
 * The watch page rewrites its own address to add the clip's title
 * (`/watch/<id>/` → `/watch/<id>/<slug>/`). That is the same content view under a
 * prettier URL, and a rename while someone is watching would move it again — so the
 * per-page cadence keys on the page, not on the string in the address bar.
 */
const WATCH_SLUG = /^(\/watch\/[^/]+)\/[^/]+\/?$/

function pageKey(pathname: string): string {
  const match = WATCH_SLUG.exec(pathname)
  return match ? match[1] : pathname
}

function armKeyFor(popArm: string, pathname: string): string {
  if (popArm === 'visit') return '__visit__'
  if (popArm === 'page') return pageKey(pathname)
  return openedClip(pathname) || '__visit__'
}

export function GlobalAdScript() {
  const { ads } = useSiteSettings()
  const location = useLocation()
  const code =
    !ads.preview && ads.enabled && ads.slotsOn.popunder ? String(ads.popunder || '').trim() : ''
  const armKey = armKeyFor(ads.popArm, location.pathname)

  useEffect(() => {
    if (!code) return
    // Same view (including StrictMode's second mount of it): never a second load.
    if (armedFor === armKey) return
    // Coming back off a clip to a listing is not a new content view — do not spend one.
    // (`page` cadence never reaches here: its key is the path, not '__visit__'.)
    if (armKey === '__visit__' && armedFor !== '' && armedFor !== '__visit__') return
    armedFor = armKey
    const template = document.createElement('template')
    template.innerHTML = code
    const inert = Array.from(template.content.querySelectorAll('script'))
    document.body.appendChild(template.content)
    for (const old of inert) {
      const script = document.createElement('script')
      for (const attribute of Array.from(old.attributes)) {
        script.setAttribute(attribute.name, attribute.value)
      }
      script.text = old.textContent || ''
      old.replaceWith(script)
    }
  }, [code, armKey])

  return null
}
