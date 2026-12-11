import { useEffect, useState } from 'react'
import { BrowserRouter, Route, Routes, useParams } from 'react-router-dom'
import App from './App'
import AgeGate from './components/AgeGate'
import ErrorBoundary from './components/ErrorBoundary'
import DirectVideoPage from './pages/DirectVideoPage'
import NotFoundPage from './pages/NotFoundPage'
import AdminPage from './pages/AdminPage'
import { deployBase } from './lib/site'
import { useSiteSettings } from './lib/settings'

/**
 * Picks the app for the URL. Exactly one router is mounted at a time.
 *
 *   /v/<id>/       own prerendered file → path router → hops to the canonical
 *                  /watch/<id>/<slug>/ in catalogue mode, stays the standalone
 *                  player in direct-link mode. It is the address every link sent
 *                  before the title joined the URL points at.
 *   /admin/        own prerendered file → path router → owner dashboard
 *   anything else (/watch/…, /browse/…, /shorts, /results) → the app's own
 *                  route table, on real paths, or the neutral 404 when the owner
 *                  has switched the site to direct-link mode
 *
 * Important: everything that can render a <Link> must live *inside* a router.
 * The age gate is therefore mounted inside each branch, not above this
 * component (it renders the wordmark, which links home).
 */
type RouteKind = 'video' | 'admin' | 'site'

function routeKind(): RouteKind {
  const base = deployBase()
  const path = window.location.pathname
  const relative = (path.startsWith(base) ? path.slice(base.length) : path).replace(/^\/+/, '')
  if (relative === 'v' || relative.startsWith('v/')) return 'video'
  if (relative === 'admin' || relative.startsWith('admin/')) return 'admin'
  // /browse/<slug>/ used to be its own branch, existing only to hop a crawler's
  // landing page into a hash route. The app answers that path directly now.
  return 'site'
}

function basename(): string {
  const base = deployBase().replace(/\/+$/, '')
  return base || '/'
}

/** How long the catalogue may wait for the mode before assuming "public". */
const MODE_WAIT_MS = 1500

/**
 * A shared /v/<id>/ link is the OLD address for a clip. In direct mode this page
 * is the experience — a player with no catalogue behind it. Once the site is
 * public the same link moves to `/watch/<id>/`, because that is the page with the
 * header, the up-next rail and the share button, and it is the URL the build
 * writes and the sitemap advertises. The title slug is appended by the watch page
 * itself once the clip's title is known: nothing here knows it, and inventing a
 * wrong one would put a stale title in the address bar.
 *
 * One-way by construction — `/watch/` never sends anyone back to `/v/`, and the
 * legacy `#/watch/` shim in main.tsx runs before anything mounts — so no redirect
 * chain is possible and a crawler is never handed two live versions of one page.
 */
function VideoRoute() {
  const { id } = useParams()
  const { mode } = useSiteSettings()

  useEffect(() => {
    if (mode === 'public' && id) {
      window.location.replace(`${deployBase()}watch/${encodeURIComponent(id)}/`)
    }
  }, [mode, id])

  if (mode === 'public') {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-surface text-[13px] text-muted" aria-busy="true">
        Opening this video on the site…
      </div>
    )
  }
  return <DirectVideoPage />
}

/** The catalogue, gated by the site mode. */
function CatalogueRoot() {
  const { mode } = useSiteSettings()
  const [waited, setWaited] = useState(false)

  useEffect(() => {
    const timer = window.setTimeout(() => setWaited(true), MODE_WAIT_MS)
    return () => window.clearTimeout(timer)
  }, [])

  // Direct mode must never flash a feed full of links, so a known 'direct'
  // wins immediately. While the mode is unknown we wait — but only briefly:
  // an unreachable Worker must not leave a permanently empty page.
  if (mode === 'direct') {
    // Link-only mode still has to play a link, and a link is now
    // `/watch/<id>/<slug>/`. So that path answers here too — with the standalone
    // player, no header, no sidebar, nothing that lists another clip.
    return (
      <Routes>
        <Route path="/watch/:id" element={<AgeGate><DirectVideoPage /></AgeGate>} />
        <Route path="/watch/:id/:slug" element={<AgeGate><DirectVideoPage /></AgeGate>} />
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    )
  }
  if (mode === null && !waited) return <div className="min-h-screen bg-surface" aria-busy="true" />
  return <AgeGate><App /></AgeGate>
}

export default function Root() {
  const kind = routeKind()

  if (kind === 'video') {
    return (
      <ErrorBoundary>
        <BrowserRouter basename={basename()}>
          <Routes>
            <Route path="/v/:id" element={<AgeGate><VideoRoute /></AgeGate>} />
            <Route path="*" element={<AgeGate><NotFoundPage /></AgeGate>} />
          </Routes>
        </BrowserRouter>
      </ErrorBoundary>
    )
  }

  if (kind === 'admin') {
    // The dashboard is owner-only and has nothing adult in it, so it is not
    // age-gated — an owner can always manage the site.
    return (
      <ErrorBoundary>
        <BrowserRouter basename={basename()}>
          <Routes>
            <Route path="/admin" element={<AdminPage />} />
            <Route path="*" element={<NotFoundPage />} />
          </Routes>
        </BrowserRouter>
      </ErrorBoundary>
    )
  }

  return (
    <ErrorBoundary>
      <BrowserRouter basename={basename()}>
        <CatalogueRoot />
      </BrowserRouter>
    </ErrorBoundary>
  )
}
