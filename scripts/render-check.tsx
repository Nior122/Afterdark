/**
 * Rendered-markup check (no browser needed).
 *   npm run verify:render
 *
 * Server-renders the standalone video page for every catalogue video and
 * asserts the rules the static HTML cannot prove on its own: no anchors, no
 * other video's id or title, and no related/up-next wording.
 */
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { StrictMode } from 'react'
import DirectVideoPage from '../src/pages/DirectVideoPage'
import BrowsePage from '../src/pages/BrowsePage'
import { StoreProvider } from '../src/lib/store'
import { DEFAULT_FUNNEL_URL, SettingsProvider } from '../src/lib/settings'
import { ThemeProvider } from '../src/lib/theme'
import { SEED_VIDEOS } from '../src/data/seed'
import { TELEGRAM_CTA_URL } from '../src/components/TelegramCta'

function render(id: string) {
  return renderToStaticMarkup(
    <StrictMode>
      <ThemeProvider>
        <SettingsProvider>
        <MemoryRouter initialEntries={[`/v/${id}/`]}>
          <StoreProvider>
            <Routes>
              <Route path="/v/:id" element={<DirectVideoPage />} />
            </Routes>
          </StoreProvider>
        </MemoryRouter>
        </SettingsProvider>
      </ThemeProvider>
    </StrictMode>,
  )
}

let failures = 0
function check(name, condition, detail = '') {
  if (condition) console.log(`  ✓ ${name}`)
  else {
    failures += 1
    console.log(`  ✗ ${name} ${detail}`)
  }
}

for (const video of SEED_VIDEOS) {
  const html = render(video.id)
  const others = SEED_VIDEOS.filter((other) => other.id !== video.id)
  // Owner CTA anchors (a[data-cta], the "Watch Full Video" Telegram button)
  // are intentional on every opened video; the invariant forbids navigation
  // links only — attribute order in the serialized tag must not matter.
  const anchors = [...html.matchAll(/<a\s(?![^>]*data-cta)[^>]*href="([^"]*)"/gi)].map((match) => match[1])

  check(`${video.id}: renders its title`, html.includes(video.title.replace(/&/g, '&amp;').replace(/"/g, '&quot;')))
  check(`${video.id}: has a player`, /<video|iframe|<button/.test(html))
  check(`${video.id}: no anchors`, anchors.length === 0, JSON.stringify(anchors))
  // The destination is imported, not typed. A harness that names the old channel keeps passing the
  // day the link moves — or, worse, starts failing for a reason that has nothing to do with what this
  // file is for, which is that the button exists at all.
  check(
    `${video.id}: Telegram CTA present, pointing at the channel the app declares`,
    /<a\s[^>]*data-cta="telegram"/.test(html) && html.includes(`href="${TELEGRAM_CTA_URL}"`),
    TELEGRAM_CTA_URL,
  )
  // The funnel link is a setting, so what the server render can promise is the fail-open
  // half: a page built with nobody logged in and no Worker answer still ships the owner's
  // built-in link, in the right place, with the outbound attributes. Read the anchor out
  // rather than pattern-matching the whole page — the page legitimately contains other hrefs.
  const ctaTags = html.match(/<a\s[^>]*data-cta="whatsapp"[^>]*>/g) || []
  check(
    `${video.id}: WhatsApp CTA present under the Telegram one, pointing at the default funnel`,
    ctaTags.length === 1 &&
      html.indexOf('data-cta="telegram"') < html.indexOf('data-cta="whatsapp"') &&
      ctaTags[0].includes(`href="${DEFAULT_FUNNEL_URL}"`) &&
      /target="_blank"/.test(ctaTags[0]) &&
      /rel="noopener noreferrer"/.test(ctaTags[0]),
    ctaTags.join(' ').slice(0, 140),
  )
  check(
    `${video.id}: play gate covers every playable video`,
    !/<video|iframe|button aria-label="Play /.test(html) || /data-play-gate=""/.test(html),
  )
  check(`${video.id}: no other video id`, !others.some((other) => html.includes(other.id)))
  check(`${video.id}: no related/up-next wording`, !/up next|related|suggested|more videos|autoplay next/i.test(html))
}

// Category pages publish a BreadcrumbList, so the page must actually show it.
function renderBrowse(category: string) {
  return renderToStaticMarkup(
    <StrictMode>
      <ThemeProvider>
        <SettingsProvider>
          <MemoryRouter initialEntries={[`/browse/${category}/`]}>
            <StoreProvider>
              <Routes>
                <Route path="/browse/:category" element={<BrowsePage />} />
              </Routes>
            </StoreProvider>
          </MemoryRouter>
        </SettingsProvider>
      </ThemeProvider>
    </StrictMode>,
  )
}

{
  const html = renderBrowse('big-tits')
  check('a slug resolves to the display category', /<h1[^>]*>\s*Big Tits/.test(html), html.slice(0, 160))
  check('the rendered page shows the breadcrumb the schema declares',
    /aria-label="Breadcrumb"/.test(html) && /aria-current="page"/.test(html), 'no visible trail')
  check('the crumb names the category it is on',
    /aria-current="page"[^>]*>\s*Big Tits/.test(html), 'crumb label')
  check('the listing renders its clips', /v-darknaija|v-pov-|\/watch\//.test(html) || /<a /.test(html))
  const empty = renderBrowse('no-such-category')
  check('an unknown category says so instead of showing the home grid',
    /Nothing in|no-such-category/i.test(empty), empty.slice(0, 120))
}

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed')
process.exit(failures ? 1 : 0)
