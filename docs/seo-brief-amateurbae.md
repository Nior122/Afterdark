# SEO brief — amateurbae.com, brand: **AmateurBae**

Written 2026-12-13 and **applied the same day**: §4 is what actually shipped against this brief. The
prompt in §1 is yours, corrected — the brand is fixed everywhere and every route, count, tag and
"already done" claim has been checked against this repository instead of assumed. §2 lists what I
changed in your text and the receipt for each.

**The name, decided:** `AmateurBae` — capital A, capital B, one word. The domain is `amateurbae.com`,
spelled *amateur*; "Amaturebae" as typed in the request would have put a typo in the `<title>` tag, the
wordmark and every JSON-LD block of a site whose whole keyword set is the word *amateur*.

**What is NOT renamed, on purpose** (see §0 and §4): the `afterdark.*` browser storage keys, the
`afterdark-bot` Worker hostname, the Pages repo `nior122.github.io/Afterdark`, the `afterdark.test`
hosts the local gates use, and the `'afterdark'` avatar/uploader hash seeds. `scripts/verify.mjs` now
asserts the keys and the seeds are still there, because a brand-wide find-and-replace is the obvious
way to do this job and it is the version that resets every visitor's 18+ answer and repaints every
clip.

So when you open this repository, GitHub says **Afterdark** and the site says **AmateurBae**. Both are
correct: the name a visitor reads is `SITE_NAME` in `src/lib/site.ts`, and the name a URL is built from
is the Pages project and the Worker you already wired up. Moving the repository or the Worker would
change every address in the Telegram chats where the clips have already been shared, to buy nothing a
crawler can see. If you ever do want the infra renamed too, the order is: create the new Worker, point
`VITE_TELEGRAM_FEED_URL` and the bot webhook at it, and only then retire the old one.

---

## 0. Before any of this runs: the brand decision, and four things that must NOT be renamed

**The brand string lives in exactly two places** — every visible "AfterDark" on the site comes from these:

| file | line | today |
|---|---|---|
| `src/lib/site.ts` | 25 | `export const SITE_NAME = 'AfterDark'` |
| `scripts/seo.mjs` | 15 | `export const SITE_NAME = 'AfterDark'` |

Plus `<title>AfterDark</title>` in `index.html:39`, and the copy that the prerender writes for the
catalogue page (`scripts/prerender.mjs:216` → `AfterDark — short clips, each with its own page`, and
`:275` → the home page `<h1>`).

**Do not let a find-and-replace touch these four.** They are not the brand; renaming them costs real things:

1. **`afterdark.*` browser storage keys** — 8 of them (`afterdark.age.v1`, `afterdark.mode.v1`,
   `afterdark.settings.v2`, `afterdark.theme.v1`, `afterdark.session.v1`, `afterdark.viewed.v1`,
   `afterdark.thumbs.v1`, `afterdark.admin.v1`). Renaming resets every visitor's 18+ answer and their
   theme, and logs you out of the dashboard. SEO value: zero. Keep them.
2. **`https://nior122.github.io/Afterdark`** (`src/lib/site.ts:12`) — the GitHub repository is named
   `Afterdark`. That URL only matters as a fallback; the live site is `amateurbae.com`.
3. **The Worker name `afterdark-bot`** — it is baked into `VITE_TELEGRAM_FEED_URL` on Pages, into the
   Telegram webhook URL registered with BotFather, and into every `/v/<id>/` link already sent in chats.
   Renaming it moves the hostname and breaks the feed until both sides are updated. Keep the name; it is
   invisible to visitors.
4. **`afterdark.test` in the test harnesses** (`scripts/verify-dom.cjs`, `verify-bundle.mjs`) — a fake
   origin inside a test, never shipped.

**One consequence worth deciding on now:** every clip the bot published before today has the sentence
*"… Added to AfterDark."* inside its stored description (`worker/worker.js:3938`). Changing the Worker
fixes future uploads only. Old clips keep the old sentence on their pages unless we also rewrite it on
the way out of `/api/videos` — which is a 10-line change using the same read-time filter that already
removes the retired hashtags, and it means nothing has to be republished. Say the word.

---

## 1. The corrected prompt

### PROJECT: amateurbae.com — full SEO pass, brand = AmateurBae

Context the executor must know: the site is a **prerendered React catalogue** (Vite + `react-router`) on
Cloudflare Pages, with a Cloudflare Worker (`worker/worker.js`, single file, pasted by hand) holding the
video records. There are **no accounts, no uploads from visitors, no comments and no ratings** — copy that
promises them is a false claim on the page, not an optimisation. Static HTML for every page is produced by
`scripts/prerender.mjs`, and `scripts/verify.mjs` is the gate: if you change something it checks, it fails
the build rather than shipping a mismatch. **Run `npm run build && node scripts/verify.mjs` after each
batch.**

---

### BATCH 1 — Brand rename (the actual ask)

```
TASK: Replace the site name everywhere it is visible, and nowhere it is not.

1. SET the brand string in both places to the agreed form (§0):
   - src/lib/site.ts:25   SITE_NAME
   - scripts/seo.mjs:15   SITE_NAME
   The two must stay identical: scripts/verify.mjs fails the build when the app and the
   build disagree about the site's name.

2. UPDATE the home <title>. Shipped as the content file's H1, 43 characters:
   "AmateurBae — Premium Amateur Videos & Clips". index.html keeps the bare brand as its
   noindex dev-shell title; NEUTRAL_TITLE (brand only) stays on the 404 and admin shells.

3. UPDATE the catalogue page copy written by scripts/prerender.mjs:216 and the <h1> at :275
   (the H1 is generated from SITE_NAME, so step 1 moves it automatically — verify, don't assume).

4. UPDATE the Worker's user-facing strings (worker/worker.js): the /health line (:372), the bot's
   greeting (:3106), the caption fallback sentence (:3938), the header comment (:2), and
   BUMP WORKER_BUILD (:162) — the owner deploys by pasting, and the stamp is how they prove which
   code is live.

5. UPDATE docs: README.md, docs/telegram-bot-setup.md, docs/ai-caption-agent.md,
   docs/cloudflare-setup-walkthrough.md. Docs may keep a "formerly AfterDark" line once.

6. DO NOT rename: the afterdark.* localStorage keys, the GitHub repo, the afterdark-bot Worker
   hostname, the KV key prefixes (cfg:, v:, idx), or the afterdark.test host in the test harnesses.

VERIFY:
  grep -rn "AfterDark" src scripts functions worker index.html   → only comments/docs
  npm run build && node scripts/verify.mjs                        → all checks pass
  node scripts/verify-dom.cjs && node scripts/verify-bundle.mjs    → all pass
```

### BATCH 2 — Homepage content and metadata

Today the catalogue page is: one `<h1>` (the brand), one subtitle line, and a plain link list of up to
24 newest clips (`scripts/prerender.mjs:270-285`). It is deliberately thin, because the age gate is the
first thing a visitor sees. Adding prose is a **real, useful** change; the version below only says things
that are true of this site.

```
TASK: Add an indexable content block to the prerendered home page.

1. H1: "AmateurBae — Premium Amateur Videos & Clips"        (43 characters; range 41–70 met)
   (or, if you want the brand twice as in your draft: "AmateurBae — Premium Amateur Videos &
    AmateurBae Clips" = 54 characters; also in range). Note the home <h1> is generated from SITE_NAME
    (scripts/prerender.mjs:275), and verify.mjs currently asserts H1 text only for clip pages (:1511)
    and category pages (:1102) — so whichever H1 you choose, add the home-page assertion.

2. Meta description — must be 121–160 characters, measured, not assumed. Your draft measured
   186 and would fail your own checklist. Use one of:
   a) "AmateurBae is authentic amateur video: real people, phone-filmed clips, 27 categories, new
       uploads daily. Free to watch in your browser, no sign-up."                     (148 chars)
   b) "Watch authentic amateur clips on AmateurBae — real people, phone-filmed, 27
       categories, new videos daily. Free in your browser, no account needed."        (146 chars)

3. Body copy, ~600–800 words, in this shape (H2 then ≥2 H3 each):
   H2 Browse by category            → H3 per featured category, linking to /browse/<slug>/
   H2 Why amateur clips             → H3 Real people, H3 Phone-filmed, H3 Updated daily
   H2 What's trending now           → H3 Most viewed, H3 Newest uploads   (link /trending, /shorts)
   H2 How the site works            → H3 No account needed, H3 Watch in your browser
   Do NOT write: "create an account", "upload your content", "leave comments", "rate videos",
   "our editorial team selects", "thousands of videos" — none of those exist here. The honest
   numbers: 27 categories, and the clip count is whatever the feed holds (13 in the committed
   catalogue plus the bot's live uploads); read it from dist/sitemap.xml at build time rather than
   hard-coding a number into prose.

4. Implement it in scripts/seo.mjs (the head/body builders) and scripts/prerender.mjs (the home
   page), then add a check in scripts/verify.mjs asserting the H1 text, the description length
   (121–160) and that the H2s in the file are the H2s in the markup. That check is the only reason
   the copy will still be true in three months.

5. Remove the phrase "afterdark clips" from every string, comment, tag and document. It is the
   word you asked to lose, and in your draft it was being used as a keyword phrase.
```

### BATCH 3 — Heading structure

```
TASK: One H1 per document, no skipped levels.

Reality to build on (already true): every clip page's H1 is the clip title
(scripts/seo.mjs:654) and every category page's H1 is the category name (:735). Do not
put the site name in those H1s — the page is about the clip, and that is what the title tag says.

Add the H2/H3 blocks from Batch 2 to the home page only. Keep <h1> count at exactly 1 per file.
VERIFY: node scripts/verify.mjs (extend it to assert exactly one <h1> per built page).
```

### BATCH 4 — Images, alt text, performance

```
TASK: Alt text is mostly done; WebP is not.

Already true — do not "fix" it:
  - informative images use the clip title as alt: src/components/VideoCard.tsx:39,
    VideoRow.tsx:42, ShortsGrid.tsx:24
  - decorative images use alt="" (the correct value — an alt describing a decoration is noise
    for a screen reader and for Google): CreateModal.tsx:166, EmbedPlayer.tsx:45,
    TelegramPlayer.tsx:117, Sidebar.tsx:188, VideoCard.tsx:87
  - lazy loading is on the grid images: VideoCard.tsx:40, VideoRow.tsx:43, ShortsGrid.tsx:25

Actually missing:
  - WebP posters. Build-time thumbnails are JPEG (scripts/prerender.mjs writes
    dist/thumbs/<id>.jpg) and there is no WebP anywhere in the repo. Needs a dependency
    (sharp) in the build + a fallback srcset, and the Worker's /api/videos/<id>/thumb.jpg
    proxy is JPEG for live clips. This is the one batch with real work and a real payoff.
  - a public/_headers file — none exists today; caching currently comes from Cloudflare
    Pages defaults for hashed /assets/* and the Worker's own headers. Explicit rules are
    worth adding, but "already done" is not true and the docs must not claim it.
  - og-cover: the site has /og-cover.jpg and /favicon.svg. There is NO /logo.png — your draft's
    Organization schema points at a file that does not exist. Use /og-cover.jpg (1200×630) or add
    a real logo file and reference it in both places.
```

### BATCH 5 — Links

```
TASK: Internal links first; external links need real targets.

Real routes on this site (from src/Root.tsx and scripts/seo.mjs):
  /                       catalogue
  /browse/<slug>/         category rows, e.g. /browse/amateur/   ← your draft's
  /watch/<id>/<slug>/     the canonical clip page                    /categories/... do not exist
  /v/<id>/                the older clip URL, still served
  /results?q=<term>       search                                     ← /search?q= does not exist
  /explore  /trending  /shorts  /library  /history  /channel/<id>
There is no /creators page; the equivalent is /channel/<id>. Link the prose to the routes above,
and use browsePath()/watchPath() from src/lib/site.ts rather than hand-written strings, so the
copy cannot drift from the URLs the build actually writes.

External links: your five targets are placeholders (example-adult-industry-guide.com,
example-content-safety.org, example-video-platform.com, example-privacy-guide.com,
example-payment-info.com). They resolve to nothing. Either give real destinations or ship zero
external links — a link to a dead domain is a worse signal than no link, and on an adult site it
can also point a visitor somewhere you did not choose. If you give me five real, safe destinations
I will add them with rel="noopener noreferrer" and the site's existing outbound-link treatment.

Already true: rel/target handling on outbound links is in place, and every internal link in the
prerendered markup is exercised by scripts/verify.mjs (it fails on a link with no built file).
```

### BATCH 6 — Technical SEO: what already exists

```
DO NOT REBUILD these; they ship, and re-doing them risks breaking a checked contract:

  - self-referencing canonical on every page           scripts/seo.mjs (applyHead), asserted by
                                                      scripts/verify.mjs
  - robots.txt, generated at build: allow all, Disallow /admin/,
    Sitemap: <site>/sitemap.xml                        scripts/prerender.mjs (dist/robots.txt)
    (there is no /private/ path on this site; adding a Disallow for it is harmless but pointless)
  - sitemap.xml with lastmod, exactly the built pages  scripts/prerender.mjs + verify.mjs counts
  - JSON-LD WebSite + SearchAction                     scripts/seo.mjs:522-535 — and the target is
    /results?q={search_term_string}, which is the route the app really runs. Your draft's
    /search?q= would have published a schema promise the site cannot keep.
  - Organization schema                                scripts/seo.mjs:389 (publisher on VideoObject)
  - VideoObject per clip, CollectionPage + ItemList +
    BreadcrumbList per category                        scripts/seo.mjs:364, 552, 572
  - ads.txt, IndexNow key + ping, Bing verification
    meta, RTA/adult rating meta tags                   public/ads.txt, scripts/*, index.html:8-25
  - middleware that answers crawlers with real heads
    for clips published after a build                  functions/_middleware.ts

Still genuinely open:
  - submit/ping: Google Search Console URL inspection for the changed home page, Bing Webmaster,
    and the IndexNow ping the repo already documents (docs/bing-indexnow.md)
  - PageSpeed: measure, then fix what the report names. Do not put a number ("80+/90+") in a task
    list as if it were a fact — nothing in this repo measures Lighthouse.
```

### BATCH 7 — Off-page

```
I will not execute this batch, and you should be careful with it:

  - the ten "adult directory" sites in your draft are unverified third-party form posts; I cannot
    submit to them from here, and a directory-backlink spray is the kind of link profile a spam
    update removes rather than rewards
  - "Reddit r/afterdark", Medium, LinkedIn Articles, Product Hunt, Hacker News for an adult
    catalogue: several of those prohibit adult content outright (LinkedIn, Product Hunt, Hacker
    News; most large subreddits), so the work is likely deleted accounts and wasted hours
  - a fabricated "anchor text distribution" (40/20/20/15/5) is a number from an SEO template, not
    a plan for a site with this little history

What actually moves a site like this: the pages being real and distinct (done — every clip has its
own URL, title and description), the sitemap and canonicals being honest (done), the feed being
fresh (new clips per day), and links you did not have to ask for. If you want a real off-page
task list, say so and I will write one for adult-legal destinations only, with the ones that
require payment or an account marked as yours to do.
```

### BATCH 8 — QA (the checks that can actually be run here)

```
□ VITE_SITE_URL=https://amateurbae.com npm run build && node scripts/verify.mjs
                                                  (canonicals, sitemap↔files, heads, one robots tag,
                                                   one H1, brand agreement, storage keys, links)
□ VITE_SITE_URL=https://amateurbae.com VITE_TELEGRAM_FEED_URL=https://worker.test npm run build
  node scripts/verify-bundle.mjs                  (63 shipped-app scenarios against a mocked feed;
                                                   the bundle must be built WITH a feed URL)
  node scripts/verify-dom.cjs                     (real DOM: renders, no exceptions, chips/links)
□ node scripts/verify-middleware.mjs              (110 route rules: who redirects, who 404s)
□ node worker/test_local.mjs                      (574 Worker checks, no network)
□ node_modules/.bin/tsc -b                        (clean)
□ node scripts/check-domain.mjs http://127.0.0.1:4173 --insecure   (after `npm run preview`)
□ grep -rn "AfterDark" src                        → only LEGACY_SITE_NAMES in src/lib/site.ts
□ live: /health answers WORKER_BUILD 2026-12-16.1 and names features video-categories+bulk-add-categories
□ live: /admin Videos tab shows no amber "multiple categories are not live" note (it means the
  Worker you pasted is older than the build the dashboard verifies against)
□ live: view-source on / → the one <h1>, the 144-character description, the article markup

Two build gotchas worth knowing before trusting a run: `scripts/prerender.mjs` injects into
`dist/index.html` and is not idempotent, so run the whole `npm run build`, never the script twice on
the same `dist/`; and `verify.mjs` needs a build WITHOUT `VITE_TELEGRAM_FEED_URL` (it asserts the page
carries no Worker hostname) while `verify-bundle`/`verify-dom` need one WITH it.

What cannot be run from this sandbox: `check-domain.mjs` against `https://amateurbae.com` — plain
HTTPS egress is blocked here, and the script says so in those words rather than reporting the domain
as down. The live-host lines above are for the owner's browser.
```

---

## 2. What I changed in your prompt, and the receipt

| your text | corrected to | why |
|---|---|---|
| "AfterDark", "afterdark clips" throughout | "AmateurBae" | your instruction; the keyword phrase went with it |
| H1 "…Premium Amateur Videos & AmateurBae Clips" (54) | either 54-char brand-twice or 43-char single | both fit your own 41–70 rule; pick one, it becomes a `verify.mjs` assertion |
| meta description (158 chars claimed) | 148 / 146 chars | your draft string measures **186**; it fails the 121–160 line in your own checklist |
| `/categories/amateur-couples`, `/categories/solo-performers`, `/categories/curated`, `/creators`, `/search?q=` | `/browse/amateur/`, `/browse/solo…`, `/channel/<id>`, `/results?q=` | the routes you listed are not built by this app; `src/Root.tsx` and `scripts/seo.mjs` hold the real ones |
| "Create Account / Upload Content / Connect with Creators / Leave comments, rate content" | removed | no accounts, no visitor uploads, no comments, no ratings exist on this site |
| "Thousands of videos across dozens of categories" | 27 categories; clip count read from the build | 13 committed clips + the live feed (14 at last count); an unverifiable number on the page is a claim Google can disprove |
| "our editorial team selects the best content" | removed | the catalogue is ordered by recency/views, and category placement is the bot's spread rule (`worker/worker.js`), not an editorial team |
| "Create/verify robots.txt" + `Disallow: /private/` | already generated at build | `scripts/prerender.mjs` writes `dist/robots.txt` with Disallow /admin/ + the Sitemap line; `/private/` does not exist |
| "Create sitemap.xml … add lastmod" | already done | `scripts/prerender.mjs`; `verify.mjs` fails if the sitemap and the built files disagree |
| "Add WebSite + Organization + SearchAction schema" | already done; `/search?q=` → `/results?q=` | `scripts/seo.mjs:522-535` (SearchAction), `:389` (Organization) — the shipped target is the route that really runs the query |
| "Add alt text to ALL images" | mostly present; keep decorative `alt=""` | `VideoCard.tsx:39`, `VideoRow.tsx:42`, `ShortsGrid.tsx:24` use the clip title; empty alt on decoration is correct, not missing |
| "loading=lazy on all below-fold images" | present on the grids | `VideoCard.tsx:40`, `VideoRow.tsx:43`, `ShortsGrid.tsx:25` |
| "Convert all images to WebP" | **kept as open work** | true gap: build posters are JPEG (`dist/thumbs/<id>.jpg`), no WebP anywhere; needs `sharp` + a fallback |
| `"logo": "…/logo.png"` | `/og-cover.jpg` | there is no logo.png; `public/` has favicon.svg and og-cover.jpg |
| five `example-*.com` external links | dropped, awaiting real targets | placeholder domains that resolve to nothing |
| directory + social + article spam batch | declined, replaced | several named platforms prohibit adult content; link sprays are a risk, not a plan |
| "PageSpeed mobile 80+, desktop 90+" | "measure, then fix" | nothing in this repo runs Lighthouse; a number in a task list is not a measurement |
| "Report back with screenshots" | the eight commands in Batch 8 | this sandbox has no browser and no outbound network to those hosts; the suites are the receipts that exist here |

---

## 3. The four questions, and what was answered

Asked on 2026-12-13, answered the same day. The work in §4 follows these.

1. **The form of the name** → **`AmateurBae`**. Offered as `AmateurBae` / `AmatureBae` / `Amateur Bae` /
   `amateurbae`; the domain's spelling won, with the capital B kept so the wordmark reads as two words.
   Nothing in the site or the docs says "Amaturebae" — that spelling would have been a typo inside the
   one keyword the site exists for.
2. **Scope of the rename** → **visible strings plus docs and README**, storage keys and infra names left
   alone after being shown the cost of each.
3. **Old descriptions** → **rewrite `"Added to AfterDark."` on the way out**, rather than leaving it or
   republishing the thirteen clips.
4. **The homepage content block** → **build it in this repo now**, not as a prompt for someone else.

---

## 4. What shipped against this brief (2026-12-13)

`WORKER_BUILD` went to `2026-12-12.9`. The Worker is not deployed from here — paste
`worker/worker.js` into Cloudflare and confirm `/health` answers
`AmateurBae Telegram bot worker: ok · build 2026-12-12.9 · …`.

**Batches 1–3 — the rename and the headings**

| surface | before | now |
|---|---|---|
| `SITE_NAME` (`src/lib/site.ts`, `scripts/seo.mjs`) | `AfterDark` | `AmateurBae`, one name on both sides, asserted equal by `verify.mjs` |
| `index.html` `<title>`, wordmark, `© 2026`, footer | hardcoded in 11 files | all read `SITE_NAME`; the old word appears in `src/` only inside `LEGACY_SITE_NAMES` |
| share/copy text hashtag | `#afterdark` | `#amateurbae`, derived from `SITE_NAME` (`SITE_HASHTAG`) |
| watch-page browser title suffix | `· AfterDark` | `· ${SITE_NAME}` (`src/lib/hooks.ts`) |
| Worker `/health`, bot greeting, caption signature | `AfterDark` | `${SITE_BRAND}` |
| stored descriptions | `… Added to AfterDark.` | rewritten at read time by `rebrandText()` in the Worker (feed + dashboard) and `brandText()` in the browser; KV records untouched |
| README, `docs/telegram-bot-setup.md`, `docs/ai-caption-agent.md`, `docs/domain-migration.md`, OG cover | old brand | `AmateurBae`; `public/og-cover.jpg` regenerated (wordmark at 96 px so it clears the tile wall). Superseded later: the card now embeds the owner's artwork (`scripts/brand/amateurbae-logo.png`), so the drawn wordmark and the brand tile are gone |

**Batch 2 — the content block.** `src/content/home.json`: an `<h1>` of 43 characters
(`AmateurBae — Premium Amateur Videos & Clips`), a 144-character meta description, a 52-word lead and
five sections — Browse by category / Every clip has its own page / What kind of content this is /
Watching here / Your privacy and the age gate — 21 items, ~765 words of prose. Rendered twice from the
one file: `src/components/HomeCopy.tsx` below the rails, and `homeCopyHtml()` (`scripts/seo.mjs`)
injected into the prerendered `dist/index.html` so a crawler that runs no JavaScript reads a page
instead of a brand name and 24 thumbnail links. `tsconfig.app.json` gained `resolveJsonModule` for the
import. Batch 3 followed from it: the home document now has exactly one `<h1>`, and it is the copy's.

**What the brief asked for and did not need:** robots.txt, sitemap.xml with `<lastmod>`, canonicals on
every page, WebSite/Organization/VideoObject/ItemList/BreadcrumbList JSON-LD including SearchAction,
`loading="lazy"` and alt text on cards — all of it already shipped; see §1's corrections. `logo.png`
does not exist and `/og-cover.jpg` was used instead.

**The analytics container (added after this brief was written).** Google Tag Manager
`GTM-W6T6FPK6` is pasted at the top of `<head>` in `index.html`, exactly where Google's own snippet
tells you to put it — inside `<!-- google-tag:begin -->` / `<!-- google-tag:end -->` markers, so
`applyHead()` carries it into every built page and every page the middleware fills in at request time.
Nobody is measured for it, though, until they answer the 18+ question: the paste itself sets
`gtag('consent', 'default', { analytics_storage: 'denied', ad_storage: 'denied' })`, and the only code
that lifts it is `grantAnalyticsConsent()` in `src/lib/analytics.ts`, called from one place —
`src/components/AgeGate.tsx`, inside `if (accepted)`. Loading a script and measuring a person are two
different requests to Google; the paste satisfies the first, consent mode is the gate on the second.
The dashboard is a different problem again and gets a structural answer: `scripts/prerender.mjs` deletes
the marked block while writing `dist/admin/index.html`, so the owner's editing sessions were never a
pageview to grant (an empty container, in any case, measures nothing until a tag is published in it).

`verify.mjs` asserts all of it on the built pages — one container on every visitor document including
after `applyHead()`, zero on the dashboard, the default denied in the template and granted only by
`src/lib/analytics.ts`, one call site, and no *other* off-site script anywhere, which keeps the site's
standing anti-ad-tag rule whole; the exception is read from the paste rather than hard-coded, so a
second tag fails the build. `verify-bundle.mjs` exercises the same promises in a real DOM: zero consent
updates while the gate is up, exactly one after the answer and none on a heartbeat, none on the
dashboard. Consequence of the older design, now fixed and worth remembering: while the container was
loaded from JavaScript, Search Console's *"test installation"* reported **tag not detected**, because
its checker fetches markup and never clicks a gate. Verify the property with a DNS `TXT` record if you
have not — it does not depend on any of this ([docs/google-search-console.md](google-search-console.md)
§2 and §2b). None of it is an SEO gain; it is the measurement the rest of this brief was blind about,
under-counted by blockers in a way §11's numbers should be read against.

**Still open, honestly:** WebP conversion of the thumbnails (needs `sharp` in CI or a build-time
conversion the prerender can do — nothing here changes the JPEGs today), a `public/_headers` file,
everything in Batch 4's Lighthouse targets, and all of Batch 7 (off-page), which is yours: accounts,
submissions and outreach cannot be done from a repository.

**Gates added, and what they would catch** (`scripts/verify.mjs`, `worker/test_local.mjs`):

| check | the failure it exists to catch |
|---|---|
| the brand is one name; the Worker says the same thing | a rename that stops at the bundle, so `/health` and the caption still sign the old site |
| `rebrandText` at both read paths; the KV record still holds the old word | a silent migration write, or a fix that only reached the public feed |
| the eight `afterdark.*` keys and the two hash seeds are still there | a find-and-replace that logs the owner out, resets the 18+ answer and repaints every clip |
| no built page prints `AfterDark`; the retired name survives in `src/` only inside `LEGACY_SITE_NAMES` | the old word shipping from a hardcoded component the rename missed |
| one `<h1>` on the built home page, and it is the file's | a second heading bolted on top of the existing one |
| home meta description 121-160 characters, brand first | the 186-character description that was in the brief |
| every link in the content block is a route in `src/App.tsx` or a built category page | `/search?q=`, `/creators` and `/categories/…` — links that would 404 |
| each sentence that names a feature the site lacks also negates it in the same breath | "join thousands of members" on the most-crawled page of a site with no accounts |
| the class strings in `STATIC.homeCopy` appear in `HomeCopy.tsx` | the crawler's page and the human's page drifting apart |
