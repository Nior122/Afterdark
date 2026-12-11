/**
 * Entry point for scripts/verify-dom.cjs — mounts the real app so the DOM
 * check can assert what visitors actually get. Bundled on demand by the check.
 */
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import Root from '../src/Root'
import { msUntilNextBucket, reshuffleBucket, seededShuffle } from '../src/lib/reshuffle'
import { SettingsProvider } from '../src/lib/settings'
import { legacyHashTarget } from '../src/lib/site'
import { StoreProvider } from '../src/lib/store'
import { ThemeProvider } from '../src/lib/theme'
import {
  applyNeutralMeta,
  applyVideoMeta,
  isoDuration,
  metaDescriptionFor,
  pageTitleFor,
  videoJsonLd,
} from '../src/lib/meta'

export function mount(container: HTMLElement) {
  const root = createRoot(container)
  act(() => {
    root.render(
      <ThemeProvider>
        <SettingsProvider>
          <StoreProvider>
            <Root />
          </StoreProvider>
        </SettingsProvider>
      </ThemeProvider>,
    )
  })
  return root
}

// Used directly by scripts/verify-dom.cjs — checks exercise the same code the
// store imports, so the harness can never drift from shipped behaviour.
export { msUntilNextBucket, reshuffleBucket, seededShuffle, legacyHashTarget }

// The head the browser writes for itself. The build writes the same tags into the
// raw HTML (scripts/seo.mjs), and a page that disagrees between those two is a
// page a crawler has to choose between — so the DOM check exercises them here.
export { applyVideoMeta, applyNeutralMeta, pageTitleFor, isoDuration, videoJsonLd, metaDescriptionFor }
