import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import Root from './Root'
import { legacyHashTarget } from './lib/site'
import { SettingsProvider } from './lib/settings'
import { StoreProvider } from './lib/store'
import { ThemeProvider } from './lib/theme'
import './index.css'

/**
 * Compatibility, before anything mounts.
 *
 * Two old address shapes are still in circulation:
 *   /#/watch/<id>   the catalogue's routes when they lived behind a HashRouter
 *                   (shared in Telegram, bookmarked, written into other sites)
 *   /v/<id>/        the standalone page, which is what every share button copied
 *                   until the title entered the URL
 *
 * The first is rewritten here to the clean path. It cannot be left to the router:
 * a BrowserRouter ignores the fragment, so a link like `example.com/#/watch/abc`
 * would land on the home grid and read as a broken site.
 *
 * The second is NOT rewritten here, on purpose. `/v/<id>/` has its own
 * prerendered file, and what it should become depends on the site mode, which
 * this module cannot know before the settings have been read — Root.tsx's
 * VideoRoute does that hop once the mode is known, and only in public mode.
 *
 * A fragment that is not a path (`#top`, a player timestamp) is left alone.
 */
const legacyTarget = legacyHashTarget(
  window.location.hash,
  import.meta.env.BASE_URL || '/',
)
if (legacyTarget) window.location.replace(legacyTarget)

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ThemeProvider>
      <SettingsProvider>
        <StoreProvider>
          {/* The router (and the age gate) live inside Root: the gate renders
              the wordmark, which needs router context. */}
          <Root />
        </StoreProvider>
      </SettingsProvider>
    </ThemeProvider>
  </StrictMode>,
)
