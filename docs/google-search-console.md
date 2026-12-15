# Google Search Console, sitemaps and the auto-rebuild

This site was built to be indexed: every video has its own URL with a unique
title, description, canonical URL, Open Graph/Twitter tags and a schema.org
`VideoObject`. This guide covers the last mile — proving you own the site to
Google, telling Google about it, and keeping `sitemap.xml` fresh **by itself**
after every publish.

## 1 · The one setting everything hangs on: `VITE_SITE_URL`

Canonical URLs, `og:url`, `twitter:url` and every `<loc>` in `sitemap.xml` are
built from `VITE_SITE_URL` **at build time** (GitHub repo variable, Cloudflare
Pages environment variable, or `.env.local` locally). Set it once, exactly to
the origin users actually see — no trailing slash:

```
VITE_SITE_URL = https://yourdomain.com          # custom domain
VITE_SITE_URL = https://nior122.github.io/Afterdark   # GitHub Pages default
```

Wrong or unset → the sitemap points somewhere else and Google splits its votes
between two URLs. This is the single most common self-inflicted ranking bug.

Moving onto a domain you just bought? `docs/domain-migration.md` is the whole
runbook in the order that works — the Cloudflare Registrar rules, the Custom
domains screen (do it there, not by hand in DNS, or you get a 522), which of these
URLs follow the variable automatically and which you have to re-enter, and the
`301` that retires the old hostname for you.

## 2 · Verify the site in Search Console

<https://search.google.com/search-console> → **Add property**.

**Recommended: Domain property.** Add a `TXT` record Google shows you at your
DNS provider (`_googlesiteverification.yourdomain.com`). It covers every
subdomain and protocol forever, and needs nothing from the site.

**Alternative: URL-prefix property.** Three ways, all already supported:

1. **Meta tag (zero-repo-change):** add the token Google gives you as the
   build variable `VITE_GOOGLE_SITE_VERIFICATION`. `scripts/prerender.mjs`
   puts `<meta name="google-site-verification" …>` on **every** page — home,
   video pages, the fallback shell — so verification succeeds whichever URL
   Google happens to open. Rebuild once after setting it.
2. **HTML file:** download the `google1234abc.html` Google offers and drop it
   into `public/` — everything in `public/` ships to the site root, so it
   resolves at `https://yourdomain.com/google1234abc.html`. Commit; the deploy
   handles the rest.
3. **Google Tag Manager** — works, but only after you have published a tag inside the
   container (§2b). The container itself ships in the HTML of every visitor page, so
   Google's checker can see it without executing anything; what it cannot see is a tag
   that is still a draft in your GTM account. Option 1 or DNS is quicker.

**Bing Webmaster Tools** verifies the same way, and its token is already in this
repo — deliberately **not** as a build variable, because a token that lives in a
dashboard setting is silently missing from every deploy where nobody remembered to set
it, and the failure is invisible: Bing just says *verification failed*.

```html
<meta name="msvalidate.01" content="8CA660DBDA27C88065825E81A6935ECD" />
```

That single line sits in `index.html`'s `<head>`. `applyHead()` copies the template's
head into every page it writes and removes only the title and the robots tag, so the
token lands **exactly once** on the home page, on every `/watch/<id>/<slug>/` page, on
every `/browse/<slug>/` page, on `404.html`, on `/admin/`, and on the fallback shell
whose head `functions/_middleware.ts` fills in live for a clip published after the last
build. That coverage is the point: Bing is glad to verify from any page it can fetch,
and the pages its crawler actually spends its requests on are the ones the sitemap
lists, not the home page.

Two commands check it, at the two layers that can each be wrong:
`npm run verify` counts occurrences in every document in `dist/` and fails on zero or
two; `npm run verify:domain https://yourdomain.com` asks the **live host** the same
question on the home page and on a listed video page — which is how you find out that
the deploy serving traffic is older than the code you committed.

To finish it: <https://www.bing.com/webmasters> → **Add a domain** → your hostname.
Bing offers **Import from Google Search Console** first — take it when the GSC property
is already verified, since it brings the sitemap submission with it. Otherwise pick the
meta-tag option, press **Verify** (it fetches a page and looks for the line above), then
**Sitemaps → Submit sitemap** → `https://<your-host>/sitemap.xml`. Bing, DuckDuckGo and
Startpage filter adult-labelled pages far less aggressively than Google (§9), so this is
usually the second traffic source, at none of the extra work now.

Bing does not have to wait for your sitemap at all: it reads the shared **IndexNow** endpoint,
which this site's bot already posts to on every publish, rename and delete. Nothing to do in
the dashboard — but the whole mechanism depends on one file the build publishes at the host
root, so read [bing-indexnow.md](bing-indexnow.md) before rotating a key or moving a domain.

## 2b · The Google Tag (Tag Manager container) — pasted, and denied until the 18+ answer

The container lives where Google tells you to paste it: at the top of `<head>` in
`index.html`, inside `<!-- google-tag:begin -->` / `<!-- google-tag:end -->` markers.

```html
<script async src="https://www.googletagmanager.com/gtm.js?id=GTM-W6T6FPK6"></script>
<script>
  window.dataLayer = window.dataLayer || []
  function gtag() { dataLayer.push(arguments) }
  gtag('js', new Date())
  gtag('consent', 'default', { analytics_storage: 'denied', ad_storage: 'denied' })
</script>
```

Loading the script and measuring a person are two different requests to Google, and the
design separates them:

- **The tag is in the delivered HTML**, so Search Console's checker — which fetches the page and
  reads markup, and never clicks the gate — finds it. An earlier version of this site loaded the
  container from JavaScript after the age answer; that was unimpeachable on privacy and completely
  invisible to Google's detector, which is why it kept saying *"Your Google tag wasn't detected"*.
- **Measurement is switched off by the consent default**, not by whether a script exists.
  `analytics_storage: 'denied'` is set in the paste itself, before the container downloads, so the
  gate page — the one somebody reads before deciding — produces no pageview and no cookie stitching.
  GA4 then also backfills nothing for that hit.
- **The 18+ answer is what grants it.** `src/lib/analytics.ts` exports `grantAnalyticsConsent()` and
  its only caller is `src/components/AgeGate.tsx`, inside `if (accepted)`. It calls
  `gtag('consent','update',{analytics_storage:'granted'})` — the same thing a CMP's button does — and
  if an extension blocked the paste itself, it pushes the same pair straight onto `dataLayer`, which
  is the queue `gtm.js` drains when it does arrive.
- **`/admin/` has no tag at all.** `scripts/prerender.mjs` deletes the marked block while writing the
  dashboard document, because the owner is an accepted visitor and would otherwise spend the working
  day generating pageviews of their own dashboard. `dropGoogleTag` throws rather than writing a
  dashboard it cannot strip.
- **One container per document, asserted twice.** Google's own instruction is *"Don't add more than
  one Google tag to each page"*, so `verify.mjs` counts the tag URL in every built document, and
  `scripts/prerender.mjs` will not ship a page where the count is wrong. `applyHead()` copies the
  template head into each page it writes and leaves the block untouched, so clips published after the
  last build inherit it too.
- **The site's standing anti-ad-tag rule survives.** `verify.mjs` still fails on any off-site script
  it cannot account for; the only exception is now derived from the template — the exact URL the paste
  declares — instead of a hard-coded host list, so a pasted popunder or ad tag fails the build the
  moment it appears.

### Before this ships

The container `GTM-W6T6FPK6` is empty until you publish a Google tag inside it (GTM → *Tags* →
*New* → *Google tag* → trigger *Always* or *All Pages*). An empty container loads and measures nothing.
Inside it, configure the tag's **Google Analytics: GA4 property** and, under *Settings → Google Signals*,
leave it **off**: consent mode plus Google Ads personalisation is not something an adult site should be
switching on.

**Do not put an Ads, conversion or remarketing tag in this container.** Google Ads prohibits adult
content outright, and `ad_storage: 'denied'` would only make the traffic look organic while the
landing pages still get crawled against the policy. Analytics tells you where visitors come from, which
is what the numbers in this brief were blind about; it does not make buying this traffic legal.

### What to expect in the numbers

A visit shows up only when the visitor clicked into the site *and* their browser allowed
`www.googletagmanager.com`. Browser blockers — uBlock Origin and AdGuard via the EasyPrivacy list,
Brave Shields, Firefox's Enhanced Tracking Protection on Strict, Safari's *Prevent cross-site tracking*
— and DNS-level blockers (Pi-hole, AdGuard Home, NextDNS, some mobile carriers) drop the request, and
the page looks untouched while it does. Roughly a quarter to a third of desktop hits on sites like
this, more on Android Chrome. The bias matters more than the total: desktop, Firefox/Brave/Safari and
privacy-minded Western traffic is under-counted, while data-constrained Android Chrome in Lagos or
Johannesburg is over-represented. Treat Analytics as shape, not size, and measure the gap against
Search Console's clicks and the Worker's `cfg:` counters in the dashboard.

---

## 3 · Submit the sitemap

Once verified: **Sitemaps → Add a new sitemap → `sitemap.xml`**.

- The file lives at the site root (`/sitemap.xml`); `robots.txt` already points
  at it, so Google finds it even before you submit.
- It lists every video page with `<lastmod>`, and each entry carries its
  poster through Google's **image sitemap extension** — your thumbnails can
  rank in Image Search, which for this kind of site is usually where the
  traffic actually comes from.
- The sitemap lists the **catalogue page (`/`) first**, then every video page.
  Home used to be `noindex, follow`; that made Search Console report *"Excluded
  by 'noindex' tag"* on the one URL people actually share (and on every
  `#/watch/<id>` link the old build copied, which is the same document — a fragment
  never reaches the server), and left a JavaScript-only body with no links for a crawler to
  (those links now redirect to `/watch/<id>/` before the app mounts, so nothing that
  was ever shared points at a URL the crawler cannot read)
  follow. It is now an ordinary indexable page, canonical to `/`, carrying
  plain text links to the newest 24 clips inside `#root`. React replaces that list
  when it mounts — and because the HTML paints long before that, the list is written in
  the app's own classes, so the moment reads as the site loading rather than as raw
  markup (see the `STATIC` block in `scripts/seo.mjs`). It stays text only: no
  thumbnails, so nothing visual sits in front of the age gate.
- `404.html`, `/v/_shell.html` (a video id with no page yet) and `/admin` stay
  `noindex`: those documents genuinely have nothing to rank for.

## 4 · Sitemap freshness — what updates it, and when

The static file is regenerated by every build (`npm run build` →
`scripts/prerender.mjs`). On top of that:

- **Automatic rebuild after publishes (either host).** Every publish,
  unpublish, in-place repair or metadata edit fires a rebuild of whatever is
  configured on the Worker — you can set one target or both:

  | target | Worker config | what fires |
  | --- | --- | --- |
  | GitHub Pages | `GITHUB_TOKEN` + `GITHUB_REPO` (bot setup guide) | the `deploy.yml` workflow |
  | Cloudflare Pages | `CLOUDFLARE_BUILD_HOOK` | the Pages project's build hook |

  It is debounced so a 24-video bulk publish becomes **one** deploy, not 24:
  the first change dispatches, changes inside the 4-minute window set a queue
  flag, and that flag drains on the next bot activity or the next dashboard
  open. If both targets are configured, a failing one never vetoes the other —
  the dashboard's **Rebuild site** button just reports "one target failed".

  | knob (Worker *variable*, no rebuild needed) | meaning |
  | --- | --- |
  | `AUTO_REBUILD=off` | veto the automatic trigger (the dashboard button keeps working) |
  | `REBUILD_GAP_MS` | debounce window, default `240000` (4 min) |

- **Setting up the Cloudflare Pages build hook** (no GitHub tokens needed):
  1. Cloudflare dashboard → **Workers & Pages** → your Pages project →
     **Settings → Builds & deployment → Build hooks → Add hook** — name it
     `sitemap`, connect it to your production branch, and **copy the hook URL**
     (it is shown once).
  2. Your Worker → **Settings → Variables and Secrets → Add** →
     type **Secret**, name `CLOUDFLARE_BUILD_HOOK`, value the URL → **Deploy**.
  3. Publish a video and watch *Deployments* on the Pages project: a new build
     starts within the debounce window, and the freshly built `sitemap.xml`
     contains the video when it finishes.

  The hook only rebuilds Git-integrated projects. If you deploy Pages manually
  with `wrangler pages deploy`, rebuild the sitemap the same way you always
  redeploy — the live pages below stay indexable regardless.

- **Nightly backstop.** `.github/workflows/deploy.yml` also runs on a schedule
  (`05:15 UTC`), so even a missed trigger on the GitHub copy self-corrects
  within a day.
- **Cloudflare Pages needs no rebuild for a video to be indexable at all.** A
  video published after the last build has no static file; the Pages middleware
  (`functions/_middleware.ts`) asks the Worker's feed at request time and
  serves the page **with the same title/canonical/VideoObject a build would
  have written**, so it is indexable within the minute. The build hook above is
  what keeps the *sitemap* — the discovery accelerator — up to date between
  pushes. Set these on the Pages project so the middleware can work:
  `TELEGRAM_FEED_URL` (or `VITE_TELEGRAM_FEED_URL`) → your Worker URL;
  optionally `VITE_SITE_URL` to pin canonicals to your real domain on preview
  URLs.
- **A URL for a video that does not exist** gets a real `404` (not a 200
  shell), so Google never accumulates soft-404s against your site.

To check the current state: `curl -H "Authorization: Bearer <ADMIN_TOKEN>"
https://<worker>/api/admin/settings` — `autoRebuild` tells you the Worker may
fire rebuilds (either target counts; `github` only reflects GitHub config).
The dashboard's **Rebuild site** button remains for manual runs either way.

## 4b · The URL changed: what to do about it

Video pages used to be indexed at `/v/<id>/` while the app itself lived behind
`/#/watch/<id>` — an address no crawler ever saw, and a title nowhere in the path.
Now the clip's own page is **`/watch/<id>/<slug>/`** (the slug is the title, cut on a
word boundary at 64 characters), that path is what the sitemap advertises, and
`/v/<id>/` is an alias with the same content and a canonical pointing at it.

What that means for a site that is already indexed:

1. **Submit the new `sitemap.xml`** (Sitemaps → Add a new sitemap → `sitemap.xml`). The old one
   is replaced at the same URL, so this is a re-read, not an addition — but do it by hand anyway,
   because it is what tells Google the file changed today.
2. **Leave `/v/<id>/` alone.** Nothing is redirected and nothing is removed: those pages still
   answer 200 for the links already pasted into Telegram, and their `rel=canonical` moves the
   signals. Expect both URLs to sit in the index for a few weeks, with the `/v/` entries marked
   *"Duplicate, Google chose different canonical than user"* as they are re-crawled. That is the
   transition working, not a fault.
3. **Do not add a redirect from `/v/` to `/watch/`.** A person's saved link must keep opening the
   clip in whichever mode the site is in, and a 301 would make every chat preview from before the
   change crawl a second time for nothing. The canonical already says what it is.
4. **Old `/#/watch/<id>` links keep working.** `src/main.tsx` turns a path-shaped fragment into the
   clean path before React mounts (`legacyHashTarget` in `src/lib/site.ts`, with vectors pinned in
   `scripts/verify-dom.cjs`), so a bookmark from last year opens the clip rather than the home grid.
5. After a week, **Pages → Indexed, indexed** should show `/watch/…` rows; if it still shows only
   `/v/…` rows, check Coverage for a `noindex` header coming from the host rather than the build
   (section 7 covers the `curl -sI` read that tells them apart).


| signal | how it's produced |
| --- | --- |
| unique `<title>` + `meta description` | prerender, from the video's own title/first description line |
| `rel=canonical` | `VITE_SITE_URL/watch/<id>/<slug>/` — the clip's title in the path, trailing slash included. `/v/<id>/` is built as well (every link already sent points there) and carries the **same** canonical, so one clip is one document to Google whichever address a person holds |
| `robots: index, follow, max-image-preview:large` | video pages **and the catalogue page**; `noindex, follow` on the fallback shells; `noindex` + `Disallow` on `/admin` |
| **video object tags** (`og:video`, `og:video:secure_url`, `og:video:type`) | the same URL the page's own JSON-LD calls `contentUrl`. A chat app fetching `/v/<id>/` chooses between a player card and a plain link on exactly these tags, and the URL it points at is the page's own JSON-LD `contentUrl`, so the two can never disagree. No pixel size is claimed: the build knows the card's dimensions, never the clip's |
| a **visible** breadcrumb on a category page | `BrowsePage` renders `Home › Category`, because the page's JSON-LD declares a `BreadcrumbList`. Markup for a trail nobody can see is the first thing a reviewer notices |
| exactly one `robots` tag per document | `applyHead()` replaces the template's, never adds a second — two tags with different verdicts are read as `noindex` |
| a static crawl path into every video | `dist/index.html` links the newest 24 **titled** `/watch/<id>/<slug>/` URLs inside `#root` — the same strings the sitemap advertises and the files the build wrote; the app's own cards link to those same URLs |
| Open Graph + Twitter cards | title, description, poster, URL — link unfurls render a player card in social apps. `og:url` is the canonical watch URL, so a card previewed from the old `/v/` address points a crawler at the one page that counts |
| schema.org `VideoObject` | name, description, `thumbnailUrl`, `uploadDate` (update-aware), duration, `contentUrl`/`embedUrl`, real `UserPlays` count from the view tracker |
| `sitemap.xml` with `lastmod` + image extension | regenerated every build, retries the bot feed three times before falling back |
| a static heading and caption on every video page | the raw document contains the same `<h1>` and the same description paragraph `DirectVideoPage` renders after hydration — nothing is shown to a crawler that a visitor does not see |
| indexable **category pages** at `/browse/<slug>/` | see section 8 |
| the app's category links point at those exact URLs | `browsePath()` in `src/data/seed.ts` produces `/browse/big-tits/`; the build writes the file at that path and the sitemap advertises it. One rule, checked against both sides |
| `WebSite` + `SearchAction` on the root | declares the search the app already runs at `/results?q=`; what makes a sitelinks search box possible |
| `CollectionPage` + `ItemList` + `BreadcrumbList` on a category page | tells Google this URL is a listing of N clips, and where it sits under the root |
| `genre`, `keywords`, `duration`, `contentRating` on the `VideoObject` | written by the build *and* by `src/lib/meta.ts`, so the raw HTML and the rendered DOM never disagree |
| `rating: adult` **and** the RTA-5042 label | one pair per document, in the shell (`index.html`); see section 7 |
| a title that survives the search-result cut-off | `seoTitle()`: brand while it fits 60 characters, brand dropped rather than the searched words when it does not |

Nothing here is cloaked: crawlers get exactly the same pages and the same
302 (if "direct mode" is switched on) that visitors get — which is what keeps
this compliant with Google's doorway/cloaking policies. Every static block the
build writes is the text the app itself renders at the same URL; React replaces
it a moment later, so nobody ever sees a second version of the page — only the same
one, arriving.

## 6 · "Excluded by 'noindex tag'" — reading the report

The Pages section of GSC names the *reason*, which saves guessing. Which page you
see it on decides whether anything is wrong at all:

| reported URL | meaning |
| --- | --- |
| `/`, `/#/anything` | the document really did say `noindex, follow` until this build; after a deploy it says `index, follow`. Re-test **Request indexing** on `https://<site>/` once the deploy is green. |
| a `/v/<id>/` page | that request was served the fallback shell, which is noindex on purpose: either the id is gone from the feed (a deleted post), or the Worker could not be reached at crawl time. `curl -sI https://<site>/v/<id>/` — a `200` with no `X-Robots-Tag` and the video's own `<title>` means it is fine now. |
| `/admin`, `/previews/…` | correct and permanent; nothing to do. |

Then check the two things that decide whether Google *keeps* the pages:

1. `robots.txt` must allow `/v/` (it does — it only disallows `/admin`), and no
   `X-Robots-Tag: noindex` may sit on the page. On the shared `*.pages.dev` zone
   you cannot add header rules, so the meta tag is the only lever you own.
2. The property in GSC must be the exact host you deploy to
   (`https://<site>.pages.dev/` as a URL-prefix property, or the Domain property).
   A property pointing at an old host tests a different site and reports its tags.

*"Indexed, although blocked by robots.txt"* would be a different problem (a fetch
block, not a tag). *"Crawled – currently not indexed"* with no tag involved is
usually the duplicate-title problem — [`§10`](#10--the-caption-backlog--the-fix-that-is-not-markup)
is the list to work through, not another markup pass.

## 7 · Category pages: the pages that were missing

Until now the site had exactly one kind of indexable page: a video. A search for
`amateur clips lagos` has nothing to land on, because the homepage grid is
JavaScript, and `/browse/…` was a route the app could render but no crawler could
ever see. So the build now writes a real page per category:

- **Where**: `dist/browse/<slug>/index.html`, served at `/browse/<slug>/` — the
  route `src/App.tsx` already had. `browsePath()` and `categorySlug()` (one rule
  in `src/data/seed.ts`, mirrored in `scripts/seo.mjs`) keep the link, the file
  and the canonical identical; a check runs the app's own function to prove it.
- **What is on it**: a `<title>`/description built from the facts of that page
  (how many clips, how long they run), the list of its clips as plain links, and
  a `CollectionPage` + `ItemList` + `BreadcrumbList` block.
- **Which categories qualify**: only ones with at least **two** clips. A listing
  with one clip is a copy of that clip's page, and a run of those reads as doorway
  pages — which costs the whole host's standing, not just the weak page's.
- **How they get found**: they are in `sitemap.xml`, and the catalogue page links
  every one of them inside the raw HTML (the category nav in `#root`).
- **What they cost**: they are HTML pages, so `functions/_middleware.ts` runs for
  them (one Pages Functions invocation per visit) — deliberately, because that is
  what makes "direct mode" apply to them like any other page. Their images and
  scripts are already excluded in `public/_routes.json`, so the request cost of a
  category view is one invocation, not dozens.

## 8 · Proving it, rather than trusting this file

Each of these is a command you can run against the live host; nothing here needs
Search Console or my word for it:

```bash
# the site lives on its own domain now; the pages.dev host 301s here, so use the domain
SITE=https://amateurbae.com

# 1 · the listing pages exist, are indexable and labelled
curl -s $SITE/browse/amateur/ | grep -oE '<title>[^<]*|name="robots" content="[^"]*|name="rating" content="[^"]*'

# 2 · a video page carries its own heading and caption before any JavaScript runs
curl -s $SITE/v/<id>/ | sed -n '/<div id="root">/,/<\/div>/p'

# 3 · structured data parses, and says what the page says
curl -s $SITE/v/<id>/ | grep -o '<script type="application/ld+json">.*</script>' | sed 's/.*json">//;s/<.*//' | python3 -m json.tool

# 4 · the sitemap agrees with what is deployed
curl -s $SITE/sitemap.xml | grep -c '<loc>'

# 5 · the app links the same URLs the sitemap lists
curl -s $SITE/ | grep -o 'href="[^"]*browse/[^"]*"' | sort -u
```

If (1) returns an empty `<title>` or a `noindex`, the deploy is stale — rebuild.
If (5) shows a shape the sitemap does not, that is a drift bug; `npm run verify`
has a check for exactly that comparison, so run it in the repo and read the line
that fails.

In Search Console itself, after submitting the sitemap: **Pages → Indexed** should
grow from "1 page" to roughly `1 + categories + videos`; **Pages → Crawled –
currently not indexed** is the list to read weekly, and its cause is described in
section 9.

## 8b · "Discovered 251, crawled 18": where the extra URLs come from

The numbers as reported: **~251 discovered, 18 crawled ("seen"), 8 indexed, 10 not
indexed.** Read them in this order, because the first one is a misreading:

1. **`sitemap.xml` holds 27 URLs** (1 catalogue + 13 categories + 13 clips on the
   build in this repo). A sitemap of 27 cannot yield 251 "discovered". So the 251 are
   **not** the sitemap — that bucket is *every URL Google found by following links*,
   past and present, on the property. Confirm with **Pages → Indexing → Pages → the
   "Discovered – currently not indexed" row → "Learn more" → EXPORT** and read the
   URLs. That list is the actual diagnosis; everything below is what this repository
   can do about it.
2. **18 crawled out of 251 is the real number to fix.** Google is not spending
   crawls here. That is normal for a young adult site (section 9), and it is made
   worse by every junk URL on the host, because crawl budget is spent on whatever is
   in front of it.
3. **8 indexed of 18 crawled** means half of what Google *did* look at was rejected.
   For a page Google crawled and then declined, the cause is almost never markup —
   it is the title/description collision in section 10.

### What the 251 usually turns out to be, and what now stops each one

| shape in the export | what it is | fixed in this repo by |
| --- | --- | --- |
| `/shorts`, `/explore`, `/trending`, `/library`, `/history`, `/results`, `/channel/…` | the app's own view modes: no file, so the host answers them with the home page | `SHELL_ROUTES` → `dist/_headers` (`X-Robots-Tag: noindex, follow`), the `Noindex:` lines in `robots.txt`, and the same header from `functions/_middleware.ts` |
| `?utm_source=…`, `?s=…`, `?src=…`, `?q=…` | parameter variants, most of them invented by Google after it found the first one | `Disallow: /*?*` in `robots.txt` |
| `/v/<id>/` | the pre-slug alias, still live for links already posted | unchanged on purpose: it canonicals to the watch URL (section 4b) |
| a `.pages.dev` or `www.` copy | a host that answers instead of moving | the host `301` in `canonicalHop()` — **only** if `VITE_SITE_URL` is set on the Pages project (section 1) |
| an old clip that no longer exists | deleted or unpublished clip | nothing to do; it ages out, or use the Removals tool |
| a page whose title is `Telegram video` | the caption backlog | `sitemapPlan()` withholds it from the sitemap and `buildHead()` marks it `noindex, follow` |

### The two knobs that are *not* in this repository

* **`VITE_SITE_URL` on the Pages project.** Set it or the build canonicalises
  whatever host answered, and every `.pages.dev` alias becomes a full indexable copy
  of the site. `node scripts/check-domain.mjs https://amateurbae.com` says so in one
  line; so does the `⚠️ VITE_SITE_URL is not set` warning in the build log.
* **Search Console itself.** After deploying: re-submit the sitemap, then **URL
  Inspection → Request indexing** on `/`, two category pages and three captioned
  clip pages. Ten requests, not two hundred — the queue is small by design, and
  requesting junk URLs is how the useful ones wait.

### Proof, from the same machine that built it

```bash
VITE_SITE_URL=https://amateurbae.com npm run build
npm run verify            # the header file, the robots list, the sitemap gate, <lastmod>
npm run verify:middleware # the noindex header on every view mode, and on a caption-less live clip
node scripts/check-domain.mjs http://127.0.0.1:4173 --insecure   # local dist/, including "— the crawl surface"
node scripts/check-domain.mjs https://amateurbae.com             # the live host, same questions
```

`scripts/serve-dist.mjs` now reads `dist/_redirects` and `dist/_headers`, so the local
preview answers `/shorts` the way Pages does (200, shell, `noindex, follow`) instead of
404ing — which is what makes the last two lines comparable.

## 8c · One category, several categories: what changed in the crawl surface

A clip can now be filed in more than one browse row, and the owner assigns those rows as
hashtags on the caption (`#POV #Big_Tits #Amateur`). Two things follow for this report, and
neither of them is markup you have to paste anywhere:

- **A clip's page links its own rows.** The player page used to carry no internal links at all.
  It now says `Filed under POV · Amateur · Big Ass`, every row as a link to `/browse/<category>/`
  including the main one, next to the related-clip rail. Nothing else is allowed in that document:
  still no header, no Telegram button, no footer. That matters here because of §8b: 251 URLs
  discovered against 18 crawled is a crawl-rate problem, and a link out of a page Google already
  indexes is the cheapest way to spend that budget on the pages we want. Expect the category
  rows' crawl counts to move before their index counts do.
- **Rows come from the data, not from a rebuild.** A clip published last month already lands in
  the rows its own hashtags named, because membership reads `category`, `categories` and the
  hashtags together. Nothing needs re-pasting to get an old clip onto a second page — ticking it
  in `/admin` (or 📂 Categories on Telegram) is the whole job, and the next build picks it up.

What to look for after the next deploy, in this order: `site:amateurbae.com inurl:/browse/`
should still list the 13 pages that clear the two-clip bar; the sitemap is unchanged at 27 URLs
(adding a second category to existing clips does not create pages, it fills them); and a category
page that was "Crawled – currently not indexed" should start reading more populated, which is the
thing that actually changes its odds.

A category with one clip still gets no page — that rule is deliberate and checked
(`categoryPages({ minVideos: 2 })`). Multi-category makes rows fuller, never thinner: it is the
opposite of splitting one page into twenty near-empty ones, which is the failure mode §9 warns
about.

## 9 · Realistic expectations for an adult site

- Google's SafeSearch filters adult content out of most mainstream queries and
  excludes adult sites from Video rich results. Ranking effort pays off in:
  brand searches, long-tail page titles, **Image Search** (where the sitemap
  and `max-image-preview:large` pull their weight), the category pages for
  mid-tail phrases, and the fact that indexed pages double as permanent,
  previewable share links.
- The site labels itself twice, in the shell: `rating=adult` (what a crawler
  reads) and the RTA-5042 label (what filters read). That is not decoration. An
  unlabelled adult site gets classified from image and text signals alone, and
  the outcome is a coin toss between being buried host-wide and appearing in
  queries where it triggers a manual action. Say what it is, and Google keeps the
  rest of the pages it is willing to show.
- Bing, DuckDuckGo and Startpage apply much less filtering — after GSC, press
  **Submit site** in Bing Webmaster Tools too (it can import from GSC).
- New sites take **days-to-weeks** to index and *months* before positions
  stabilise. In GSC watch **Pages → Crawled – currently not indexed**: a large
  number there after a sitemap submit means titles/descriptions are competing
  with the hundreds of near-identical clips on tube sites — the fix is richer
  unique descriptions per video (the AI caption agent exists for exactly
  that), not more markup. The markup in sections 5-7 is what makes the pages
  *findable and legible*; it does not make a thin page rank. Two things raise a
  page's ceiling, and neither is in this repo: an original clip, and a page that
  says something the tube sites do not.
- Structured data is only a claim. Every block this site writes has a matching
  page: `VideoObject` on a page that embeds that video, `CollectionPage` +
  `ItemList` on a listing that really links those clips, `BreadcrumbList` on a
  page that shows the trail, `SearchAction` on the search form that already works
  at `/results?q=`. A check in `scripts/verify.mjs` re-parses each one from the
  built HTML, so a claim cannot outlive the thing it describes.
- Do not add `BreadcrumbList` to the watch page: `DirectVideoPage` deliberately
  renders no breadcrumb, no menu and no related rail. Its `VideoObject` is what
  earns it a rich result.

If GSC warns “Sitemap contains URLs we couldn’t crawl”, it is almost always
  `VITE_SITE_URL` not matching the host actually deployed — fix it, rebuild,
  resubmit.

## 10 · The caption backlog — the fix that is not markup

Submit the sitemap and the report fills up with *Discovered – currently not
indexed*, and the reason is usually sitting in the data, not the HTML. The live
sitemap says it plainly: **dozens of clips share the title `Telegram video`**, and
the rest read `IMG 5365`, `video 2025 03 05 10 4`, `4`, `🥵🥵`.

That is the ingest fallback doing its job badly. `worker/worker.js` titles an
upload as:

```js
title: firstLine || fromFile || 'Telegram video'
```

so a clip forwarded **without a caption line** gets its file name, and one
forwarded without a file name gets the literal `Telegram video`. The same string
lands in the page `<title>`, in `og:title`, in `VideoObject.name` and in the
sitemap's `<image:title>`. Twenty-eight URLs with one title are, to Google, one
page — it picks a canonical and drops the rest, and no schema, heading or
`canonical` tweak argues with that decision.

### What to do, in order

1. **Open the dashboard → Videos → `Needs a caption (N)`.** The chip counts the
   backlog and filters the list to it, and each flagged row says *why*: `same
   title as 27 others`, `placeholder title`, `looks like a filename`, `only
   symbols`, `too short to rank`. Select-all works inside the filter, so the rows
   can be renamed in batches with the existing inline rename. `src/lib/captions.ts`
   owns the rule; `scripts/verify-dom.cjs` proves the chip, the count and the
   filter.
2. **Write a caption that says what is in the clip** — people, setting, what
   happens. One honest sentence is enough; it only has to differ from the other
   rows. Do **not** let anything invent them: the rule flags, a person renames.
   (The optional Workers AI agent writes *descriptions*, and never a title — see
   [ai-caption-agent.md](ai-caption-agent.md).)
3. **Prevent the next one**: forward clips to the bot **with a caption line**. The
   first line becomes the title verbatim, which is why the good titles in this
   catalogue read like sentences.
4. **Rebuild afterwards.** Titles reach `sitemap.xml`, `og:title` and the JSON-LD
   at build time: a rename is invisible to Google until the nightly build (or a
   manual **Actions → Run workflow**) runs. Then URL-Inspect one renamed page —
   that is how you learn the loop works, in minutes rather than a month.

Drafts get the same flag before they can widen the backlog: the Drafts tab counts
untitled drafts and says out loud that **Publish all** would push them into the
index sharing one title.

A realistic number: fixing the titles does not make the site rank — it removes a
reason not to index. The ceiling is still set by SafeSearch filtering (§9) and by
whether a clip is original.
