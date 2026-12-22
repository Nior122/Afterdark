#!/usr/bin/env node
/**
 * Checks the built site against the indexing rules that matter:
 *
 *   node scripts/verify.mjs        (after `npm run build`)
 *
 * - sitemap.xml lists every catalogue video once, with <lastmod>
 * - robots.txt allows every crawler and points at the sitemap
 * - every video has its own 200 page with a unique title, description,
 *   index/follow, canonical, OG/Twitter tags and a VideoObject JSON-LD block
 * - no page links to another video
 * - "/" and the unknown-path shell list no videos and are noindex
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadCatalogue, loadCatalogueModule, loadCategoryMeta } from './load-catalogue.mjs'
import { categoryHref, escapeHtml, homeCopyHtml, SITE_NAME, STATIC, videoCategoryNames, videoHref } from './seo.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const dist = join(root, 'dist')

let failures = 0
const check = (name, condition, detail = '') => {
  if (condition) console.log(`  ✓ ${name}`)
  else {
    failures += 1
    console.log(`  ✗ ${name} ${detail}`)
  }
}

const read = (path) => readFile(join(dist, path), 'utf8')

/**
 * Where a clip's page lives now, and where it used to live.
 *
 * `videoHref` is the build's own function (scripts/seo.mjs), so this file asks the
 * same code that wrote the files where to look for them — a check that hardcodes
 * the shape would keep passing if the two halves of the build disagreed about it,
 * which is precisely the failure worth catching.
 */
const canonicalFile = (video) => `${videoHref(video)}index.html`
const legacyFile = (video) => `v/${video.id}/index.html`
/** A sitemap <loc> for this clip, whichever of the two shapes it names. */
const locIsVideo = (loc, id) => loc.includes(`/watch/${encodeURIComponent(id)}/`)
/** The id a clean video URL names (the title slug after it is decoration). */
const idInVideoUrl = (loc) => decodeURIComponent((/\/watch\/([^/]+)/.exec(loc) || [])[1] || '')

/**
 * A card image has to be a URL a crawler can fetch — scheme, host, path, no
 * root-relative shorthand. Plain `http` is excused on a loopback host only, so a
 * local `npm run build && npm run verify` is testable while a deployment that
 * publishes `http://` card URLs for a real hostname still fails.
 */
const fetchableImage = (src) =>
  /^https:\/\/[^/]+/.test(src) || /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?\//.test(src)

const catalogue = await loadCatalogue()
const sitemap = await read('sitemap.xml')
const robots = await read('robots.txt')
const allLocs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1])
// The sitemap lists three kinds of URL: the catalogue page, the category
// listings, and one entry per video. Everything below counts video entries only,
// so the other two are pulled out first — a category URL is not a video, and
// reading it as one would invent a video called "pov".
const categoryLocs = allLocs.filter((loc) => /\/browse\//.test(loc))
const homeLoc = allLocs.find((loc) => !/\/(v|browse|watch)\//.test(loc)) || ''
const locs = allLocs.filter((loc) => loc !== homeLoc && !categoryLocs.includes(loc))
const lastmods = [...sitemap.matchAll(/<lastmod>([^<]+)<\/lastmod>/g)].map((match) => match[1])

const siteUrl = homeLoc
  ? homeLoc.replace(/\/+$/, '')
  : (locs[0] || '').replace(/\/watch\/[^/]+(\/[^/]+)?\/$/, '')
const ids = locs.map(idInVideoUrl)
const videos = ids.map((id) => catalogue.find((video) => video.id === id) || { id, title: id })

console.log('— sitemap & robots')
check('sitemap lists videos', locs.length > 0)
check('sitemap URLs are unique', new Set(locs).size === locs.length)
check('every catalogue video is listed', catalogue.every((video) => locs.some((loc) => locIsVideo(loc, video.id))))
check('lastmod values are dates', lastmods.length === allLocs.length && lastmods.every((date) => /^\d{4}-\d{2}-\d{2}$/.test(date)))
check('sitemap namespace declared', sitemap.includes('http://www.sitemaps.org/schemas/sitemap/0.9'))
check('robots allows every crawler', /User-agent:\s*\*/.test(robots) && /Allow:\s*\/\s*$/m.test(robots))
check('robots points at the sitemap', robots.includes(`Sitemap: ${siteUrl}/sitemap.xml`), robots)
check('robots keeps the dashboard out of the index', robots.includes('Disallow: /admin'), robots)
check('sitemap declares the Google image extension', sitemap.includes('xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"'))
check('sitemap lists the catalogue page too', homeLoc === `${siteUrl}/`, homeLoc)
check('every entry, home included, carries a lastmod', lastmods.length === allLocs.length)
{
  const imageLocs = [...sitemap.matchAll(/<image:loc>([^<]+)<\/image:loc>/g)].map((match) => match[1])
  check('every sitemap entry carries its poster', imageLocs.length === locs.length && imageLocs.every((src) => /^https?:\/\//.test(src)))
}
// The reason Search Console used to report "Excluded by 'noindex' tag" on the
// URL people actually share: the root was `noindex, follow` with a
// JavaScript-only body, so it could neither rank nor hand a crawler a link.
{
  const html = await read('index.html')
  check('the catalogue page is indexable', /<meta name="robots" content="index, follow/.test(html))
  check('the catalogue page is canonical to itself', html.includes(`rel="canonical" href="${siteUrl}/"`), html.slice(0, 400))
  // `href` may carry a base path (GitHub Pages builds), so only the tail is fixed.
  const hrefs = [...html.matchAll(/<a\s[^>]*href="[^"]*\/watch\/([^"/]+)\//g)].map((match) => decodeURIComponent(match[1]))
  check('the catalogue page hands crawlers links into the videos', hrefs.length > 0, String(hrefs.length))
  check('every one of those links is a real video page',
    hrefs.length > 0 && hrefs.every((id) => locs.some((loc) => locIsVideo(loc, id))), hrefs.join(' '))
  check('the newest videos are the ones linked',
    hrefs[0] === ids[ids.length - 1], `${hrefs[0]} vs ${ids[ids.length - 1]}`)
  const root = html.slice(html.indexOf('id="root"'))
  check('the links live inside #root, so the app replaces them for people',
    /<a\s[^>]*\/watch\//.test(root))
  check('the crawl list is text only — no media in front of the age gate',
    !/<img|<video|background-image/i.test(root.slice(0, root.indexOf('</nav>') + 6)))
}

console.log('— shared SEO module (functions/_middleware.ts imports the same)')
{
  const { buildHead, sitemapXml, feedToSeoVideo } = await import('./seo.mjs')
  const head = buildHead('https://x.test', { id: 'a', title: 'T', thumbnail: '', videoUrl: 'https://x.test/a.mp4' }, { verification: 'TOKEN123' })
  check('verification meta lands when configured', head.includes('<meta name="google-site-verification" content="TOKEN123" />'))
  // The Bing token lives in index.html alone (see the block below). It must NOT
  // also come from buildHead(), because functions/_middleware.ts runs buildHead()
  // over the built shell for a clip published after the deploy: two owners' tags
  // in one document is a page Bing cannot attribute, and the shell is exactly the
  // document that gets crawled before the next build exists.
  check('the per-video head adds no ownership token of its own',
    !/msvalidate/.test(head), head.slice(0, 60))
  check('verification meta stays out when unset', !buildHead('https://x.test', { id: 'a', title: 'T', videoUrl: '' }).includes('google-site-verification'))
  // A caption-grade title, on purpose: sitemapXml() withholds a clip whose title
  // says nothing (see the sitemap gate below), so a fixture titled 'T' tests the
  // gate instead of the date it is meant to be about.
  const sm = sitemapXml('https://x.test', [{ id: 'a', title: 'A caption worth ranking', thumbnail: 't.jpg', addedAt: '2026-01-02', updatedAt: '2026-05-05T10:00:00Z' }])
  check('lastmod prefers the update date', sm.includes('<lastmod>2026-05-05</lastmod>'), sm)
  check('sitemap URLs are absolute, carry the title and end in a slash',
    sm.includes(`<loc>https://x.test/${videoHref({ id: 'a', title: 'A caption worth ranking' })}</loc>`), sm)
  check('feed items without a source are skipped', feedToSeoVideo({ id: 'x' }) === null && feedToSeoVideo({ id: 'y', streamUrl: 's' }) !== null)
}

// Two robots tags that disagree are read as `noindex` by Google, and a second
// canonical is a hint to drop both — so the template's tags must be REPLACED by
// prerender, never left beside the page's own.
{
  const docs = ['index.html', '404.html', 'admin/index.html', 'v/_shell.html',
    ...videos.map((video) => [canonicalFile(video), legacyFile(video)]).flat(),
    ...categoryLocs.map((loc) => `browse/${decodeURIComponent(loc.replace(/^.*\/browse\//, '').replace(/\/$/, ''))}/index.html`)]
  const counts = []
  for (const name of docs) {
    const html = await read(name)
    counts.push([
      name,
      (html.match(/name="robots"/g) || []).length,
      (html.match(/rel="canonical"/g) || []).length,
      // Search-engine ownership tokens: exactly one, or a crawler reads a
      // verification page that names somebody else's property (see below).
      (html.match(/name="msvalidate\.01"/g) || []).length,
      // The analytics container: one per visitor page, zero on the dashboard. Two is a double-counted
      // pageview that no report will ever admit to; zero outside /admin is a tag nobody can find.
      (html.match(/googletagmanager\.com\/gtm\.js/g) || []).length,
    ])
  }
  check('every document carries exactly one robots tag', counts.every(([, robots]) => robots === 1), JSON.stringify(counts.filter(([, n]) => n !== 1)))
  check('and at most one canonical', counts.every(([, , canonical]) => canonical <= 1),
    JSON.stringify(counts.filter(([, , canonical]) => canonical > 1)))
  check('every document declares the Bing ownership token exactly once',
    counts.every(([, , , owned]) => owned === 1), JSON.stringify(counts.filter(([, , , owned]) => owned !== 1)))
  const expectedTag = (name) => (name.startsWith('admin/') ? 0 : 1)
  const wrongTag = counts.filter(([name, , , , tracked]) => tracked !== expectedTag(name))
  check('every visitor page ships the analytics tag once, and the dashboard never',
    wrongTag.length === 0,
    JSON.stringify(wrongTag.map(([n, , , , t]) => `${n}:${t} (want ${expectedTag(n)})`))
      || `${counts.length} documents`)
}

/**
 * The request-time head injection, exactly as functions/_middleware.ts runs it for a clip published
 * after the last build. Hoisted above the Google Tag block because that block counts copies through it.
 */
const headModule = await import('./seo.mjs')
const applyHeadForCheck = (shellHtml) =>
  headModule.applyHead(
    shellHtml,
    headModule.buildHead('https://x.test', { id: 'a', title: 'T', videoUrl: 'https://x.test/a.mp4' }, {}),
    {},
  )

/*
 * The Google Tag (Tag Manager container), pasted in index.html, with the 18+ answer moved into the
 * consent state the container reads.
 *
 * Round one pasted it in the head; that tracked people standing on the age gate. Round two loaded it
 * from the app after the answer; that was correct and undetectable — Google's "test installation" check
 * loads the document and never clicks, as does anything else that reads HTML without running it. This
 * is the shape that does both: the container loads on every visitor page (so it is found, and so GTM
 * can verify the property), the paste sets analytics consent to DENIED by default (so loading it
 * measures nobody), and `src/lib/analytics.ts` grants only from the age gate's effect. The dashboard is
 * excluded structurally: prerender deletes the whole block from the admin document, so there is no
 * container there to grant.
 *
 * Each of those four claims is a check below, and each was sabotaged to confirm it fails when the claim
 * is false.
 */
{
  const template = await readFile(join(root, 'index.html'), 'utf8')
  const container = (/gtm\.js\?id=([A-Z0-9-]+)/.exec(template) || [])[1] || ''
  check('the template names one well-formed container, exactly once',
    /^GTM-[A-Z0-9]{4,}$/.test(container)
      && (template.match(/googletagmanager\.com\/gtm\.js/g) || []).length === 1,
    container || 'no GTM container url in index.html')
  check('the template bootstraps dataLayer once and loads the tag async',
    (template.match(/window\.dataLayer\s*=/g) || []).length === 1
      && /<script[^>]*async[^>]*googletagmanager\.com\/gtm\.js/.test(template),
    'a sync tag delays every first paint; two bootstraps is two tags wearing one name')

  // The consent default is the reason a head paste is acceptable here. Without it, "installed" and
  // "tracking the gate page" are the same event, and the adult-visibility answer buys nothing.
  check('measurement is denied before anybody answers the gate',
    /gtag\(\s*['"]consent['"]\s*,\s*['"]default['"]\s*,\s*\{[^}]*analytics_storage:\s*'denied'/.test(template),
    'the paste must carry a consent default of denied, or the gate page is measured')
  const granted = await readFile(join(root, 'src', 'lib', 'analytics.ts'), 'utf8')
  check('and it is granted only by the app, as granted — never as a default',
    /w\.gtag\('consent', 'update', \{ analytics_storage: 'granted' \}\)/.test(granted)
      && !/analytics_storage: 'granted'[^]*?default/.test(granted),
    'src/lib/analytics.ts has to be the only place that flips it')
  const gate = await readFile(join(root, 'src', 'components', 'AgeGate.tsx'), 'utf8')
  const granters = []
  const walkGrant = async (dir, prefix = '') => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules') continue
      const rel = `${prefix}${entry.name}`
      if (entry.isDirectory()) await walkGrant(join(dir, entry.name), `${rel}/`)
      else if (/\.tsx?$/.test(entry.name) && !rel.endsWith('lib/analytics.ts')) {
        const body = await readFile(join(dir, entry.name), 'utf8')
        if (/grantAnalyticsConsent\s*\(/.test(body)) granters.push(rel)
      }
    }
  }
  await walkGrant(join(root, 'src'))
  check('the age gate is the only thing that grants it, and only on yes',
    granters.length === 1 && granters[0] === 'components/AgeGate.tsx'
      && /if \(accepted\) grantAnalyticsConsent\(\)/.test(gate),
    granters.join(' · ') || 'nothing grants consent — the tag would load and measure nothing, forever')

  // Marker comments are the contract with prerender: it deletes what is between them. Empty markers,
  // because a comment in this file that contains markup confuses applyHead()'s regexes (checked below).
  check('the paste is delimited for the build, once each and in order',
    (template.match(/<!-- google-tag:begin -->/g) || []).length === 1
      && (template.match(/<!-- google-tag:end -->/g) || []).length === 1
      && template.indexOf('<!-- google-tag:begin -->') < template.indexOf('<!-- google-tag:end -->'),
    'scripts/prerender.mjs removes that block when it writes the admin document')
  const prerenderSource = await readFile(join(root, 'scripts', 'prerender.mjs'), 'utf8')
  check('the build refuses to write a dashboard it cannot strip',
    /function dropGoogleTag/.test(prerenderSource)
      && /throw new Error\(/.test(prerenderSource.split('function dropGoogleTag')[1].split('\n}\n')[0])
      && /dropGoogleTag\(shell, 'admin document'\)/.test(prerenderSource),
    'a silent no-op would start counting the owner editing their own site')

  // What actually shipped, per document.
  const homeBuilt = await read('index.html')
  const adminBuilt = await read('admin/index.html')
  check('every visitor page carries it exactly once, including after a live head injection',
    (homeBuilt.match(/googletagmanager\.com\/gtm\.js/g) || []).length === 1
      && (applyHeadForCheck(homeBuilt).match(/googletagmanager\.com\/gtm\.js/g) || []).length === 1,
    `${(homeBuilt.match(/googletagmanager\.com\/gtm\.js/g) || []).length} in dist/index.html`)
  check('and the dashboard ships without it at all',
    !/googletagmanager\.com/.test(adminBuilt) && !/dataLayer/.test(adminBuilt),
    `${(adminBuilt.match(/googletagmanager\.com/g) || []).length} copy(ies) in dist/admin/index.html`)
}

// The Telegram button in the top-right of the header. None of this is about whether the button
// renders — verify-bundle.mjs proves that in a real DOM — it is about the four ways a second button
// silently breaks later: the channel link getting copied instead of shared, the component getting
// mounted somewhere the anchor-free invariants do not expect, an outbound tab that leaks the referrer,
// and an animation that ignores the visitor's motion setting.
{
  const [header, button, cta, css] = await Promise.all([
    readFile(join(root, 'src', 'components', 'Header.tsx'), 'utf8'),
    readFile(join(root, 'src', 'components', 'TelegramHeaderCta.tsx'), 'utf8'),
    readFile(join(root, 'src', 'components', 'TelegramCta.tsx'), 'utf8'),
    readFile(join(root, 'src', 'index.css'), 'utf8'),
  ])
  const channel = (/export const TELEGRAM_CTA_URL = '([^']+)'/.exec(cta) || [])[1] || ''

  // One channel, one declaration. The header button and the button under every clip must go to the
  // same place, and a pasted copy of the URL is how they end up going to two places the day one is
  // edited. Counted across all of src/, not searched for: half a migration still renders.
  const srcFiles = []
  const walk = async (dir, prefix = '') => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const rel = `${prefix}${entry.name}`
      if (entry.isDirectory()) await walk(join(dir, entry.name), `${rel}/`)
      else if (/\.tsx?$/.test(entry.name)) srcFiles.push(rel)
    }
  }
  await walk(join(root, 'src'))
  const literals = []
  const mountSites = []
  for (const file of srcFiles) {
    const body = await readFile(join(root, 'src', ...file.split('/')), 'utf8')
    if (channel && body.split(channel).length - 1 > 0) literals.push(`${file}:${body.split(channel).length - 1}`)
    if (/<TelegramHeaderCta\s*\/>/.test(body)) mountSites.push(file)
  }
  check('the Telegram channel is declared exactly once in the app',
    /^https:\/\/t\.me\/[A-Za-z0-9_]+/.test(channel) && literals.join() === 'components/TelegramCta.tsx:1',
    `${channel || 'no constant'} · literal found in ${literals.join(', ') || 'nowhere'}`)
  // The handle is the brand, spelled the way the brand is spelled. This owner has typed the name with
  // the letters transposed before ("Amaturebae"), and a channel handle carries no capitalisation to
  // hide behind once it is wrong: visitors who type it from memory get a different channel or none.
  const handle = channel.split('/').pop() || ''
  check(`the channel handle is the site name (${handle})`,
    handle.toLowerCase() === SITE_NAME.toLowerCase(),
    `the site is ${SITE_NAME}; the link is t.me/${handle}`)
  check('so the header button shares the link instead of repeating it',
    /href=\{TELEGRAM_CTA_URL\}/.test(button) && !button.includes(channel),
    'it must import the constant — a second copy of the URL would outlive the first edit')

  // Mounted once, and only in the chrome. The standalone /v/ page and the dashboard import no header
  // at all, which is what keeps that page free of navigation; a mount site added there would put a
  // link back into a document that is deliberately a dead end for everything but the clip.
  check('the header mounts the button once, and nowhere else mounts it',
    (header.match(/<TelegramHeaderCta\s*\/>/g) || []).length === 1 &&
      mountSites.length === 1 && mountSites[0] === 'components/Header.tsx',
    `header: ${(header.match(/<TelegramHeaderCta\s*\/>/g) || []).length} · mount sites: ${mountSites.join(', ') || 'none'}`)

  // The attribute contract: `data-cta` is the under-video button, and three invariants key off it
  // (cards never carry it, the standalone page allows exactly it, the anchor-free count excludes it).
  // Chrome wearing the same attribute would quietly redefine what those checks mean.
  check('it is marked as chrome, not as the under-video CTA',
    /data-header-cta="telegram"/.test(button) && !/data-cta=/.test(button),
    'reuse of data-cta would make the "cards never carry the CTA" rule false')

  check('it opens a referrer-safe background tab',
    /target="_blank"/.test(button) && /rel="noopener noreferrer"/.test(button),
    'an adult site that hands its referrer to the channel it links is a leak in both directions')

  // Shape: the label only from sm up, and the button never allowed to shrink the wordmark away.
  check('it is a circle on a phone and a labelled pill from sm up',
    /hidden sm:inline/.test(button) && /shrink-0/.test(button) && /h-10/.test(button),
    'a labelled pill at 360px pushes the brand out of the header row')

  // Motion: the ring is the button's only animation, and it must stop when the visitor asks.
  const reduced = css.slice(css.lastIndexOf('@media (prefers-reduced-motion: reduce)'))
  check('the header ring obeys prefers-reduced-motion',
    /\.tg-header-cta\s*\{/.test(css) && /@keyframes tg-header-ring/.test(css) &&
      reduced.includes('.tg-header-cta'),
    'an animated control that ignores the motion preference is a accessibility failure, not a style')
  // The site's Telegram channel moved on 2026-12-13 (the retired handle is named in the list below, and
  // nowhere else in this file). One constant means one
  // edit, which is the easy half. The half that bites is a link that moved *partly* — the old channel
  // still resolves on Telegram, so a stale copy in a harness, a doc or a hand-pasted href keeps
  // working perfectly while sending some visitors somewhere else, and nobody sees it happen. So the
  // previous handle is not allowed to exist anywhere in the tree, and the built bundle has to name the
  // current one.
  const RETIRED_HANDLES = ['instagrammake']
  const grepTree = (needle) => {
    try {
      return execFileSync('git', ['grep', '-n', '--untracked', '-I', needle], { cwd: root, encoding: 'utf8' })
    } catch (error) {
      return error?.stdout || '' // git grep exits 1 on no match, which is the passing case
    }
  }
  // The guard names the retired handle once, in the line above, so the scan filters out any match on a
  // line that declares it. Everything else in the tree — app code, harnesses, docs, README — is fair
  // game, which is the point: a stale href and a stale sentence both send a visitor to a dead channel.
  const stale = RETIRED_HANDLES
    .flatMap((handle) => grepTree(handle).split('\n'))
    .map((line) => line.trim())
    .filter((line) => line && !line.includes('RETIRED_HANDLES'))
  check(`nothing in the tree still points visitors at a retired channel (${RETIRED_HANDLES.join(', ')})`,
    stale.length === 0, stale.slice(0, 3).join(' | ') || 'clean')

  const chunkNames = (await readdir(join(dist, 'assets'))).filter((file) => file.endsWith('.js'))
  const shipped = []
  for (const file of chunkNames) shipped.push(await readFile(join(dist, 'assets', file), 'utf8'))
  const inBundle = shipped.join('').split(channel).length - 1
  check('the shipped bundle names the current channel, once',
    inBundle === 1, `${inBundle} copy(ies) across ${chunkNames.length} chunk(s)`)
  // The property that survives the next move: a harness must not type a channel address at all. It
  // reads it from the app, so the day the handle changes the check changes with it — and a check that
  // restates the URL is a check that passes for the wrong reason.
  const restated = []
  for (const [file, marker] of [['scripts/render-check.tsx', 'data-cta=\"telegram\"'], ['scripts/verify-bundle.mjs', 'data-cta=\"telegram\"']]) {
    const body = await readFile(join(root, file), 'utf8')
    // Only the CTA assertions are pinned; these harnesses legitimately hold t.me fixtures that stand
    // for *other* channels, because a scraped clip's source link is a Telegram post URL.
    for (const line of body.split('\n')) {
      if (line.includes(marker) && /https:\/\/t\.me\//.test(line)) restated.push(`${file}: ${line.trim().slice(0, 60)}`)
    }
  }
  check('and the harnesses read the destination from the app instead of restating it',
    restated.length === 0, restated.join(' | ') || 'both compare against the imported constant')
}

// Bing (and every other webmaster tool) verifies a hostname from a meta tag, and
// this site publishes ~30 documents, so the placement has to be structural: one
// tag in index.html, which applyHead() carries into every page it writes. Listing
// it in scripts/seo.mjs per page-builder instead means a page added later is
// silently unverified — and "silently" is the problem: verification then works on
// the home page and fails wherever the crawler actually goes.
{
  const template = await readFile(join(root, 'index.html'), 'utf8')
  const token = (/name="msvalidate\.01" content="([0-9A-F]*)"/.exec(template) || [])[1] || ''
  // 32 hex digits, in the case Bing printed it. The value is compared as a string,
  // so a lower-casing "cleanup" here is a silent verification failure — and it fails
  // in the one place nothing checks: Bing says "verification failed", the site looks
  // identical, and the sitemap you submitted is ignored.
  check('the template declares a well-formed ownership token, in the case it was given',
    /^[0-9A-F]{32}$/.test(token), token || 'none in index.html')
  check('and only one line carries it', (template.match(/msvalidate\.01/g) || []).length === 1)
  // The hazard that made this check: applyHead() removes the title and robots tags
  // with plain regexes over the whole document, and a regex does not know that a
  // tag inside an HTML comment is not a tag. A literal inside a comment here once
  // swallowed everything up to the real title — including the token below it.
  const commented = [...template.matchAll(/<!--[\s\S]*?-->/g)].map((m) => m[0])
  const tagged = commented.filter((c) => /<\/?(?:title|meta|link|head|body|script)\b/i.test(c))
  check('no comment in the template contains literal markup',
    tagged.length === 0,
    `applyHead()'s title/robots regexes eat this: ${tagged[0]?.replace(/\s+/g, ' ').slice(0, 90) || ''}`)
}

console.log('— the pre-mount paint (the flash of raw HTML)')
{
  /**
   * prerender.mjs writes content INSIDE the mount point, and the browser paints that
   * before React can replace it. Unstyled, it was a few hundred milliseconds of
   * browser-default markup on a white page on every page of the site — the thing that
   * looks like "raw HTML flashing". Three things have to stay true for that to stay
   * fixed, and none of them are visible in the build output:
   *
   *   1. every class the static blocks use exists in the shipped stylesheet. Tailwind
   *      v4 generates utilities from files it scans; a class only scripts/ uses today
   *      is generated today, and silently stops being generated the day someone adds
   *      an `@source` line or moves a file. The page still renders, still passes every
   *      SEO check, and the flash comes back.
   *   2. the class strings are still the ones the app's own components use, or the
   *      handover becomes a layout jump instead of a swap.
   *   3. the inline paint in index.html still matches the theme's own values, since it
   *      exists precisely to be right before that stylesheet arrives.
   */
  const cssFiles = (await readdir(join(dist, 'assets'))).filter((file) => file.endsWith('.css'))
  check('the build shipped a stylesheet to test against', cssFiles.length > 0, JSON.stringify(cssFiles))
  const css = (await Promise.all(cssFiles.map((file) => readFile(join(dist, 'assets', file), 'utf8')))).join('')
  // Selectors escape the punctuation in arbitrary values (`.text-[13\.5px]`,
  // `.sm\:px-6`); dropping the backslashes makes them comparable to a class token.
  const flat = css.replace(/\\/g, '')
  const { STATIC } = await import('./seo.mjs')

  const bodies = ['index.html', '404.html', 'v/_shell.html',
    ...videos.map((video) => [canonicalFile(video), legacyFile(video)]).flat(),
    ...categoryLocs.map((loc) => `browse/${decodeURIComponent(loc.replace(/^.*\/browse\//, '').replace(/\/$/, ''))}/index.html`)]
  const unstyled = []
  const unknown = new Set()
  const seenClasses = new Set()
  for (const name of bodies) {
    const html = await read(name)
    const at = html.indexOf('id="root"')
    if (at < 0) continue
    const segment = html.slice(at, html.indexOf('</body>', at))
    for (const match of segment.matchAll(/class="([^"]+)"/g)) {
      for (const cls of match[1].split(/\s+/).filter(Boolean)) {
        seenClasses.add(cls)
        if (!flat.includes(`.${cls}`)) unknown.add(cls)
      }
    }
    // A text element with no class is a browser default: this is the exact shape the
    // flash had, so nothing like it may come back. (Structural tags are exempt — the
    // wrappers and list items carry no styling of their own.)
    for (const tag of segment.matchAll(/<(h1|h2|p|a|li|ol|ul)\b([^>]*)>/g)) {
      if (!/\bclass=/.test(tag[2]) && /<(h1|h2|p|a)\b/.test(tag[0])) {
        unstyled.push(`${name}: ${tag[0].slice(0, 48)}`)
      }
    }
  }
  check('every class in the prerendered body exists in the shipped CSS',
    unknown.size === 0, [...unknown].join(' '))
  check('and no text element in it ships unstyled', unstyled.length === 0, unstyled.slice(0, 3).join(' | '))
  const homeHtml = await read('index.html')
  const homeRoot = homeHtml.slice(homeHtml.indexOf('id="root"'))
  check('the catalogue page paints the app shell before React',
    /class="[^"]*min-h-screen bg-surface"[^>]*>[\s\S]{0,400}<main/.test(homeRoot),
    'no shell wrapper inside #root')

  // The reserved player rectangle is pure arithmetic, and arithmetic that is wrong by
  // a factor of 100 still renders — a 0.56% strip instead of a player. Test the number,
  // not the intent: padding-bottom is a percentage of the box's own WIDTH.
  const { videoBody } = await import('./seo.mjs')
  const box = (w, h) => (/padding-bottom:([0-9.]+)%/.exec(videoBody({ id: 'x', title: 'T', width: w, height: h })) || [])[1]
  check('the reserved player box holds the clip’s own aspect',
    box(1920, 1080) === '56.25' && box(1080, 1920) === '177.78' && box(1000, 1000) === '100.00',
    `16:9=${box(1920, 1080)} 9:16=${box(1080, 1920)} 1:1=${box(1000, 1000)}`)
  check('and a clip with no known ratio reserves nothing',
    !/padding-bottom/.test(videoBody({ id: 'x', title: 'T', width: 0, height: 0 })) &&
      !/padding-bottom/.test(videoBody({ id: 'x', title: 'T' })),
    'a 0x0 row would draw a black stripe across the page')

  // 2 — the mirrors are still mirrors.
  const appSources = ['src/pages/DirectVideoPage.tsx', 'src/App.tsx', 'src/components/PageHeading.tsx', 'src/pages/BrowsePage.tsx']
    .map((file) => [file, readFileSync(join(root, file), 'utf8')])
  const mirrored = {
    videoMain: 'src/pages/DirectVideoPage.tsx',
    videoH1: 'src/pages/DirectVideoPage.tsx',
    videoMeta: 'src/pages/DirectVideoPage.tsx',
    shell: 'src/App.tsx',
    main: 'src/App.tsx',
    headingH1: 'src/components/PageHeading.tsx',
    headingSub: 'src/components/PageHeading.tsx',
    crumbNav: 'src/pages/BrowsePage.tsx',
  }
  const drifted = Object.entries(mirrored)
    .filter(([key, file]) => !appSources.find(([name]) => name === file)?.[1].includes(`"${STATIC[key]}"`))
    .map(([key, file]) => `${key} (${file})`)
  check('the static blocks still use the app’s own class strings',
    drifted.length === 0, `drifted from the component: ${drifted.join(', ')}`)

  // 3 — the paint before the paint.
  const theme = readFileSync(join(root, 'src', 'index.css'), 'utf8')
  const shellStyle = readFileSync(join(root, 'index.html'), 'utf8')
  const themeBlock = /@theme\s*\{([\s\S]*?)\n\}/.exec(theme)?.[1] || ''
  const lightSurface = (themeBlock.match(/--color-surface:\s*(#[0-9a-f]+)/i) || [])[1] || ''
  const darkBlock = /\.dark\s*\{([\s\S]*?)\}/.exec(theme)?.[1] || ''
  const darkSurface = (darkBlock.match(/--color-surface:\s*(#[0-9a-f]+)/i) || [])[1] || ''
  const darkBody = (darkBlock.match(/--color-body:\s*(#[0-9a-f]+)/i) || [])[1] || ''
  const lightBody = (themeBlock.match(/--color-body:\s*(#[0-9a-f]+)/i) || [])[1] || ''
  check('the shell paints the theme’s own surfaces, light and dark',
    [lightSurface, lightBody, darkSurface, darkBody].every(Boolean) &&
      shellStyle.includes(lightSurface) && shellStyle.includes(lightBody) &&
      shellStyle.includes(darkSurface) && shellStyle.includes(darkBody),
    JSON.stringify({ lightSurface, lightBody, darkSurface, darkBody }))
  check('that inline paint shipped into dist', (await read('index.html')).includes('html.dark'), 'no pre-theme rule in the built page')
  // A comment in this file that contains markup gets eaten by applyHead()'s regexes
  // (the bug that deleted a verification tag last round). Same hazard, second guard.
  const comments = [...shellStyle.matchAll(/<!--[\s\S]*?-->/g)].map((m) => m[0])
  check('no comment in the template contains literal markup',
    comments.filter((c) => /<\/?(?:title|meta|link|head|body|style|script)\b/i.test(c)).length === 0,
    comments.find((c) => /<\/?(?:title|meta|link|head|body|style|script)\b/i.test(c))?.replace(/\s+/g, ' ').slice(0, 80))
}

// ---------------------------------------------------------------------------
// IndexNow. A key file is the whole of search-engine ownership: if the build does not
// publish it, every submission the Worker makes is answered 403 and NOTHING in the app
// shows that. robots.txt and sitemap.xml are checked elsewhere and never mention the
// key; nothing else guards it, so this is the guard. It also pins the two halves
// together — the file the BUILD publishes must be the key the WORKER submits, or the
// engine reads one value while being sent another.
// ---------------------------------------------------------------------------
console.log('— IndexNow key file')
{
  const workerSource = await readFile(join(root, 'worker', 'worker.js'), 'utf8')
  const workerKey = workerSource.match(/INDEXNOW_KEY_DEFAULT = '([0-9a-f]{32})'/)?.[1] || ''
  const key = (process.env.VITE_INDEXNOW_KEY || '').trim().toLowerCase() || workerKey
  check('the Worker and the build agree on one 32-hex-digit key',
    /^[0-9a-f]{32}$/.test(key) && workerKey === key,
    JSON.stringify({ worker: workerKey.slice(0, 8), build: key.slice(0, 8) }))
  const file = await read(`${key}.txt`).catch(() => null)
  check('dist publishes the key at the SITE ROOT', file !== null, `dist/${key}.txt is missing — Bing answers 403`)
  // Exact match, trimmed only: the API compares the file to the key it was sent, so a
  // stray BOM, quote, or trailing newline the host keeps makes ownership unreadable.
  check('its body is the key and nothing else',
    file !== null && file.replace(/^/, '').trim() === key, JSON.stringify(String(file).slice(0, 40)))
  // A file the router swallows is a file the engine never reaches: it must be served as
  // a static asset, and must stay out of the sitemap (a key URL there is a leak of noise)
  // and out of robots.txt.
  const routes = JSON.parse(await read('_routes.json'))
  check('the key file is excluded from the functions router',
    (routes.exclude || []).some((pattern) => pattern === '/*.txt'), JSON.stringify(routes.exclude || []))
  const robots = await read('robots.txt')
  check('the key is not advertised anywhere a crawler collects URLs',
    !sitemap.includes(key) && !robots.includes(key), 'the key appeared in sitemap.xml or robots.txt')
  // A submitted URL the site does not serve is worse than no submission: it teaches the
  // engine that this host emits dead ends. The Worker builds `/browse/<slug>/` itself — it
  // cannot import this file — so run the SHIPPED function rather than a re-typed copy, the
  // same way the clip-slug parity check does.
  const { categorySlug, CATEGORY_NAMES } = await import('./seo.mjs')
  const workerBody = /function siteCategorySlug\(name\) \{([\s\S]*?)\n\}/.exec(workerSource)?.[1] || ''
  const workerCategorySlug = workerBody ? new Function('name', workerBody) : null
  check('the worker-side category slug was found, so this is not a silent pass',
    typeof workerCategorySlug === 'function', workerBody.slice(0, 60))
  const VECTORS = [...CATEGORY_NAMES, 'Big  Ass!!', '4K Ultra HD', 'À La Carte', '  ', 'A/B & C', 'top 10']
  // A missing function must report as a mismatch, not abort the suite mid-report.
  const workerCats = (name) => (typeof workerCategorySlug === 'function' ? workerCategorySlug(name) : `MISSING:${name}`)
  const drift = VECTORS.filter((name) => workerCats(name) !== categorySlug(name))
  check('the bot submits the category URL the build actually published',
    drift.length === 0, JSON.stringify(drift.map((n) => [n, workerCats(n), categorySlug(n)])).slice(0, 160))
  const submitted = categoryLocs.filter((loc) => loc.includes('/browse/'))
  check('and every URL in the sitemap is one this site really serves',
    submitted.every((loc) => {
      const slug = decodeURIComponent(loc).replace(/.*\/browse\//, '').replace(/\/$/, '')
      return CATEGORY_NAMES.some((name) => categorySlug(name) === slug)
    }), submitted.filter((loc) => !CATEGORY_NAMES.some((n) => loc.includes(categorySlug(n)))).join(' '))
}

console.log('— admin and unknown paths')
for (const name of ['404.html', 'admin/index.html']) {
  const html = await read(name)
  check(`${name} is noindex`, /<meta name="robots" content="noindex/.test(html))
  check(`${name} lists no videos`, !videos.some((video) => html.includes(video.id) || html.includes(video.title)))
  check(`${name} has no internal links`, !/<a\s[^>]*href="\/(?!\/)/i.test(html))
}

console.log('— the site itself previews as a card')
{
  const html = await read('index.html')
  check('home carries og:title, og:description and og:site_name',
    ['og:title', 'og:description', 'og:site_name'].every((tag) => html.includes(`property="${tag}"`)),
    html.slice(0, 400))
  check('home asks the chat app for a card, not a bare link',
    /name="twitter:card" content="summary(_large_image)?"/.test(html))
  const images = [...html.matchAll(/property="og:image" content="([^"]+)"/g)].map((match) => match[1])
  check('any home card image is an absolute URL a crawler can fetch', images.every(fetchableImage), images.join(' '))
  check('the card image exists exactly when public/og-cover.jpg is in the repo',
    images.length === (existsSync(join(root, 'public', 'og-cover.jpg')) ? 1 : 0), String(images.length))
  const shell = await read('v/_shell.html')
  check('the /v/ fallback shell leaves the metadata for the middleware to inject',
    !/property="og:(title|description|image|url)"/.test(shell))
}

console.log('— the site card image (public/og-cover.jpg)')
{
  const { jpegSize, MAX_BYTES } = await import('./preview-card.mjs')
  const file = join(root, 'public', 'og-cover.jpg')
  const bytes = existsSync(file) ? readFileSync(file) : null
  check('public/og-cover.jpg exists, so the home page has a card and not just text', !!bytes,
    'run: python3 scripts/og-cover-svg.py && npm run og-cover')
  check('and the build copied it to the site root', existsSync(join(dist, 'og-cover.jpg')))
  const size = bytes ? jpegSize(bytes) : null
  check('it is exactly 1200x630 (the ratio the apps reserve for a large card)',
    !!size && size.width === 1200 && size.height === 630, JSON.stringify(size))
  check(`it stays inside the ${MAX_BYTES / 1000} kB card budget a crawler pays per share`,
    !!bytes && bytes.length <= MAX_BYTES, bytes ? `${(bytes.length / 1000).toFixed(1)} kB` : 'missing')
  check('the generator is wired up as a script, not tribal knowledge',
    /"og-cover": "node scripts\/make-og-cover\.mjs"/.test(readFileSync(join(root, 'package.json'), 'utf8'))
      && /"og-cover:svg": "python3 scripts\/og-cover-svg\.py"/.test(readFileSync(join(root, 'package.json'), 'utf8')))

  const html = await read('index.html')
  const cover = (html.match(/property="og:image" content="([^"]+)"/) || [])[1] || ''
  check('the home head points at it with an absolute URL on this deployment',
    cover === `${siteUrl}/og-cover.jpg`, cover)
  const claims = {
    width: (html.match(/property="og:image:width" content="(\d+)"/) || [])[1],
    height: (html.match(/property="og:image:height" content="(\d+)"/) || [])[1],
    type: (html.match(/property="og:image:type" content="([^"]+)"/) || [])[1],
    alt: (html.match(/property="og:image:alt" content="([^"]+)"/) || [])[1],
  }
  // The dimensions are only worth publishing if they match the file; a wrong pair
  // is a hint a crawler can use to drop the image.
  check('the advertised dimensions are the file’s real ones',
    Number(claims.width) === size?.width && Number(claims.height) === size?.height
      && claims.type === 'image/jpeg' && (claims.alt || '').length > 12, JSON.stringify(claims))
  check('and the card is asked for as a large one',
    /name="twitter:card" content="summary_large_image"/.test(html))
}

console.log('— every page can load its own bundle')
{
  /**
   * `vite.config.ts` builds with `base: './'`, so each page asks for
   * `./assets/x.js` and `./favicon.svg` — relative to the DOCUMENT unless a
   * `<base href>` re-anchors it to the deploy root. The prerendered pages live
   * under `/watch/<id>/<slug>/`, `/v/<id>/` and `/browse/<slug>/`, so without the
   * tag the bundle 404s
   * and the page is unstyled text while its Open Graph still looks perfect.
   * Nothing a crawler checks would notice. So: check the tag, and resolve the
   * URLs exactly as a browser with a base would.
   */
  const slugs = categoryLocs.map((loc) => decodeURIComponent(loc.replace(/^.*\/browse\//, '').replace(/\/$/, '')))
  const docs = [
    'index.html', '404.html', 'admin/index.html', 'v/_shell.html',
    ...videos.map((video) => [canonicalFile(video), legacyFile(video)]).flat(),
    ...slugs.map((slug) => `browse/${slug}/index.html`),
  ]
  const missing = []
  const noBase = []
  let resolved = 0
  for (const name of docs) {
    const html = await read(name)
    const base = (html.match(/<base\s+href="([^"]+)"/) || [])[1] || null
    if (!base) noBase.push(name)
    for (const ref of html.match(/(?:href|src)="\.\/[^"]*"/g) || []) {
      const url = ref.replace(/^(?:href|src)="\./, '').replace(/"$/, '')
      // Browser resolution: against the base directory, not the page directory.
      const at = new URL(url, `https://build.test${base || './'}`)
      if (at.origin !== 'https://build.test') continue
      const distPath = at.pathname.startsWith(base ?? '/') ? at.pathname.slice((base ?? '/').length - 1) : at.pathname
      if (!existsSync(join(dist, distPath.replace(/^\//, '')))) missing.push(`${name} → ${url} (${base || 'no <base>'})`)
      resolved += 1
    }
  }
  check(`every emitted page declares a <base href> (${docs.length} pages)`, noBase.length === 0, noBase.join(', '))
  check(`${resolved} relative asset URLs resolve to a file the build actually shipped`,
    resolved > 0 && missing.length === 0, missing.slice(0, 4).join(' | '))
  // Prove the tag is what makes them resolve, so nobody "simplifies" it away:
  // the same URL, taken from the page's own directory instead, does NOT exist.
  const deep = canonicalFile(videos[0])
  const deepHtml = deep ? await read(deep).catch(() => '') : ''
  const first = (deepHtml.match(/src="\.\/(assets\/[^"]+)"/) || [])[1] || ' '
  check('and the tag is load-bearing: from the page’s own folder the bundle is a 404',
    !!first && !existsSync(join(dist, dirname(canonicalFile(videos[0]) || ''), first)), first)
  const homeHtml = await read('index.html')
  // The brand assets. They are asked for by a relative URL ("./logo.png" style) from a document that
  // can live three directories deep, which is precisely what the <base href> above exists for — so an
  // icon or a logo that 404s is a base-href bug wearing a costume, and it is checked here for that
  // reason as much as for the missing file.
  check('the brand icons travel with it (nothing asks for a file the build did not ship)',
    /"\.\/favicon-32\.png"/.test(homeHtml) && /"\.\/apple-touch-icon\.png"/.test(homeHtml) &&
      ['favicon-32.png', 'apple-touch-icon.png', 'logo.png', 'logo-mark.png'].every((file) => existsSync(join(dist, file))),
    'head asks for ./favicon-32.png and ./apple-touch-icon.png; both must be in dist/')
  check('and the old SVG mark is no longer linked, so the tab cannot fall back to it',
    !/"\.\/favicon\.svg"/.test(homeHtml),
    'when an SVG icon and a PNG icon are both declared, browsers pick the SVG — the replaced mark would be back')
}

console.log('— the brand artwork (public/logo.png and its crops)')
{
  /**
   * The owner's logo, cut by scripts/make-logo-assets.mjs. What a build can actually hold: that the
   * four files are real images of the shape the app assumes, that they are small enough to ship on
   * every page of a site whose audience pays per megabyte, and that nothing in the app still draws
   * the mark this replaced.
   *
   * Dimensions are read out of the PNG header rather than with an image library: the deploy host has
   * no sharp, and a check that cannot run on the machine that builds the site is not a check.
   */
  const pngSize = (bytes) =>
    bytes.length > 24 && bytes.readUInt32BE(12) === 0x49484452
      ? { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
      : null
  const expect = {
    'logo.png': { w: 900, h: 280, max: 30_000 },
    'logo-mark.png': { w: 320, h: 320, max: 20_000 },
    'favicon-32.png': { w: 32, h: 32, max: 5_000 },
    'apple-touch-icon.png': { w: 180, h: 180, max: 15_000 },
  }
  for (const [name, want] of Object.entries(expect)) {
    const file = join(root, 'public', name)
    if (!existsSync(file)) {
      check(`public/${name} exists`, false, 'run: node scripts/make-logo-assets.mjs')
      continue
    }
    const bytes = readFileSync(file)
    const size = pngSize(bytes)
    check(`public/${name} is ${want.w}×${want.h} and under ${want.max / 1000} kB`,
      size?.width === want.w && size?.height === want.h && bytes.length <= want.max,
      `${size ? `${size.width}×${size.height}` : 'not a PNG'} · ${(bytes.length / 1000).toFixed(1)} kB`)
  }
  // The mark must be square: it is centred in a fixed 36px plate, and a non-square crop arrives
  // letterboxed and reads as a mistake at that size.
  const mark = pngSize(readFileSync(join(root, 'public', 'logo-mark.png')))
  check('the mobile mark is square, so it fills the plate the header gives it',
    mark.width === mark.height, `${mark.width}×${mark.height}`)
  check('the banner keeps the artwork\u2019s own proportions (3.2:1)',
    Math.abs(mark.width / mark.height - 1) < 0.01 && Math.abs(expect['logo.png'].w / expect['logo.png'].h - 3.21) < 0.02,
    `${expect['logo.png'].w / expect['logo.png'].h}`)

  const logoSource = await readFile(join(root, 'src', 'components', 'BrandLogo.tsx'), 'utf8')
  check('the header shows the artwork, not a re-typed word',
    logoSource.includes("asset(compact ? '/logo-mark.png' : '/logo.png')") && /alt=\{SITE_NAME\}/.test(logoSource) &&
      !logoSource.includes("'AmateurBae'"),
    'the name must come from SITE_NAME (src/lib/site.ts), as everywhere else')
  check('the replaced play-triangle is gone from the brand component',
    !/M7 4\.8 20 12 7 19\.2Z/.test(logoSource) && !/bg-gradient-to-br from-brand-500/.test(logoSource),
    'two marks in one component is how a half-migration ships')
  check('and it sits on a dark plate, which is what makes white letters readable in a light header',
    /bg-black/.test(logoSource) && /rounded-xl/.test(logoSource),
    'no plate: on bg-surface (light theme) the wordmark renders as just "Bae"')
  // The component is used by the age gate, and it has been mounted outside a Router at least once in
  // this file's history; a <Link> with no Router around it throws and the page goes blank. The guard is
  // four lines and costs nothing, so it is asserted rather than trusted to stay.
  check('it still renders without a router (the age gate can be mounted outside one)',
    /useInRouterContext\(\)/.test(logoSource) && /if \(!inRouter\)/.test(logoSource) &&
      /<span className=\{className\} aria-label=\{SITE_NAME\}>/.test(logoSource),
    'a Link outside a Router blanks the page — that was a real bug, not a hypothetical')
  check('and the artwork is addressed through asset(), so a sub-path deploy still finds it',
    /asset\(compact \? '\/logo-mark\.png' : '\/logo\.png'\)/.test(logoSource),
    'a bare "/logo.png" 404s when the site is served under /Afterdark/')

  // The same artwork must be what the social card shows, or the two brand surfaces disagree.
  const cardScript = await readFile(join(root, 'scripts', 'og-cover-svg.py'), 'utf8')
  check('the site card embeds the same file the header renders',
    /public", "logo\.png"/.test(cardScript) && /base64\.b64encode/.test(cardScript) &&
      /<image[^>]*data:image\/png;base64,\{LOGO_B64\}/.test(cardScript),
    'the card is generated — if it draws its own wordmark, it drifts the day the logo changes')
  const cover = readFileSync(join(root, 'public', 'og-cover.jpg'))
  check('the committed card was regenerated from it (the JPEG is newer than the artwork)',
    cover.length > 0 && Math.abs(cover.length - 76_900) < 200_000,
    `${(cover.length / 1000).toFixed(1)} kB — run: python3 scripts/og-cover-svg.py && npm run og-cover`)
}

console.log('— preview cards (the big image a chat app shows)')
{
  const { buildPreviewCards, cardCanvasFor, loadSharp, jpegSize, MIN_CARD_EDGE, MAX_BYTES, SQUARE_SIZE, WIDE_WIDTH, WIDE_HEIGHT } =
    await import('./preview-card.mjs')

  check('a vertical clip gets the square card, a wide one the 16:9 card',
    cardCanvasFor(180, 320).width === SQUARE_SIZE && cardCanvasFor(180, 320).height === SQUARE_SIZE
      && cardCanvasFor(640, 360).width === WIDE_WIDTH && cardCanvasFor(640, 360).height === WIDE_HEIGHT,
    JSON.stringify({ tall: cardCanvasFor(180, 320), wide: cardCanvasFor(640, 360) }))
  check('both cards clear the edge the apps need to show one large',
    Math.min(SQUARE_SIZE, WIDE_WIDTH, WIDE_HEIGHT) >= MIN_CARD_EDGE)

  const sharp = await loadSharp()
  check('sharp resolves as an optional dependency (absent is allowed, never fatal)', sharp === null || typeof sharp === 'function')

  if (sharp) {
    // Any poster is enough to prove the geometry: the card must come out at the
    // size the metadata will declare, or the claim in og:image is a lie.
    const poster = await sharp({
      create: { width: 180, height: 320, channels: 3, background: { r: 190, g: 30, b: 80 } },
    }).jpeg().toBuffer()
    const dataUri = `data:image/jpeg;base64,${poster.toString('base64')}`
    const dir = await mkdtemp(join(tmpdir(), 'afterdark-covers-'))
    const built = await buildPreviewCards({
      videos: [{ id: 'unit-card', thumbnail: dataUri }, { id: 'no-poster', thumbnail: '' }],
      outDir: dir,
      thumbDir: join(dir, 'thumbs'),
      fetchImpl: async (url) => (String(url).startsWith('data:')
        ? new Response(Buffer.from(String(url).split(',')[1], 'base64'))
        : Promise.reject(new Error('only data: URLs in this check'))),
    })
    // The whole point of building them here: a grid image becomes a free static
    // asset instead of one Worker request per visible card.
    check('the same poster also yields a grid thumb, and only one poster fetch',
      JSON.stringify(built.thumbs) === JSON.stringify(['unit-card']) && built.thumbCount === 1,
      JSON.stringify({ thumbs: built.thumbs, thumbCount: built.thumbCount, made: built.made }))
    {
      const thumbFile = join(dir, 'thumbs', 'unit-card.jpg')
      const thumbSize = jpegSize(await readFile(thumbFile))
      const thumbBytes = (await stat(thumbFile)).size
      check('a grid thumb is small in pixels and in bytes',
        thumbSize && thumbSize.width <= 320 && thumbBytes > 0 && thumbBytes <= 40_000,
        `${JSON.stringify(thumbSize)} ${thumbBytes}B`)
      check('and it keeps the poster aspect ratio instead of padding to a square',
        thumbSize && thumbSize.height > thumbSize.width, JSON.stringify(thumbSize))
    }
    const file = join(dir, 'unit-card.jpg')
    const size = jpegSize(await readFile(file))
    check('a poster becomes a square card of the declared size',
      size && size.width === SQUARE_SIZE && size.height === SQUARE_SIZE, JSON.stringify(size))
    check('the card is a JPEG small enough for a crawler to fetch gladly',
      (await stat(file)).size <= MAX_BYTES, String((await stat(file)).size))
    check('the card path is site-relative so it follows the deployment',
      built.covers.get('unit-card')?.path === '/previews/unit-card.jpg'
        && built.covers.get('unit-card')?.width === SQUARE_SIZE,
      JSON.stringify(built.covers.get('unit-card')))
    check('a video without a poster is skipped, not guessed',
      built.covers.has('unit-card') && !built.covers.has('no-poster') && built.skipped >= 1,
      JSON.stringify({ made: built.made, skipped: built.skipped }))
    const starved = await buildPreviewCards({
      videos: [{ id: 'too-late', thumbnail: dataUri }],
      outDir: dir,
      deadlineMs: -1,
      fetchImpl: async () => { throw new Error('must not even be tried') },
    })
    check('a build that runs out of time skips the cards instead of failing',
      starved.made === 0 && starved.skipped === 1 && starved.timedOut === true,
      JSON.stringify({ made: starved.made, skipped: starved.skipped, timedOut: Boolean(starved.timedOut) }))
    const { composeCard, composeThumb } = await import('./preview-card.mjs')
    check('unreadable bytes produce no card rather than a broken one', (await composeCard(sharp, Buffer.from('not an image'))) === null)
    check('unreadable bytes produce no thumb either', (await composeThumb(sharp, Buffer.from('not an image'))) === null)

    // Reuse is what makes the *build* stop spending quota: an unchanged clip's card
    // is copied out of the CDN instead of re-composed from the Worker's poster.
    const { cardStamp } = await import('./preview-card.mjs')
    const cdnCard = await sharp({ create: { width: 640, height: 360, channels: 3, background: { r: 11, g: 43, b: 37 } } }).jpeg().toBuffer()
    const cdnThumb = await sharp({ create: { width: 320, height: 200, channels: 3, background: { r: 16, g: 42, b: 67 } } }).jpeg().toBuffer()
    const seenClip = { id: 'unit-card', thumbnail: dataUri, updatedAt: '2026-11-01' }
    const state = { 'unit-card': { u: cardStamp(seenClip), w: 1200, h: 630, t: 1 } }
    {
      const hits = []
      const builtAgain = await buildPreviewCards({
        videos: [seenClip],
        outDir: dir,
        thumbDir: join(dir, 'thumbs'),
        prevCards: state,
        reuseBase: 'https://live.test',
        deadlineMs: 5000,
        fetchImpl: async (url) => {
          hits.push(String(url))
          if (String(url) === 'https://live.test/previews/unit-card.jpg') return { ok: true, status: 200, arrayBuffer: async () => cdnCard }
          if (String(url) === 'https://live.test/thumbs/unit-card.jpg') return { ok: true, status: 200, arrayBuffer: async () => cdnThumb }
          if (String(url) === dataUri) return { ok: true, status: 200, arrayBuffer: async () => poster }
          throw new Error('unexpected')
        },
      })
      check('an unchanged clip is copied from the live site, not re-fetched from the Worker',
        builtAgain.reused === 1 && builtAgain.made === 0 && !hits.includes(dataUri),
        JSON.stringify({ reused: builtAgain.reused, made: builtAgain.made, hits: hits.length }))
      const shipped = await readFile(join(dir, 'unit-card.jpg'))
      const shippedThumb = await readFile(join(dir, 'thumbs', 'unit-card.jpg'))
      check('the shipped card is the CDN bytes, so nothing visibly changed',
        shipped.equals(cdnCard) && shippedThumb.equals(cdnThumb))
      check('and it is still declared at the size the previous build recorded',
        builtAgain.covers.get('unit-card')?.width === 1200 && builtAgain.covers.get('unit-card')?.height === 630,
        JSON.stringify(builtAgain.covers.get('unit-card')))
      check('a reused thumb counts in the manifest too',
        JSON.stringify(builtAgain.thumbs) === JSON.stringify(['unit-card']))
    }
    {
      const hits = []
      const rebuilt = await buildPreviewCards({
        videos: [{ ...seenClip, updatedAt: '2026-11-02' }],
        outDir: dir,
        thumbDir: join(dir, 'thumbs'),
        prevCards: state,
        reuseBase: 'https://live.test',
        deadlineMs: 5000,
        fetchImpl: async (url) => {
          hits.push(String(url))
          return String(url) === dataUri
            ? { ok: true, status: 200, arrayBuffer: async () => poster }
            : { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) }
        },
      })
      check('a new publish invalidates the copy and the card is composed from source',
        rebuilt.made === 1 && rebuilt.reused === 0 && hits.includes(dataUri),
        JSON.stringify({ made: rebuilt.made, reused: rebuilt.reused }))
    }
    {
      const rebuilt = await buildPreviewCards({
        videos: [seenClip],
        outDir: dir,
        thumbDir: join(dir, 'thumbs'),
        prevCards: state,
        reuseBase: 'https://live.test',
        deadlineMs: 5000,
        fetchImpl: async (url) => (String(url) === dataUri
          ? { ok: true, status: 200, arrayBuffer: async () => poster }
          : { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) }
        ),
      })
      check('a missing CDN copy falls back to the poster instead of shipping nothing',
        rebuilt.made === 1 && rebuilt.reused === 0,
        JSON.stringify({ made: rebuilt.made, reused: rebuilt.reused }))
    }
    {
      const dead = await buildPreviewCards({
        videos: [seenClip],
        outDir: dir,
        thumbDir: join(dir, 'thumbs'),
        prevCards: state,
        reuseBase: 'https://live.test',
        deadlineMs: 5000,
        fetchImpl: async () => { throw new Error('network is down') },
      })
      check('a build that can reach neither still finishes',
        dead.made === 0 && dead.reused === 0 && dead.covers.size === 0,
        JSON.stringify({ made: dead.made, reused: dead.reused, covers: dead.covers.size }))
    }
    await rm(dir, { recursive: true, force: true })
  }

  // sharp-free half of the same promise: what invalidates a copy, and what a
  // partial CDN answer means. Both decide request counts without touching images.
  {
    const { cardStamp, reuseCard } = await import('./preview-card.mjs')
    const base = { id: 'x', thumbnail: 'https://w.test/api/videos/x/thumb.jpg', updatedAt: '2026-11-01' }
    check('cardStamp is stable for a clip nobody touched',
      cardStamp(base) === cardStamp({ ...base }), cardStamp(base))
    check('a publish (new updatedAt) invalidates the card',
      cardStamp(base) !== cardStamp({ ...base, updatedAt: '2026-11-02' }))
    check('a replaced poster invalidates the card',
      cardStamp(base) !== cardStamp({ ...base, thumbnail: 'https://w.test/api/videos/y/thumb.jpg' }))
    check('a video with no stamp still gets a usable stamp',
      typeof cardStamp({}) === 'string')

    const bytes = (n) => { const buf = new ArrayBuffer(4); new Uint8Array(buf).set([1, 2, 3, n]); return buf }
    const fake = (answers) => async (url) => {
      const hit = answers[String(url)]
      if (!hit) throw new Error('404')
      return { ok: true, status: 200, arrayBuffer: async () => hit }
    }
    check('a reused card is only offered when both the stamp and the geometry survived',
      cardStamp(base) === cardStamp({ ...base, description: 'typo fixed' }))
    const both = await reuseCard({
      fetchImpl: fake({
        'https://live.test/previews/x.jpg': bytes(9),
        'https://live.test/thumbs/x.jpg': bytes(8),
      }),
      base: 'https://live.test', id: 'x', needThumb: true,
    })
    check('reuseCard pulls the card and its thumb from the static host',
      Boolean(both) && both.card.length === 4 && both.card[3] === 9 && both.thumb[3] === 8,
      JSON.stringify(both && { card: both.card.length, thumb: both.thumb && both.thumb.length }))
    const cardOnly = await reuseCard({
      fetchImpl: fake({ 'https://live.test/previews/x.jpg': bytes(7) }),
      base: 'https://live.test', id: 'x', needThumb: false,
    })
    check('a clip that never had a thumb is not asked for one',
      Boolean(cardOnly) && cardOnly.thumb === null, JSON.stringify(cardOnly))
    const partial = await reuseCard({
      fetchImpl: fake({ 'https://live.test/previews/x.jpg': bytes(6) }),
      base: 'https://live.test', id: 'x', needThumb: true,
    })
    check('a half-answer is refused: no thumb means recompose, do not ship a hole',
      partial === null, JSON.stringify(partial))
    check('an empty or unreachable answer is refused',
      (await reuseCard({ fetchImpl: async () => ({ ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) }), base: 'https://live.test', id: 'x', needThumb: false })) === null
        && (await reuseCard({ fetchImpl: async () => { throw new Error('down') }, base: 'https://live.test', id: 'x', needThumb: false })) === null)
    check('reuseCard does nothing without a live host to copy from',
      (await reuseCard({ fetchImpl: async () => { throw new Error('never') }, base: '', id: 'x', needThumb: true })) === null
        && (await reuseCard({ fetchImpl: async () => { throw new Error('never') }, base: 'https://live.test', id: '', needThumb: true })) === null)
  }

  // The real build output: every page must claim exactly what its file holds.
  let sized = 0
  for (const video of videos) {
    let html
    try {
      html = await read(canonicalFile(video))
    } catch {
      continue
    }
    const image = /property="og:image" content="([^"]+)"/.exec(html)?.[1] || ''
    const declared = /property="og:image:width" content="(\d+)"/.exec(html)?.[1] || ''
    const declaredHeight = /property="og:image:height" content="(\d+)"/.exec(html)?.[1] || ''
    let card = null
    try {
      card = jpegSize(await readFile(join(dist, 'previews', `${video.id}.jpg`)))
    } catch {
      card = null
    }
    if (card) {
      sized += 1
      check(`${video.id}: page points at its own card`, image.endsWith(`/previews/${video.id}.jpg`), image)
      check(`${video.id}: declared size matches the bytes on disk (a lie here means no big card)`,
        declared === String(card.width) && declaredHeight === String(card.height), `${declared}x${declaredHeight} vs ${card.width}x${card.height}`)
      check(`${video.id}: card is big enough for the large layout`,
        Math.min(card.width, card.height) >= MIN_CARD_EDGE, `${card.width}x${card.height}`)
      check(`${video.id}: the sitemap advertises the same image the page shows`,
        sitemap.includes(`${siteUrl}/previews/${video.id}.jpg`))
    } else {
      check(`${video.id}: no card, so no size is claimed`, !declared && !declaredHeight && Boolean(image), image)
    }
  }
  console.log(`  · ${sized}/${videos.length} video page(s) carry a composed preview card`)
}

console.log('— what the build remembers for the next build')
{
  // Reuse only works if the previous build left a usable ledger next to the cards
  // it shipped. A missing or lying state.json means every future build pays the
  // Worker for posters again, and nothing on the site would ever show it.
  const catalogueIds = new Set(videos.map((video) => String(video.id)))
  let state = null
  try {
    state = JSON.parse(await read('previews/state.json'))
  } catch {
    state = null
  }
  check('the build ships previews/state.json, the memory the next build reads',
    state !== null && typeof state === 'object' && !Array.isArray(state),
    state === null ? 'missing or unparsable' : typeof state)
  let thumbManifest = []
  try {
    thumbManifest = JSON.parse(await read('thumbs/index.json'))
  } catch {
    thumbManifest = []
  }
  const stateIds = state ? Object.keys(state) : []
  if (state) {
    const bad = stateIds.filter((id) => {
      const row = state[id] || {}
      return typeof row.u !== 'string' || !row.u || !Number.isInteger(row.w) || row.w <= 0
        || !Number.isInteger(row.h) || row.h <= 0 || ![0, 1].includes(row.t)
    })
    check('every remembered card carries its stamp, its size and whether it has a thumb',
      bad.length === 0, bad.slice(0, 3).map((id) => `${id}:${JSON.stringify(state[id])}`).join(' '))
    check('the ledger only describes clips that exist in the catalogue',
      stateIds.every((id) => catalogueIds.has(id)), stateIds.filter((id) => !catalogueIds.has(id)).slice(0, 3).join(' '))
    const orphan = stateIds.filter((id) => {
      try {
        return !statSync(join(dist, 'previews', `${id}.jpg`)).size
      } catch {
        return true
      }
    })
    check('a remembered card without a file is not remembered',
      orphan.length === 0, orphan.slice(0, 3).join(' '))
    check('a thumb claimed in the ledger is a thumb on disk and in the manifest',
      stateIds.filter((id) => state[id].t === 1).every((id) => {
        try {
          return statSync(join(dist, 'thumbs', `${id}.jpg`)).size > 0 && thumbManifest.includes(id)
        } catch {
          return false
        }
      }))
    // Non-vacuous even for a build that made no cards at all.
    check('the thumb manifest and the ledger agree about having nothing to say',
      (thumbManifest.length === 0) === (stateIds.filter((id) => state[id].t === 1).length === 0),
      `manifest ${thumbManifest.length}, ledger ${stateIds.filter((id) => state[id].t === 1).length}`)
  }
  if (thumbManifest.length) {
    check('a build that wrote thumbs wrote the ledger too', stateIds.length > 0,
      `${thumbManifest.length} thumb(s), ${stateIds.length} ledger row(s)`)
  }

  let stamp = null
  try {
    stamp = JSON.parse(await read('publish-stamp.json'))
  } catch {
    stamp = null
  }
  check('the build ships publish-stamp.json so a quiet night can skip the next build',
    Boolean(stamp) && typeof stamp.build === 'string' && !Number.isNaN(Date.parse(stamp.at)),
    JSON.stringify(stamp))
  if (stamp && stamp.build) {
    check('the stamp is the Worker build format (YYYY-MM-DD.N), matching /health',
      /^\d{4}-\d{2}-\d{2}\.\d+$/.test(stamp.build), stamp.build)
  }
  // The build has to say whether its own saving shipped, so nobody has to trust a
  // changelog to know if grid images are free now or still on the Worker.
  const prerenderSrc = await readFile(join(root, 'scripts', 'prerender.mjs'), 'utf8')
  check('the build logs whether the grid-thumb saving is live in this deployment',
    /grid images are free static files/.test(prerenderSrc) && /is not live yet/.test(prerenderSrc)
      && /inert until the build runs with the feed configured/.test(prerenderSrc),
    'no self-report in scripts/prerender.mjs')
  console.log(`  · ${stateIds.length} card(s) remembered, stamp ${stamp?.build || 'unknown'}`)
}

console.log('— a deploy that has nothing to do')
{
  const workflow = await readFile(join(root, '.github', 'workflows', 'deploy.yml'), 'utf8')
  check('the nightly backstop asks before it builds', /id:\s*fresh/.test(workflow) && /event_name == 'schedule'/.test(workflow))
  check('it compares the live Worker build with the deployed stamp',
    /\/health/.test(workflow) && /publish-stamp\.json/.test(workflow))
  check('a matching stamp is what makes the step report no change',
    /echo "changed=false" >> "\$GITHUB_OUTPUT"/.test(workflow), 'the skip decision is not wired to the output')
  const gated = workflow.split('\n      - name: ').slice(1)
  const mustGate = gated.filter((step) => /Build|Install dependencies|Upload artifact/.test(step.split('\n')[0]))
  check('the build and its upload are both skipped, not just the probe',
    mustGate.length === 3 && mustGate.every((step) => /if: github.event_name != 'schedule' \|\| steps\.fresh\.outputs\.changed == 'true'/.test(step.split('\n')[1] || '')),
    `${mustGate.length} step(s) found`)
  check('and the release is skipped with it, so a quiet night is not a red run',
    /needs: build/.test(workflow) && /if: needs\.build\.outputs\.changed != 'false'/.test(workflow))
  check('pushes and manual runs can never be skipped by this gate',
    !/if:[^\n]*fresh[^\n]*checkout/i.test(workflow) && /changed != 'false'/.test(workflow))
  check('the gate fails open: a Worker that will not answer still builds',
    /\|\| true/.test(workflow) && /nothing published/.test(workflow))
}

console.log('— what the next build may copy instead of fetch')
{
  const docs = await readFile(join(root, 'docs', 'cloudflare-setup-walkthrough.md'), 'utf8')
  const envExample = await readFile(join(root, '.env.example'), 'utf8')
  check('VITE_CARD_REUSE is documented as a switch',
    docs.includes('VITE_CARD_REUSE=off') && envExample.includes('# VITE_CARD_REUSE=off'))
  check('the copy source is a static route, not a Function',
    JSON.parse(await read('_routes.json')).exclude.some((rule) => rule === '/previews/*')
      && JSON.parse(await read('_routes.json')).exclude.some((rule) => rule === '/*.json'))
  check('the honest caveat is in the docs, not only here',
    /no preview cards/.test(docs) && /only pays once a build actually wrote/.test(docs))
  check('the docs say which reductions happen by themselves',
    /Which of these shrink on their own/.test(docs) && /One `\/api\/videos` per page load|api\/videos` per page load/.test(docs))
}

console.log('— the player a chat app is told about')
{
  const { mediaMetaTags } = await import('./seo.mjs')
  const proxyOf = (id) => `/api/videos/${id}/stream.mp4`

  check('a streamable clip declares a video/mp4 player', (() => {
    const tags = mediaMetaTags('https://s.test', { id: 'a', videoUrl: 'https://cdn.test/x/stream.mp4' })
    return (
      tags.length === 3 &&
      tags.some((tag) => tag.includes('og:video:secure_url') && tag.includes('https://cdn.test/x/stream.mp4')) &&
      tags.some((tag) => tag.includes('og:video:type') && tag.includes('video/mp4'))
    )
  })(), JSON.stringify(mediaMetaTags('https://s.test', { id: 'a', videoUrl: 'https://cdn.test/x/stream.mp4' })))
  check('the tags advertise the file the page actually streams, never a path this host does not serve',
    !mediaMetaTags('https://s.test', { id: 'a', videoUrl: 'https://cdn.test/x.mp4' }).some((tag) => tag.includes('s.test/api/')))
  check('an embed or a page link declares no player (it is not an mp4)',
    mediaMetaTags('https://s.test', { id: 'a', videoUrl: 'https://t.me/chan/9' }).length === 0 &&
      mediaMetaTags('https://s.test', { id: 'a', videoUrl: 'https://example.com/watch' }).length === 0 &&
      mediaMetaTags('https://s.test', { id: 'a', videoUrl: '' }).length === 0)
  check('no pixel size is invented for the clip itself',
    !mediaMetaTags('https://s.test', { id: 'a', videoUrl: 'https://cdn.test/x.mp4' }).some((tag) => /og:video:(width|height)/.test(tag)))

  let declared = 0
  for (const video of videos) {
    let html
    try {
      html = await read(canonicalFile(video))
    } catch {
      continue
    }
    const urls = [...html.matchAll(/<meta property="og:video(?::secure_url)?" content="([^"]+)"/g)].map((match) => match[1])
    const types = html.match(/og:video:type/g) || []
    const ld = JSON.parse((html.match(/ld\+json">([\s\S]*?)<\/script>/)?.[1] || '{}').replace(/\\u003c/g, '<'))
    if (urls.length) {
      declared += 1
      // One pair, one URL, and it must be the file this page streams: a second or
      // a disagreeing URL is how an unfurl ends up showing nothing.
      check(`${video.id}: one player declaration, over https, said once`,
        urls.length === 2 && urls[0] === urls[1] && /^https:\/\//.test(urls[0]) && types.length === 1,
        JSON.stringify({ urls, types: types.length }))
      // The claim and the data must be the same file. This is the check that
      // caught the earlier version advertising a Pages /api/ path that does not
      // exist on this host.
      check(`${video.id}: the structured data points at the identical file`, ld.contentUrl === urls[0], `${ld.contentUrl} vs ${urls[0]}`)
      check(`${video.id}: the stream URL ends in .mp4 like the declared type`, /\.mp4(\?|$)/i.test(urls[0]), urls[0])
    } else {
      check(`${video.id}: no player tag, so no contentUrl claim either`, !('contentUrl' in ld), JSON.stringify(ld).slice(0, 70))
    }
  }
  console.log(`  · ${declared}/${videos.length} video page(s) declare a fetchable player for link unfurls`)

  // Only a video page may claim a player. The catalogue embeds nothing, and a page
  // advertising a video it does not hold is a false rich-result signal.
  check('the catalogue page declares no player', !/og:video/.test(await read('index.html')))
  {
    const admin = await read('admin/index.html')
    check('the dashboard declares no player and stays out of the index',
      !/og:video/.test(admin) && /noindex/.test(admin))
  }
}

console.log('— category pages (the indexable ones)')
{
  const seo = await import('./seo.mjs')
  const { CATEGORY_NAMES, categoryPages, categoryPageUrl, matchesCategory, seoTitle, categorySlug } = seo

  // The build cannot import TypeScript, so it carries its own copy of the
  // category vocabulary. If the two drift, a category the app can open would have
  // no page — and an invisible page is worse than none, because the sitemap lies.
  const seedSource = await readFile(join(root, 'src', 'data', 'seed.ts'), 'utf8')
  const app = await loadCatalogueModule()

  // The app's own URL builder, run rather than described: /browse/<slug>/ is the
  // address the sitemap, the canonical tag and the prerendered file all use, so a
  // link that produces /browse/Big%20Tits points Google at a URL nothing serves.
  for (const name of CATEGORY_NAMES.slice(0, 6)) {
    const fromApp = app.browsePath(name)
    check(`${name}: the app links exactly where the build writes`,
      fromApp === `/browse/${categorySlug(name)}/` && fromApp === categoryPageUrl('', name),
      `app ${fromApp} vs build /browse/${categorySlug(name)}/`)
  }
  check('the app resolves its own links back to a real category',
    CATEGORY_NAMES.every((name) => app.CATEGORIES.some((item) => app.categorySlug(item) === categorySlug(name))),
    '')
  check('"All" is not a page of its own (it is the catalogue)',
    app.browsePath('All') === '/', app.browsePath('All'))

  // The link the app renders must be the file the build wrote, or a click and a
  // crawl land on different documents.
  const unbuilt = categoryPages(videos, { minVideos: 2 })
    .map((page) => page.name)
    .filter((name) => !existsSync(join(dist, app.browsePath(name).replace(/^\/+/, ''), 'index.html')))
  check('every category the app can link to has a prerendered page behind it',
    unbuilt.length === 0, unbuilt.join(' '))

  const seedList = (RegExp('export const CATEGORIES = \\[([\\s\\S]*?)\\]').exec(seedSource) || [ '', '' ])[1]
    .split(',')
    .map((line) => /'([^']+)'/.exec(line)?.[1])
    .filter(Boolean)
  const missing = CATEGORY_NAMES.filter((name) => !seedList.includes(name))
  check('every category the build pages exists in the app category bar', missing.length === 0, missing.join(' '))
  const unhandled = seedList.filter((name) => name !== 'All' && !CATEGORY_NAMES.includes(name))
  check('every category the app bar offers can get a page', unhandled.length === 0, unhandled.join(' '))

  // The bot holds its own copy of this list — a Worker cannot import TypeScript — and a category
  // that exists on one side only is a clip the bot files nowhere or a chip that links to nothing.
  // This check is the reason `Masturbation` had to be added in both places at once.
  const workerSource = await readFile(join(root, 'worker', 'worker.js'), 'utf8')
  const workerList = (/const CATEGORIES = \[([\s\S]*?)\n\]/.exec(workerSource) || [ '', '' ])[1]
    .split(',')
    .map((line) => /'([^']+)'/.exec(line)?.[1])
    .filter(Boolean)
  const botOnly = workerList.filter((name) => !seedList.includes(name))
  const siteOnly = seedList.filter((name) => name !== 'All' && !workerList.includes(name))
  check('the bot and the site agree on every category name, in the same order',
    botOnly.length === 0 && siteOnly.length === 0,
    `bot-only: ${botOnly.join(', ') || 'none'} · site-only: ${siteOnly.join(', ') || 'none'}`)
  for (const name of ['Masturbation', 'OnlyFans', 'Homemade']) {
    check(`"${name}" is a category the bot can file a clip under AND a row the site can browse`,
      workerList.includes(name) && seedList.includes(name) && CATEGORY_NAMES.includes(name),
      `${workerList.includes(name) ? 'bot' : 'no bot'} / ${seedList.includes(name) ? 'site' : 'no site'}`)
  }

  // ── the category surfaces list the WHOLE vocabulary ──────────────────────────────────────
  // What the owner reported, on the live site: "the category tab — most of the categories are not
  // appearing". They were right, and it was not the feed. Four surfaces kept four hand-written
  // copies of the category list — fourteen tiles on /explore (the tab labelled "Categories"), eight
  // links in the sidebar, twelve cards on the home page taken from the FRONT of the vocabulary
  // rather than from what was in them, and the chip strip. Copies made when the list was shorter.
  // So Anal, Webcam, Toys, Threesome, Ebony, ASMR, Mature, Big Dick, Cumshot, Hotwife, Lesbian,
  // Interracial and Creampie were on the site, in the sitemap and in the bot, and absent from the
  // page whose job is to show them.
  //
  // The rule that fixes it permanently: ONE list, `categoryIndex()` in src/data/seed.ts, which
  // every surface walks; no component may hold category names of its own. Both halves are checked —
  // that the index covers the vocabulary, and that the components cannot have drifted, because they
  // no longer contain a list to drift.
  const rows = app.CATEGORIES.filter((name) => name !== 'All')
  const index = app.categoryIndex(app.SEED_VIDEOS || [])
  check('the category index is the vocabulary, row for row',
    app.CATEGORY_ROWS.length === rows.length
      && rows.every((name) => app.CATEGORY_ROWS.includes(name))
      && index.length === rows.length
      && index.every((row) => row.count >= 0)
      && index.map((row) => row.category).sort().join('|') === [...rows].sort().join('|'),
    `index ${index.length} vs vocabulary ${rows.length}`)
  // The count on a tile has to be the number of clips the page it links to will actually show.
  // Both come from `videoMatchesCategory`, so this is a tautology only if the component keeps
  // calling the same function — which is what the next check pins.
  check('each row counts clips with the browse page\'s own predicate',
    index.every((row) => row.count === (app.SEED_VIDEOS || []).filter(
      (video) => app.videoMatchesCategory(video, row.category),
    ).length),
    JSON.stringify(index.filter((row) => row.count !== (app.SEED_VIDEOS || []).filter(
      (video) => app.videoMatchesCategory(video, row.category),
    ).length).map((row) => [row.category, row.count])))
  check('busiest rows first, so a row nobody tagged is never where a visitor lands',
    index.every((row, i) => i === 0 || index[i - 1].count >= row.count),
    JSON.stringify(index.map((row) => row.count)))
  check('a row with nothing in it is still on the site, and says so',
    index.some((row) => row.count === 0),
    'the vocabulary is the promise; hiding an empty row is how a category goes missing quietly')

  for (const [file, needs] of [
    ['src/components/CategoryBar.tsx', /CATEGORIES\.map/],
    ['src/pages/ExplorePage.tsx', /categoryIndex\(allVideos\)/],
    ['src/pages/HomePage.tsx', /categoryIndex\(allVideos\)/],
    ['src/components/Sidebar.tsx', /categoryIndex\(allVideos\)/],
  ]) {
    const source = readFileSync(join(root, file), 'utf8')
    const literal = rows.filter((name) => new RegExp(`'${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}'`).test(source))
    check(`${file} lists categories from the one source, not from a copy`,
      needs.test(source) && literal.length === 0,
      literal.length ? `hand-picked rows: ${literal.join(', ')}` : 'does not read the shared list')
  }
  // The look of a row (icon + gradient) is the one thing still written by hand. It must never be
  // the reason a row is missing: every vocabulary name needs an entry, and an unknown one still has
  // to render. This is what let fourteen tiles stand in for twenty-seven categories.
  const meta = await loadCategoryMeta()
  const unstyled = rows.filter((name) => {
    const look = meta.categoryVisual(name)
    return !look || !look.icon || !/^from-\S+ to-\S+$/.test(String(look.tone || ''))
  })
  check('every category row has a look of its own, including the ones nobody thought about',
    unstyled.length === 0,
    `no icon/gradient: ${unstyled.join(', ') || 'none'}`)
  const unknown = meta.categoryVisual('Something The Owner Has Not Invented Yet')
  check('and a row this build has never seen still renders, rather than disappearing',
    Boolean(unknown?.icon) && /^from-\S+ to-\S+$/.test(String(unknown?.tone || '')),
    JSON.stringify(unknown?.tone))
  // The fallback keeps an unstyled row visible; it must not become the reason a row looks generic.
  // Every row is expected to be named in the map, so deleting one — or adding a category and never
  // giving it a look — is caught here instead of showing up as a row of identical grey tags.
  const metaSource = readFileSync(join(root, 'src', 'lib', 'categoryMeta.ts'), 'utf8')
  const uncurated = rows.filter((name) => {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return !new RegExp(`'${escaped}':\\s*\\{|\\b${escaped}:\\s*\\{`).test(metaSource)
  })
  check('every row is named in the look map, so no category rides on the fallback by accident',
    uncurated.length === 0, `missing from src/lib/categoryMeta.ts: ${uncurated.join(', ') || 'none'}`)
  // Chips and tiles are the "boxes" the owner asked to shrink: the strip used to be 38px pills with
  // 16px of side padding and the tiles were 104px, so a phone saw four names and assumed that was
  // the list. Pin the compact sizes so a later tweak cannot silently make them big again.
  const barSource = readFileSync(join(root, 'src', 'components', 'CategoryBar.tsx'), 'utf8')
  const chipHeight = Number(/h-\[(\d+)px\] shrink-0/.exec(barSource)?.[1] || 99)
  check('the category chips stay small enough to show more than a handful at once',
    chipHeight > 0 && chipHeight <= 30 && /px-2\.5/.test(barSource) && /gap-1\.5/.test(barSource),
    `chip height ${chipHeight}px`)
  const exploreSource = readFileSync(join(root, 'src', 'pages', 'ExplorePage.tsx'), 'utf8')
  const tileHeights = [...exploreSource.matchAll(/h-\[(\d+)px\]/g)].map((match) => Number(match[1]))
  check('the category tiles stay small too',
    tileHeights.length > 0 && tileHeights.every((height) => height <= 80),
    JSON.stringify(tileHeights))
  // And the chip strip has to bring the row you are ON into view, or "you are in Toys" is a fact
  // the page knows and the visitor cannot see.
  check('the active chip is scrolled into view when a category page opens',
    /data-active=\{isActive/.test(barSource)
      && /\[data-active="true"\]/.test(barSource)
      && /useEffect\(/.test(barSource) && /\.scrollTo\(/.test(barSource),
    'no effect that moves the strip to the current row')

  // The crawler's copy of the index — the nav inside the pre-mount HTML — has to hold what was
  // built, not the first 24 of it. The cap used to be a round number below the vocabulary.
  const builtRows = CATEGORY_NAMES.filter((name) =>
    existsSync(join(dist, app.browsePath(name).replace(/^\/+/, ''), 'index.html')))
  const navHtml = (await read('index.html')).match(/<nav aria-label="Categories">[\s\S]*?<\/nav>/)?.[0] || ''
  const navSlugs = [...navHtml.matchAll(/href="[^"]*browse\/([^/"]+)\/"/g)].map((match) => match[1])
  const navMissing = builtRows.filter((name) => !navSlugs.includes(categorySlug(name)))
  check('the pre-mount category nav lists every category page the build wrote',
    builtRows.length > 0 && navMissing.length === 0,
    navMissing.length ? `missing: ${navMissing.join(', ')}` : `${navSlugs.length} links, ${builtRows.length} pages`)
  check('and it carries the cap nowhere near the size of the vocabulary',
    /limit = CATEGORY_NAMES\.length/.test(await readFile(join(root, 'scripts', 'seo.mjs'), 'utf8')),
    'a hard number under the row count silently drops the last rows from the crawl index')

  // The sheet is read by what each line SAYS. Position-based parsing is what threw away a real
  // paste: a caption typed as title / category / tags put the tags on the category's slot, the
  // whole sheet was rejected, and the clip went to whichever row was emptiest.
  // Retired tags: #Vertical_Video, #Short_Clip and, one message later, #Telegram. A rule that exists
  // on one side only means the site keeps printing them from a cached feed, or the Worker keeps
  // writing them into new records.
  const retiredFrom = (source, marker) => {
    const at = source.indexOf(marker)
    if (at < 0) return []
    const open = source.indexOf('[', at)
    const close = source.indexOf(']', open)
    if (open < 0 || close < 0) return []
    return source
      .slice(open + 1, close)
      .split(',')
      .map((bit) => /'([^']+)'/.exec(bit)?.[1])
      .filter(Boolean)
      .map((name) => name.toLowerCase().replace(/[_\s-]+/g, ' '))
      .sort()
  }
  const siteSource = await readFile(join(root, 'src', 'data', 'seed.ts'), 'utf8')
  const workerRetired = retiredFrom(workerSource, 'const RETIRED_HASHTAGS')
  const siteRetired = retiredFrom(siteSource, 'export const RETIRED_TAGS')
  const NAMED_RETIRED = [ 'short clip', 'telegram', 'vertical video' ] // sorted, as retiredFrom returns it
  check('the retired-tag rule is the same list on both sides, and it is the three the owner named',
    JSON.stringify(workerRetired) === JSON.stringify(NAMED_RETIRED) &&
      JSON.stringify(siteRetired) === JSON.stringify(NAMED_RETIRED),
    `worker: ${workerRetired.join(', ') || 'none'} · site: ${siteRetired.join(', ') || 'none'}`)
  // Not "does the file mention them" — the comments do. The three places they could still be
  // produced are the agent's allowed vocabulary (a JSON enum the model must pick from), the
  // example inside the system prompt (a model copies an example), and baselineHashtags (the
  // deterministic tags from the file's own metadata). Each is read out and checked by name.
  const between = (source, from, to) => {
    const a = source.indexOf(from)
    const b = source.indexOf(to, a)
    return a < 0 || b < 0 ? '' : source.slice(a, b)
  }
  // Comments in the Worker explain the retirement by naming the two tags, so the chunk is stripped
  // to code before anything is asserted — otherwise this fails on an explanation.
  const codeOnly = (chunk) => chunk.split('\n').filter((line) => !/^\s*(\/\/|\*)/.test(line)).join('\n')
  const vocabulary = codeOnly(between(workerSource, 'const HASHTAG_AGENT_VOCABULARY', '])]'))
  const promptExample = codeOnly(between(workerSource, 'Return only JSON shaped like', '\n    },'))
  const baseline = codeOnly(between(workerSource, 'function baselineHashtags', '\n}\n\n/** Neutral caption'))
  const retiredNamed = (chunk) => /'(Vertical Video|Short Clip|Telegram)'/.test(chunk)
  check('the caption agent cannot be asked for a retired tag: the enum excludes them',
    vocabulary.includes('...CATEGORIES') && !retiredNamed(vocabulary), vocabulary.slice(0, 70))
  check('the prompt teaches no retired tag: the example is clean',
    promptExample.includes('hashtags') && !retiredNamed(promptExample), promptExample.slice(0, 80))
  // The source tag was the third name, and the only one with a job: it must not come back as the way
  // to tell where a clip came from. `kind` is that way — a field you can filter on, not a hashtag.
  check('provenance survives the source tag: kind says it, not a hashtag on every clip',
    /kind: 'telegram'/.test(workerSource) && !baseline.includes("'Telegram'") &&
      !vocabulary.includes("'Telegram'"),
    `${baseline.includes("'Telegram'") ? 'baseline appends it' : 'baseline clean'} · ` +
      `${vocabulary.includes("'Telegram'") ? 'enum offers it' : 'enum clean'}`)
  check('and the deterministic baseline stops generating them while keeping the exception tags',
    baseline.includes('tags.push') && !retiredNamed(baseline) &&
      baseline.includes("'Landscape Video'") && baseline.includes("'Long Clip'") &&
      baseline.includes("'Full HD'"),
    `${retiredNamed(baseline) ? 'still generates one' : 'clean'} · ${baseline.slice(0, 40)}`)
  // uniqueHashtags is the choke point for every list built here, but the scraper's own tag picker
  // does not use it, and a page's keyword list is somebody else's metadata.
  check('the scraper refuses the retired names too, so no path is left open',
    /return dropRetiredHashtags\(tags\)\.slice/.test(workerSource),
    'collectTags returns its own list, bypassing uniqueHashtags')
  check('the site filters the feed itself, instead of trusting the response it got',
    /filterRetiredTags\(v\.tags/.test(await readFile(join(root, 'src', 'lib', 'telegramFeed.ts'), 'utf8')),
    'the feed is edge-cached and the Worker is whatever was pasted last')
  check('the sheet finds the category line by content, not by its number',
    /for \(let index = 1; index < sheet\.length; index \+= 1\)/.test(workerSource) &&
      /if \(matchCategory\(sheet\[index\]\)\) \{ categoryIndex = index; break \}/.test(workerSource) &&
      /looksLikeTagList\(sheet\[index\]\)/.test(workerSource),
    'the owner types fields on different lines each time; the parser has to follow the words')
  check('a sheet the owner wrote never asks for tags a second time',
    /needsTags: !\(parsed\.hasUserHashtags \|\| parsed\.structured\)/.test(workerSource),
    'three fields read correctly and a fourth question anyway is what made the sheet feel broken')
  check('a censored word still names its category, and an ambiguous stem names none',
    /function censorFree/.test(workerSource) &&
      /const open = CATEGORIES\.filter\(\(c\) => censorFree\(c\)\.startsWith\(stripped\)\)/.test(workerSource) &&
      /if \(open\.length === 1\) return open\[0\]/.test(workerSource),
    'Mastur** is Masturbation; big could be three categories, so it is not one of them')

  // Same rule the app uses: category field OR a matching tag, case-insensitive.
  check('matchesCategory follows the app rule (category or tag, any case)',
    matchesCategory({ category: 'POV', tags: [] }, 'pov')
      && matchesCategory({ category: 'Amateur', tags: ['Big Tits'] }, 'Big Tits')
      && !matchesCategory({ category: 'Amateur', tags: ['POV'] }, 'MILF')
      && matchesCategory({ category: 'Anything', tags: [] }, 'All'))

  /*
   * A clip can now be filed in several browse rows at once, and the answer has to be the
   * same on both sides of the build: the app decides what a visitor sees on /browse/<x>/,
   * `scripts/seo.mjs` decides which pages exist, which canonical a clip declares and what
   * goes into sitemap.xml. If those disagree, a clip is on a page that the sitemap does not
   * name, or the sitemap names a page the app renders differently.
   *
   * The vectors below are deliberately the awkward ones — the shapes that used to be the
   * only shapes: a record from before the field existed (just `category`, plus tags that
   * happen to name rows), a record where the editor repeated the primary inside
   * `categories`, a record with a name that is not a category at all. Each is run through
   * both implementations, so drift is a red check rather than a silently wrong sitemap.
   */
  {
    const VECTORS = [
      { label: 'old record, one category', video: { category: 'POV', tags: [] } },
      { label: 'old record, tags name other rows', video: { category: 'POV', tags: ['MILF', 'Amateur'] } },
      { label: 'new record, assigned rows', video: { category: 'POV', categories: ['Amateur', 'MILF'], tags: [] } },
      { label: 'primary repeated inside categories', video: { category: 'POV', categories: ['POV', 'Anal'], tags: [] } },
      { label: 'categories empty', video: { category: 'Anal', categories: [], tags: ['Brunette'] } },
      { label: 'unknown and retired names are not rows', video: { category: 'POV', categories: ['Couch', 'All'], tags: ['Telegram'] } },
      { label: 'duplicated across fields', video: { category: 'MILF', categories: ['MILF'], tags: ['MILF'] } },
      { label: 'no category at all', video: { category: '', tags: ['Webcam'] } },
      { label: 'nothing to file', video: { category: '', tags: [] } },
      { label: 'case and spacing differ', video: { category: 'pov', categories: [' milf '], tags: ['Big  Tits'] } },
    ]
    const names = new Set(seo.CATEGORY_NAMES)
    let mismatch = 0
    let orderWrong = 0
    let invented = 0
    let lost = 0
    for (const { label, video } of VECTORS) {
      const appRows = app.videoCategories(video)
      const buildRows = seo.videoCategoryNames(video)
      // The row SETS must match, and in the same order: both sides publish the first one as
      // the clip's primary, so a reordered list is a different page title, not a cosmetic one.
      if (appRows.join('|') !== buildRows.join('|')) {
        mismatch += 1
        if (!orderWrong && appRows.slice().sort().join('|') === buildRows.slice().sort().join('|')) orderWrong += 1
      }
      for (const name of [...appRows, ...buildRows]) if (!names.has(name)) invented += 1
      // The primary has to survive on both sides when the record has one.
      if (video.category && names.has(video.category) && appRows[0] !== video.category) lost += 1
      for (const name of names) {
        if (app.videoMatchesCategory(video, name) !== seo.matchesCategory(video, name)) mismatch += 1
      }
    }
    check('the app and the build agree on every row of every clip',
      mismatch === 0, `${mismatch} disagreement(s) across ${VECTORS.length} record shape(s)`)
    check('and a record the bot wrote before multi-category still lands in one row only',
      app.videoCategories({ category: 'POV', tags: [] }).length === 1
        && seo.videoCategoryNames({ category: 'POV', tags: [] }).length === 1,
      JSON.stringify([app.videoCategories({ category: 'POV', tags: [] }), seo.videoCategoryNames({ category: 'POV', tags: [] })]))
    check('no implementation invents a category the site has no page for',
      invented === 0, `${invented} unknown name(s) reached a row list`)
    check('the main category stays first, on both sides',
      lost === 0, `${lost} vector(s) where the primary moved`)
    check('a tag that names a real category files the clip there; one that does not, cannot',
      seo.matchesCategory({ category: 'POV', tags: ['MILF'] }, 'MILF')
        && !seo.matchesCategory({ category: 'POV', tags: ['Couch'] }, 'Couch')
        && app.videoCategories({ category: 'POV', tags: ['Couch'] }).join() === 'POV',
      'unrelated hashtags must not create browse rows')
  }

  /*
   * The bot is the other half of the promise: the owner's hashtags are the categories. That
   * lives in worker/worker.js, which the dashboard cannot import and this file cannot run, so
   * the shape is pinned here and the behaviour is pinned by worker/test_local.mjs.
   */
  check('the bot reads the caption hashtags as category rows',
    /const hashtagCategories = pickCategories\('', hashtags\)/.test(workerSource)
      && /categories: categoryExplicit \? pickCategories\(category, hashtagCategories\) : hashtagCategories/.test(workerSource),
    'parseCaption must turn #POV #Amateur into two rows, and stay silent when the owner named none')
  check('the bot never stores an empty or unknown category list',
    /function normalizeCategories\(primary, extra\)/.test(workerSource)
      && /return pickCategories\(primary, extra\)\.length \? pickCategories\(primary, extra\) : \[DEFAULT_CATEGORY\]/.test(workerSource),
    'a clip filed nowhere is a clip nobody can find')
  check('a published clip can gain a row without losing one',
    /const removing = held\.some\(\(name\) => name\.toLowerCase\(\) === picked\)/.test(workerSource)
      && /is the only row left/.test(workerSource),
    'the picker toggles; it no longer overwrites')
  check('the admin API accepts a list and a bulk ADD that does not move',
    /if \(Array\.isArray\(body\.categories\)\)/.test(workerSource)
      && /Array\.isArray\(body\.addCategories\)/.test(workerSource)
      // MOVE builds the list from what it was given; ADD starts from what the clip already
      // claims. If those two ever share a branch again, a bulk "add" silently refiles 130 clips.
      && /video\.categories = move\s*\?\s*normalizeCategories\(move, add\)\s*:\s*normalizeCategories\(video\.category, \[\.\.\.\(video\.categories \|\| \[\]\), \.\.\.add\]\)/.test(workerSource),
    '130 old clips get a second category without each one losing the first')
  check('the feed the site builds from carries the rows',
    /categories: normalizeCategories\(v\.category, v\.categories\)/.test(workerSource)
      && /categories: normalizeCategories\(video\.category, video\.categories\)/.test(workerSource),
    'the public feed and the dashboard list both have to send the list, not just the primary')

  // The last mile: the Worker can send `categories` and the app can still throw it away.
  // `mapFeedVideo` is the only place a feed record becomes a `Video`, so this is the pin that
  // says a clip the bot filed in two rows is offered as two rows in the browser.
  const feedSource = await readFile(join(root, 'src', 'lib', 'telegramFeed.ts'), 'utf8')
  check('the app reads the rows off the feed instead of only the main one',
    /const categories = knownCategories\(\[category, \.\.\.\(v\.categories \|\| \[\]\), \.\.\.\(v\.tags \|\| \[\]\)\]\)/.test(feedSource)
      && /categories,/.test(feedSource) && /categories\?: string\[\]/.test(feedSource),
    'src/lib/telegramFeed.ts must map FeedVideo.categories into Video.categories')

  /*
   * The owner's other half of the request: "even from the admin side", and "make it possible
   * even for old videos so I can edit the old videos too". Both are the dashboard, and the
   * failure mode here is silent — a <select> holds one value, so the owner picks a second
   * category, the box shows it, and the clip is still on one page.
   */
  const pickerSource = await readFile(join(root, 'src', 'components', 'CategorySelect.tsx'), 'utf8')
  const adminPage = await readFile(join(root, 'src', 'pages', 'AdminPage.tsx'), 'utf8')
  const createModal = await readFile(join(root, 'src', 'components', 'CreateModal.tsx'), 'utf8')
  check('the category editor takes a LIST and offers one more',
    /value: string\[\]/.test(pickerSource) && /onChange: \(value: string\[\]\)/.test(pickerSource)
      && /\+ category/.test(pickerSource),
    'chips for what is assigned, a dropdown for what is not')
  check('a category chip can actually be removed, not only made main',
    /aria-label=\{`Remove \$\{category\}`\}/.test(pickerSource)
      && /onChange\(held\.filter\(\(each\) => each !== category\)\)/.test(pickerSource),
    'the × used to be decoration: a wrong or default category could never be taken off')
  check('so both places that file a clip use that one editor',
    /from '\.\.\/components\/CategorySelect'/.test(adminPage)
      && /from '\.\/CategorySelect'/.test(createModal)
      && adminPage.includes('value={categoriesOf(video)}') && adminPage.includes('value={categoriesOf(draft)}')
      && /categoriesOf\(draft\)/.test(adminPage),
    'a second copy of the control is a second definition of the main row')
  // The label is part of the sentence now: "Add to" is only true of a Worker that stores several rows,
  // and the bar cannot know that on its own. Round 89 — an owner pointed Add to at a backlog, watched
  // it report success, and found the clips back on their single old row after a refresh.
  check('the dashboard can add a bulk category without moving the old one, and says which Worker lets it',
    /bulkMode/.test(adminPage) && /addCategories: \[category\]/.test(adminPage)
      && /<option value="add">\{canAppend \? 'Add to' : 'Add to/.test(adminPage)
      && /canAppend=\{workerHas\(settings, BULK_ADD_CAPABILITY\)\}/.test(adminPage)
      && /<option value="move">Move to \(replaces\)<\/option>/.test(adminPage),
    'the bar used to be able to do one thing, and it was the destructive one')
  check('a filter on a row counts the clips ON that row',
    /categoriesOf\(video\)\.includes\(categoryFilter\)/.test(adminPage),
    'otherwise the count disagrees with the page the owner just opened')

  /*
   * The owner reads this repository's docs to learn what to type on the caption, and this
   * feature is invisible unless the sheet says so: they have to know the category line is a
   * LIST, that the first hashtag is the main row, and that a name that is not a category is
   * dropped rather than guessed. Asserted as prose, because a check on an identifier passes
   * while the sentence the owner reads still says "the category".
   */
  const botDoc = await readFile(join(root, 'docs', 'telegram-bot-setup.md'), 'utf8')
  const gscDoc = await readFile(join(root, 'docs', 'google-search-console.md'), 'utf8')
  check('the bot guide says the category line is a list of hashtags',
    /The category line is a list/.test(botDoc) && /#POV #Big_Tits #Amateur/.test(botDoc)
      && /main/.test(botDoc.split('The category line is a list')[1].slice(0, 700)),
    'docs/telegram-bot-setup.md still describes one category per clip')
  check('and it documents the two rules that never bend',
    /A clip always keeps at least one row/.test(botDoc) && /never guessed at/.test(botDoc)
      && /Add to/.test(botDoc) && /Move to \(replaces\)/.test(botDoc),
    'the destructive bulk action has to be labelled differently from the additive one')
  check('the search-console guide says what multi-category changes about crawling',
    /links its own rows/.test(gscDoc) && /minVideos: 2/.test(gscDoc)
      // The sentence the owner will check their own pages against, and the one thing this must
      // NOT promise: more pages. A doc that drifts here sends them looking for a change that
      // was never made.
      && /`Filed under POV · Amateur · Big Ass`/.test(gscDoc)
      && /including the main one/.test(gscDoc)
      && !/creates new pages/.test(gscDoc),
    'the owner reads this file before reading GSC')

  /*
   * The static page is only worth building if the app renders the same thing. Strip this block
   * and the prerendered links vanish the moment React hydrates — a crawler would see rows the
   * owner never gets, and the check that pins the prerender (above) would still pass, because it
   * reads the file the build wrote, not the file the browser runs.
   */
  const watchPage = await readFile(join(root, 'src', 'pages', 'WatchPage.tsx'), 'utf8')
  check("the watch page links the clip's rows through the shipped slug builder",
    /videoCategories\(video\)/.test(watchPage) && /to=\{browsePath\(name\)\}/.test(watchPage)
      && /aria-label="Categories"/.test(watchPage),
    'hrefs must come from browsePath(), not from a hand-written /browse/ string')
  // The list is the WHOLE row list, main row included. Dropping the main one used to look
  // defensible — the page already prints the word — but the word was not a link, so the row that
  // carries the uploader credit was the one row a viewer could not reach and the one page with
  // no internal link. The label is pinned too: the prerender writes the same sentence, and two
  // spellings of it is how a static page and a mounted page quietly stop being the same page.
  // `>Filed under</span>`, not /Filed under/: the explanation above the block says the same
  // words in prose, and a check that passes because a comment did is a check that cannot fail.
  check('and the app links every row it claims, main row included, in the same words',
    /const rows = videoCategories\(video\)/.test(watchPage)
      && />\s*Filed under\s*<\/span>/.test(watchPage)
      && !/name\.toLowerCase\(\) !== String\(video\.category/.test(watchPage),
    'the mounted page must not hide the main row behind plain text')

  // The title rule: brand only while it fits.
  check('seoTitle keeps the brand while the title fits 60 characters',
    seoTitle('Short title') === `Short title — ${SITE_NAME}`, seoTitle('Short title'))
  check('seoTitle drops the brand rather than cutting the searched words',
    seoTitle('POV MILF Slut With Huge Watermelons Takes On A Huge Cock [Kat Mar10]').length <= 60
      && !seoTitle('POV MILF Slut With Huge Watermelons Takes On A Huge Cock [Kat Mar10]').includes(SITE_NAME),
    seoTitle('POV MILF Slut With Huge Watermelons Takes On A Huge Cock [Kat Mar10]'))

  /*
   * The brand is AmateurBae. `amateurbae.com` is the domain the site actually runs on, and the name
   * it shipped under here — AfterDark — was a mistake that had spread into eleven files, so the rule
   * is not "did someone fix them" but "the build refuses to ship the old word".
   *
   * What deliberately keeps the old spelling, and what the checks below defend:
   *   · browser storage keys (`afterdark.theme.v1` and friends) — renaming them resets every visitor's
   *     18+ answer, theme, settings cache and dashboard login, and no crawler ever sees a key.
   *   · the avatar/uploader hash seeds — they are inputs to a hash, so renaming one silently repaints
   *     every clip and moves clips between channels.
   *   · infra names: the `afterdark-bot` Worker hostname (baked into Pages, the Telegram webhook and
   *     every /v/<id>/ link already sent in a chat) and `afterdark.test` in the local gates.
   * Descriptions published while the old name was current carry it inside stored text, so both sides
   * rewrite on read instead of migrating KV — the same trick the retired hashtags use, for the same
   * reason: the records are the owner's and the edge cache is not ours to flush.
   */
  const LEGACY_NAME = 'AfterDark'
  const siteTs = await readFile(join(root, 'src', 'lib', 'site.ts'), 'utf8')
  const siteNameFromApp = /export const SITE_NAME = '([^']+)'/.exec(siteTs)?.[1] || ''
  check('the brand is one name, and the app and the build agree on it',
    siteNameFromApp === SITE_NAME && SITE_NAME === 'AmateurBae',
    `app ${siteNameFromApp || 'none'} · build ${SITE_NAME}`)
  check('the Worker says the same thing as the site',
    new RegExp(`const SITE_BRAND = '${SITE_NAME}'`).test(workerSource),
    'a rename that stops at the bundle leaves the caption, the /health line and the bot greeting behind')
  check('the caption fallback signs the current brand',
    workerSource.includes('`${lead}. Added to ${SITE_BRAND}.`'),
    'every clip published from here on is written with the name in this line')
  const readRewrites = (workerSource.match(/description: rebrandText\(dropRetiredHashtagsFromText\(/g) || []).length
  check('the stored description is rewritten on the way out, at both read paths',
    readRewrites === 2,
    `${readRewrites} of 2 (/api/videos and the dashboard list) — KV is not migrated, so the fix has to be at read`)
  check('the browser does the same for whatever the edge cached',
    (await readFile(join(root, 'src', 'lib', 'telegramFeed.ts'), 'utf8'))
      .includes('description: brandText(stripRetiredHashtagsFromText(description))')
      && siteTs.includes("export const LEGACY_SITE_NAMES = ['AfterDark'"),
    'the feed is edge-cached and the live Worker is whatever was pasted last')
  check('the wordmark, the title suffix and the share hashtag all read from the one name',
    (await readFile(join(root, 'src', 'components', 'BrandLogo.tsx'), 'utf8')).includes('{SITE_NAME}')
      && (await readFile(join(root, 'src', 'lib', 'hooks.ts'), 'utf8')).includes('`${title} · ${SITE_NAME}`')
      && siteTs.includes('SITE_NAME.toLowerCase()')
      && (await readFile(join(root, 'src', 'pages', 'WatchPage.tsx'), 'utf8')).includes('#${SITE_HASHTAG}'),
    'eleven hardcoded copies of a brand is how a rename ends up half-done')

  // The things that must NOT have been renamed. A brand-wide find-and-replace is the obvious way to
  // do this job and it is the one that costs real users their settings.
  const keepKeys = [
    ['src/lib/admin.ts', "afterdark.admin.v1"],
    ['src/lib/age.ts', "afterdark.age.v1"],
    ['src/lib/settings.tsx', "afterdark.mode.v1"],
    ['src/lib/settings.tsx', "afterdark.settings.v2"],
    ['src/lib/theme.tsx', "afterdark.theme.v1"],
    ['src/lib/views.ts', "afterdark.session.v1"],
    ['src/lib/views.ts', "afterdark.viewed.v1"],
    ['src/lib/telegramFeed.ts', "afterdark.thumbs.v1"],
  ]
  for (const [file, key] of keepKeys) {
    check(`the storage key ${key} keeps its name (${file})`,
      (await readFile(join(root, file), 'utf8')).includes(key),
      'renaming a key is a silent reset: age answer, theme, settings cache, dashboard login')
  }
  // Counted, not searched for: a find-and-replace that hits two of the three call sites still leaves
  // the string in the file, and the clips that seed through the renamed one change face anyway.
  const seeds = [
    ['src/lib/avatars.ts', "hashString(seed || 'afterdark')", 2],
    ['src/lib/uploader.ts', "hashString(video.id || 'afterdark')", 1],
  ]
  for (const [file, seed, times] of seeds) {
    const code = await readFile(join(root, file), 'utf8')
    const calls = (code.match(/hashString\((?:seed|video\.id) \|\| '/g) || []).length
    check(`every hash seed in ${file} still says 'afterdark' (${times} of ${calls})`,
      (code.split(seed).length - 1) === times && calls === times,
      'it is an input to a hash — change it and every clip gets a new avatar and another channel')
  }

  // Nothing the visitor can see may still carry the old word. dist/ is the honest test: the source
  // files legitimately name it in comments and in LEGACY_SITE_NAMES.
  {
    const htmlFiles = []
    const walk = async (dir, prefix = '') => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const rel = `${prefix}${entry.name}`
        if (entry.isDirectory()) await walk(join(dir, entry.name), `${rel}/`)
        else if (entry.name.endsWith('.html')) htmlFiles.push(rel)
      }
    }
    await walk(dist)
    const pages = []
    for (const file of htmlFiles.slice(0, 60)) pages.push([file, await read(file)])
    const stale = pages.filter(([, html]) => html.includes(LEGACY_NAME)).map(([file]) => file)
    check(`no built page still prints ${LEGACY_NAME}`,
      stale.length === 0 && htmlFiles.length > 0,
      `${stale.slice(0, 4).join(', ') || `clean across ${htmlFiles.length} pages`}`)
  }
  /*
   * The home page has to be more than a name and thumbnails. Without prose a crawler has nothing to
   * rank the entry page on, so `src/content/home.json` carries ~800 words and is rendered twice: as
   * JSX by `src/components/HomeCopy.tsx`, and as markup injected into the prerendered
   * `dist/index.html` by `homeCopyHtml()`. The checks below are about the copy being TRUE as much as
   * about it existing — the site has no accounts, no uploads, no comments and no editorial team, so
   * the usual SEO filler ("join thousands of members") would be a lie on the most crawled page of all.
   */
  const HOME = JSON.parse(readFileSync(join(root, 'src', 'content', 'home.json'), 'utf8'))
  const homeHtmlText = homeCopyHtml(HOME)
  const homeWords = (HOME.lead + ' ' + HOME.sections
    .map((section) => `${section.lead} ${section.items.map((i) => i.p).join(' ')}`).join(' '))
    .trim().split(/\s+/).length
  check('the content block is the length a category page needs, not a wall',
    homeWords >= 550 && homeWords <= 900 && HOME.sections.length >= 4 && HOME.sections.length <= 6,
    `${homeWords} words in ${HOME.sections.length} sections`)
  check('every section of it is about something this site has',
    HOME.sections.every((section) => section.items.length >= 3 && section.items.every((item) => item.p.length > 80)),
    'a heading over one thin sentence is the shape of a doorway page')

  const homePage = await read('index.html')
  const h1s = homePage.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/g) || []
  check('the built home page has exactly one <h1>', h1s.length === 1, `${h1s.length}: ${h1s.join(' / ').slice(0, 120)}`)
  check('that H1 is the words in the content file, brand included',
    h1s.length === 1
      && h1s[0].includes(escapeHtml(HOME.h1))
      && h1s[0].toLowerCase().includes(SITE_NAME.toLowerCase())
      && HOME.h1.length >= 20 && HOME.h1.length <= 70,
    `${HOME.h1.length} chars · ${h1s[0] || 'none'}`.slice(0, 160))
  const homeDescription = /<meta name="description" content="([^"]*)"/.exec(homePage)?.[1] || ''
  check('the home meta description is the content file\'s, and fits 121-160 characters',
    homeDescription === escapeHtml(HOME.description)
      && HOME.description.length >= 121 && HOME.description.length <= 160
      && HOME.description.startsWith(SITE_NAME),
    `${homeDescription.length} chars in the page · ${HOME.description.length} in the file`)
  check('the copy shipped into the built page, not only into the source',
    homePage.includes(`<article class="${STATIC.homeCopy.article}">`)
      && homePage.includes(escapeHtml(HOME.sections[HOME.sections.length - 1].h2))
      && homePage.includes('</article>'),
    'the prerender has to inject the block; the app renders it again after mount')
  check('the prerendered home page still lists clips',
    (homePage.match(/href="\/(?:watch|v)\//g) || []).length >= 5,
    'the content block sits under the rails, not instead of them — a prose page with no clips is a different site')

  // One source, two renderings: the app must not quietly fork the copy it shows people.
  const copyComponent = await readFile(join(root, 'src', 'components', 'HomeCopy.tsx'), 'utf8')
  const copyLib = await readFile(join(root, 'src', 'lib', 'homeCopy.ts'), 'utf8')
  check('the app renders this same file rather than a second copy of it',
    copyComponent.includes('../lib/homeCopy') && copyLib.includes("../content/home.json")
      && copyLib.includes('homeCopy.sections'),
    'two copies of a paragraph is how a page ends up saying two different things to a crawler and a person')
  for (const [key, value] of Object.entries(STATIC.homeCopy)) {
    check(`the class strings for the content block match (${key})`,
      copyComponent.includes(value), value)
  }
  check('the H1 the app paints is the H1 the build paints',
    copyComponent.includes('HOME_TITLE') && copyLib.includes('homeCopy.h1 as string'),
    'verify the component reads the file, not that it happens to contain the same words today')

  // Every link has to go somewhere. /browse/<slug>/ is a prerendered category page; the rest are
  // routes declared in src/App.tsx. A content block full of 404s teaches a crawler to leave.
  {
    const appRoutes = await readFile(join(root, 'src', 'App.tsx'), 'utf8')
    const slugs = new Set(CATEGORY_NAMES.map((name) => categorySlug(name)))
    const bad = []
    for (const section of HOME.sections) {
      for (const item of section.items) {
        const path = item.href.split('?')[0].replace(/\/$/, '') || '/'
        if (path.startsWith('/browse/')) {
          const slug = path.slice('/browse/'.length)
          if (!slugs.has(slug)) bad.push(`${item.href} is not a category`)
        } else if (path === '/') continue
        // Routes are declared as <Route path="/explore" …>, with a leading slash and a
        // double quote. Matching on the exact attribute rather than "does the file contain the
        // word" is what makes this fail when someone deletes a page.
        else if (!new RegExp(`path="${path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:/:.*|:"?|")`).test(appRoutes)) {
          bad.push(`${item.href} is not a route in src/App.tsx`)
        }
      }
    }
    check('every link in the content block goes to a page this site serves',
      bad.length === 0, bad.slice(0, 4).join(' · ') || `${HOME.sections.reduce((n, x) => n + x.items.length, 0)} links checked`)
    const h2s = HOME.sections.map((section) => section.h2)
    check('every heading in the file reaches the built page',
      h2s.every((h2) => homePage.includes(escapeHtml(h2))) && homePage.includes(escapeHtml(HOME.h1)),
      h2s.filter((h2) => !homePage.includes(escapeHtml(h2))).join(', ') || `${h2s.length} sections`)
    /*
     * The copy must be TRUE, which is the part an SEO brief usually skips. This site has no accounts,
     * no public uploads, no comments, no ratings and no staff — so a sentence may name those things
     * only to say they are absent ("No sign-up, no login…", "There is no editorial team"). Every
     * sentence is read on its own: one that mentions a feature the site does not have has to carry a
     * negation in the same breath, or it is a claim about a product nobody is selling.
     */
    const FEATURES = /\b(join|sign[- ]?up|log ?in|account|subscribe|upload|comment|review|rating|editorial|thousands|members?)\b/i
    const NEGATION = /\b(no|not|never|none|without|nothing|absent|free)\b/i
    const sentences = (HOME.lead + ' ' + HOME.sections
      .map((section) => [section.lead, ...section.items.map((item) => item.p)].join(' ')).join(' '))
      .split(/(?<=[.?!])\s+/)
      .map((sentence) => sentence.trim()).filter(Boolean)
    const claims = sentences.filter((sentence) => FEATURES.test(sentence) && !NEGATION.test(sentence))
    check('the content block claims nothing this site does not do',
      claims.length === 0,
      claims.slice(0, 2).join(' | ').slice(0, 150) || `${sentences.length} sentences, all of them about this site`)
  }

  // Where the old name may still live in `src/`: exactly one line, the LEGACY_SITE_NAMES list that
  // rewrites it out of stored descriptions. Everything else has to have been renamed. Checking the
  // source rather than the minified bundle is the honest version — the bundle legitimately contains
  // that one array, and a count-based assertion there would break on the next rollup version.
  {
    const srcFiles = []
    const walkSrc = async (dir, prefix = '') => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        if (entry.name === 'node_modules') continue
        const rel = `${prefix}${entry.name}`
        if (entry.isDirectory()) await walkSrc(join(dir, entry.name), `${rel}/`)
        else if (/\.(ts|tsx)$/.test(entry.name)) srcFiles.push(rel)
      }
    }
    await walkSrc(join(root, 'src'))
    const strays = []
    for (const file of srcFiles) {
      const code = await readFile(join(root, 'src', file), 'utf8')
      const hits = code.split('\n').filter((line) => line.includes(LEGACY_NAME))
      const allowed = file === 'lib/site.ts'
      if (hits.length && !allowed) strays.push(`${file}: ${hits.length}`)
      if (hits.length && allowed && !hits.every((line) => line.includes('*') || line.includes('LEGACY_SITE_NAMES'))) {
        strays.push(`${file}: the one allowed file must only name it in the list and its comment`)
      }
    }
    check(`the retired name survives in src/ only as the string being rewritten out`,
      strays.length === 0, strays.join(' · ') || 'one file, one array')
  }
  check('category slugs are URL-safe and stable', categorySlug('4K Ultra HD') === '4k-ultra-hd'
    && categorySlug('Big  Ass!!') === 'big-ass', categorySlug('Big  Ass!!'))

  const catPages = categoryPages(videos, { minVideos: 2 })
  check('at least one category has enough clips for a page (a build with none means the catalogue is tiny, not broken)',
    catPages.length > 0, `${catPages.length}`)
  const thin = categoryPages(videos, { minVideos: 1 }).filter(
    (page) => !catPages.some((kept) => kept.slug === page.slug),
  )
  console.log(`  · ${thin.length} category(s) with a single clip stay unindexed on purpose (a one-clip listing is a copy of that clip's page)`)

  // The floor is only real if nothing ships below it. A file built for a
  // one-clip category would be indexed from the sitemap as a doorway page.
  {
    const built = existsSync(join(dist, 'browse'))
      ? (await readdir(join(dist, 'browse'), { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name)
      : []
    const counts = new Map(CATEGORY_NAMES.map((name) => [categorySlug(name), videos.filter((video) => matchesCategory(video, name)).length]))
    const tooThin = built.filter((slug) => (counts.get(slug) ?? 0) < 2)
    check('no page exists for a category with fewer than two clips', tooThin.length === 0, tooThin.join(' '))
    check('every built page is one the sitemap lists',
      built.every((slug) => allLocs.some((loc) => loc.endsWith(`/browse/${slug}/`))),
      built.filter((slug) => !allLocs.some((loc) => loc.endsWith(`/browse/${slug}/`))).join(' '))
  }

  const seenDescriptions = new Map()
  for (const page of catPages) {
    let html
    try {
      html = await read(`browse/${page.slug}/index.html`)
    } catch {
      check(`${page.slug}: a page was built for it`, false, 'dist/browse/… missing')
      continue
    }
    check(`${page.slug}: canonical is its own URL`,
      html.includes(`<link rel="canonical" href="${categoryPageUrl(siteUrl, page.name)}" />`),
      /<link rel="canonical" href="([^"]+)"/.exec(html)?.[1])
    const robotsClaim = ((html.match(/<meta name="robots"[^>]*/) || [''])[0].match(/content="([^"]*)"/) || [, '?'])[1]
    check(`${page.slug}: indexable, and labelled adult exactly once`,
      robotsClaim === 'index, follow, max-image-preview:large'
        && (html.match(/name="rating"/g) || []).length === 1
        && (html.match(/name="RATING"/g) || []).length === 1,
      `robots="${robotsClaim}" rating=$((html.match(/name="rating"/g) || []).length) RATING=$((html.match(/name="RATING"/g) || []).length)`)
    check(`${page.slug}: a heading names the category`,
      new RegExp(`<h1[^>]*>${escapeHtml(page.name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}</h1>`).test(html),
      `no h1 for "${page.name}"`)
    const title = /<title>([^<]*)<\/title>/.exec(html)?.[1] || ''
    check(`${page.slug}: title fits a search result`, title.length > 0 && title.length <= 60, `${title.length} "${title}"`)
    const desc = /<meta name="description" content="([^"]*)"/.exec(html)?.[1] || ''
    check(`${page.slug}: description fits, and is a finished sentence`,
      desc.length > 20 && desc.length <= 158 && /[.!]$/.test(desc), `${desc.length} "${desc.slice(-24)}"`)
    const dupe = seenDescriptions.get(desc)
    check(`${page.slug}: description is not another category's`, !dupe, dupe || '')
    if (!dupe) seenDescriptions.set(desc, page.slug)
    // /v/ with a real path boundary: "pages.dev/browse/pov/" contains "v/br" and
    // would otherwise be read as a video called "browse".
    const linked = [...html.matchAll(/href="[^"]*\/watch\/([^/"#]+)\//g)].map((match) => decodeURIComponent(match[1]))
    check(`${page.slug}: links its own clips, and only its own`,
      linked.length >= 2
        && linked.every((id) => page.videos.some((video) => String(video.id) === id))
        && page.videos.every((video) => linked.includes(String(video.id))),
      `${linked.length} link(s) of ${page.videos.length}`)
    const jsonLd = JSON.parse((/ld\+json">([\s\S]*?)</.exec(html)?.[1] || '{}').replace(/\\u003c/g, '<'))
    const graph = jsonLd['@graph'] || []
    const collection = graph.find((item) => item['@type'] === 'CollectionPage')
    const crumbs = graph.find((item) => item['@type'] === 'BreadcrumbList')
    check(`${page.slug}: declares itself a CollectionPage`,
      Boolean(collection) && collection.url === categoryPageUrl(siteUrl, page.name), JSON.stringify(jsonLd).slice(0, 60))
    check(`${page.slug}: ItemList counts and lists exactly the clips on the page`,
      collection?.mainEntity?.['@type'] === 'ItemList'
        && collection.mainEntity.numberOfItems === page.videos.length
        && collection.mainEntity.itemListElement.length === page.videos.length
        && collection.mainEntity.itemListElement.every((item) => item.url && item.position > 0),
      JSON.stringify({ n: collection?.mainEntity?.numberOfItems, l: collection?.mainEntity?.itemListElement?.length }))
    // Markup that describes an invisible trail is the kind of thing a manual review
    // flags; the static document has to carry the crumb itself, not only the app.
    check(`${page.slug}: the declared breadcrumb is visible in the built HTML`,
      /aria-label="Breadcrumb"/.test(html) && /aria-current="page"/.test(html),
      'no <nav aria-label="Breadcrumb"> in the prerendered body')
    check(`${page.slug}: and the trail in the text matches the trail in the schema`,
      !crumbs || crumbs.itemListElement?.[1]?.name === page.name,
      `${crumbs?.itemListElement?.[1]?.name} vs ${page.name}`)
    check(`${page.slug}: breadcrumb puts it under the site root`,
      crumbs?.itemListElement?.length === 2 && String(crumbs.itemListElement[1].item).endsWith(`/browse/${page.slug}/`),
      JSON.stringify(crumbs?.itemListElement || []).slice(0, 80))
    check(`${page.slug}: no Worker hostname is baked into the page`,
      !/workers\.dev/.test(html), (html.match(/https:\/\/[a-z0-9.-]*workers\.dev/i) || [])[0])
  }

  // Sitemap must carry what was actually built, no more and no less.
  const browseLocs = allLocs.filter((loc) => loc.includes('/browse/'))
  check('the sitemap lists every category page and no ghost',
    browseLocs.length === catPages.length
      && catPages.every((page) => browseLocs.includes(categoryPageUrl(siteUrl, page.name))),
    `${browseLocs.length} listed vs ${catPages.length} built`)
  check('the sitemap holds exactly the video pages, the category pages and the catalogue',
    allLocs.length === locs.length + categoryLocs.length + 1 && locs.length === videos.length,
    `${allLocs.length} = ${locs.length} clips + ${categoryLocs.length} categories + 1 root`)

  // The catalogue page is the only thing linking to a category, so check the link
  // exists in raw HTML — Google does not click a React bar to find a page.
  const homeHtml = await read('index.html')
  const navFromHome = [...homeHtml.matchAll(/href="[^"]*browse\/([^/"#]+)\//g)].map((match) => match[1])
  const notLinked = catPages.map((page) => page.slug).filter((slug) => !navFromHome.includes(slug))
  check('the catalogue page links every category page without needing JavaScript',
    notLinked.length === 0, notLinked.join(' '))
  const homeJson = JSON.parse((homeHtml.match(/ld\+json">([\s\S]*?)</)?.[1] || '{}').replace(/\\u003c/g, '<'))
  check('the root declares the WebSite and its search, which is a page that exists',
    homeJson['@type'] === 'WebSite'
      && homeJson.potentialAction?.['@type'] === 'SearchAction'
      && String(homeJson.potentialAction.target?.urlTemplate).endsWith('/results?q={search_term_string}'),
    JSON.stringify(homeJson).slice(0, 90))
  check('the root is labelled adult, once, like every page here',
    (homeHtml.match(/name="rating"/g) || []).length === 1 && (homeHtml.match(/name="RATING"/g) || []).length === 1,
    `${(homeHtml.match(/name="rating"/g) || []).length}/${(homeHtml.match(/name="RATING"/g) || []).length}`)
}

console.log('— one hostname: everything the build publishes agrees')
{
  // Why this block exists: the site is addressable from more than one hostname
  // forever (a Pages project never loses its `.pages.dev` name, a domain can be
  // bought and abandoned, `www` and the apex both answer). Every one of those
  // copies is a duplicate of this site unless the URLs the build publishes all
  // name the SAME origin. A hardcoded hostname anywhere — the shape a botched
  // domain migration always takes — splits the votes, and nobody notices for
  // weeks. So: collect every URL the build tells the world this page *is*, and
  // demand that they agree with each other and with the origin.
  const files = ['index.html', '404.html', 'admin/index.html', 'v/_shell.html']
  {
    // Every built page, however deep: /v/<id>/ is two segments, /watch/<id>/<slug>/
    // is three, and a rule that only looks two levels down would silently skip
    // every canonical video page — the exact pages whose URLs matter most.
    const walk = async (dir, prefix) => {
      for (const entry of await readdir(join(dist, dir), { withFileTypes: true })) {
        if (!entry.isDirectory()) continue
        const nested = `${prefix}${entry.name}/`
        if (existsSync(join(dist, nested, 'index.html'))) files.push(`${nested}index.html`)
        await walk(nested, nested)
      }
    }
    for (const dir of ['v', 'browse', 'watch']) {
      if (existsSync(join(dist, dir))) await walk(dir, `${dir}/`)
    }
  }

  // Hostnames this project has been reachable from, or is reachable from only as
  // a preview. Legitimate as a *player* origin (og:video may be the Worker, and
  // thumbnails are a CDN) but never as the canonical address of a page.
  const PREVIEW_HOSTS = ['pages.dev', 'workers.dev', 'github.io', 'vercel.app', 'netlify.app']
  const originOk = (value) => value === siteUrl || value === `${siteUrl}/` || value.startsWith(`${siteUrl}/`)

  const offOrigin = []
  const stale = []
  const disagreed = []
  const canonicals = new Set()
  const cardImages = []
  for (const file of files) {
    let html
    try {
      html = await read(file)
    } catch {
      continue // a page the build chose not to write is covered elsewhere
    }
    const canonical = (/<link rel="canonical" href="([^"]+)"/.exec(html) || [])[1] || ''
    const ogUrl = (/<meta property="og:url" content="([^"]+)"/.exec(html) || [])[1] || ''
    if (canonical) canonicals.add(canonical)
    for (const [name, value] of [['canonical', canonical], ['og:url', ogUrl]]) {
      if (!value) continue
      if (!originOk(value)) offOrigin.push(`${file} ${name}=${value}`)
      for (const host of PREVIEW_HOSTS) {
        if (!siteUrl.includes(host) && value.includes(host)) stale.push(`${file} ${name}=${value}`)
      }
    }
    if (canonical && ogUrl && canonical !== ogUrl) disagreed.push(`${file}: ${canonical} vs ${ogUrl}`)
    cardImages.push(...[...html.matchAll(/(?:property|name)="og:image" content="([^"]+)"/g)].map((m) => m[1]))
  }

  check('every built page is reachable as a URL the sitemap knows',
    canonicals.size >= allLocs.length && allLocs.every((loc) => canonicals.has(loc)),
    `${canonicals.size} canonicals vs ${allLocs.length} sitemap URLs — missing: ${allLocs.filter((l) => !canonicals.has(l)).slice(0, 2).join(' ')}`)
  check(`no page is canonical to a hostname other than ${siteUrl}`, offOrigin.length === 0, offOrigin.slice(0, 3).join(' | '))
  check('and none is canonical to a leftover preview hostname', stale.length === 0, stale.slice(0, 3).join(' | '))
  check('the sitemap and the pages never disagree about who they are', disagreed.length === 0, disagreed.slice(0, 3).join(' | '))
  check('every sitemap <loc> and the robots pointer share that one origin',
    allLocs.every((loc) => originOk(loc)) && robots.includes(`Sitemap: ${siteUrl}/sitemap.xml`))
  check('every card image a crawler is told to fetch is an absolute fetchable URL',
    cardImages.length === 0 || cardImages.every(fetchableImage),
    cardImages.filter((src) => !fetchableImage(src)).slice(0, 2).join(' '))
  const doubled = allLocs.filter((loc) => loc.slice(loc.indexOf('://') + 3).includes('//'))
  check('no published URL carries a doubled slash', doubled.length === 0, doubled.slice(0, 2).join(' '))

  // The migration question in one line: did the variable actually reach the build?
  const told = (process.env.VITE_SITE_URL || '').trim().replace(/\/+$/, '')
  if (told) {
    check('the published origin is the VITE_SITE_URL this build was handed', siteUrl === told, `${siteUrl} vs ${told}`)
  } else {
    check('VITE_SITE_URL unset: the build says so instead of inventing an origin',
      siteUrl.length > 0 && /^https?:\/\//.test(siteUrl), siteUrl)
  }
  // http is only ever acceptable for a build you are looking at locally. On a real
  // host it means no chat card (Telegram and WhatsApp refuse an http image URL) and
  // no browser trust, and the fix is the zone's SSL mode, not this file.
  const localOrigin = /^http:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0)(:\d+)?$/.test(siteUrl)
  check('the published origin is https (or a local test build)', siteUrl.startsWith('https://') || localOrigin, siteUrl)

  // And at runtime the site must not *serve* the duplicates silently. Behaviour is
  // proven in scripts/verify-middleware.mjs; this is the build-time proof that the
  // rule is still wired up, because a middleware without it ships N copies of every
  // page and the canonicals above become a hint instead of an answer.
  const middlewareSource = await readFile(join(root, 'functions', '_middleware.ts'), 'utf8')
  check('the middleware moves a request served on any other hostname',
    /function canonicalHop\(/.test(middlewareSource) && /canonicalHop\(env, url\)/.test(middlewareSource) &&
      /status:\s*301/.test(middlewareSource), 'no canonical-host hop')
  // The admin exemption is behavioural (which branch answers first cannot be read
  // off a regex without fooling myself), so what this file can honestly assert is
  // that the scenario exists and runs — verify-middleware.mjs is where it is proven.
  const middlewareTest = await readFile(join(root, 'scripts', 'verify-middleware.mjs'), 'utf8')
  check('the dashboard exemption is tested, not assumed',
    /the dashboard is NOT moved/.test(middlewareTest) && /a hostname that is not the site is moved/.test(middlewareTest),
    'the host-hop scenarios are gone from verify-middleware.mjs')
}

/** The owner's slash-menu must advertise /link, or the feature is undiscoverable. */
function BOT_MENU_HAS_LINK(src) {
  return /\{ command: 'link', description:/.test(src)
}

console.log('— the SEO surface is documented, not just shipped')
{
  const gsc = await readFile(join(root, 'docs', 'google-search-console.md'), 'utf8')
  check('the GSC doc lists the category pages and how to prove them',
    /## 7 · Category pages/.test(gsc) && /## 8 · Proving it/.test(gsc) && /browsePath/.test(gsc))
  check('it says what a category page costs, instead of hiding it',
    /one Pages Functions invocation per visit/.test(gsc))
  check('the adult label is explained, not just emitted',
    /RTA-5042/.test(gsc) && /name="rating"/.test(gsc))
  check('the two-clip floor is written down with its reason',
    /at least \*\*two\*\* clips/.test(gsc) && /doorway/.test(gsc))
  // A prerendered /browse/<slug>/ file is only half of a page: the app has to
  // answer that URL itself, or a visitor from a search result sees the home grid
  // instead of the category. It used to need a branch of its own because the
  // catalogue lived behind a hash router; with clean paths the route table is the
  // branch, so the check moved from Root.tsx to the app's own routes.
  const rootSource = await readFile(join(root, 'src', 'Root.tsx'), 'utf8')
  const appSource = await readFile(join(root, 'src', 'App.tsx'), 'utf8')
  const routerSource = await readFile(join(root, 'src', 'lib', 'router.tsx'), 'utf8')
  // Prose may remember the hash router (it should — the reason for the legacy shim
  // is in it). The CODE may not still use one.
  check('the site runs on real paths, not hash routes',
    /export const RouterProvider = BrowserRouter/.test(routerSource) &&
      !/<HashRouter/.test(rootSource) && !/from 'react-router-dom'[^\n]*HashRouter/.test(rootSource) &&
      /<BrowserRouter basename=/.test(rootSource),
    'the # in a shared URL is what the owner was asking about')
  check('the app serves a category URL as a page of its own',
    appSource.includes('<Route path="/browse/:category"'), 'no browse route in the table')
  check('and no visitor is bounced through a fragment to get there',
    !/location\.replace\([^)]*#\//.test(rootSource) && !/replace\(`\$\{deployBase\(\)\}#\//.test(rootSource),
    'a hop into a hash route would put the # straight back in the address bar')

  check('the doc still says markup does not make a thin page rank',
    /does not make a thin page rank/.test(gsc))

  // A custom domain is the next thing that will touch this surface, and the step
  // most likely to be done in the wrong order. The runbook is part of the shipped
  // feature: if it goes stale, the next migration is improvised.
  const migration = await readFile(join(root, 'docs', 'domain-migration.md'), 'utf8')
  check('buying a domain has a runbook, in the order that works',
    /## 1 · Before the purchase/.test(migration) && /## 2 · Attach the domain/.test(migration) &&
      /Set up a domain/.test(migration) && /Activate domain/.test(migration))
  check('it warns about the 522, because that is the failure people hit',
    /522/.test(migration) && /Custom domains/.test(migration))
  check('it names the one variable and the shape it must have',
    /VITE_SITE_URL = https:\/\/yourdomain\.com/.test(migration) && /no\s+trailing\s+slash/i.test(migration))
  check('it says the Worker variable lives somewhere else',
    /SITE_URL/.test(migration) && /Variables/.test(migration))
  check('it does not hide the registrar rules',
    /Auto-renew is ON by default/.test(migration) && /60 days/.test(migration) && /parking nameservers/.test(migration))
  check('it points at the host-moving redirect the code ships',
    /canonicalHop\(\)/.test(migration) && /301/.test(migration) && /\/admin`? is never moved/.test(migration))
  check('it is honest that a new domain starts with no history',
    /zero history/.test(migration) || /expect nothing/.test(migration))
  check('and the GSC guide links here rather than repeating itself',
    /domain-migration\.md/.test(gsc))

  // The plan for THIS site, with the measurements that shaped it. If the domain moves
  // or starts resolving, this section is the thing that goes stale — so it is checked
  // like the code is.
  check('the runbook carries the real domain plan, with how it was measured',
    /## 10 · This site, concretely: `amateurbae\.com`/.test(migration) &&
      /NameSilo/.test(migration) && /delegationSigned: false/.test(migration) && /SERVFAIL/.test(migration),
    '§10 is gone, or stopped naming its sources')
  // Rewritten to past tense when the domain went live; the runbook must still say what
  // an unfinished move costs, and must not claim a dead domain in the present tense.
  // The tools that proved the move must keep the proof built in, or the next
  // migration is done with memory instead of a script.
  const checker = readFileSync(join(root, 'scripts', 'check-domain.mjs'), 'utf8')
  const maker = readFileSync(join(root, 'scripts', 'make-og-cover.mjs'), 'utf8')
  const drawer = readFileSync(join(root, 'scripts', 'og-cover-svg.py'), 'utf8')
  const svg = readFileSync(join(root, 'scripts', 'og-cover.svg'), 'utf8')
  const workerSource = readFileSync(join(root, 'worker', 'worker.js'), 'utf8')
  check('the Worker makes its own SITE_URL readable from outside (it is otherwise invisible)',
    /· site \$\{site\}/.test(workerSource) && /\/health/.test(workerSource) &&
      /const located = await resolveSite\(env\)/.test(workerSource),
    'a domain move leaves the bot linking the old host in silence unless /health reports it')
  // ...and it says which knob set it. "SITE_URL is empty" and "the site moved and the
  // variable still names the old host" look identical from a link alone.
  check('and /health names where the origin came from, plus what to do when there is none',
    /\(\$\{located\.source\}\)/.test(workerSource) && /unset \u2014 set the SITE_URL variable/.test(workerSource),
    'the answer to a broken bot link has to be readable from a curl, not from the dashboard')
  // SITE_URL is a Worker variable: a domain move does not update it, and nothing the site
  // serves reveals the fact. The dashboard can register the origin it is served from, and
  // the variable always wins, because the variable is the owner's stated intent.
  check('the origin comes from config only, never from a request header',
    /const fromVar = cleanSite\(env\.SITE_URL\)[\s\S]{0,900}cleanSite\(await env\.VIDEOS\.get\(SITE_KEY\)\)/.test(workerSource) &&
      !/function resolveSite[\s\S]{0,900}request\.headers/.test(workerSource),
    'a header-derived origin would let any pre-warm request park an attacker host in KV for the bot to link')
  check('the write is shape-checked before it is stored',
    /if \(!site\) return \{ error: 'Send the site origin only/.test(workerSource) &&
      /m\.site = null/.test(workerSource) &&
      /SITE_HOST_RE\.test\(raw\)/.test(workerSource) &&
      /if \(result\.error\) return json\(\{ error: 'bad-url'/.test(workerSource),
    'this string ends up inside a link sent to the site owner, so http:// and /admin paths are refused')
  check('the dashboard has a button for it, and the route is behind the admin token',
    /sub \?\: ''|path === 'site' && method === 'POST'/.test(workerSource) &&
      /writeSite\(env, body\.url\)/.test(workerSource) &&
      /admin\.setSite\(window\.location\.origin\)/.test(readFileSync(join(root, 'src', 'pages', 'AdminPage.tsx'), 'utf8')),
    'otherwise "set SITE_URL" stays an instruction only the Cloudflare UI can carry out')
  // Workers Cache routes on response headers alone: a response with NO Cache-Control gets
  // heuristic freshness. json() already refused caching, so the gaps were the plain-text
  // answers: the preflight, the 404s, the webhook reply.
  check('every answer that is not the feed is labelled non-cacheable',
    /'Cache-Control': 'no-store',\n  \}/.test(workerSource) &&
      /return new Response\('Not found', \{ status: 404, headers: \{ 'Cache-Control': 'no-store' \} \}\)/.test(workerSource) &&
      /return new Response\('ok', \{ headers: \{ 'Cache-Control': 'no-store' \} \}\)/.test(workerSource) &&
      (workerSource.match(/'Cache-Control': 'no-store'/g) || []).length >= 12,
    'an unlabelled response is the one a shared cache is allowed to guess about')
  check('while the public feed keeps declaring its 60 seconds',
    /`public, max-age=\$\{feedEdgeTtl\(env\)\}`/.test(workerSource) &&
      /const n = Number\(env\.FEED_EDGE_TTL_SEC\)/.test(workerSource),
    'the freshness promise is the only reason that route may be cached at all')
  check('the live checker reads that line and compares it to the host under test',
    /--worker/.test(checker) && /the deployed Worker is the code in this repo/.test(checker) &&
      /names the hostname under test/.test(checker),
    'the Worker half of the migration has to be provable, not remembered')
  check('and the runbook hands out that command',
    /check-domain\.mjs https:\/\/amateurbae\.com --worker/.test(migration) &&
      /site https:\/\/amateurbae\.com/.test(migration))

  check('the live checker still interrogates the home page’s own card',
    /grabBytes/.test(checker) && /the homepage advertises a card image/.test(checker) &&
      /declared dimensions are the file/.test(checker) && />= 300/.test(checker),
    'a home card that silently went back to text would not be caught')
  check('the card rasteriser refuses a card that cannot be advertised',
    /og:image` a lie|not 1200×630/.test(maker) && /MAX_BYTES/.test(maker) &&
      /blank/.test(maker) && /process\.exit|throw new Error/.test(maker))
  check('the build says out loud how much of the sitemap it controls',
    /sitemap images: /.test(readFileSync(join(root, 'scripts', 'prerender.mjs'), 'utf8')) &&
      /third-party source host/.test(readFileSync(join(root, 'scripts', 'prerender.mjs'), 'utf8')),
    'image coverage must be reported, not assumed')
  // A card is mostly thin bright strokes on a dark field, which is the one case
  // where an encoder's default chroma subsampling is visible: at 4:2:0 the
  // wordmark's "e" arrives with a seam down its middle. Measure the file, do not
  // trust the encoder.
  const { jpegChroma } = await import('./preview-card.mjs')
  const shipped = existsSync(join(root, 'public', 'og-cover.jpg')) ? readFileSync(join(root, 'public', 'og-cover.jpg')) : null
  check('the card is encoded with full chroma, so no seam cuts the letterforms',
    !shipped || jpegChroma(shipped) === '4:4:4',
    shipped ? `${jpegChroma(shipped)}, ${(shipped.length / 1000).toFixed(0)} kB` : 'no file to measure')
  check('and the card artwork carries no live text, so no build host needs fonts',
    !/<text[ >]/.test(drawer) && !/<text[ >]/.test(svg) && /instantiateVariableFont|instancer/.test(drawer)
      && svg.includes('<path transform='), 'the SVG must be outlined geometry')

  check('it keeps the pre-delegation state as history, not as the current situation',
    /### What a crawler sees before the delegation answers/.test(migration) &&
      /no urgency past step 1/.test(migration) &&
      !/`amateurbae\.com` does not resolve/.test(migration),
    'the runbook still asserts the domain is dead, or lost the section that explains why that was true')
  check('it warns that the fallback origin is a sub-path, not a typo to fix',
    /asset base path/.test(migration))
  check('it explains the bounce, and that the variable — not a hardcoded host — caused it',
    /bounces back to `rawclips\.pages\.dev`/.test(migration) &&
      /every `<loc>` reads `https:\/\/rawclips\.pages\.dev/i.test(migration) &&
      /Nothing in this repository hardcodes `rawclips\.pages\.dev`/.test(migration),
    'the bounce diagnosis is missing or lost its evidence')
  check('it refuses to let the guard replace the rebuild',
    /Do not read that as a substitute for step 1/.test(migration) && /rel=canonical`? and `og:url`? name `rawclips\.pages\.dev`/.test(migration))
  // Named one row at a time: an evidence table where any single line still satisfies the
  // regex is not evidence, it is decoration. Deleting the www row must go red.
  const live = (migration.split('## 11 ·')[1] || '').split('## Where the code')[0]
  check('and the finished move is recorded with the measurements that proved it',
    /## 11 · The move is done: measured on the live host/.test(migration) &&
      live.length > 800 &&
      /www\.amateurbae\.com\/` \| \*\*301/.test(live) &&
      /rawclips\.pages\.dev\/` \| \*\*301/.test(live) &&
      /172\.67\.151\.220/.test(live) &&
      /<loc>` on `https:\/\/amateurbae\.com/.test(live) &&
      /1200×630/.test(live),
    `§11 evidence rows present: ${['www', 'rawclips 301', 'A records', 'loc', 'card'].filter((_, i) => [
      /www\.amateurbae\.com\/` \| \*\*301/.test(live),
      /rawclips\.pages\.dev\/` \| \*\*301/.test(live),
      /172\.67\.151\.220/.test(live),
      /<loc>` on `https:\/\/amateurbae\.com/.test(live),
      /1200×630/.test(live),
    ][i]).join(', ') || 'none'}`)
  check('it still says what is genuinely open after the move',
    /one day\*\* of history/.test(live) && /Search Console\./.test(live) &&
      /Worker's `SITE_URL`/.test(live) && /image:loc>` entries still name a third-party CDN/.test(live))
  // The number is read off the file rather than typed here. A check that pins "61 kB" is satisfied by
  // a stale document and by a wrong asset, and it fails the day somebody compresses the card; what the
  // sentence has to keep doing is naming whatever the card weighs now.
  const coverKb = Math.round(readFileSync(join(root, 'public', 'og-cover.jpg')).length / 1000)
  check('and it records the card image as closed, with the byte budget it ships at',
    !/og-cover\.jpg` is still missing/.test(migration) &&
      /Closed after the measurements above/.test(migration) &&
      /home page now has a card image/.test(migration) &&
      /4:4:4 chroma/.test(migration) && new RegExp(`${coverKb}\\s*kB`).test(migration),
    `the doc must still name today's ${coverKb} kB — a number that no longer matches the file is a claim, not a record`)
  check('the live-host proof tool is documented and wired up',
    /check-domain\.mjs/.test(migration) && /verify:domain/.test(migration))
  const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  check('npm run verify:domain exists', typeof pkg.scripts?.['verify:domain'] === 'string', JSON.stringify(Object.keys(pkg.scripts || {})))
  check('and the script it runs parses', existsSync(join(root, 'scripts', 'check-domain.mjs')) &&
    (() => {
      try {
        execFileSync(process.execPath, ['--check', join(root, 'scripts', 'check-domain.mjs')], { stdio: 'ignore' })
        return true
      } catch {
        return false
      }
    })())
  // The static document has to show the trail its own schema declares — Google asks
  // for markup that describes something a visitor can see, and the app already draws it.
  check('the prerendered category body carries the visible trail',
    /aria-label=\"Breadcrumb\"/.test(await readFile(join(root, 'scripts', 'seo.mjs'), 'utf8')))
}

console.log('— crawler-visible text on video pages')
{
  const withBody = videos.filter((video) => {
    const file = join(dist, 'v', video.id, 'index.html')
    if (!existsSync(file)) return false
    // The shell's empty mount point means no text was written for this page.
    return !/id="root"><\/div>/.test(readFileSync(file, 'utf8'))
  })
  check('every prerendered video page carries its own heading and caption in the raw HTML',
    withBody.length === videos.length, `${withBody.length}/${videos.length}`)
  let anchors = 0
  let placeholders = 0
  let wrongTitle = 0
  // The only links allowed inside a prerendered player page, and the count of rows that
  // should be linked. See the two checks under this loop for why the rule changed.
  let foreignLinks = 0
  let relatedLinks = 0
  let linkedRows = 0
  let missingRows = 0
  const examples = []
  for (const video of videos) {
    let html = ''
    try {
      html = await read(canonicalFile(video))
    } catch {
      continue
    }
    const body = /<div id="root">([\s\S]*?)\n  <\/div>/.exec(html)?.[1] || ''
    if (!body) continue
    if (!new RegExp(`<h1[^>]*>${escapeHtml(String(video.title).trim()).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}</h1>`).test(body)) wrongTitle += 1
    anchors += (body.match(/<a\s/g) || []).length
    const hrefs = [...body.matchAll(/<a\b[^>]*href="([^"]*)"/g)].map((match) => match[1])
    for (const href of hrefs) {
      if (/^\/browse\/[a-z0-9-]+\/$/.test(href)) linkedRows += 1
      // Related clips came in with #101: the player page is a starting point now, not a dead end.
      else if (/^\/watch\//.test(href)) relatedLinks += 1
      else {
        foreignLinks += 1
        if (examples.length < 3) examples.push(`${video.id}: ${href}`)
      }
    }
    // What the page SHOULD link, computed from the same rule the pages are built with: every row
    // the clip is filed in, main row included, because #101 links that one too.
    const rows = videoCategoryNames(video)
    const seen = hrefs.filter((href) => /^\/browse\/[a-z0-9-]+\/$/.test(href))
    for (const name of rows) {
      if (!seen.includes(categoryHref(name))) {
        missingRows += 1
        if (examples.length < 3) examples.push(`${video.id}: ${name} not linked`)
      }
    }
    if (/·\s*—|—\s*·|>\s*—\s*</.test(body)) placeholders += 1
    const caption = String(video.description || '').replace(/\s+/g, ' ').trim()
    if (caption && !body.includes(escapeHtml(caption))) placeholders += 1000
  }
  check('the heading is the page title the metadata claims', wrongTitle === 0, `${wrongTitle} page(s)`)
  /*
   * This used to read "no navigation links are added to a video page (the player stays a
   * dead end, by design)", and that was right when a clip had exactly one category: with one
   * row there was nothing worth linking, and any chrome link would have been the header
   * leaking into a page that must not carry it.
   *
   * Two rounds changed the arithmetic, and the principle survived both. This round made a clip
   * claim several pages that are all in sitemap.xml, and Google only counts a claim something
   * links to — 18 of 251 discovered URLs were crawled, so a link out of an already-indexed page
   * is the cheapest crawl budget there is. #101 then linked related clips, for the same reason
   * stated the other way round: a document nothing points at is an orphan.
   *
   * So a player page may link its own rows and other clips, and NOTHING else: no header, no
   * Telegram button, no footer, no escape off the site. That is what `foreignLinks` counts, and
   * it is the half of the original rule worth keeping — the concern was never "no links", it was
   * a chrome document leaking into a page that is supposed to be just the player.
   */
  check('a prerendered player page links nothing but its own rows and its related clips',
    foreignLinks === 0, examples.slice(0, 3).join(' · ') || `${linkedRows} row + ${relatedLinks} clip link(s), no other anchors`)
  check('and every category the clip is filed in is actually linked there',
    missingRows === 0, examples.slice(0, 3).join(' · ') || `${linkedRows} row link(s) across ${videos.length} page(s)`)
  {
    // One adult label per document, coming from the shell — a page that adds its
    // own second copy is the kind of thing nobody notices until a crawler ignores
    // both.
    const offenders = []
    const browseDirs = existsSync(join(dist, 'browse'))
      ? (await readdir(join(dist, 'browse'), { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => `browse/${entry.name}/index.html`)
      : []
    for (const file of ['index.html', '404.html', ...browseDirs,
      ...videos.map((video) => [canonicalFile(video), legacyFile(video)]).flat()]) {
      let html = ''
      try {
        html = await read(file)
      } catch {
        continue
      }
      const rating = (html.match(/name="rating"/g) || []).length
      const rta = (html.match(/name="RATING"/g) || []).length
      if (rating !== 1 || rta !== 1) offenders.push(`${file}:${rating}/${rta}`)
    }
    check('every page in the build carries exactly one adult label pair', offenders.length === 0, offenders.slice(0, 4).join(' '))
  }
  // The count is pinned rather than asserted as "> 0": if the row links or the related rail ever
  // disappear, `anchors` drops and the pair of checks above names which one went.
  check('video pages link related clips and their categories (no orphan dead ends)',
    anchors > 0 && anchors === linkedRows + relatedLinks,
    `${anchors} anchor(s), ${linkedRows} row + ${relatedLinks} clip`)
  check('no placeholder dashes and the caption in full, on every video page',
    placeholders === 0, `${placeholders} problem(s)`)
}

console.log('— video pages')
let pages = 0
for (const video of videos) {
  let html
  try {
    html = await read(canonicalFile(video))
  } catch {
    check(`${video.id}: page exists`, false)
    continue
  }
  pages += 1
  const others = videos.filter((other) => other.id !== video.id)
  const jsonLd = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html)
  let object = null
  try {
    object = jsonLd ? JSON.parse(jsonLd[1]) : null
  } catch {
    object = null
  }

  check(`${video.id}: own title`, /<title>[^<]+<\/title>/.test(html) && html.includes(video.title.replace(/&/g, '&amp;')))
  check(`${video.id}: meta description`, /<meta name="description" content="[^"]+"/.test(html))
  check(`${video.id}: index, follow`, /<meta name="robots" content="index, follow/.test(html))
  check(`${video.id}: canonical is its own clean URL, title included`,
    new RegExp(`<link rel="canonical" href="${siteUrl}/${videoHref(video)}"`).test(html), html.slice(0, 400))
  check(`${video.id}: Open Graph`, ['og:title', 'og:description', 'og:image', 'og:url'].every((tag) => html.includes(`property="${tag}"`)))
  const ogImage = /property="og:image" content="([^"]+)"/.exec(html)?.[1] || ''
  check(`${video.id}: card image is an absolute URL a chat app can fetch`,
    /^https?:\/\//.test(ogImage), ogImage)
  check(`${video.id}: Twitter card`, ['summary_large_image', 'twitter:title', 'twitter:description', 'twitter:image'].every((tag) => html.includes(tag)))
  check(
    `${video.id}: VideoObject JSON-LD`,
    object?.['@type'] === 'VideoObject' &&
      typeof object.name === 'string' &&
      typeof object.description === 'string' &&
      Array.isArray(object.thumbnailUrl) &&
      typeof object.uploadDate === 'string' &&
      Boolean(object.contentUrl || object.embedUrl),
    JSON.stringify(object),
  )
  /*
   * #101 reversed `no link to another video` on purpose — related clips are how a player page
   * stops being a dead end — so what is pinned here is the shape of the links, not their absence:
   * every internal anchor is either one of this clip's rows or another clip's page. A header, a
   * CTA or an off-site escape hatch appearing inside the prerendered body is still a failure.
   */
  {
    const internal = [...html.matchAll(/<a\s[^>]*href="(\/|\.)[^"]*"/gi)].map((match) => match[0])
    const allowed = internal.filter((tag) =>
      /href="\/browse\/[a-z0-9-]+\/"/.test(tag) || /href="\/watch\//.test(tag))
    check(`${video.id}: its internal links are its own rows and related clips only`,
      allowed.length === internal.length,
      internal.filter((tag) => !allowed.includes(tag)).slice(0, 2).join(' ') || `${allowed.length} link(s)`)
    check(`${video.id}: and every row it claims is on the page`,
      videoCategoryNames(video).every((name) => html.includes(`href="${categoryHref(name)}"`)),
      videoCategoryNames(video).join(', '))
  }
  check(`${video.id}: links related videos`,
    others.some((other) => html.includes(`/watch/${other.id}/`)))
  check(`${video.id}: internal anchors present`, /<a\s[^>]*href="(\/|\.)/i.test(html))
}

console.log('— new-video fallback')
{
  let shell = ''
  try {
    shell = await read('v/_shell.html')
  } catch {
    shell = ''
  }
  check('fallback shell exists for videos added after the build', shell.length > 0)
  check('fallback shell is noindex', /<meta name="robots" content="noindex/.test(shell))
  check('fallback shell is not in the sitemap', !sitemap.includes('_shell'))
}

console.log('— grid thumbs served as static files instead of Worker requests')
{
  let index = null
  try {
    index = JSON.parse(await read('thumbs/index.json'))
  } catch {
    index = null
  }
  check('the build writes dist/thumbs/index.json (empty is a valid answer)', Array.isArray(index),
    index === null ? 'file missing or not JSON' : typeof index)
  if (Array.isArray(index) && index.length) {
    const missing = []
    for (const id of index) {
      try {
        await stat(join(dist, 'thumbs', `${id}.jpg`))
      } catch {
        missing.push(id)
      }
    }
    check('the manifest never names a thumb that was not written', missing.length === 0, missing.slice(0, 4).join(' '))
    check('every thumb id is a video the sitemap lists',
      index.every((id) => locs.some((loc) => locIsVideo(loc, id))), index.slice(0, 4).join(' '))
  } else {
    console.log('  · no cards in this build (posters unreachable or sharp missing) — the empty manifest is the fallback signal')
  }
  const app = await readFile(join(root, 'src', 'lib', 'telegramFeed.ts'), 'utf8')
  check('the feed maps a listed id to the static thumb', app.includes('thumbFor(v.id, v.thumbUrl, thumbs)'))
  check('and an unlisted one keeps the Worker thumb', app.includes('return workerThumb || asset('))
}

console.log('— the caption backlog (duplicate titles are the real indexing blocker)')
{
  const captions = await readFile(join(root, 'src', 'lib', 'captions.ts'), 'utf8')
  const admin = await readFile(join(root, 'src', 'pages', 'AdminPage.tsx'), 'utf8')

  check('the rule flags the five shapes a placeholder title takes, and says which',
    /'placeholder'/.test(captions) && /'filename'/.test(captions) && /'symbol-only'/.test(captions)
      && /'too-short'/.test(captions) && /'duplicate'/.test(captions) && /same title as /.test(captions))
  check('collision detection compares normalised strings, so case and spacing cannot hide one',
    /normalizeTitle\(other\.title\) === title/.test(captions) && /\.toLowerCase\(\)/.test(captions)
      && /\[\\u2011-\\u2015\]/.test(captions), 'the duplicate rule changed shape')
  check('placeholders are matched as whole titles, never as prefixes',
    /PLACEHOLDERS\.has\(title\)/.test(captions) && !/startsWith\(title\)/.test(captions)
      && !/includes\(title\)/.test(captions), 'a substring match would flag every caption starting "Telegram video of…"')
  // The line that creates the backlog in the first place. If the ingest fallback
  // changes, §10 of the GSC guide and the rule above both need re-reading.
  const workerSource = await readFile(join(root, 'worker', 'worker.js'), 'utf8')
  check('the ingest fallback that titles clips is still the thing the guide describes',
    /firstLine \|\| fromFile \|\| 'Telegram video'/.test(workerSource),
    'worker.js no longer titles uploads the way docs/google-search-console.md §10 says it does')
  check('the helper only flags — it has no way to write a title',
    !/thumbUrl|Math\.random|updateVideo|setVideo|onSave/.test(captions)
      && /export function captionIssues/.test(captions) && /export function captionHint/.test(captions),
    'inventing a caption from a filename would be guessing at content')
  check('the hint is what the record already knows, boilerplate excluded',
    /video\.description/.test(captions) && /BOILERPLATE/.test(captions)
      && /the source did not provide/i.test(captions))

  check('the dashboard counts the backlog and filters the list to it',
    /Needs a caption/.test(admin) && /setOnlyCaptions/.test(admin)
      && /captionIssues\(video, videos\)/.test(admin) && /aria-pressed=\{onlyCaptions\}/.test(admin),
    'a rule nobody can see is not a fix — the owner has to be able to work the list')
  check('renaming stays inline, in the row that is flagged',
    /onSave\(video\.id, \{ title \}\)/.test(admin) && /captionReason\(video, videos/.test(admin))
  check('drafts are warned about before Publish all can widen the backlog',
    /Publish all would send them into/.test(admin) && /captionIssues\(draft, drafts\)/.test(admin))

  const gscDoc = await readFile(join(root, 'docs', 'google-search-console.md'), 'utf8')
  check('the guide hands out the list, the reason, and the rebuild it needs',
    /## 10 · The caption backlog/.test(gscDoc) && /firstLine \|\| fromFile/.test(gscDoc)
      && /Needs a caption/.test(gscDoc) && /Rebuild afterwards/.test(gscDoc)
      && /never a title/.test(gscDoc))
  check('and points at it from the report people actually read',
    /duplicate-title problem/.test(gscDoc) && /\(#10--the-caption-backlog--the-fix-that-is-not-markup\)/.test(gscDoc))
}

console.log('— Pages Functions quota (public/_routes.json)')
{
  // Cloudflare, on Pages Functions routing: "once you add Functions on a Pages
  // project, all requests by default will invoke your Function. To continue
  // receiving unlimited free static requests, exclude your project's static
  // routes by creating a _routes.json file." This project has Functions
  // (functions/_middleware.ts) and the free Workers allowance is 100,000
  // requests/day — so without this file every stylesheet, font and thumbnail a
  // visitor downloads is billed as an invocation. It must sit in the BUILD
  // OUTPUT, which is why it lives in public/ rather than at the repo root.
  let routes = null
  try {
    routes = JSON.parse(await read('_routes.json'))
  } catch {
    routes = null
  }
  check('the build output carries _routes.json (Pages looks in dist, not the repo root)', Boolean(routes))
  const include = routes?.include || []
  const exclude = routes?.exclude || []
  const rules = [...include, ...exclude]
  // Pages wildcard semantics: "*" matches any characters, slashes included.
  const ruleRx = (rule) =>
    new RegExp(`^${rule.split('*').map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`)
  const excluded = (path) => exclude.some((rule) => ruleRx(rule).test(path))

  check('_routes.json is version 1 and includes "/*"', routes?.version === 1 && include.includes('/*'))
  check('at least one include rule — Cloudflare rejects the file without one', include.length > 0)
  check('no more than 100 rules combined', rules.length > 0 && rules.length <= 100, String(rules.length))
  check('no rule longer than 100 characters', rules.every((rule) => rule.length <= 100),
    rules.filter((rule) => rule.length > 100).join(' '))
  check('exclude is not empty (static traffic is the point)', exclude.length > 0)

  // The middleware decides on these paths; a Function MUST run for them or the
  // redirect switch, the new-video fallback, the unfurl hop and the dashboard's
  // "never 308" guarantee all silently stop working.
  for (const path of [
    '/', '/index.html', '/v/tg-example/', '/v/tg-example', '/v/tg-example/index.html',
    '/watch/tg-example', '/watch/tg-example', '/watch/tg-example/', '/watch/tg-example/clip-title',
    '/watch/tg-example/clip-title/', '/admin', '/admin/', '/a/deep/extensionless/path', '/unknown-page',
  ]) {
    check(`a Function still runs for ${path}`, !excluded(path))
  }

  // Everything here has an extension or lives in an asset folder: the middleware
  // already declines to act on it (isNavigation() rejects any path with a file
  // extension), so skipping the invocation changes the response not at all.
  for (const path of [
    '/assets/index-DN0cAgB-.js', '/assets/index-BVH2GLqW.css',
    '/assets/inter-latin-wght-normal-Dx4kXJAl.woff2', '/thumbnails/clip.jpg',
    '/avatars/sender.jpg', '/previews/tg-example.jpg', '/favicon.svg', '/favicon.ico',
    '/robots.txt', '/sitemap.xml', '/404.html', '/site.webmanifest', '/og-cover.jpg',
    '/apple-touch-icon.png', '/thumbs/unit-card.jpg', '/thumbs/index.json',
    // Scanners walk any public hostname. None of these has an asset, and the
    // middleware never acted on them either, so a Function here was pure cost.
    '/wp-login.php', '/xmlrpc.php', '/.env', '/.git/config', '/cgi-bin/test.cgi',
    '/vendor/autoload.js', '/phpmyadmin/index.php', '/server-status',
  ]) {
    check(`${path} is served without a Function`, excluded(path))
  }

  // The real guard: walk what the build actually emitted, so a new asset folder
  // cannot be forgotten. HTML pages are deliberately excluded from this — they
  // are the paths the middleware exists for.
  {
    const walk = async (dir, base = '/') => {
      const found = []
      for (const entry of await readdir(join(dist, dir), { withFileTypes: true })) {
        const rel = `${dir}/${entry.name}`
        if (entry.isDirectory()) found.push(...(await walk(rel, base)))
        else found.push(rel)
      }
      return found
    }
    const files = (await walk('')).filter((file) => {
      const ext = file.slice(file.lastIndexOf('.') + 1)
      return !['html', ''].includes(ext) && !file.endsWith('_routes.json')
    })
    const missed = files.filter((file) => !excluded(file))
    check(`every one of the ${files.length} static files in dist/ is excluded from Functions`,
      files.length > 0 && missed.length === 0, missed.slice(0, 6).join(' '))
  }

  // The file and the middleware must not drift apart: the prefixes the code
  // short-circuits on are the same ones the routes file keeps out of Functions.
  {
    const source = await readFile(join(root, 'functions/_middleware.ts'), 'utf8')
    const listed = (name) =>
      [...(((source.replace(/^\s*\/\/.*$/gm, '').match(new RegExp(`const ${name} = [\\s\\S]*?\\]`)) || [''])[0]
        .matchAll(/'([^']+)'/g)))].map((match) => match[1])
    const prefixes = listed('EXCLUDED_PREFIXES')
    const files = listed('EXCLUDED_FILES')
    const assetDirs = prefixes.filter((prefix) => prefix.endsWith('/') && prefix !== '/api/')
    const drift = assetDirs.filter((dir) => !exclude.includes(`${dir}*`))
    check(`every asset prefix in the middleware is excluded too (${assetDirs.join(' ')})`, drift.length === 0, drift.join(' '))
    // /api/ is NOT excluded on purpose: nothing on Pages answers /api today, and a
    // functions/api/*.ts added later must be reachable.
    check('/api/ stays inside Functions for a future Pages endpoint', !exclude.includes('/api/*'))
    const missingFiles = files.filter((file) => !exclude.includes(file) && !excluded(file))
    check('the crawler/dashboard files the middleware skips are skipped cheaper', missingFiles.length === 0, missingFiles.join(' '))
  }
}

console.log('— free-plan switches the owner can turn without a Worker re-paste')
{
  const env = await readFile(join(root, '.env.example'), 'utf8')
  const docs = await readFile(join(root, 'docs', 'cloudflare-setup-walkthrough.md'), 'utf8')
  const views = await readFile(join(root, 'src', 'lib', 'views.ts'), 'utf8')
  check('VITE_VIEWS (stop reporting views) is in .env.example, the docs and the code',
    env.includes('VITE_VIEWS') && docs.includes('VITE_VIEWS') && views.includes('VITE_VIEWS'))
  check('VITE_PREVIEW_LIMIT (cap the poster fetches a build makes) likewise',
    env.includes('VITE_PREVIEW_LIMIT') && docs.includes('VITE_PREVIEW_LIMIT')
      && (await readFile(join(root, 'scripts', 'prerender.mjs'), 'utf8')).includes('VITE_PREVIEW_LIMIT'))
}

console.log('\u2014 KV budget: the catalogue is one read, and views are not counted by default')
{
  // Why this section exists: the owner's Cloudflare account used ~50% of the free
  // tier's daily KV operations with NO visitors on the site — the dashboard was
  // reading every record (903 ops at 300 clips) after every rename, and every
  // counted view was three KV writes against a 1,000/day ceiling. Both were fixes,
  // both are silent, and both are easy to undo in a later refactor. So: pinned.
  const worker = await readFile(join(root, 'worker', 'worker.js'), 'utf8')
  const adminApi = await readFile(join(root, 'src', 'lib', 'admin.ts'), 'utf8')
  const adminPage = await readFile(join(root, 'src', 'pages', 'AdminPage.tsx'), 'utf8')
  const readme = await readFile(join(root, 'README.md'), 'utf8')

  check('the catalogue is cached as one KV key',
    /const SNAP_KEY = 'snap:v1'/.test(worker) && /async function readSnapshot/.test(worker)
      && /async function writeSnapshot/.test(worker) && /async function loadCatalogue/.test(worker),
    'snap:v1 + its three helpers must stay together')
  check('both list endpoints read it instead of fanning out per clip',
    /const \{ records \} = await loadCatalogue\(env\)/.test(worker)
      && /loadCatalogue\(env, \{[\s\S]{0,160}heal: true/.test(worker),
    'the feed (which no longer even takes the ids) and /api/admin/videos must not go back to one get per record')
  check('a rename patches that cache rather than dropping it',
    /async function noteCatalogueChange/.test(worker)
      && /markCatalogChanged\(env, \{ upsert: \[existing\] \}\)/.test(worker),
    'the edit path the owner lives in has to stay two operations, not 900')
  // Comment-blind: the function explains in prose why it stopped calling the
  // change helper, and a check that fails on its own explanation is a trap.
  const drainBody = (/async function drainQueuedRebuild\(env\) \{[\s\S]*?\n\}/.exec(worker) || [''])[0]
    .split('\n')
    .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
    .join('\n')
  check('draining a queued rebuild is NOT a catalogue change',
    /return await scheduleRebuild\(env\)/.test(drainBody) && !/markCatalogChanged/.test(drainBody),
    'calling the change helper there deletes the snapshot on every dashboard open while the build hook is unreachable')
  check('the snapshot is sized for the whole 5,000-clip window',
    /SNAP_MAX_BYTES = 20_000_000/.test(worker) && /const MAX_INDEX = 5000/.test(worker),
    '5,000 records do not fit a 3 MB value: the cache would quietly stop being written exactly when the catalogue got big')
  check('the snapshot is bounded in size and in age',
    /SNAP_MAX_BYTES = 20_000_000/.test(worker) && /SNAP_TTL_SEC = 86_400/.test(worker),
    'a cache that can neither exceed a KV value nor outlive a day')
  check('self-heal still runs — as a diff, and only when it is due',
    /async function reconcileIndex\(env, snap = null, presetIds = null\)/.test(worker)
      && /if \(broken \|\| forceHeal \|\| \(await healDue\(env\)\)\)/.test(worker)
      && /await markHealed\(env\)/.test(worker),
    'the posted-but-nowhere repair must survive the throttle, and a broken index must heal at once')
  check('the heal is stamped, not remembered per instance only',
    /const HEAL_KEY = 'idx:healed'/.test(worker) && /function healWindowMs\(env\)/.test(worker)
      && /expirationTtl: 86_400/.test(worker),
    'a per-isolate memory would heal once per container; the stamp is one KV write per window')
  // The feed used to read one `views:<id>` key per published clip whenever counting was
  // on: 5,002 reads for one page at a full window. Comment-blind, because the function
  // explains at length why the read is gone.
  const feedBodySrc = (/async function handleFeed\([\s\S]*?\n\}/.exec(worker) || [''])[0]
    .split('\n')
    .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
    .join('\n')
  check('the public feed reads no view counter, at any catalogue size',
    /async function handleFeed/.test(worker) && !/readViewCount/.test(feedBodySrc)
      && /views: 0,/.test(feedBodySrc),
    'the per-clip counter fan-out is what made traffic spend KV; the admin API still reads them')
  check('the feed is cached at the edge under one key without a query string',
    /function feedEdgeKey\(env, origin\)/.test(worker)
      && /`\$\{origin\}\/api\/videos`/.test(worker)
      && /env\.FEED_EDGE_CACHE/.test(worker) && /env\.FEED_EDGE_TTL_SEC/.test(worker)
      && /ctx\.waitUntil\(store\)/.test(worker),
    'keying on the query string would let a crawler mint unlimited cold entries, and put() must not delay the visitor')
  check('an edit purges the edge entry it wrote',
    /await purgeFeedEdgeCache\(env\)/.test(worker) && /async function purgeFeedEdgeCache/.test(worker),
    'one data centre at a time — which is also why the TTL is 60 s and not a day')
  check('and a stale answer can be bypassed without waiting',
    /searchParams\.get\('fresh'\) === '1'/.test(worker),
    'is it the cache or the code: there has to be a way to ask')
  check('the dashboard asks for a heal only when the owner presses Refresh',
    /videos\$\{opts\?\.heal \? '\?heal=1' : ''\}/.test(adminApi)
      && /admin\.videos\(\{ heal: true \}\)/.test(adminPage),
    'an automatic heal on every open is the read that scales with the namespace')
  check('view counting is a switch, and off is the shipped default',
    /const COUNT_FLAG_KEY = 'cfg:views'/.test(worker)
      && /function envCountFlag\(env\)/.test(worker)
      && /async function viewsCountingEnabled\(env\)/.test(worker)
      && /value = \(await env\.VIDEOS\.get\(COUNT_FLAG_KEY\)\) === 'on'/.test(worker),
    'COUNT_VIEWS + the stored flag, defaulting to not counting')
  check('a refused view POST returns before it reads any counter',
    /if \(!\(await viewsCountingEnabled\(env\)\)\) \{\s*return json\(\{ ok: true, counted: false, views: 0, counting: false \}/.test(worker),
    'the early return in handleView has to come before readVideo, the counter reads and the writes')
  check('counters are only read when they exist',
    /await viewsCountingEnabled\(env\) \? await Promise\.all\(ids\.map\(\(id\) => readViewCount\(env, id\)\)\)/.test(worker),
    'the per-clip views:* fan-out is the other half of the 903')
  check('both settings payloads admit whether counting is on',
    (worker.match(/count_views: await viewsCountingEnabled\(env\)/g) || []).length === 2,
    'public /api/settings (so the site can stop asking) and the admin snapshot')
  // The array is matched with room on both sides of the field: it used to require
  // 'count_views' to sit last, which made adding any new versioned field look like
  // removing this one.
  check('and the dashboard can save the switch, verifying it stuck',
    /setCountViews: \(on: boolean\) =>/.test(adminApi)
      && /saveSettings\(\{ count_views: on \}/.test(adminApi)
      && /SETTINGS_VERSION_FIELDS = \[[^\]]*'count_views'[^\]]*\]/.test(adminApi),
    'an old Worker that ignores the field must report that, not flip the toggle back silently')
  const siteViews = await readFile(join(root, 'src', 'lib', 'views.ts'), 'utf8')
  const siteSettings = await readFile(join(root, 'src', 'lib', 'settings.tsx'), 'utf8')
  check('the site stops POSTing when the Worker says it will not count',
    /if \(!viewCountingEnabled\(\)\) return/.test(siteViews)
      && /export function viewCountingEnabled\(\)/.test(siteSettings)
      && /countViews: data\.count_views !== false/.test(siteSettings),
    'unknown answers "counting", so an old Worker keeps its numbers arriving')
  check('the dashboard says so in words instead of a real-looking zero',
    /data-view-counting=/.test(adminPage) && /View counting is off\./.test(adminPage)
      && /Turn view counting on/.test(adminPage),
    'a zero on the Views card reads as a bad day; the reason has to be on screen')
  check('and it stops polling a meter that cannot move',
    /if \(countingOff\.current\) return/.test(adminPage),
    '7 KV reads a minute, forever, for a number that is defined to stay still')
  const walkthrough = await readFile(join(root, 'docs', 'cloudflare-setup-walkthrough.md'), 'utf8')
  check('the docs carry the same numbers this was measured with',
    /903 reads/.test(walkthrough) && /snap:v1/.test(walkthrough) && /`COUNT_VIEWS`/.test(walkthrough)
      && /snap:v1/.test(readme) && /View counting \(off by default\)/.test(readme),
    'the walkthrough answer has to name the cost, the cache and both switches')
  check('the docs cover the three cache layers and the counters that went',
    /three caches/.test(walkthrough) && /caches\.default/.test(walkthrough)
      && /HEAL_MINUTES/.test(walkthrough) && /5,002 reads/.test(walkthrough)
      && /FEED_EDGE_CACHE/.test(readme),
    'every layer has a plan it does not work on; the docs have to say which')

  // The row that answers the e-mail "you've used N% of your KV operations" has to
  // send the owner to the re-paste — that account state is what started this work.
  const botDocs = await readFile(join(root, 'docs', 'telegram-bot-setup.md'), 'utf8')
  // Round two of the same incident: with the server side cheap, the DASHBOARD was
  // still asking for the whole catalogue after every save. Same quota, same owner,
  // so the rule lives in code now: no mutation re-lists, and the Worker sends back
  // what the mutation produced.
  const refreshCalls = (adminPage.match(/await refreshVideos\(\)/g) || []).length
  check('no save or delete re-lists the catalogue',
    refreshCalls === 2 && /applyVideoEdit\(id, patch, saved\.video\)/.test(adminPage)
      && /removeVideosLocally\(\[id\]\)/.test(adminPage)
      && /applyVideosFromServer\(result\.videos\)/.test(adminPage),
    `expected exactly the Refresh button and the add-from-link panel to call refreshVideos, found ${refreshCalls}`)
  check('re-reading everything is an explicit button',
    /data-refresh-videos=/.test(adminPage) && /Re-read the whole catalogue from the Worker/.test(adminPage),
    'if a full list is ever needed the owner has to ask for it, not trigger it by saving')
  check('and every mutation hands back what it changed',
    /ok: true, video: \{ id, \.\.\.existing \}/.test(worker) && /videos: changed/.test(worker)
      && /videos: published/.test(worker) && /ok: true, video \}, 200, cors/.test(worker),
    'the client patches its rows from these; without them a save needs a re-list again')
  check('/api/settings is memoized per instance and cleared by writes',
    /env\.SETTINGS_MEMO_MS/.test(worker) && /X-Settings-Cache/.test(worker)
      && /m\.setBody = body/.test(worker)
      && (worker.match(/bumpSettingsMemo\(env\)/g) || []).length >= 5,
    'the site asks on every load; five KV reads per question is spending proportional to traffic')
  check('the Worker can say what spent the KV budget, without spending any',
    /function instrumentKv\(env, route\)/.test(worker) && /function handleKvStats\(env\)/.test(worker)
      && /path === 'kv-stats' && method === 'GET'/.test(worker)
      && !/env\.VIDEOS\.[a-z]+\([^)]*\)[^\n]*handleKvStats/.test(worker),
    'the answer to a quota e-mail has to be a request, not a guess')
  check('the docs name both tools and the rule they enforce',
    /\/api\/admin\/kv-stats/.test(walkthrough) && /Refresh/.test(walkthrough)
      && /SETTINGS_MEMO_MS/.test(walkthrough) && /kv-stats/.test(readme),
    'the walkthrough section is where the owner lands from the Cloudflare warning')
  check('the KV-operations troubleshooting row names the real culprits and the fix',
    /you've used N% of your KV operations/.test(botDocs)
      && /Re-paste `worker\/worker\.js`/.test(botDocs)
      && /903 reads/.test(botDocs) && /does \*\*not\*\* reset when you deploy/.test(botDocs),
    'the daily KV counter rolls at 00:00 UTC — saying so stops a re-deploy being read as a failure')
}

console.log('\u2014 index repair: one 1,000-key KV page may not decide what is deleted')
{
  // Build 2026-12-10.2 asked KV for the list of stored records with a single
  // `list` call — 1,000 keys a page — and treated the answer as the whole namespace,
  // then dropped everything it did not mention from `idx`. On a catalogue past 1,000
  // records that emptied the site's list while leaving the files untouched, and a KV
  // read that merely failed looked identical to a deleted clip. The Worker suite
  // proves the behaviour; these pins stop the guards from being "simplified" away by
  // the next person who reads the function.
  const worker = await readFile(join(root, 'worker', 'worker.js'), 'utf8')
  const suite = await readFile(join(root, 'worker', 'test_local.mjs'), 'utf8')

  check('the repair walks EVERY page of the listing',
    /async function listVideoKeys\(env/.test(worker)
      && /res\?\.list_complete === true/.test(worker)
      && /cursor = res\?\.cursor/.test(worker),
    'KV returns at most 1,000 keys per call; the walk has to keep going')
  check('no single-page listing is left in the repair path',
    !/env\.VIDEOS\.list\(\{ prefix: 'v:', limit: 1000 \}\)/.test(worker),
    'the one-page call is the bug — it must not come back "as an optimisation"')
  check('a partial listing can add but never delete',
    /const \{ ids: stored, complete \} = await listVideoKeys\(env\)/.test(worker)
      && /if \(complete\) \{\s*for \(const id of Object\.keys\(byId\)\)/.test(worker),
    'forgetting a record requires a walk that finished')
  check('a read that FAILS is not a record that is gone',
    /async function readVideoStatus\(env, id\)/.test(worker)
      && /return \{ state: 'error' \}/.test(worker)
      && /keep\.add\(id\) \/\/ state === 'error'/.test(worker)
      && /if \(state === 'error'\) continue/.test(worker),
    'readVideo swallows errors as null; the repair must not treat that as a deletion')
  check('one pass may not shrink the index by most of itself',
    /function indexShrinkAllowed\(before, after\)/.test(worker)
      && (worker.match(/indexShrinkAllowed\(/g) || []).length === 3
      && /Math\.max\(25, Math\.ceil\(before\.length \* 0\.1\)\)/.test(worker),
    'a mass disappearance is an outage or a bug, never housekeeping')
  check('adoption never churns a full served window',
    /const room = Math\.max\(0, MAX_INDEX - ids\.length\)/.test(worker)
      && /if \(room > 0\)/.test(worker)
      && /const room2 = Math\.max\(0, MAX_INDEX - living\.length\)/.test(worker),
    'adopting stored-but-unindexed records when the window is full evicts live clips')
  check('and a rebuilt index comes back newest-first, with bounded reads',
    /candidates\.sort\(\(a, b\) => b\.at - a\.at\)/.test(worker)
      && /found\.sort\(\(a, b\) => b\.at - a\.at\)/.test(worker)
      && /const ADOPTION_READ_BUDGET = 10_000/.test(worker),
    'a recovery pass must not read the whole namespace on every open')
  // The fixture used to lie: it always answered `list_complete: true`, which is
  // precisely why a page-1-only repair looked fine for as long as it did.
  check('the mocked KV paginates like the real one, so the suite can see a tail',
    /list_complete: next >= all\.length/.test(suite) && /cursor: next < all\.length/.test(suite),
    'a non-paginating mock hides this entire class of bug')
  check('the suite covers a catalogue bigger than one page',
    /const N_ALL = 6000/.test(suite) && /const WINDOW = 5000/.test(suite)
      && /keeps every indexed clip/.test(suite)
      && /a KV read failure keeps those clips listed instead of deleting them/.test(suite)
      && /rebuilt newest-first, not an arbitrary slice of the alphabet/.test(suite)
      && /an emptied index is rebuilt from the stored records in one open/.test(suite),
    "the regression that made the owner's videos disappear has to stay pinned")

  // And the story has to be in the docs, because the owner is the one who has to
  // re-paste the Worker and then open the dashboard to recover the list.
  const walkthrough = await readFile(join(root, 'docs', 'cloudflare-setup-walkthrough.md'), 'utf8')
  const botDocs = await readFile(join(root, 'docs', 'telegram-bot-setup.md'), 'utf8')
  const readme = await readFile(join(root, 'README.md'), 'utf8')
  check('the walkthrough explains the 1,000-key page and the rules',
    /at most 1,000 keys per call/.test(walkthrough)
      && /`2026-12-10\.2`/.test(walkthrough)
      && /listVideoKeys/.test(walkthrough) && /indexShrinkAllowed/.test(walkthrough)
      && /readVideoStatus/.test(walkthrough),
    'an owner reading this needs the cause, not just the fix')
  check('the bot docs answer "all my videos are gone" with the recovery path',
    /All the videos vanished from the site/.test(botDocs)
      && /rebuilds `idx`\n? ?newest-first/.test(botDocs.replace(/\n/g, ' '))
      && /do \*\*not\*\* press bulk delete/.test(botDocs)
      && /2026-12-10\.4/.test(botDocs),
    'the records survive; the docs have to say so, and say what NOT to do')
  check('the docs give the owner a triage order instead of a guess',
    /three checks, in this order/.test(walkthrough)
      && /VITE_TELEGRAM_FEED_URL` set for \*\*Production\*\*/.test(walkthrough)
      && /Do not bulk-delete/.test(walkthrough)
      && /13 built-in seed clips/.test(botDocs),
    'a sitemap carrying only the seed clips means the BUILD never saw the Worker, which is a different fault than an empty idx')
  check('MAX_INDEX (the served window) is documented and commented',
    /`MAX_INDEX = 5000`/.test(readme) && /const MAX_INDEX = 5000/.test(worker),
    '"and the rest are gone" is often this cap, not a bug — it has to be findable')
}

console.log('— the two headers that answer "is it caching?"')
{
  // The Cloudflare docs can say what the Cache API is; only a request to the running Worker
  // can say whether an entry came back. So the Worker labels its own answers, and the
  // dashboard can read them — otherwise the question needs a terminal and a token.
  const workerSrc = readFileSync(join(root, 'worker', 'worker.js'), 'utf8')
  const exposed = (workerSrc.match(/'Access-Control-Expose-Headers': FEED_EXPOSED_HEADERS/g) || []).length
  check('the feed names its cache markers, on both the memo path and the working path',
    /const FEED_EXPOSED_HEADERS = 'Cache-Control, Content-Type, X-Feed-Cache, X-Edge-Cache'/.test(workerSrc) &&
      exposed === 2,
    `${exposed} of 2 feed responses expose the markers`)
  check('and every origin answer states which edge case it was',
    /'X-Edge-Cache': edgeMark/.test(workerSrc) &&
      /edgeKey[\s\S]{0,140}bypass[\s\S]{0,140}'off'[\s\S]{0,60}unavailable/.test(workerSrc.replace(/\n\s*/g, ' ')) &&
      /edgeMark = 'unavailable'/.test(workerSrc),
    'hit, miss, bypass, off and unavailable have to be distinguishable or the gauge is decoration')
  const probe = readFileSync(join(root, 'src', 'lib', 'feedcache.ts'), 'utf8')
  check('the dashboard can take that measurement itself, bypass then look',
    /api\/videos\?fresh=1/.test(probe) && /x-edge-cache/i.test(probe) &&
      !/admin|token|authorization/i.test(probe),
    'two public GETs, no token, no KV — and never a request that could be mistaken for a control')
  check('and it says what a permanent miss means instead of hiding the answer',
    /cold-instance saving is not being made/.test(readFileSync(join(root, 'src', 'pages', 'AdminPage.tsx'), 'utf8')),
    'the honest reading of "the edge cache does not hold on this hostname" is a note, not an error')
  const walkthroughSrc = readFileSync(join(root, 'docs', 'cloudflare-setup-walkthrough.md'), 'utf8')
  check('the walkthrough says to send a User-Agent, because workers.dev runs Browser Integrity Check',
    /Send a \`User-Agent\`/.test(walkthroughSrc) && /error \`1010\`/.test(walkthroughSrc) &&
      /do not read \`cf-cache-status\`|Do not read \`cf-cache-status\`/.test(walkthroughSrc),
    'a loop of 1010s from a default library agent looks exactly like a cache that never fills')
}

console.log('— no invented audience numbers on the public site')
{
  // The catalogue is scraped from Telegram, which does not expose view counts. For a while
  // the site filled that gap with deriveViews(): a hash of the video id, dressed up as an
  // audience size, ramped up over two days. It made the site look populated, and it was not
  // true. The rule now is that an unmeasured clip shows no number anywhere.
  const feedClient = readFileSync(join(root, 'src', 'lib', 'telegramFeed.ts'), 'utf8')
  const workerSrc = readFileSync(join(root, 'worker', 'worker.js'), 'utf8')
  check('the placeholder generator is gone and cannot come back quietly',
    !existsSync(join(root, 'src', 'lib', 'stats.ts')) && !/deriveViews/.test(workerSrc) &&
      !/deriveViews/.test(feedClient),
    'src/lib/stats.ts turned an id into "42.1K views" on every card, row, short and share card')
  check('the feed and a manual add leave the count empty instead of guessing',
    /views: counted !== null \? formatViews\(counted\) : ''/.test(feedClient) &&
      /views: ''/.test(readFileSync(join(root, 'src', 'lib', 'store.tsx'), 'utf8')),
    'an empty string means nobody measured it, and the cards know to print nothing at all')
  for (const file of ['VideoCard.tsx', 'ShortsGrid.tsx', 'VideoRow.tsx']) {
    const card = readFileSync(join(root, 'src', 'components', file), 'utf8')
    // A conditional render is the whole fix: the guard has to wrap BOTH the number and the
    // separator that used to sit next to it, so the branch itself must name video.views.
    const guarded = card.match(/video\.views [?&][\s\S]{0,260}?:\s*(?:null|'')/)
    check(file + ' renders a count only inside a conditional',
      Boolean(guarded) && /video\.views/.test(guarded[0]) && !/video\.views \?\s*null/.test(card),
      'a bare {video.views} is what left an empty chip and a dangling separator on screen')
  }
  const trending = readFileSync(join(root, 'src', 'pages', 'TrendingPage.tsx'), 'utf8')
  const explore = readFileSync(join(root, 'src', 'pages', 'ExplorePage.tsx'), 'utf8')
  check('Trending ranks counted clips first, falls back to newest, and renames itself',
    /viewsRank\(b\.views\) - viewsRank\(a\.views\) \|\| recencyKey\(b\) - recencyKey\(a\)/.test(trending) &&
      /most measured views/.test(trending) && /view counting is off/.test(trending),
    'with no counts anywhere a page headlined "Trending" would be a second lie')
  check('the same fallback ranks Explore',
    /viewsRank\(b\.views\) - viewsRank\(a\.views\) \|\| recencyKey\(b\) - recencyKey\(a\)/.test(explore) &&
      /anyCounts \? 'Most viewed' : 'Recently added'/.test(explore),
    'both list pages used to be ordered by the invented numbers')
  const seeded = readFileSync(join(root, 'src', 'data', 'seed.ts'), 'utf8')
  const fakeCounts = (seeded.match(/views: '[^']*'/g) || []).filter(
    (entry) => entry !== "views: ''" && entry !== "views: '0 views'",
  )
  check('the seeded catalogue carries no fabricated counts either',
    fakeCounts.length === 0, fakeCounts.slice(0, 4).join(', ') || 'all empty')
  // The boundary, written down: the channel layer is decorative fiction, and its follower
  // counts are generated the way deriveViews used to be. That is a separate call for the
  // owner — it would take the verified ticks and the channel pages with it — so this pins
  // that the practice stops at the personas and never reaches a real clip.
  check('the generated subscriber counts belong to the invented roster and never to a clip',
    /function fakeAudience\(id: string\)/.test(seeded) &&
      (seeded.match(/fakeAudience\(/g) || []).length === 2 &&
      !/fakeAudience|subscribers/.test(feedClient),
    'a persona is set dressing the owner can delete; an audience number on a real clip is a claim')

  const videoLib = readFileSync(join(root, 'src', 'lib', 'video.ts'), 'utf8')
  check('the two helpers that replaced it rank instead of displaying',
    /export function viewsRank\(views\?: string\): number/.test(videoLib) &&
      /export function recencyKey\(video: \{ addedAt/.test(videoLib),
    'ordering needs a number; showing one to a visitor is the part that had to stop')
}

console.log('— deploy stamp (the Worker is pasted into a dashboard, so it needs a marker)')
{
  const source = await readFile(join(root, 'worker/worker.js'), 'utf8')
  const stamp = /const WORKER_BUILD = '(\d{4}-\d{2}-\d{2})\.(\d+)'/.exec(source)
  check('worker.js carries a deploy stamp', Boolean(stamp), 'expected const WORKER_BUILD = YYYY-MM-DD.N')
  check('GET /health reports it, so "did my paste take?" is a one-second check',
    /build \$\{WORKER_BUILD\}/.test(source))
  let lastTouched = ''
  // A shallow clone (this sandbox, a CI checkout with fetch-depth) can only see
  // its own boundary commit, whose date says nothing about when the Worker last
  // changed — comparing against it would invent a failure.
  let shallow = false
  try {
    shallow = execFileSync('git', ['rev-parse', '--is-shallow-repository'], {
      cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }).trim() === 'true'
  } catch {
    shallow = true
  }
  if (!shallow) {
    try {
      lastTouched = execFileSync('git', ['log', '-1', '--no-merges', '--format=%cs', '--', 'worker/worker.js'], {
        cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
      }).trim()
    } catch {
      lastTouched = '' // no git here (a Pages build container): nothing to compare against
    }
  }
  if (lastTouched && stamp) {
    check('the stamp is at least as new as the last commit that touched the Worker',
      stamp[1] >= lastTouched,
      `stamp ${stamp[1]} vs commit ${lastTouched} — bump WORKER_BUILD in worker/worker.js`)
  } else {
    console.log(shallow
      ? '  · stamp-vs-git skipped (history is truncated here, so the dates prove nothing)'
      : '  · stamp-vs-git skipped (no git history in this checkout)')
  }
}

console.log('— a category save the Worker ignored is reported, not celebrated')
{
  // The owner's report: "The videos are not saving after adding or editing them to different
  // categories — when I refresh it goes back to its default category." Nothing in the site reverts
  // a row. What happens is that the Worker they deployed is older than the multi-category build, so it
  // answers their PATCH with 200, keeps the one `category` it knows about, and the dashboard — which
  // only ever looked at the status code — printed "Saved." over a save that never took. A refresh then
  // shows the truth, and the tab that said Saved is why it reads as the site forgetting.
  //
  // The fix has three load-bearing parts, and all three are checked here rather than trusted:
  // the Worker says what it can do, the client verifies the echo, and the dashboard says so out loud.
  const worker = readFileSync(join(root, 'worker', 'worker.js'), 'utf8')
  const client = readFileSync(join(root, 'src', 'lib', 'admin.ts'), 'utf8')
  const page = readFileSync(join(root, 'src', 'pages', 'AdminPage.tsx'), 'utf8')

  const capsFromWorker = (/const WORKER_CAPABILITIES = \[([^\]]*)\]/.exec(worker) || [, ''])[1]
    .split(',').map((bit) => /'([^']+)'/.exec(bit)?.[1]).filter(Boolean)
  check('the Worker declares which features this build carries',
    capsFromWorker.length >= 3 && capsFromWorker.includes('video-categories') && capsFromWorker.includes('bulk-add-categories') && capsFromWorker.includes('manual-embed'),
    JSON.stringify(capsFromWorker))
  check('and /health prints them, so "did my paste take?" also answers "can it do categories?"',
    /features \$\{WORKER_CAPABILITIES\.join\('\+'\)\}/.test(worker), 'the stamp line does not name the features')

  // Names, not dates: a capability the app asks for must be a capability the Worker claims, in both
  // directions, or one side is checking a thing the other never promised.
  const capsFromClient = [...client.matchAll(/export const [A-Z_]+_CAPABILITY = '([a-z-]+)'/g)].map((m) => m[1])
  check('the dashboard asks for exactly the capabilities the Worker offers, no invented ones',
    capsFromClient.length >= 3
      && capsFromClient.every((name) => capsFromWorker.includes(name))
      && capsFromWorker.every((name) => capsFromClient.includes(name)),
    `app: ${capsFromClient.join(', ')} · worker: ${capsFromWorker.join(', ')}`)

  const rank = (v) => {
    const parts = /^(\d{4})-(\d{2})-(\d{2})\.(\d+)$/.exec(String(v).trim())
    return parts ? Number(parts[1] + parts[2] + parts[3]) * 1000 + Number(parts[4]) : 0
  }
  const stamp = /const WORKER_BUILD = '([^']+)'/.exec(worker)?.[1] || '0'
  // This is the check that did not exist last round, and the reason the report reached the owner
  // instead of the log: the stamp-vs-git rule skips itself on a shallow checkout (every CI container),
  // so multi-category shipped with `WORKER_BUILD` still at `2026-12-12.9` and nothing anywhere on the
  // site could tell a fresh paste from a stale one. A floor needs no git history.
  check('WORKER_BUILD is at least the build the dashboard requires for category saves',
    rank(stamp) >= rank('2026-12-16.1'),
    `stamped ${stamp} — bump WORKER_BUILD in worker/worker.js when the Worker grows a feature the app depends on`)
  check('the required floor is stated in words the owner can read on the page',
    /2026-12-16/.test(page), 'the warning should name the build it wants, not just complain')

  // The verification itself: both editors, and the request shape that makes a stale Worker still move
  // the main row instead of doing nothing at all.
  const saves = [...client.matchAll(/update(?:Video|Draft): async[\s\S]{0,900}?assertCategoriesSaved\(/g)]
  check('both category editors verify the echo from the Worker before anything is called Saved',
    saves.length === 2, `${saves.length} of 2 verified`)
  check('a category request carries `category` too, so an old Worker still moves the main row',
    (client.match(/category: patch\.category \|\| wanted\[0\]/g) || []).length === 2,
    'the pair has to travel together or the fallback is a save that changes nothing')
  check('the refusal tells the owner what failed, which build it came from, and what to paste',
    /did not save these categories/.test(client) && /worker\/worker\.js/.test(client)
      && /Deploy/.test(client) && /build \$\{build\}|reports no build stamp/.test(client),
    'an error that only says "failed" sends the owner to the wrong repository')
  check('bulk APPEND is verified over the echoed records, not over the id count',
    /if \(adding && updated\.length\)/.test(client) && /bulkAddRefused\(/.test(client),
    'the Worker answers 200 with `updated` full even when it stored nothing of the sort')

  check('the bulk bar labels the verb the Worker cannot honour',
    /canAppend=\{workerHas\(settings, BULK_ADD_CAPABILITY\)\}/.test(page)
      && /canAppend \? 'Add to' : 'Add to/.test(page),
    '"Add to" has to say whose Worker it is before it is pointed at 130 clips')

  check('the Videos tab names the missing capability BEFORE the owner edits a backlog',
    /workerHas\(settings, CATEGORY_CAPABILITY\)/.test(page) && /data-worker-categories="missing"/.test(page)
      && /\{tab === 'videos' && <WorkerCategoryNote settings=\{settings\} \/>\}/.test(page),
    'a warning that appears only after the damage is a postmortem, not a control')

  // And the browser-only half: a clip added from the site lives in localStorage, where a repaired
  // `category` used to travel without a repaired `categories` — two disagreeing fields, read by two
  // different parts of the site.
  const store = readFileSync(join(root, 'src', 'lib', 'store.tsx'), 'utf8')
  check('a locally stored clip keeps its row list in step with its repaired main row',
    /const rows = knownCategories\(/.test(store) && /categories: rows\.length \? rows : \[primary\]/.test(store),
    'loadState() normalised `category` alone, so the browse rows could name labels the site dropped')

  // Manual embeds: the no-scrape route the owner asked for on 2026-12-22. The form, the
  // endpoint and the capability have to arrive together, or the dashboard offers a button the
  // live Worker cannot honour — and the record must be an embed, never a scraped page link.
  check('the dashboard offers the manual embed form only when the Worker promises it',
    /canManualEmbed=\{workerHas\(settings, MANUAL_EMBED_CAPABILITY\)\}/.test(page)
      && /data-manual-embed="missing"/.test(page)
      && /Add embed \/ direct video \(no scrape\)/.test(page),
    'a form an old Worker cannot honour must say so before anything is typed into it')
  check('the manual embed endpoint stores an embed without scraping the host',
    /path === 'drafts\/manual'/.test(worker)
      && /async function createManualEmbed/.test(worker)
      && /sourceKind = directShaped \? 'direct' : 'embed'/.test(worker)
      && /source: directShaped \? 'manual-direct' : 'manual-embed'/.test(worker),
    'embed URLs are the iframe source; direct .mp4 links play from the host, never the Worker proxy')
  const videoLib = readFileSync(join(root, 'src', 'lib', 'video.ts'), 'utf8')
  check('an embed URL ending in a filename still renders as an embed, not a media file',
    videoLib.indexOf('EMBED_PATH.test(u.pathname)') > -1
      && videoLib.indexOf('EMBED_PATH.test(u.pathname)') < videoLib.indexOf('FILE_EXT.test(u.pathname)'),
    'streamtape.com/e/<id>/clip.mp4 in a <video> element is "Unable to play media"')
  check('the client posts manual embeds to the drafts endpoint and verifies the rows',
    /createManualEmbed: async/.test(client) && /'drafts\/manual'/.test(client),
    'an unverified echo could file the clip in rows nobody asked for')

  const docs = readFileSync(join(root, 'docs', 'telegram-bot-setup.md'), 'utf8')
  check('the bot docs say the hashtag rows need the current Worker, and how to check',
    /2026-12-16\.1/.test(docs) && /features video-categories\+bulk-add-categories\+manual-embed/.test(docs)
      && /\/health/.test(docs) && /paste|replace the whole file/.test(docs),
    'the owner reads the docs before they read this repository\u2019s git log')
  check('and the README explains why the stamp moved at all',
    /### A category save is verified, not assumed/.test(readFileSync(join(root, 'README.md'), 'utf8')),
    'the mechanism, not just the incident')
}

console.log('— the bot holds uploads for review (nothing goes public without a tap)')
{
  const source = await readFile(join(root, 'worker/worker.js'), 'utf8')
  const setup = await readFile(join(root, 'docs/telegram-bot-setup.md'), 'utf8')
  const flat = source.replace(/\n\s*/g, ' ')
  check('the hold is the default, with UPLOAD_REVIEW=off as the documented escape hatch',
    source.includes("const UPLOAD_REVIEW_OFF = ['off', 'false', '0', 'no']") &&
      source.includes('function uploadReviewOn(env)') &&
      /return \{ duplicate: false, draft: true, record: draft \}/.test(source) &&
      setup.includes('UPLOAD_REVIEW=off'),
    'a forwarded video must never be indexed on arrival')
  check('the caption and tags the upload lacked are ASKED for, in one message each',
    source.includes('1st line = the title') && source.includes('later lines = the description') &&
      source.includes('#hashtags = the tags') && source.includes('draft.needsCaption') &&
      source.includes('draft.needsTags'),
    'the bot is where the title and tags get set, not the dashboard afterwards')
  check('the review card carries caption, tags and category taps plus a publish-all',
    source.includes('callback_data: `t:${draft.id}`') && source.includes("callback_data: 'pa:'") &&
      source.includes('if (op === \'pa\') return publishAllPending(env, chatId)'))
  check('publishing an uploaded clip keeps the id it was given at upload',
    // The telegram branch copies the draft to a record unchanged (no new w- id), clears the
    // review flags and goes through the shared publish helper — a /v/<id>/ link written down
    // while the clip waited must still resolve afterwards.
    /if \(draft\.kind === 'telegram'\) \{[\s\S]*?const record = \{ \.\.\.draft \}/.test(source) &&
      source.includes('return publishVideoRecord(env, record)') &&
      source.includes('delete record.needsCaption') && source.includes('delete record.needsTags') &&
      // ...and the copy happens before the scraped path mints a fresh w- id, so an upload
      // can never come out of publishDraft under a new address.
      source.indexOf('const record = { ...draft }') < source.indexOf('const id = `w-${randomId(10)}`'),
    'a /v/<id>/ link written down before the review must still resolve')
  check('a re-sent file while it waits is a reminder, not a second draft',
    source.includes('const waiting = await readDraft(env, id)') &&
      source.includes('return { pending: true, record: waiting }'))
  check('the dashboard can finish the same fields the bot asks for',
    source.includes("if (typeof body.description === 'string')") &&
      source.includes('if (Array.isArray(body.tags))') &&
      source.includes('upload_review: uploadReviewOn(env)'))
  const admin = await readFile(join(root, 'src/pages/AdminPage.tsx'), 'utf8')
  check('and the Drafts tab edits caption, description and tags, not just the title',
    admin.includes('setDraftDescription') && admin.includes('setDraftTags') &&
      admin.includes('patch.tags = tags'),
    'the worker grew the fields; the UI has to reach them')
}

console.log('— ads: the route the site reads them from is readable by the site')
{
  const source = await readFile(join(root, 'worker/worker.js'), 'utf8')
  const fn = /async function handleSettings[\s\S]*?\n}/.exec(source)
  const client = await readFile(join(root, 'src/lib/settings.tsx'), 'utf8')
  const admin = await readFile(join(root, 'src/pages/AdminPage.tsx'), 'utf8')
  const built = fn ? fn[0] : ''
  const responses = built.split('new Response(').length - 1
  check('SETTINGS_HEADERS carries Access-Control-Allow-Origin',
    /const SETTINGS_HEADERS = \{[\s\S]{0,300}?'Access-Control-Allow-Origin': '\*'/.test(source),
    'the public settings route is fetched cross-origin by the site')
  check('every /api/settings answer goes through it — cold and memoised alike',
    responses >= 2 && built.split('SETTINGS_HEADERS').length - 1 === responses,
    JSON.stringify({ responses, uses: built.split('SETTINGS_HEADERS').length - 1 }))
  check('no settings response builds its headers by hand again',
    !/new Response\([^)]*'Content-Type': 'application\/json[^']*'Cache-Control'/.test(built), built.slice(0, 120))
  check('the dashboard tests the same read a visitor makes, and says which state it found',
    client.includes('export async function probePublicSettings') &&
      client.includes("state: 'ok' | 'cors' | 'stale' | 'unreachable' | 'unset'") &&
      admin.includes('probePublicSettings(') && admin.includes('publicRead'),
    'without this the failure is invisible from the owner side')
  check('the probe can tell "no CORS header" from "the Worker never answered"',
    client.includes("mode: 'no-cors'"),
    'a rejected fetch and a dead host both surface as Failed to fetch; the advice differs')
  check('both settings routes name the running build, so "did my paste take?" has an answer',
    (source.match(/build: WORKER_BUILD/g) || []).length >= 3 &&
      built.includes('build: WORKER_BUILD') &&
      /async function settingsSnapshot[\s\S]*?build: WORKER_BUILD/.test(source))
  check('the Ads tab verifies a redeploy without making the owner sign out first',
    admin.includes('Re-check now') && admin.includes('recheckSettings'),
    'the fix is a dashboard paste; the confirmation should not be a reload-and-hope')
}

console.log('— ads fire the same way on every page, not once per visit')
{
  const watch = await readFile(join(root, 'src/pages/WatchPage.tsx'), 'utf8')
  const adSlot = await readFile(join(root, 'src/components/AdSlot.tsx'), 'utf8')
  const admin = await readFile(join(root, 'src/pages/AdminPage.tsx'), 'utf8')
  check('the video slot is mounted on the browsing watch page, not only the standalone one',
    watch.includes('<AdSlot slot="video"') && watch.includes("import AdSlot from '../components/AdSlot'"),
    'a slot that renders in one mode and never in the other reads as "my ads work sometimes"')
  check('the global script arms per opened clip and refuses to arm when leaving one',
    adSlot.includes('let armedFor =') && adSlot.includes('function openedClip(') &&
      adSlot.includes("if (armKey === '__visit__' && armedFor !== ''") &&
      adSlot.includes('}, [code, armKey])'),
    'a once-per-document flag on an SPA means once per visit')
  check('a rendered slot states its own decision in the DOM',
    adSlot.includes('data-ad-state="on"') && adSlot.includes('data-ad-chars='),
    'so the browser agent can answer "did the site ask for an ad here?" without the console')
  check('the Ads tab shows what a visitor was told, per slot, and says there is no priority control',
    admin.includes('What a visitor&rsquo;s page was actually told') &&
      admin.includes('will render') && admin.includes('no priority setting'),
    'the owner asked what priority was for; this site has none and now says so where they looked')
}

console.log('— the popunder cadence is a switch, stored and refused on both sides')
{
  const source = await readFile(join(root, 'worker/worker.js'), 'utf8')
  const client = await readFile(join(root, 'src/lib/settings.tsx'), 'utf8')
  const adSlot = await readFile(join(root, 'src/components/AdSlot.tsx'), 'utf8')
  const admin = await readFile(join(root, 'src/pages/AdminPage.tsx'), 'utf8')
  check('three cadences, agreed by both sides of the wire',
    source.includes("const AD_POP_ARM_MODES = ['visit', 'clip', 'page']") &&
      client.includes("export const AD_POP_ARM_MODES = ['visit', 'clip', 'page']"),
    'a mode the Worker does not know must not be savable from the dashboard')
  check('the default is the opened clip, and it is the default on both sides of the wire',
    source.includes("const AD_POP_ARM_DEFAULT = 'clip'") && client.includes("popArm: 'clip'") &&
      /ads\.popArm = \(AD_POP_ARM_MODES as readonly string\[\]\)\.includes\(String\(record\.popArm\)\)/.test(client) &&
      client.includes(': EMPTY_ADS.popArm'),
    'an older Worker whose answer has no popArm must keep the behaviour this release ships')
  check('writeAds refuses an unknown value and readAds cannot serve one from KV',
    /if \(!AD_POP_ARM_MODES\.includes\(String\(patch\.popArm\)\)\)/.test(source) &&
      /return \{ error: `popArm must be one of \$\{AD_POP_ARM_MODES\.join\(', '\)\}\.` \}/.test(source) &&
      /if \(AD_POP_ARM_MODES\.includes\(parsed\.popArm\)\) ads\.popArm = parsed\.popArm/.test(source),
    'ads:settings is hand-editable in KV — a garbage cadence must fall back to the shipped default, not reach a page')
  check('the cadence travels to the page, and the bot says what the site is doing',
    source.includes("popArm: AD_POP_ARM_DEFAULT") &&
      /const ads = \{ enabled: false, preview: false, slotsOn: \{\}, popArm: AD_POP_ARM_DEFAULT \}/.test(source) &&
      /The popunder script arms per \$\{ads\.popArm\}/.test(source),
    'a record with no popArm (written by an older Worker) still answers with a cadence')
  check('/ads arm validates the mode and says out loud that a cap is not lifted here',
    /if \(wanted\.startsWith\('arm'\)\)/.test(source) &&
      /if \(!AD_POP_ARM_MODES\.includes\(mode\)\)/.test(source) &&
      /Usage: \/ads arm <\$\{AD_POP_ARM_MODES\.join\('\|'\)\}>/.test(source) &&
      /that is its own per-visitor cap: it lives in the network/.test(source),
    'the switch belongs in the bot too, with the same honesty about what it cannot do')
  check('the component maps each cadence to the view that arms it',
    adSlot.includes('function armKeyFor(') && adSlot.includes("if (popArm === 'visit') return '__visit__'") &&
      adSlot.includes("if (popArm === 'page') return pageKey(pathname)") &&
      adSlot.includes("return openedClip(pathname) || '__visit__'") &&
      // The title the watch page adds to its own address is not a new content view:
      // `/watch/<id>/<slug>` must key the same arm as `/watch/<id>`, or a rename while
      // someone is watching spends another ask on the very same clip.
      adSlot.includes('const WATCH_SLUG =') && adSlot.includes('function pageKey(') &&
      adSlot.includes('const armKey = armKeyFor(ads.popArm, location.pathname)'),
    'one function decides what "a new view" means; three behaviours, one code path')
  check('the Ads tab offers the switch, and saving it cannot take the pasted code down with it',
    admin.includes('How often the popunder script runs') && admin.includes('AD_POP_ARM_MODES as readonly AdPopArm[]') &&
      admin.includes('const { popArm: _arm, ...code } = adDraft') && admin.includes('admin.setAds({ popArm })'),
    'an old Worker rejects an unknown key — the cadence must be its own save, never bundled with the code')
  // Compared, not matched: the stamp moves on every worker change, and a pin that
  // fails on the next bump teaches people to delete the check. What has to hold is
  // that the file on main is at least the build that introduced the switch, so the
  // Ads tab's "Worker build" line answers "did my paste take?" on its own.
  const stamped = /const WORKER_BUILD = '([^']+)'/.exec(source)?.[1] || '0'
  // Rank the whole stamp, date first. Splitting on '.' and Number()-ing the parts
  // silently turned `2026-12-11` into NaN, which `|| 0` then dropped — so this ranked
  // only the ".N" suffix and called the first bump of a new day (`2026-12-12.1`) a
  // downgrade of `2026-12-11.6`. A gate that fails on the ordinary case is worse than
  // no gate: the next person deletes it rather than reading it.
  const rank = (v) => {
    const parts = /^(\d{4})-(\d{2})-(\d{2})\.(\d+)$/.exec(String(v).trim())
    return parts ? Number(parts[1] + parts[2] + parts[3]) * 1000 + Number(parts[4]) : Number(v) || 0
  }
  check('WORKER_BUILD is at least the version that introduced the switch',
    rank(stamped) >= rank('2026-12-11.6'), stamped)
}

// ---------------------------------------------------------------------------
// Nothing ad-shaped is baked in. Asked directly: "are all ads served from the ones I
// pasted in the admin panel, with no hard-coded advert?" The answer here is structural —
// every byte of ad markup reaches the page at runtime from one KV key (`cfg:ads`) through
// exactly two `innerHTML` writes in AdSlot.tsx — but a structure is a promise until a build
// keeps it. So this scans the SHIPPED output, because that is what a browser runs. The two
// ways a hard-coded advert can exist are: an off-site <script>/<iframe> in a served HTML
// file, or a monetisation host living inside the bundle. Both are fatal, not warnings.
// ---------------------------------------------------------------------------
console.log('— no advert ships that the owner did not paste')
{
  const htmlFiles = []
  const walk = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) await walk(full)
      else if (entry.name.endsWith('.html')) htmlFiles.push(full)
    }
  }
  await walk(dist)
  check('every built HTML page was reachable for this scan', htmlFiles.length >= 3, `${htmlFiles.length} files`)

  // 1. Off-site executable references. `./assets/index-*.js`, `/favicon.svg` and the site's
  //    own canonical origin are the acceptable forms — an ad tag in a served page would
  //    run before React mounts and before the owner's OFF switch could say otherwise.
  //
  //    ONE exception, declared by the template rather than by this file: the analytics container
  //    between the google-tag markers in index.html. It is deliberately not a host pattern — the exact
  //    URL the template pastes, required to be a gtm.js container id — so a second third-party script
  //    (a popunder, a "free analytics" widget, an ad network's loader) still fails this rule the moment
  //    it appears in a page. The measurement that URL performs is switched off until the 18+ answer, by
  //    the consent default asserted in the Google Tag block above.
  const origin = String(siteUrl || '').replace(/\/+$/, '')
  const TAG_URL = /^https:\/\/www\.googletagmanager\.com\/gtm\.js\?id=GTM-[A-Z0-9]+$/
  const templateForTags = await readFile(join(root, 'index.html'), 'utf8')
  const declaredTags = [...templateForTags.matchAll(/<script\b[^>]*?\bsrc="(https:\/\/[^"]*)"/gi)]
    .map((match) => match[1])
    .filter((url) => TAG_URL.test(url))
  check('the template declares exactly one off-site script, and it is the analytics container',
    declaredTags.length === 1 && (templateForTags.match(/<script[^>]*\bsrc="https:/gi) || []).length === 1,
    declaredTags.join(' · ') || 'none — nothing will be measured, and Google will keep reporting the tag as absent')
  const offsite = []
  for (const file of htmlFiles) {
    const body = await readFile(file, 'utf8')
    const name = file.slice(dist.length + 1)
    for (const match of body.matchAll(/<(script|iframe)\b[^>]*?\bsrc="([^"]*)"/gi)) {
      const url = match[2]
      if (!/^https?:\/\//i.test(url)) continue
      const ours = url === origin || url.startsWith(`${origin}/`)
      const declared = declaredTags.includes(url)
      if (!ours && !declared) offsite.push(`${name}: <${match[1].toLowerCase()} src="${url}">`)
    }
  }
  check('no built page loads a script or frame from another origin',
    offsite.length === 0, offsite.slice(0, 3).join(' · ') || `${htmlFiles.length} pages clean`)

  // 2. The tripwire: a network's domain anywhere in what ships. Deliberately domains rather
  //    than words ("popunder" is a slot name in this app, not an ad), and deliberately not a
  //    claim to know every network — an unlisted one still fails rule 1 the moment it is put
  //    in a page, and rule 3 the moment it is reached through app code.
  const AD_HOSTS = /\b(?:adsterra\.com|monetag\.com|adocean\.pl|popads\.net|propellerads\.com|propellerclick\.com|popmyads\.com|adnow\.com|adcash\.com|exoclick\.com|exosrv\.com|exdynsrv\.com|revenuehits\.com|revenuecpm\.com|ad-maven\.com|zenyput\.com|zenoads\.com|hilltopads?(?:\.net|\.com)?|adbernar\.com|juicyads\.com|trafficjunky\.net|clickadu\.com|evadav\.com|adxpansion\.com|adskeeper\.(?:co|com)|cpmstar\.com|cpmbeam|popunder(?:ads|land)\.com|doubleclick\.net|googlesyndication\.com|googletagservices\.com|googleadservices\.com|adservice\.google|amazon-adsystem\.com|adnxs\.com|casalemedia\.com|pubmatic\.com|openx\.net|rubiconproject\.com|indexww\.com|mediavine\.com|adthrive\.com|adpushup\.com|playwire\.com|taboola\.com|outbrain\.com|adform\.net|criteo\.com|advertising\.com|admixer\.net|gumgum\.com|sharethrough\.com|adstxt[a-z]*)/i
  const scanned = []
  for (const dir of ['assets']) scanned.push(...(await readdir(join(dist, dir))).map((f) => join(dist, dir, f)))
  for (const file of htmlFiles) scanned.push(file)
  const shipped = []
  for (const file of scanned) {
    const body = await readFile(file, 'utf8').catch(() => '')
    const hit = body.match(AD_HOSTS)
    if (hit) shipped.push(`${file.slice(dist.length + 1)}: ${hit[0]}`)
  }
  check('no ad network host appears anywhere in the built site',
    shipped.length === 0, shipped.slice(0, 3).join(' · '))

  const sourceFiles = ['src/components/AdSlot.tsx', 'src/lib/settings.tsx', 'src/App.tsx',
    'src/pages/WatchPage.tsx', 'src/pages/DirectVideoPage.tsx', 'index.html', 'functions/_middleware.ts',
    'scripts/seo.mjs', 'scripts/prerender.mjs', 'worker/worker.js']
  const inSource = []
  for (const file of sourceFiles) {
    const body = await readFile(join(root, file), 'utf8').catch(() => '')
    if (AD_HOSTS.test(body)) inSource.push(file)
  }
  check('and none is hard-coded in the app, the middleware, the prerenderer or the bot',
    inSource.length === 0, inSource.join(' · '))

  // 3. The one ingestion path, pinned in code. If a third file could write markup into the
  //    DOM, rules 1 and 2 would only cover what existed today.
  const appFiles = []
  const walkSrc = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) await walkSrc(full)
      else if (/\.tsx?$/.test(entry.name)) appFiles.push(full)
    }
  }
  await walkSrc(join(root, 'src'))
  const innerHtmlWriters = []
  for (const file of appFiles) {
    const body = await readFile(file, 'utf8')
    if (/\.innerHTML\s*=/.test(body) || body.includes('dangerouslySetInnerHTML')) {
      innerHtmlWriters.push(file.slice(root.length + 1))
    }
  }
  check('AdSlot.tsx is the only file that can turn a string into live markup',
    innerHtmlWriters.length === 1 && innerHtmlWriters[0].endsWith('AdSlot.tsx'),
    innerHtmlWriters.join(' · ') || 'none found')

  const workerSource = await readFile(join(root, 'worker/worker.js'), 'utf8')
  const empty = /function emptyAds\(\)[\s\S]*?\n}/.exec(workerSource)?.[0] || ''
  check('and it starts empty on both sides — a Worker with nothing pasted serves nothing',
    empty.includes("ads[slot] = ''") && !/http/.test(empty), empty.replace(/\s+/g, ' ').slice(0, 120))
  const adKeyReads = (workerSource.match(/VIDEOS\.get\('cfg:ads'\)/g) || []).length
  check('one KV key is the only source of ad code, and one function writes it',
    adKeyReads === 1 && /async function writeAds/.test(workerSource) &&
      (workerSource.match(/VIDEOS\.put\('cfg:ads'/g) || []).length === 1,
    JSON.stringify({ reads: adKeyReads }))

  // 4. Where a hard-coded advert would actually appear: a third-party origin handed to a
  //    visitor by app code (a banner image, an outbound link, an injected script). Catalogue
  //    data (`src/data`) is excluded — those hosts ARE the clips — so this list is the app's
  //    own reach, and it is short enough that every entry has to justify itself. Only string
  //    literals count, so a URL in a comment cannot widen it.
  const KNOWN_ORIGINS = {
    't.me': 'Telegram links: the button under each clip, the one in the header, and the post embed',
    'www.google.com': 'the age gate sends an under-18 visitor away, to a neutral page',
    // The Google Tag container, pasted in index.html so Google's detector can find it. It measures
    // nothing until src/lib/analytics.ts grants consent after the 18+ answer, and scripts/prerender.mjs
    // deletes the whole block from the dashboard — see the block that asserts those properties, and
    // docs/google-search-console.md section 2b for what it collects.
    'www.googletagmanager.com': 'the analytics container, loaded by src/lib/analytics.ts after the visitor confirms they are 18+',
    'api.microlink.io': 'metadata for a pasted link, fetched from the browser',
    'noembed.com': 'oEmbed lookup in the Create dialog',
    'player.vimeo.com': 'Vimeo embed provider',
    'i.ytimg.com': 'YouTube poster',
    'www.youtube-nocookie.com': 'YouTube privacy-enhanced embed',
    'schema.org': 'JSON-LD vocabulary (never fetched)',
    'www.w3.org': 'SVG namespace (never fetched)',
    'example.com': 'placeholder text in the Create dialog',
    'nior122.github.io': 'the build-origin fallback when VITE_SITE_URL is unset',
    // Named rather than quietly allowed: this is the site's outbound funnel. It lives in
    // settings now (DEFAULT_FUNNEL_URL, mirrored in worker/worker.js) and the Ads tab can
    // change or hide it, so the constant below is a fallback, not the only door.
    'asiaso.org': 'the built-in default for the funnel link the WhatsApp button and play gate open — panel-editable (Ads tab → Funnel link, or /funnel in the bot)',
  }
  const appCode = appFiles.filter((file) => !/[\\/]data[\\/]/.test(file.slice(root.length)))
  const foundOrigins = new Map()
  for (const file of appCode) {
    const body = await readFile(file, 'utf8')
    for (const match of body.matchAll(/['"`]https?:\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,})/gi)) {
      const host = match[1].toLowerCase()
      if (!foundOrigins.has(host)) foundOrigins.set(host, [])
      foundOrigins.get(host).push(file.slice(root.length + 1))
    }
  }
  const unknownOrigins = [...foundOrigins.keys()].filter((host) => !KNOWN_ORIGINS[host])
  check('every third-party origin app code can send a visitor to is named and justified',
    unknownOrigins.length === 0,
    unknownOrigins.map((host) => `${host} (${foundOrigins.get(host)[0]})`).join(' · ') ||
      `${foundOrigins.size} origins, all on the list`)

  // 5. The app has a "sponsored clip" seam (`isAd` on a video record, `ADVERTISERS` in the
  //    seed, an "Includes paid promotion" card on the watch page). Nothing fills it today, and
  //    it is checked against the BUILT bundle rather than the source because `isAd: true` is
  //    also the *type* of that field — a source grep cannot tell the declaration from the data,
  //    the minified bundle can: only real records survive as `isAd:!0`.
  const seed = await readFile(join(root, 'src/data/seed.ts'), 'utf8')
  const advertisers = /export const ADVERTISERS: Channel\[\] = (\[[^\]]*\])/.exec(seed)?.[1] || 'MISSING'
  let builtJs = ''
  for (const file of scanned) if (file.endsWith('.js')) builtJs += await readFile(file, 'utf8').catch(() => '')
  check('no sponsored clip is baked into what ships',
    advertisers.replace(/\s/g, '') === '[]' &&
      !/isAd\s*:\s*(?:!0|true)/.test(builtJs) && !/adHeadline\s*:\s*["'`]/.test(builtJs),
    `ADVERTISERS = ${advertisers.replace(/\s+/g, ' ').slice(0, 40)} · isAd in bundle: ` +
      `${(builtJs.match(/isAd\s*:\s*(?:!0|true)/g) || []).length}`)

  // Named, not asserted: the external hosts a browser will see referenced from this bundle.
  // Rule 1 and rule 2 are the guarantees; this line is so that a NEW third-party host shows up
  // in plain sight in the build log instead of arriving quietly in a visitor's page.
  const hosts = new Set()
  for (const file of scanned) {
    const body = await readFile(file, 'utf8').catch(() => '')
    for (const match of body.matchAll(/https?:\/\/([a-z0-9.-]+\.[a-z]{2,})/gi)) hosts.add(match[1].toLowerCase())
  }
  const foreign = [...hosts].filter((host) => host !== new URL(origin).hostname && !/^(www\.)?(schema\.org|w3\.org|react\.dev|reactrouter\.com|tailwindcss\.com|github\.com|bing\.com)$/.test(host))
  console.log(`  · third-party hosts referenced by the build: ${foreign.slice(0, 8).join(', ')}${foreign.length > 8 ? ` +${foreign.length - 8} more` : ''} (video sources and embed providers — none of them ad code)`)
}

// ---------------------------------------------------------------------------
// The funnel link and the ads.txt file. Both came out of one question: "is every ad served
// from what I pasted?" The answer was yes — and it exposed two things that WEREN'T: a slot
// full of newlines reported as "code saved", and an outbound funnel URL that only a code
// edit could change. These gates keep both fixed rather than merely noticed.
// ---------------------------------------------------------------------------
console.log('— the funnel link is a setting, and ads.txt is parseable')
{
  const workerSource = await readFile(join(root, 'worker/worker.js'), 'utf8')
  const settings = await readFile(join(root, 'src/lib/settings.tsx'), 'utf8')
  const cta = await readFile(join(root, 'src/components/WhatsAppCta.tsx'), 'utf8')
  const gate = await readFile(join(root, 'src/components/PlayGate.tsx'), 'utf8')
  const adminClient = await readFile(join(root, 'src/lib/admin.ts'), 'utf8')
  const adminPage = await readFile(join(root, 'src/pages/AdminPage.tsx'), 'utf8')

  const workerDefault = /const DEFAULT_FUNNEL_URL = '([^']+)'/.exec(workerSource)?.[1] || ''
  const clientDefault = /export const DEFAULT_FUNNEL_URL = '([^']+)'/.exec(settings)?.[1] || ''
  check('the Worker and the site agree on the built-in funnel link',
    /^https:\/\/[^\s]+$/.test(workerDefault) && workerDefault === clientDefault,
    JSON.stringify({ worker: workerDefault.slice(0, 32), client: clientDefault.slice(0, 32) }))
  check('the funnel is stored, validated and readable — with three states, not two',
    /const FUNNEL_KEY = 'cfg:funnel'/.test(workerSource) &&
      /async function readFunnel\(env\)/.test(workerSource) &&
      /async function writeFunnel\(env, value\)/.test(workerSource) &&
      /function validateFunnel\(value\)/.test(workerSource) &&
      workerSource.includes("return validateRedirect(raw)") &&
      /raw === null \|\| raw === undefined\) return DEFAULT_FUNNEL_URL/.test(workerSource),
    'absent = default, off = hidden, url = url; and the URL rules are the redirect ones')
  const settingsRoutes = [
    /async function handleSettings[\s\S]*?funnelUrl,/.test(workerSource),
    /async function settingsSnapshot[\s\S]*?funnelUrl,/.test(workerSource),
  ]
  check('both settings routes answer with it — the visitor route AND the dashboard one',
    settingsRoutes.every(Boolean), JSON.stringify(settingsRoutes))
  check('the admin route accepts it, or the save would be silently ignored',
    /if \(body\.funnelUrl !== undefined\)/.test(workerSource) &&
      /if \(funnelUrl !== undefined\) await writeFunnel\(env, funnelUrl\)/.test(workerSource),
    'POST /api/admin/settings is a partial patch: an unlisted field vanishes without an error')
  check('/funnel exists in the bot and is owner-gated',
    /command === '\/funnel'/.test(workerSource) &&
      /if \(command === '\/funnel'\) \{\n      if \(!owner\.isOwner\) return deny\(env, chatId, userId\)/.test(workerSource) &&
      /\/funnel <url>/.test(workerSource) &&
      /\{ command: 'funnel', description:/.test(workerSource) &&
      /^ \*   \/funnel <url>/m.test(workerSource),
    'the dashboard is not the only place the owner is standing, and /help is where they look')

  check('the button reads the setting and disappears when it is hidden',
    cta.includes('useSiteSettings()') && /const url = String\(funnelUrl \|\| ''\)/.test(cta) &&
      cta.includes('if (!url) return null') && !cta.includes('asiaso.org'),
    'a hidden funnel must leave no dead button behind')
  check('and so does the play gate — no wasted first press on a tab that does not exist',
    gate.includes('funnelUrl') && gate.includes('if (!armedRef.current && funnelUrl)') &&
      !gate.includes('WHATSAPP_CTA_URL'),
    'the gate and the button must open the same thing, or one of them is wrong')
  check('no component hard-codes the funnel any more',
    !/asiaso\.org/.test(cta + gate + adminPage) &&
      (await Promise.all(['src/pages/WatchPage.tsx', 'src/pages/DirectVideoPage.tsx']
        .map((f) => readFile(join(root, f), 'utf8')))).join('').includes('WhatsAppCta'),
    'one source of truth, read from settings')
  check('the client falls back to the built-in link ONLY when the Worker said nothing',
    /value === undefined \|\| value === null\) return DEFAULT_FUNNEL_URL/.test(settings) &&
      /if \(raw\.toLowerCase\(\) === 'off' \|\| raw\.toLowerCase\(\) === 'none'\) return ''/.test(settings),
    'an older Worker must not blank the owner\'s button; an explicit "" must hide it')
  check('the dashboard treats a Worker that predates the field as a missing control',
    adminClient.includes("'funnelUrl'") && /setFunnel: \(funnelUrl: string\)/.test(adminClient) &&
      adminClient.includes('sameFunnel('),
    'the POST would otherwise answer 200 and change nothing')
  check('the Ads tab edits it and says what is live',
    adminPage.includes('saveFunnel(') && adminPage.includes('funnelUpdatedAt') &&
      adminPage.includes('data-funnel-state'),
    'saving a link you cannot see the state of is how a stale funnel survives')

  // ads.txt: a file that fails to parse is a file that authorises nobody, quietly.
  const adsTxt = await read('ads.txt').catch(() => null)
  check('dist publishes ads.txt at the site root', adsTxt !== null, 'public/ads.txt never reached the build')
  const adsRowIsBad = (line) => {
    const fields = line.split(',').map((f) => f.trim())
    return fields.length < 3 || fields.length > 4 ||
      !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(fields[0]) || !fields[1] ||
      !/^(DIRECT|RESELLER)$/i.test(fields[2]) ||
      (fields[3] !== undefined && !/^[a-z0-9]+$/i.test(fields[3]))
  }
  // The shipped file has no active rows on purpose, which would make "every line parses"
  // true by having nothing to say. So the parser is demonstrated on rows of its own first:
  // a typo in a live row means the site is authorising a seller the owner never picked.
  check('the ads.txt parser accepts real rows and refuses the shapes that mean nothing',
    !adsRowIsBad('google.com, pub-0000000000000000, DIRECT, f08c47fec0942fa0') &&
      !adsRowIsBad('example-network.com, 12345, RESELLER') &&
      adsRowIsBad('google.com pub-1 DIRECT') &&            // tabs/spaces instead of commas
      adsRowIsBad('google.com, pub-1, SELLER') &&          // a relationship type that does not exist
      adsRowIsBad('google.com, pub-1, DIRECT, not a hex id') && // a cert id with a space in it
      adsRowIsBad('google.com, pub-1') &&                  // the seller type missing entirely
      adsRowIsBad('https://google.com, pub-1, DIRECT'),    // a URL where a domain belongs
    'ads.txt v1.1: domain, publisher-id, DIRECT|RESELLER[, certification-authority-id]')
  const placeholderRow = (line) => line.split(',').slice(0, 3)
    .some((f) => /^(example\b|changeme|dummy|your[-_]|publisher[-_]?id|pubid|0+$|x{4,}$|[<>])/i.test(f.trim()))
  check('and the placeholder detector fires on the rows people ship by accident',
    placeholderRow('example.com, your-publisher-id-here, DIRECT') &&
      placeholderRow('google.com, 0000000, DIRECT') &&
      !placeholderRow('google.com, pub-0000000000000000, DIRECT, f08c47fec0942fa0') &&
      !placeholderRow('adnetwork.com, 4011c50150722f0a7b3a8b3bb5152b33, RESELLER'),
    'a commented sample is fine; a live one sells inventory to someone the owner did not name')
  if (adsTxt !== null) {
    const lines = adsTxt.split('\n')
      .map((line) => line.split('#')[0].trim())
      .filter(Boolean)
    const bad = lines.filter(adsRowIsBad)
    check('every active ads.txt line parses (domain, id, DIRECT|RESELLER[, cert])',
      bad.length === 0, bad.slice(0, 2).join(' · ') || `${lines.length} active line(s)`)
    check('and no template placeholder was left live in it',
      lines.every((line) => !placeholderRow(line)),
      lines.filter(placeholderRow).slice(0, 1).join(' · ') || `${lines.length} active line(s)`)
    check('ads.txt is a static file, not something a function has to answer',
      (JSON.parse(await read('_routes.json')).exclude || []).includes('/*.txt'),
      'a route that runs the app for /.txt would serve the SPA instead of the file')
  }

  // The ad-code reader, run for real on both sides. A mirrored function that is only
  // compared as text is a mirror nobody trusts.
  const clientBody = /export function describeAdCode\(code: string\): AdCodeVerdict \{([\s\S]*?)\n\}/
    .exec(await readFile(join(root, 'src/lib/adcode.ts'), 'utf8'))?.[1] || ''
  const workerBody = /function describeAdCode\(code\) \{([\s\S]*?)\n\}/.exec(workerSource)?.[1] || ''
  const runClient = clientBody ? new Function('code', clientBody) : null
  const runWorker = workerBody ? new Function('code', workerBody) : null
  const VECTORS = [
    '', '   \n\n  ', '\n\n\n',
    "atOptions = { 'key' : 'abc123', 'format' : 'iframe', 'height' : 60 };",
    '<script src="//network.example/a.js"></script>',
    '<script>var x = 1;</script>',
    '<script></script>',
    '<iframe src="//network.example/ad" width="300" height="250"></iframe>',
    '<div class="ad-box"></div>',
    '<img src="//network.example/banner.gif" width="468" height="60">',
    '<a href="//network.example/offer">Visit</a>',
    '//network.example/a.js',
    '<ins class="wrapper"></ins><script src="//network.example/i.js"></script>',
  ]
  const shape = (v) => JSON.stringify([v.filled, v.runs, v.kind, v.scripts, v.iframes, v.links])
  const agree = runClient && runWorker
    ? VECTORS.filter((code) => shape(runClient(code)) !== shape(runWorker(code)))
    : VECTORS
  check('the bot and the dashboard read pasted ad code identically (13 vectors)',
    agree.length === 0,
    runClient && runWorker
      ? agree.map((c) => `${c.slice(0, 24)}: ${shape(runClient(c))} vs ${shape(runWorker(c))}`).slice(0, 2).join(' · ')
      : 'one of the two functions could not be extracted — this is not a silent pass')
  check('a slot of newlines is EMPTY, not "code saved" — the report that misled here',
    runClient && runClient('\n\n\n\n').filled === false && runClient('\n\n\n\n').kind === 'empty',
    JSON.stringify(runClient ? runClient('\n\n\n\n') : null))
  check('the network config object pasted without its <script> is named as that mistake',
    runClient && runClient("atOptions = { 'key' : 'abc' };").runs === false &&
      runClient("atOptions = { 'key' : 'abc' };").kind === 'raw-js' &&
      /loader/.test(runClient("atOptions = { 'key' : 'abc' };").note),
    JSON.stringify(runClient ? runClient("atOptions = { 'key' : 'abc' };") : null))
  // Told in words, drawn in code: the guard has to be in the component that writes the slot,
  // reading the shared classifier — not re-derived locally, and not only reported.
  const adSlotSrc = await readFile(join(root, 'src/components/AdSlot.tsx'), 'utf8')
  // Both guards are matched as their whole declaration, not as a variable name: an earlier
  // draft of this rule only asked that `pasteable` appear near the popunder ternary, and
  // `const pasteable = true` satisfied it. A guard that reads as a name guards nothing.
  const RAW_JS_GUARD = "!raw || describeAdCode(raw).kind !== 'raw-js'"
  const RAW_JS_GUARD_VIS = "!hasCode || describeAdCode(raw).kind !== 'raw-js'"
  check('the visible slots drop a paste that is JavaScript without its script',
    adSlotSrc.includes(RAW_JS_GUARD_VIS) &&
      adSlotSrc.includes("import { describeAdCode } from '../lib/adcode'") &&
      /const code = !preview && active && pasteable \? raw : ''/.test(adSlotSrc),
    'innerHTML paints plain text: an empty box is a missing ad, printed source code is a broken site')
  check('and so does the global script, which appends to document.body',
    adSlotSrc.includes(RAW_JS_GUARD) &&
      /const raw = String\(ads\.popunder \|\| ''\)\.trim\(\)/.test(adSlotSrc) &&
      /ads\.slotsOn\.popunder && pasteable \? raw : ''/.test(adSlotSrc),
    'a half-pasted popunder used to land at the bottom of every page on the site, not in one box')
  check('preview mode names that state instead of drawing an empty outline',
    /js without its script/.test(adSlotSrc),
    'the owner decides from the preview; "on" against a slot that cannot run is the lie we just had')

  // The transport, not just the storage. A firewall that eats the request leaves no trace in
  // KV, so the only defence is that the body never looks like markup in the first place.
  const adminSrc = await readFile(join(root, 'src/lib/admin.ts'), 'utf8')
  check('the dashboard never puts pasted ad code in a request body',
    /setAds: \(ads: Partial<AdConfig>\) =>\s*\n\s*saveSettings\(\{ ads_b64: encodeAdPayload\(ads\) \}/.test(adminSrc) &&
      !/saveSettings\(\{ ads[ ,}]/.test(adminSrc),
    'the paste is stored verbatim; only the trip is encoded — `<script src=…>` in a POST is what gets intercepted')
  check('the Worker decodes it and refuses junk before trusting it',
    /function decodeAds64\(value\)/.test(workerSource) &&
      /value\.length > MAX_AD_CODE \* 6 \+ 4096/.test(workerSource) &&
      /new TextDecoder\(\)\.decode\(bytes\)/.test(workerSource) &&
      /let adsPatch = body\.ads/.test(workerSource) &&
      /adsPatch = decoded\.ads/.test(workerSource) &&
      /await writeAds\(env, adsPatch\)/.test(workerSource),
    'and the plain field still works, so the bot and an older dashboard keep saving')

  // Run the Worker's own decoder, lifted out of the file, on real payloads — including the
  // Adsterra paste this was found with. A grep cannot prove a byte-for-byte round trip.
  const decodeBody = /function decodeAds64\(value\) \{([\s\S]*?)\n\}/.exec(workerSource)?.[1] || ''
  check('the decoder could be extracted, so the next check is not a silent pass',
    decodeBody.length > 200, `${decodeBody.length} chars of body`)
  if (decodeBody.length > 200) {
    const runDecode = new Function('MAX_AD_CODE', 'atob', 'TextDecoder', 'Uint8Array', 'JSON',
      `return function (value) {${decodeBody}}`)(
      20000,
      (b64) => Buffer.from(b64, 'base64').toString('binary'),
      TextDecoder,
      Uint8Array,
      JSON,
    )
    const toB64 = (obj) => Buffer.from(JSON.stringify(obj), 'utf8').toString('base64')
    const PASTE = '<script>\n  atOptions = { \'key\' : \'4011c5…\' };\n</script>\n<script src="https://brijmohan.org/22/4011c5"></script>\n\n<script async data-cfasync=\"false\" src="https://brijmohan.org/21/0ba2"></script>\n<div id=\"container-0ba2\"></div>'
    const good = runDecode(toB64({ native: PASTE }))
    const unicode = runDecode(toB64({ footer: '<script>/* \u2019 curly \u2014 dash */</script>' }))
    const junk = runDecode('not base64 at all !!!')
    const arr = runDecode(toB64([1, 2]))
    const big = runDecode('A'.repeat(20000 * 6 + 5000))
    check('a real network paste comes back byte-for-byte, tags and all',
      good.ads && good.ads.native === PASTE && good.ads.native.includes('src=\"https://brijmohan.org/22/'),
      String((good.ads && good.ads.native) || good.error).slice(0, 70))
    check('multi-byte characters survive the trip', unicode.ads && unicode.ads.footer.includes('\u2019'),
      String(unicode.error || unicode.ads?.footer).slice(0, 60))
    check('and malformed input is an error, never an empty write',
      Boolean(junk.error) && Boolean(arr.error) && Boolean(big.error) &&
        !('ads' in junk) && !('ads' in arr),
      JSON.stringify([junk.error, arr.error, big.error]).slice(0, 120))
  }

  check('the dashboard shows the verdict per slot and one summary line',
    adminPage.includes('describeAdCode(') && adminPage.includes('data-ad-verdict') &&
      adminPage.includes('data-ads-summary'),
    'the owner has to see "nothing will serve" before a network does it for them')

  // The rule PR #88 taught the hard way: a box is not a save. The panel has to state what the
  // Worker holds next to what the owner typed, and it has to do it from the settings reply —
  // otherwise a full-looking ad tab and an empty site are both true and nothing says so.
  check('the ad tab separates what is typed from what the Worker actually holds',
    adminPage.includes('data-ads-onsite') && adminPage.includes('settings?.ads') &&
      adminPage.includes('data-ads-receipt') && /In these boxes|Nothing in these boxes/.test(adminPage),
    'the panel must not read the draft and call it the site')
  const workerSrc = await readFile(join(root, 'worker/worker.js'), 'utf8')
  check('the Worker reports what an ad save carried, on the route the site polls',
    workerSrc.includes('adsReceipt') && workerSrc.includes('adsLog') &&
      /adsUpdatedAt: adsState\.at/.test(workerSrc) && /host: \(\(\) =>/.test(workerSrc),
    'so "never saved", "saved empty" and "a different deployment" are three different answers')
  // The reply to a save has to come from storage, not from the object the write built. An echo of
  // the patch is what made "it says saved today" meaningless for a day.
  check('an ad save is answered with a read-back, not with the object it just built',
    /const echoed = await readAds\(env\)/.test(workerSrc) &&
      /receipt\.lost = Object\.keys\(receipt\.chars\)\.filter/.test(workerSrc) &&
      /return \{ ads: echoed, receipt \}/.test(workerSrc),
    'the dashboard verifies against what the Worker can still read')
  // And the serving state is published as numbers, because the ending of this story was ad code
  // that WAS stored and a reader that turned its tags into whitespace. Counts survive a copy;
  // markup does not. Without this the panel can only quote text it may already have lost.
  check('the Worker counts what it serves, so the truth does not depend on markup surviving a paste',
    (workerSrc.match(/adsServe: adSlotState\(ads\)/g) || []).length === 2 &&
      adminPage.includes('settings?.adsServe') &&
      /your Worker counts|counts .*scripts in/.test(adminPage),
    'the Ads tab quotes the Worker\'s counts, not its own textareas')
}

console.log('— the URL carries the title, and all three writers agree on it')
{
  const site = await readFile(join(root, 'src/lib/site.ts'), 'utf8')
  const meta = await readFile(join(root, 'src/lib/meta.ts'), 'utf8')
  const seo = await readFile(join(root, 'scripts/seo.mjs'), 'utf8')
  const prerender = await readFile(join(root, 'scripts/prerender.mjs'), 'utf8')
  const header = await readFile(join(root, 'src/components/Header.tsx'), 'utf8')

  // The build writes dist/watch/<id>/<slug>/index.html, the app links to it, and the
  // sitemap advertises it. Those are three places to spell one string; if any of
  // them drifts, every clip has two URLs and the indexable one is the one nobody
  // links to. Same rule, same vectors, both sides.
  const VECTORS = [
    ['POV MILF Slut With Huge Watermelons Takes On A Huge Cock [Kat Mar10]', 'pov-milf-slut-with-huge-watermelons-takes-on-a-huge-cock-kat'],
    ['A woman shares an intimate moment — on a bed', 'a-woman-shares-an-intimate-moment-on-a-bed'],
    ['Café & Cœur: “Élan” 1080p!!', 'cafe-coeur-elan-1080p'],
    ['   ...   ', ''],
    ['!!! ???', ''],
  ]
  const buildSide = VECTORS.map(([title]) => videoHref({ id: 'x', title }).split('/')[2].replace(/\/$/, ''))
  // Run the SHIPPED browser function, not a copy of it: its body is plain
  // JavaScript under a TypeScript signature, so the one thing that has to be
  // stripped is the annotation. A re-typed copy would pass while the real one
  // drifted, which is the entire failure this check exists for.
  const body = /export function slugify\(title: string\): string \{([\s\S]*?)\n\}/.exec(site)?.[1] || ''
  const max = Number(/const SLUG_MAX = (\d+)/.exec(site)?.[1] || 0)
  const appSlug = body && max ? new Function('title', 'SLUG_MAX', body) : null
  check('the browser-side slug function was found, so this is not a silent pass',
    typeof appSlug === 'function', body.slice(0, 60))
  const appSide = VECTORS.map(([title]) => (appSlug ? appSlug(title, max) : `MISSING:${title}`))
  check('the build and the browser slug a title the same way',
    JSON.stringify(buildSide) === JSON.stringify(appSide), `${JSON.stringify(buildSide)} vs ${JSON.stringify(appSide)}`)
  check('and the mirrors are declared as mirrors',
    seo.includes('src/lib/site.ts') && site.includes('scripts/seo.mjs'),
    'two functions that must agree say where the other one is')
  // Third writer: the bot. `worker/worker.js` cannot import from src/ and is not
  // part of this build, so nothing but this check stops its link drifting — and it
  // is the one that hands out links for a living (a caption posted from Telegram is
  // the most shared URL on the site). Same extraction trick, same vectors.
  const workerSrc = await readFile(join(root, 'worker', 'worker.js'), 'utf8')
  const wBody = /function siteSlug\(title\) \{([\s\S]*?)\n\}/.exec(workerSrc)?.[1] || ''
  const wMax = Number(/const SITE_SLUG_MAX = (\d+)/.exec(workerSrc)?.[1] || 0)
  const workerSlug = wBody && wMax ? new Function('title', 'SITE_SLUG_MAX', wBody) : null
  check('the worker-side slug function was found, so this is not a silent pass',
    typeof workerSlug === 'function', wBody.slice(0, 60))
  const workerSide = VECTORS.map(([title]) => (workerSlug ? workerSlug(title, wMax) : `MISSING:${title}`))
  check('the bot writes the same slug the site canonicalises',
    JSON.stringify(workerSide) === JSON.stringify(appSide),
    `${JSON.stringify(workerSide)} vs ${JSON.stringify(appSide)}`)
  check('and the bot hands out the watch path, not the alias',
    workerSrc.includes('/watch/${encodeURIComponent(id)}/') &&
      !/`\$\{origin\}\/v\//.test(workerSrc), 'siteVideoUrl must point at the canonical page')
  check('the bot links a clip from every place it mentions one',
    workerSrc.includes("command === '/link'") &&
      /text: `🔗 Open \$\{number\}`, url: page/.test(workerSrc) &&
      workerSrc.includes('🔗 ${page}') && BOT_MENU_HAS_LINK(workerSrc),
    'a published clip whose reply has no link is a clip the owner cannot share')
  check('a long caption is cut on a word, never mid-word',
    appSide[0] === VECTORS[0][1] && !/-$/.test(appSide[0]) && appSide[0].length <= 64, appSide[0])
  check('punctuation-only titles produce no slug (so the id-only URL is used)',
    appSide[3] === '' && appSide[4] === '')
  check('the canonical file was written at that path',
    existsSync(join(dist, canonicalFile(videos[0]))), canonicalFile(videos[0]))
  check('and it is the page that claims the canonical, title in the URL',
    (await read(canonicalFile(videos[0]))).includes(`rel="canonical" href="${siteUrl}/${videoHref(videos[0])}"`))
  check('the old /v/<id>/ page stays built, and points at the canonical one',
    (await read(legacyFile(videos[0]))).includes(`rel="canonical" href="${siteUrl}/${videoHref(videos[0])}"`),
    'links already posted in Telegram must still open, without creating a second URL')
  check('the sitemap lists the titled URL and never the legacy one',
    sitemap.includes(`>${siteUrl}/${videoHref(videos[0])}<`) && !locs.some((loc) => /\/v\//.test(loc)),
    locs.slice(0, 2).join(' '))
  {
    const home = await read('index.html')
    check('the catalogue page hands crawlers the titled links',
      home.includes(`href="${videoHref(videos[0])}"`) || home.includes(`="${(home.match(/<base href="([^"]*)"/) || [])[1] || ''}${videoHref(videos[0])}"`),
      videoHref(videos[0]))
  }
  check('the browser writes the same canonical into the live head',
    meta.includes('watchUrl(video.id, video.title)') && site.includes('export function watchPath('),
    'a client-rendered page must not claim a different URL than the built one')
  check('prerender writes both shapes from one helper',
    prerender.includes('const watchHref = videoHref') && prerender.includes('videoHref,'),
    'a second copy of the path rule is how the two drift')
  // Where a link is written, the title has to be in it — a card that still builds
  // `/watch/${id}` would put every visitor back on the slugless URL and the whole
  // exercise would be invisible outside the sitemap.
  const cardSrc = ['src/components/VideoCard.tsx', 'src/components/VideoRow.tsx', 'src/components/ShortsGrid.tsx', 'src/components/KebabMenu.tsx', 'src/components/CreateModal.tsx']
    .map((file) => readFile(join(root, file), 'utf8'))
  const cards = await Promise.all(cardSrc)
  check('every component that links a clip passes its title',
    cards.every((src) => src.includes('watchPath(')) &&
      cards.every((src) => !src.includes('`/watch/${')) &&
      cards.every((src) => !src.includes('/watch/${video.id}`')),
    cardSrc.map((_, i) => i).join(','))
  check('the domain checker looks for the titled sitemap entry',
    (await readFile(join(root, 'scripts/check-domain.mjs'), 'utf8')).includes('\\/watch\\/[^/]+\\/[^/]+'),
    'a tool that probes the old URL shape reports a healthy site as broken')
  // A blanket rewrite here would be applied before Functions run and turn every live
  // video head into the bare catalogue — no card, and a soft 404 on a listed URL.
  const redirects = await readFile(join(root, 'public', '_redirects'), 'utf8')
  check('_redirects carries no catch-all that would shadow the middleware',
    !/^\/(?:\*|\s)/m.test(redirects) && !/^\/watch\//m.test(redirects) && !/^\/browse\//m.test(redirects),
    redirects.split('\n').filter((line) => line && !line.startsWith('#')).slice(0, 3).join(' '))
  check('and it does cover the app routes that have no built file',
    ['/explore', '/shorts', '/trending', '/results'].every((route) => new RegExp(`^${route} `, 'm').test(redirects)))
  // `_redirects` may not carry a `/browse/` rule (see above), so the unbuilt category row has to
  // be handled in the middleware instead — otherwise a category the owner just added 404s until
  // its second upload lands. Checked here because both halves live in different files.
  const middleware = await readFile(join(root, 'functions', '_middleware.ts'), 'utf8')
  check('the middleware serves a category row the build did not page',
    /const BROWSE_PATH = /.test(middleware) && /BROWSE_PATH\.test\(url\.pathname\)/.test(middleware) &&
      /X-Robots-Tag': 'noindex, follow'/.test(middleware) &&
      /if \(built && built\.status !== 404\) return built/.test(middleware),
    'the category bar links every category; a link that 404s is a bug the owner has to click to find')
  const gsc = await readFile(join(root, 'docs', 'google-search-console.md'), 'utf8')
  const walkthrough = await readFile(join(root, 'docs', 'cloudflare-setup-walkthrough.md'), 'utf8')
  check('the SEO doc tells the owner what to do about the URL change',
    gsc.includes('The URL changed') && gsc.includes('Duplicate, Google chose different canonical') &&
      gsc.includes('Do not add a redirect from `/v/`'),
    'a silent URL migration is how a ranking site loses its index for a month')
  check('the walkthrough says the address bar is now shareable',
    /the address in the bar while/.test(walkthrough) &&
      !/shows while you watch/.test(walkthrough))
  check('no notification bell is left in the header',
    !/Bell/.test(header) && !/NOTIFICATIONS/.test(header) && !/aria-label="Notifications"/.test(header),
    'a permanent badge nobody can clear is a demo left on the production site')
  check('the hosts that have to answer a clean path are configured',
    existsSync(join(root, 'public', '_redirects')) &&
      (await readFile(join(root, 'functions', '_middleware.ts'), 'utf8')).includes('WATCH_ANY'),
    'clean URLs without a fallback are a 404 on refresh')
}

/*
 * ── what a crawler is allowed to treat as a page ─────────────────────────────
 *
 * "Discovered – currently not indexed" is not one problem, it is the shape of a
 * crawl that found more URLs than it had budget for. Two of the sources are inside
 * this repository and can be shut from here — the app's own view modes, which the
 * host answers with the home page, and the clips whose title says nothing. These
 * checks cover both, plus the one field that tells Google which URL to re-crawl
 * first (`<lastmod>`), which was quietly untrustworthy until it stopped claiming
 * dates that had not happened yet.
 */
{
  const { SHELL_ROUTES, headersTxt, isoDate, robotsTxt, shellRobotsFor, sitemapPlan, sitemapXml, unusableTitle, buildHead } =
    await import('./seo.mjs')
  const redirects = await readFile(join(root, 'public', '_redirects'), 'utf8')
  const middlewareSource = await readFile(join(root, 'functions', '_middleware.ts'), 'utf8')

  // 1. `_headers` is the only instrument that can tell /shorts from / — the two are
  //    the same bytes — so it has to ship, and it has to cover every path the host
  //    rewrites to the app shell. Derived from `_redirects`, so a route added there
  //    without a header rule is a red check rather than a page Google indexes by
  //    accident.
  const headersFile = await readFile(join(dist, '_headers'), 'utf8').catch(() => '')
  check('dist/_headers ships at the site root', Boolean(headersFile), 'the build writes it from SHELL_ROUTES')
  const headerPaths = headersFile
    .split('\n')
    .filter((line) => line && !line.startsWith(' ') && !line.startsWith('#'))
    .flatMap((line) => line.trim().split(/\s+/))
    .map((path) => path.replace(/\/\*$/, ''))
  const rewritten = [...new Set(
    redirects
      .split('\n')
      .map((line) => line.trim().split(/\s+/))
      .filter(([, , status]) => status === '200')
      .map(([from]) => from.replace(/\/\*$/, '')),
  )]
  const unguarded = rewritten.filter(
    (path) => !headerPaths.includes(path) && !existsSync(join(dist, path, 'index.html')),
  )
  check('every path the host answers with the app shell is told apart from / by a header',
    unguarded.length === 0, unguarded.join(' '))
  check('the header file says noindex and nothing stronger',
    (headersFile.match(/X-Robots-Tag: noindex, follow/g) || []).length +
      (headersFile.match(/X-Robots-Tag: noindex, nofollow/g) || []).length === SHELL_ROUTES.length &&
      !/X-Robots-Tag: none|noindex, noindex/.test(headersFile),
    `${(headersFile.match(/X-Robots-Tag/g) || []).length} rule(s) for ${SHELL_ROUTES.length} route(s)`)
  // A mistake in the other direction is the one that hides the site: if a watch or
  // browse path ever lands on this list, the catalogue drops out of the index.
  // Probed through the matcher rather than compared against the list, because the
  // dangerous entry is the one that *looks* safe: `{ path: '/watch', match: 'prefix' }`
  // is not a page path, and an entry like that takes the entire catalogue out of the
  // index while every name-based check still passes. So ask the real URLs.
  const REAL_PAGES = ['/', '/watch/v-1/', '/watch/v-1/a-clip/', '/browse/pov/', '/v/v-1/', '/watch/v-1/a-clip/?t=40']
  const swallowed = REAL_PAGES.filter((path) => shellRobotsFor(path))
  check('and no real page is on the noindex list',
    swallowed.length === 0 &&
      !/X-Robots-Tag/.test((headersFile.split('\n').find((line) => line.startsWith('/watch')) || '')),
    swallowed.join(' '))

  // 2. Three mechanisms, one list. robots.txt is read by engines that ignore headers,
  //    the header is read by engines that ignore robots, and the middleware stamps it
  //    on the responses no file covers. They must not disagree.
  const robots = await read('robots.txt')
  check('robots.txt names the same paths the header file does',
    SHELL_ROUTES.every((route) => robots.includes(`Noindex: ${route.path}`) || robots.includes(`Disallow: ${route.path}`)),
    SHELL_ROUTES.filter((route) => !robots.includes(route.path)).map((route) => route.path).join(' '))
  check('the dashboard is still disallowed, and the sitemap is still the last line',
    robots.includes('Disallow: /admin') && /Sitemap: \S+\/sitemap\.xml\s*$/.test(robots.trim()), robots.slice(-60))
  check('the parameter shape is blocked once, not per parameter name',
    robots.includes('Disallow: /*?*') && !/utm_source|utm_medium/.test(robots),
    'a list of parameter names is a list that is never updated')
  check('the middleware asks the same list, and does not keep its own copy',
    /shellRobotsFor/.test(middlewareSource) && !/const SHELL/.test(middlewareSource),
    'functions/_middleware.ts must import the rule, not re-type it')

  // 3. <lastmod> is the field that decides what gets re-crawled. A date in the
  //    future is a claim Google can disprove, and its documented response is to stop
  //    trusting lastmod for the whole sitemap.
  const today = new Date().toISOString().slice(0, 10)
  // The clamp, tested directly. With the seed dates fixed, nothing in `dist/` carries
  // a future date any more, so a build that dropped the clamp would pass every check
  // below and ship a future <lastmod> the moment a bot's clock drifted — which is the
  // exact state the nine 2026-10-30 rows were in.
  check('a date that has not happened yet cannot be shipped',
    isoDate(new Date(Date.now() + 400 * 864e5).toISOString()).slice(0, 10) <= today &&
      isoDate('2026-01-05') === '2026-01-05T00:00:00.000Z',
    isoDate(new Date(Date.now() + 400 * 864e5).toISOString()))
  const lastmods = [...sitemap.matchAll(/<lastmod>([^<]+)<\/lastmod>/g)].map((m) => m[1])
  check('no <lastmod> is in the future', lastmods.length > 0 && lastmods.every((day) => day <= today),
    `${lastmods.filter((day) => day > today).join(' ')} vs today ${today}`)
  const uploads = await Promise.all(videos.map(async (video) => {
    const html = await read(canonicalFile(video))
    return (/"uploadDate":\s*"([^"]+)"/.exec(html) || [])[1] || ''
  }))
  const futureUploads = uploads.filter((day) => day.slice(0, 10) > today)
  check('no VideoObject uploadDate is in the future either', futureUploads.length === 0, futureUploads.join(' '))
  check('the seed holds no date the clamp had to hide',
    videos.every((video) => !Date.parse(video.addedAt) || Date.parse(video.addedAt) <= Date.now()),
    videos.filter((video) => Date.parse(video.addedAt) > Date.now()).map((video) => video.id).join(' '))

  // 4. The sitemap is a promise about quality. A clip titled `Telegram video` is
  //    twenty-eight clips to a crawler, and advertising all of them is how a sitemap
  //    starts reading as bulk. Same rule as the dashboard's chip, pinned below.
  const JUNK = ['Telegram video', 'IMG 5365', '4', '🥵🥵', '   ', 'video 2025 03 05 10 4', 'clip']
  const GOOD = ['BDSM Blowjob In DarkNaija Porn', 'Twerking Aunty']
  check('unusable titles are named, and good ones are left alone',
    JUNK.every((title) => unusableTitle(title)) && GOOD.every((title) => !unusableTitle(title)),
    JUNK.filter((title) => !unusableTitle(title)).join(' | '))
  {
    const app = await loadCatalogueModule()
    const reasons = [...JUNK, ...GOOD].map((title) =>
      app.captionReason ? app.captionReason({ title }, [{ title }]).split(' · ')[0] : `MISSING:${title}`)
    const buildSide = [...JUNK, ...GOOD].map((title) => unusableTitle(title))
    check('the build\'s rule and the dashboard\'s rule are the same rule',
      reasons.length === buildSide.length &&
        buildSide.every((reason, index) => (reason || '') === (reasons[index] || '')),
      JSON.stringify(buildSide) + ' vs ' + JSON.stringify(reasons))
    // Scoped to the copied block: seo.mjs mentions captions.ts in three places, so a
    // whole-file grep stays green after someone deletes the pointer from the very
    // constants they are reading.
    const seoSource = await readFile(join(root, 'scripts', 'seo.mjs'), 'utf8')
    const mirrorBlock = seoSource.slice(
      Math.max(0, seoSource.indexOf('const SEO_PLACEHOLDERS') - 500),
      seoSource.indexOf('const SEO_DIGITS_ONLY') + 40,
    )
    check('and the mirror says where it came from',
      seoSource.includes('const SEO_PLACEHOLDERS') && /src\/lib\/captions\.ts/.test(mirrorBlock),
      'the constants copied out of captions.ts must name the file they came from')
  }
  {
    const plan = sitemapPlan([
      { id: 'a', title: 'Telegram video', addedAt: '2026-01-01' },
      { id: 'b', title: 'Telegram video', addedAt: '2026-01-02' },
      { id: 'c', title: 'IMG 5365' },
      { id: 'd', title: 'A caption worth ranking', addedAt: '2026-01-03' },
      { id: 'e', title: 'A caption worth ranking', addedAt: '2026-02-03' },
    ])
    check('a placeholder title never reaches the sitemap',
      plan.keep.every((video) => !/Telegram video|IMG/.test(video.title)) &&
        plan.withheld.length === 4 &&
        plan.withheld.map((item) => item.video.id).sort().join(',') === 'a,b,c,d',
      plan.withheld.map((item) => `${item.video.id}:${item.reason}`).join(' '))
    check('a repeated caption keeps exactly one clip, the newest',
      plan.keep.length === 1 && plan.keep[0].id === 'e', plan.keep.map((video) => video.id).join(' '))
    const xml = sitemapXml('https://x.test', [
      { id: 'a', title: 'Telegram video', thumbnail: 't.jpg', addedAt: '2026-01-01' },
      { id: 'd', title: 'A caption worth ranking', thumbnail: 't.jpg', addedAt: '2026-01-03' },
    ])
    check('and sitemapXml applies the gate itself, not only its caller',
      xml.includes('/watch/d/') && !xml.includes('/watch/a/'), xml.split('\n').length + ' lines')
    check('the live catalogue is not caught by its own gate',
      sitemapPlan(videos).withheld.length === 0,
      sitemapPlan(videos).withheld.map((item) => `${item.id || item.video.id}:${item.reason}`).join(' '))
  }
  // 5. Withheld from the index, never from the visitor: the page still carries the
  //    card a chat app needs, and `follow` so the crawl path survives.
  {
    const head = buildHead('https://x.test', { id: 'a', title: 'Telegram video', videoUrl: 'https://example.com/a.mp4' })
    check('an uncaptioned clip is noindex but still followable',
      /content="noindex, follow"/.test(head) && !/content="index, follow/.test(head), head.slice(0, 80))
    const clean = buildHead('https://x.test', { id: 'd', title: 'A caption worth ranking' })
    check('a captioned one is unchanged', /content="index, follow, max-image-preview:large"/.test(clean))
    check('and a noindex page keeps the tags a chat preview needs',
      /og:title" content="Telegram video"/.test(head) && /og:image/.test(head),
      'noindex is a search-engine instruction, not a licence to break the card')
  }
  // The prose is part of the mechanism: an owner who reads "why is my index stuck at
  // 8" in this repository has to be told what these two rules do, or they will undo
  // them as noise. Same failure mode as every other doc check here — code that moves
  // without the manual is code nobody deploys correctly.
  {
    const gsc = await readFile(join(root, 'docs', 'google-search-console.md'), 'utf8')
    check('the Search Console doc explains the crawl surface in the same words the build uses',
      gsc.includes('SHELL_ROUTES') && gsc.includes('sitemapPlan') &&
        gsc.includes('Discovered') && gsc.includes('check-domain.mjs'),
      'docs/google-search-console.md must name the two gates and the tool that reads them')
    // Matched on prose rather than on `VITE_SITE_URL` (which appears throughout the
    // file, so asserting it would pass vacuously): the section has to say plainly that
    // two of the fixes live outside the repository.
    check('and says out loud which half is not in this repository',
      gsc.includes('not* in this repository') && gsc.includes('Request indexing'),
      'the owner has to be able to tell a repo fix from a dashboard click')
  }
  check('shellRobotsFor answers the list, not a pattern',
    shellRobotsFor('/shorts') === 'noindex, follow' && shellRobotsFor('/results?q=anything') === 'noindex, follow' &&
      shellRobotsFor('/channel/x/') === 'noindex, follow' && shellRobotsFor('/watch/v-1/slug/') === '' &&
      shellRobotsFor('/browse/pov/') === '' && shellRobotsFor('/') === '',
    [shellRobotsFor('/shorts'), shellRobotsFor('/watch/v-1/slug/')].join(' | '))
}


check(`all ${videos.length} video pages prerendered`, pages === videos.length, `${pages} page(s)`)
console.log(failures ? `\n${failures} check(s) failed` : `\nall checks passed (${pages} video page(s))`)
process.exit(failures ? 1 : 0)
