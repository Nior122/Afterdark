# AmateurBae

An adult (18+) video platform UI built with **React 19 + TypeScript + Vite + Tailwind CSS v4** — browse videos by POV, amateur, MILF, Latina, hardcore and other adult categories.

The home feed is a close recreation of the supplied design (sidebar, category chips, video
rows), and the rest of the product is wired up so videos can actually be
added and watched. **No database, no file storage, no backend** — videos are added by pasting a URL
and the list is kept in `localStorage`.

## Quick start

```bash
npm install
npm run dev      # http://localhost:5173
npm run build    # type-check + production build into dist/
npm run preview  # serve the production build on http://localhost:4173
```

Node 18+ is required.

## Adding a video (no upload, no storage)

Click **Create** in the header (or "Add a video" on the Library page) and paste a link:

| Link type | What happens |
| --- | --- |
| `youtube.com/watch?v=…`, `youtu.be/…`, Shorts, `/embed/…` | Plays inline in the YouTube privacy-enhanced player; title and thumbnail auto-detected |
| `vimeo.com/123456` | Plays inline in the Vimeo player |
| `https://…/clip.mp4` (mp4, webm, ogg, mov, m4v) | Plays in the native HTML5 player |
| `https://…/embed/…` (generic embed player) | Plays inline behind a click shield (see below) |
| `https://t.me/<public-channel>/<post>` | Plays inline through Telegram's protected post embed; the post's duration and portrait/landscape shape are read from the widget markup (private `/c/…` posts are preview-only) |
| Any other page | The import first digs a media file out of the page — `og:video` meta, `<video>`/`<source>`/`<iframe>` tags, and JS player configs (`sources:[{file:"…mp4"}]`, the Fluid-player shape WordPress blogs use). Found → plays natively; genuinely nothing playable on the page → shows the thumbnail with an "Open original" button |

**Click-shielded embeds:** generic `/embed/…` players render through `EmbedPlayer` with no text over
the video — a clean poster/play facade loads the iframe only from AmateurBae's own button, the hardened
`sandbox` omits `allow-top-navigation*`/`allow-popups*` so player links and popunders cannot redirect
this page or open the source site, the iframe is shifted up so the source player's title/credit strip is
cropped out of view, an invisible shield covers that area, and a hover lock icon can make the whole
video non-clickable. Link-only catalogue imports live in `src/data/seed.ts` (`protectedEmbed: true`)
with only the embed URL, a remote thumbnail URL and metadata (`description`, `tags`) — no video or image
files are stored. Their raw source URL is not shown on the watch page. Public Telegram posts use the
stable post URL and `TelegramPlayer`, never a temporary tokenised CDN MP4 URL. Telegram thumbnails are
the post's actual poster images hotlinked from Telegram's CDN (still link-only, nothing stored); the
Create dialog auto-detects the poster for newly pasted public Telegram posts.

**Shape and timestamps:** a video whose media is taller than wide (vertical phone clips — the Worker
stores the pixel dimensions for bot uploads, and reads them back from the padding of a `t.me` post
widget for link imports) keeps its shape everywhere: portrait cards in the masonry catalogue grid, a
letterboxed (uncropped) poster on the card and the player facade — and portrait thumbs in the admin
dashboard too (Videos rows and Drafts cards), instead of the scene being cropped to a 16:9 band. The clip's length shows as a timestamp badge on every card, row and poster facade,
and in the generic description line for caption-less uploads. For `t.me` links the duration is read
from the post widget itself (`tgme_widget_message_video_duration` overlay), so Telegram videos get a
real `41:05` badge instead of `0:00`; videos imported before this reads `0:00` until deleted and
re-added by link.

**Telegram CTA:** every opened video — the watch page in public mode and the standalone `/v/…` page in
direct mode — shows one animated Telegram-blue button, *Watch Full Video* with a paper-plane, between the
like/share row and the description box (under the title on direct pages), always outside the box and never
on grid cards. It links to the owner's channel (`https://t.me/Amateurbae`, constant `TELEGRAM_CTA_URL` in
`src/components/TelegramCta.tsx`; change it there and rebuild). Being page-level, it covers existing and
future videos alike. The label sheens, the plane nudges every few seconds and the pill breathes — all
motion stops under `prefers-reduced-motion`, and the link opens in a new tab with `noopener noreferrer`.

**Telegram in the corner:** the same link is repeated in the header's top-right, beside the theme toggle
(`src/components/TelegramHeaderCta.tsx`), and because the header is `fixed` it is on every page of the
catalogue without anybody scrolling to the bottom of a clip to find the channel. It imports
`TELEGRAM_CTA_URL` rather than repeating it, so one edit moves both buttons — `verify.mjs` fails the build
if the URL is ever typed a second time. Below `sm` it is the plane in a 40px circle, from `sm` up a
labelled pill; a slow expanding ring draws the eye and stops under `prefers-reduced-motion`. It is marked
`data-header-cta`, **not** `data-cta`, and it is absent from the standalone `/v/…` page (a dead end for
everything but its own clip) and from the dashboard — the checks that hold those three promises are
`the header mounts the button once, and nowhere else mounts it` in `verify.mjs`, the `header:` block in
`verify-dom.cjs`, and four scenarios in `verify-bundle.mjs`.

**Brand artwork:** the header, the age gate and the site card all show the owner's logo
(`scripts/brand/amateurbae-logo.png`), cut into four committed files by `npm run logo-assets`. It is a
raster of white and magenta on transparency, so `src/components/BrandLogo.tsx` puts it on a black
plate: the site follows the visitor's OS theme, and on a light header the word "Amateur" and the
".com" would otherwise be white-on-white. Phones get `logo-mark.png` — the figure alone, cropped before
the lettering — because a 3.2:1 banner does not fit beside the menu button at 360px. The card is not
family-safe any more: it carries the same artwork, and that is the owner's call, recorded in
`scripts/og-cover-svg.py`. What it still does not show is a clip — no frame, no face, nothing scraped
from a video.

**WhatsApp CTA + play gate:** directly under the Telegram button sits its twin, a WhatsApp-green
*Text WhatsApp* button, and every playable video gets a transparent play-button overlay: nothing
autoplays — the first press opens the owner's funnel link, the second press dissolves the overlay
and starts the player. The gate re-arms for every video the viewer opens next. Page-level like the
CTA, so it covers existing and future videos in both site modes, and both live under the
`a[data-cta]` allowance the standalone-page invariants use.

That funnel link is a **setting**, not a constant in the bundle. The button and the gate read the
same `funnelUrl` from the Worker (`GET /api/settings`), so it changes without a rebuild: **Ads tab →
Funnel link**, or `/funnel <url>` in the bot. Three states, and they are different things — a URL
(the button opens it), `off` (the button is not rendered *and* the first press plays the clip,
instead of opening a tab and wasting the press), and unset (the built-in default in
`DEFAULT_FUNNEL_URL`, mirrored in `src/lib/settings.tsx` and `worker/worker.js`). A field the Worker
does not know yet falls back to that default rather than hiding the owner's button.

Fields: URL (required), title (required, auto-filled for YouTube links), optional thumbnail URL,
category and optional duration (`8:31` or seconds). Everything is stored in the browser only —
`localStorage` key `gridwatch.store.v1` (legacy key retained so existing browsers keep their data) — and can be wiped by clearing site data. Uploaded videos are
tagged **Yours** and can be deleted from their card menu or the watch page. The dialog is a personal
scratchpad, not the publish path: to give every visitor a video, import the link through the bot or
the dashboard's **Scrape a link into drafts** — that stores it on the Worker, and the watch page says
as much on page-only entries ("links added from the Create dialog are saved in this browser only").

**Setting this up for the first time?** Follow
[docs/cloudflare-setup-walkthrough.md](docs/cloudflare-setup-walkthrough.md) —
the same steps as the bot guide, but slower, with checkpoints and a
troubleshooting table. Submitting to Google Search Console (verification,
sitemap, automatic rebuilds): [docs/google-search-console.md](docs/google-search-console.md).
Getting Bing/Yandex/Seznam to crawl the *minute* a clip is published (IndexNow, and the key file
that decides whether it works at all): [docs/bing-indexnow.md](docs/bing-indexnow.md).
Request limits on the free plan — what a visit actually costs and why the build
ships `public/_routes.json`: [docs/cloudflare-setup-walkthrough.md](docs/cloudflare-setup-walkthrough.md#part-10--request-limits-what-costs-quota-and-what-is-free).
Buying a domain and moving the site onto it — the Cloudflare Registrar rules, the
Pages **Custom domains** screen, the one build variable that decides every canonical,
and what Google needs afterwards:
[docs/domain-migration.md](docs/domain-migration.md). Once it is live, prove the running
host rather than the build folder — one hostname across canonicals, `sitemap.xml`,
`robots.txt`, the dashboard, and the `301` off the old host:
`node scripts/check-domain.mjs https://amateurbae.com --old https://rawclips.pages.dev`.

## Two site modes (one switch)

The site ships with a runtime switch, stored in the Worker's KV so it needs no rebuild:

| Mode | What visitors get |
| --- | --- |
| `public` (default) | The full catalogue: home feed, categories, search, related videos. The home feed splits itself by length: clips **under 60 seconds** form a **Shorts** wall (uniform 9:16 grid tiles) at the top, and the longer videos — plus anything whose duration is unknown — list under **Latest videos** beneath it. Every sub-minute clip also wears a small red **Short** badge at its thumbnail's bottom-left corner wherever it is listed (wall, category grids, search rows, related videos). Phones get a fixed bottom tab bar — **Home · Categories · Shorts · Trending** — and `/#/shorts` is the full wall page |
| `direct` | Link-only: no home page, no menu, no related videos, no links between videos. Each video opens **only** from its own URL — `/watch/<id>/<slug>/`, or the older `/v/<id>/` |

**Home-page redirect.** In `direct` mode the owner can point every non-video URL at an
external link (an ad/affiliate offer, say). It is a **real 302** issued by
`functions/_middleware.ts` — not a JavaScript hop — so it works with scripts disabled and ad
networks see genuine traffic. Never redirected: video pages (`/watch/…`, `/v/…`), the dashboard
`/admin`, `sitemap.xml`, `robots.txt` and every asset. With no URL set, the home page shows the
neutral 18+ page instead. Set it from the dashboard (**Site mode → Home-page redirect**) or with
`/redirect <url>` in the bot; `/redirect off` clears it. The dashboard is served as a plain `200`
at both `/admin` and `/admin/`, skipping even Pages' permanent trailing-slash `308` — browsers
cache 308s forever, and one stale entry would keep bouncing the admin URL without asking the
network; the redirect-free replies keep the owner's route to the controls clean.

**Every video, old or new.** Videos posted after a build have no prerendered file; the middleware
serves them a shell with a **200** and the app renders them from the live feed, so a link works
immediately. They enter `sitemap.xml` on the next build.

### Ads

Owner-pasted ad code, switched on/off live — no rebuild, no redeploy:

| Slot | Where it appears |
| --- | --- |
| `header` | Full-width banner under the site header |
| `native` | In-feed unit at the end of the content column |
| `sidebar` | Under the sidebar navigation |
| `footer` | Above the footer, every page |
| `video` | Under the player on **every opened clip** — on the canonical `/watch/<id>/<slug>/` and on the standalone `/v/<id>/` page, in both site modes |
| `popunder` | One global script (popunder / interstitial networks). How often it arms is a switch in the **Ads** tab — **once per opened clip** (default), once per visit, or on every page change. It is never once per browser document: an SPA does not reload, so a once-per-load flag means once per visit, which is what made a popunder "show once and stop" |

Paste each network's snippet in the dashboard's **Ads** tab, then switch ads on (there, or with
`/ads on` in the bot), and choose how often the global script arms (`/ads arm visit|clip|page` in
the bot, or the switch in the same tab). Code is injected verbatim and `<script>` tags are re-created so they
execute — the standard way to run third-party tags. The slots are filled at runtime from the
Worker's `GET /api/settings`, which the page fetches **cross-origin**: that route has to answer
with `Access-Control-Allow-Origin`, or every slot on the site renders empty while the dashboard
still reports them on (builds up to `2026-12-11.3` did exactly that; `2026-12-11.4` sends the
header). Both settings routes also report the running `build` since `2026-12-11.5`, and the Ads
tab makes that same cross-origin request itself: a red line naming the reason, or a green line
confirming visitors can read it, with **Re-check now** so a redeploy is verified in one press. Each slot **reserves its height**, so ads
never shift the layout, and with ads off (the default) nothing at all is rendered. The dashboard
stays ad-free **and carries no analytics tag at all** — the build deletes the Google Tag block from
the dashboard document, so it is the one page that loads with no third-party script of any kind
([docs/google-search-console.md](docs/google-search-console.md) §2b). Ads are limited
to 20 KB per slot and shown in video pages in both modes.

**Saved is not the same as running.** A slot that holds whitespace counts as holding code, which is
how a panel can read "on" while the network's dashboard reads "no fill" — pasting a network's
`atOptions` config without its `<script src=…>` loader looks like a saved ad and injects text nobody
requested. Both the dashboard and `/ads` therefore classify what each slot actually holds — empty,
text, markup that loads nothing, code that runs — and name the likely mistake:

```
Ads ON · preview OFF · popunder arms per page change
⚠ Saved but cannot serve: native — the network's config object without its <script>
Slots that will serve: —
```

The same rules are read from both sides of the paste (`describeAdCode` in `src/lib/adcode.ts` and
in `worker/worker.js`), and a build check runs the two against thirteen vectors so a future edit
cannot make the dashboard optimistic again.

**The save is encoded, the storage is not.** The dashboard sends the ad patch to the Worker
base64-encoded (`ads_b64`), because a POST body holding `<script src="…">` is exactly what a
web-application firewall intercepts — and an intercepted request never reaches the Worker, so the
box keeps showing a paste that was never stored while a plain-text save in the same box succeeds.
Nothing about what visitors receive changes: `GET /api/settings` serves the code exactly as pasted,
and the dashboard's verify-after-write still compares the stored bytes.

**A box is not a save, and the panel says so out loud.** Every count on the Ads tab used to be read
from the draft in the browser, so a paste that never arrived looked identical to a paste that did.
The tab now carries a separate line written only from the Worker's answer — **On the site right
now: no ad code is saved at all, so a visitor sees no banner anywhere** — plus
`adsUpdatedAt` (when a save last landed, `never` if none ever did) and `adsReceipt` (which slots
that save carried and how many characters each had **on arrival**). Those three turn "my dashboard
looks full" into a diagnosis: a slot that arrived with 0 characters is a request that lost its body
in transit, a slot missing from the receipt was never sent, and `never` means the save is not
reaching this Worker at all. **Show what is stored** replaces the boxes with the Worker's answer so
the two can be compared by eye. All of it is on the public `GET /api/settings`, so it is checkable
with a plain fetch and no admin token.

**The answer to a save is a read-back, and the Worker signs its own name.** `writeAds` now reads
`cfg:ads` after writing it: if storage hands back a different length than the patch carried, the save
comes back as an error instead of a green tick — an echo of the object the write built is what made
"it says saved today" worthless. `adsUpdatedAt`, `adsReceipt` and the last five saves (`adsLog`) live
**inside the same `cfg:ads` key** as the code (underscore fields, stripped before a visitor sees them),
so answering any of it costs no extra KV read on a route every page view asks. And `GET /api/settings`
prints its own `host`, which the Ads tab repeats as **Talking to <address>** — because the actual
ending of this story was two deployments running the same build with different contents, and while the
only number on screen was a build stamp, no screenshot could tell them apart.

**What the site is serving is counted, not quoted.** `GET /api/settings` also answers
`adsServe: { filled, live, verdicts: {<slot>: {chars, scripts, runs, filled, kind}} }` — the same
`adSlotState` pass the page itself renders from, so the numbers describe the visitor's page. This
exists because of how the story above ended: the ad code was on the site the whole time, and the
diagnosis said otherwise, because the tags were read through a tool that quietly turns `<script>`
into whitespace. Integers survive every copy, paste, log, cache and text reader; markup does not. So
the Ads tab quotes the Worker's counts (**your Worker counts 205 characters**) instead of trusting
its own textareas, and when the Worker counts scripts that the page was never given, the panel says
the code is on the site and the text was lost between there and this screen — which is a lost copy,
not a lost paste, and never a reason to save again.

And a slot whose content is **JavaScript with no wrapper is not rendered at all**. `AdSlot`
injects with `innerHTML`, which turns plain text into page text: an `atOptions` object pasted on
its own used to print `atOptions = { 'key' : '4011…', 'format' : 'iframe', … };` inside the ad box,
and the same mistake in the global-script slot landed at the bottom of every page. An empty box is
a missing advert, which is honest; printed source code is a broken site, which a visitor (or a
network's quality review) reads as one. Preview mode labels that state as *js without its script*
rather than drawing an outline that says "on".

#### ads.txt

`public/ads.txt` is published at the site root for networks that ask for it. It ships **with no
active rows** on purpose: an ads.txt line authorises a seller, so a placeholder would misreport who
may sell this inventory, and a bad file is worse than none. Add one line per seller in the Ads tab
(or edit the file) when a network asks:

```
google.com, pub-0000000000000000, DIRECT, f08c47fec0942fa0   # domain, publisher-id, type[, cert-id]
```

It is inert to the site — nothing reads it — and it changes nothing about the three ways you can
serve ads today (a `<script>` tag, an HTML block, or a direct link). Build checks assert it parses,
that no template placeholder survives into it, and that it stays a static file the Functions
boundary does not swallow.

Two switches stack: the global one plus a **per-slot enable** — a slot renders only when both are
on and it holds code (hide one network without touching the others; toggling is instant, like the
global switch). **Slot preview outlines** replaces live ads on the whole site with dashed boxes
labelled per slot (`on` / `off` / `empty`) so you can check placement while deciding — no ad code
executes while previewing. Both settings live in the same KV blob as the code and reach the site
through `/api/settings`, so nothing needs a rebuild.

> Ads are third-party code on your pages: only paste tags from networks you trust, and check what
> they do to load time. Adult traffic is rejected by most mainstream networks, so test the offer
> link from the same country as your visitors.

Switch it from the bot (`/mode`) or from the dashboard (`/admin/`) — see
[docs/telegram-bot-setup.md](docs/telegram-bot-setup.md).

### How search engines still index every video

Discovery never depends on internal links, in either mode:

- `sitemap.xml` lists **every** video page with `<lastmod>` = the date it was added. It is
  generated at build time from the catalogue plus the bot feed, so it changes when videos are
  added or removed.
- `robots.txt` is `User-agent: *` / `Allow: /` / `Disallow: /admin` / a `Noindex:` line per app
  view mode / `Disallow: /*?*` / `Sitemap: …/sitemap.xml` — the public catalogue is fully open, the
  admin console is kept out of the index, and crawlers get exactly the same HTML visitors get (no
  cloaking). The parameter rule is there because Google invents query-string variants once it finds
  one, and every real page on this site is a clean path.
- **The app's view modes are labelled, not left to be discovered.** `/explore`, `/shorts`,
  `/trending`, `/results`, `/library`, `/channel/…` have no file: the host answers them with the
  catalogue document, whose canonical says "the home page". `dist/_headers` (generated from
  `SHELL_ROUTES` in `scripts/seo.mjs`) sends `X-Robots-Tag: noindex, follow` for exactly those
  paths — a header is the only instrument that can tell them apart from `/`, because they are the
  same bytes — and `functions/_middleware.ts` stamps the same list on the responses it builds
  itself. Without it, ten duplicate URLs per deploy sit in Search Console as *Discovered –
  currently not indexed* and eat the crawl budget the clips need.
- **The pre-mount paint.** The build writes real headings and links *inside*
  `<div id="root">` for crawlers, and the browser paints that before React can replace
  it — so it is written in the app's own classes, and `index.html` carries an inline
  rule painting the theme's light and dark surfaces before the stylesheet arrives.
  Without both, every page opens with a few hundred milliseconds of browser-default
  markup on a white background: what looks like raw HTML flashing. `npm run verify`
  checks that every class those blocks use exists in the shipped CSS, that the class
  strings still match the components they were copied from, and that the paint literals
  still match `src/index.css`.
- Every clip's canonical page — `/<id>`-and-title at **`/watch/<id>/<slug>/`** — is a real static
  file with its own `<title>`, meta description, `<meta name="robots" content="index, follow">`,
  canonical URL, Open Graph + Twitter cards (`summary_large_image`) and a schema.org `VideoObject`
  block (`name`, `description`, `thumbnailUrl`, `uploadDate`, `contentUrl`/`embedUrl`, `duration`).
  The words in the URL are the words in the title tag, the JSON-LD and the sitemap entry, produced
  by one `videoSlug`/`slugify` pair that `verify.mjs` pins against the same vectors.
- `/v/<id>/` is built too and answers 200, because links already sent in Telegram point at it. It is
  an **alias**: the same head, `rel=canonical` pointing at the watch URL, and no sitemap entry — two
  addresses, one document.
- **A clip whose title says nothing is not advertised.** `sitemapPlan()` in `scripts/seo.mjs`
  withholds a clip from `sitemap.xml` when its title is a placeholder (`Telegram video`), a filename
  (`IMG 5365`), digits (`4`), symbols only, or a repeat of another clip's caption — and
  `buildHead()` marks that page `noindex, follow` instead, while keeping every Open Graph tag (a
  chat card is not a search result). The rule is the mirror of `src/lib/captions.ts`, which is what
  the dashboard's **Needs a caption** filter reads, so the build log, the chip and the sitemap all
  count the same clips. The page is still live for anyone holding the link; caption it, rebuild, and
  it is back in the sitemap. That is the whole point: a sitemap is a promise about quality, and 28
  `<loc>` entries that all read `Telegram video` is how a sitemap starts being ignored.
- The 404 shell and `/admin/` are `noindex` (still `follow`), and
  `/admin` is also disallowed in `robots.txt`; a `/v/<id>/` URL that no video owns answers a
  real `404` instead of a soft one.

New videos appear on their own URL immediately; they enter `sitemap.xml` after the next build,
which the dashboard's **Rebuild site** button triggers — or which happens **by itself**: with a
rebuild target configured on the Worker (`GITHUB_TOKEN`/`GITHUB_REPO` for GitHub Pages,
`CLOUDFLARE_BUILD_HOOK` for a Cloudflare Pages build hook — either or both), every
publish/unpublish/repair dispatches one debounced rebuild; a nightly workflow covers the GitHub
copy on quiet days, and on Cloudflare Pages a fresh video is indexable within the minute
regardless (the middleware builds its head from the live feed). `VITE_GOOGLE_SITE_VERIFICATION`
adds the Search Console meta tag to every page; the Bing Webmaster Tools token (`msvalidate.01`)
is instead a literal line in `index.html`, which every built page inherits — a token kept in a
dashboard variable is simply absent from any deploy where nobody set it.
Full guide: [docs/google-search-console.md](docs/google-search-console.md).

Bing and the other IndexNow engines (Yandex, Seznam, Naver) do not wait for the sitemap. Publishing
or deleting a clip POSTs the changed URLs to `api.indexnow.org`, debounced into one request per
burst, and the same dispatch runs on the admin routes — so a clip that went live at 21:04 is queued
for crawling tonight instead of whenever a crawler next thinks to check. The whole mechanism rests on
one public file: the build publishes the 32-hex-digit key at the host root (`dist/<key>.txt`, written
by `prerender.mjs`, served as a static asset because `public/_routes.json` excludes `/*.txt`), and a
missing or mismatched file means every submission is answered `403` with nothing wrong visible in the
app. Hence `verify` pins the file's existence, its exact body, and that the Worker and the build agree
on one key; `/health` ends with `indexnow ok|missing|mismatch|off`; and `/indexnow test <id>` in the bot
quotes the engine's answer for one clip. The key is committed rather than secret on purpose — ownership
is proved by publishing it, so it buys an attacker nothing but crawl-quota spend on your own host.
Guide: [docs/bing-indexnow.md](docs/bing-indexnow.md).

## Telegram bot publishing (optional)

Forward a video to a Telegram bot and it appears on the site for everyone — including videos
from private chats/channels that the public embed cannot reach. A tiny Cloudflare Worker
(`worker/worker.js`) receives the bot's updates, stores only Telegram file IDs in KV, publishes
a JSON feed at `/api/videos` (no per-clip view counts — see
[View counting](#view-counting-off-by-default)), and proxies
playback/thumbnails so the bot token never reaches the browser. Three layers sit in front of a
catalogue read, documented in
[the walkthrough](docs/cloudflare-setup-walkthrough.md#the-public-feed-three-caches-and-why-each-one-exists):
the catalogue is cached as **one** KV key (`snap:v1`), each Worker instance memoizes the assembled
feed for 60 s (`FEED_MEMO_MS`), and `GET /api/videos` is also stored in Cloudflare's edge cache
under a single query-less key (`FEED_EDGE_CACHE`, `FEED_EDGE_TTL_SEC`; a no-op on
`*.workers.dev`, which is why the first two layers stay). A publish, rename or delete moves all
of them as far as it can; where it cannot (another data centre), the 60 s TTL is the bound.
The same proxy also serves scraped external `.mp4`s and posters, which is what makes
hotlink-protecting blogs (the
"broken link when I press play" case) play normally. The public feed hands out **only** the
proxied URL for `.mp4` records — the source blog's raw link is never published to visitors (it
lives in the Worker's KV and the admin API, which are the owner's pages), so there is nothing on
the site for a scraper to copy. Index writes are verified and retried, and
the dashboard's self-heal pass re-indexes any record that was ever stored but never listed — so a
video the bot confirmed as published can no longer quietly vanish. That pass is throttled (see
[docs/cloudflare-setup-walkthrough.md](docs/cloudflare-setup-walkthrough.md#how-often-the-self-heal-runs)):
it runs on the first dashboard open after `HEAL_MINUTES`, at once when the index disagrees with the
snapshot, and at once when you press **Refresh**. The site merges that feed into
the catalogue when the build-time variable `VITE_TELEGRAM_FEED_URL` is set (GitHub repo variable
for Pages deploys, or `.env.local` — see `.env.example`); unset, the site is unchanged. One-time
setup (~10 minutes, all free) is documented step-by-step in
[docs/telegram-bot-setup.md](docs/telegram-bot-setup.md).

What the bot does:

| Feature | How |
| --- | --- |
| Publish a forwarded video | **Held for your ✅, never auto-published.** **The caption is a sheet, read by what each line says: line 1 = title, the line naming a category = the category (line 2 or line 3, blank lines and `Mastur**`-style censoring both forgiven), the short lines after it = tags, the rest = your description, published word for word** — 3 lines is a complete sheet, and a caption in which no line names a real category is reported instead of guessed. `#hashtags` anywhere in the caption still work the old way, and an upload with no caption at all is *asked* for one (in one message, not three questions). A Workers AI agent writes a description and tags fresh per video as a suggestion on the card ([details](docs/ai-caption-agent.md)); `UPLOAD_REVIEW=off` restores instant publishing |
| **Auto category placement** | A post without a category hashtag lands in the category that currently holds the **fewest** videos — untagged uploads (bot forwards and channel posts alike) spread themselves evenly across the browse rows instead of all defaulting to one; an explicit `#Category` always wins, and the reply shows where each video went |
| **Scrape a link into drafts** | Paste a URL: the Worker reads title, poster, description, duration, playable embed and category — and every video on a gallery page (up to 24). A page link that hides its file gets rescued: JS-player configs (including JSON-escaped ones), `data-src` lazy-loaders, percent-encoded iframe redirects and plain DOWNLOAD anchors resolve to the real `.mp4`; WordPress blogs that obfuscate their pages are read through the public REST API for the file and the real poster. Watch links on tubes with stable embeds (eporner, iceporn) and VideoPress/WordPress.com players convert to their `/embed/` player even when the page can't be read at all — and the embed page is then fetched to decorate the draft with the tube's poster and duration; anything still page-only gets its player `<iframe>` chased and scraped once for the file inside. Scraped `.mp4`s and their posters then **play through the Worker** (`stream.mp4` / `thumb.jpg` with a browser UA and the source site's Referer), so a hotlink-blocking CDN can't leave the play button dead. Re-pasting a link **repairs existing listings in place** (a page-only record gets its playable source, a poster-less one gets its poster) instead of dead-ending on a duplicate. A pasted single-post page always imports **that post**: its download link beats sidebar/logo anchors, brand-name titles are stripped (“Headline – SiteName” → “Headline”, and if the page only ever says “SiteName”, the permalink slug becomes the title). On `t.me` post links, duration and media aspect come from the post widget itself, and portrait uploads get portrait cards. Source URLs already on the site come back as duplicates instead of new drafts |
| **Review before publishing** | One card for everything that waits — uploads, channel posts, scraped drafts — with ✅ Publish · ✏️ Caption · 🏷 Tags · 📂 Category · ❌ Discard; galleries get Publish all / Review each / Cancel all, and `/pending` has one **Publish all** for the whole queue. Nothing is public until you confirm, and publishing keeps the id the clip was given at upload, so a `/v/<id>/` link never moves |
| **Rename** | `/rename <id> <title>`, or ✏️ Rename in the list |
| **Full list + delete** | `/videos` pages through every published video (5 per page) with Rename/Delete buttons; delete asks for confirmation |
| Drafts | `/pending` to see what is waiting (uploads included) and publish it from the bot; the same clips sit in the dashboard's **Drafts** tab with title, description, tags and category editable there; unreviewed drafts expire after 7 days and are never published on a timer |
| **Channel auto-post** | Make the bot an admin of a channel, list its id in `ALLOWED_CHANNEL_IDS` (with or without the `-100` prefix) and every video posted there arrives as a draft for your ✅ — caption line 1 as the title, the card DM'd to you instead of the channel, no duplicate re-posts, private channels included (`UPLOAD_REVIEW=off` restores the old instant auto-post); an unlisted channel just earns the owner a DM with the exact id to add |
| **Commands & menu** | `/help` (or `/menu`) prints the guide, and the bot registers its own Telegram slash-menu once a day — no BotFather setup. `/admin` links to the web dashboard (set `SITE_URL` for the real address) |
| **Switch site mode** | `/mode` — public catalogue ⇄ direct links only, applied live |
| **Admin dashboard** | `/admin/` does the same jobs in a web page, and more: mode switch, home-page redirect, ad slots (per-slot enable + preview outlines), search/filter/sort, bulk delete/recategorise, bulk link scraping, review/publish drafts, rebuild the site. Works in **both** modes |

### View counting (off by default)

**Real counting is switched off.** A counted view costs KV *writes* — measured at 4 reads
+ 3 writes per new viewer-session — and the free plan's **1,000 writes/day** is the whole
budget, so a few hundred visitors could spend a day's quota on a number nobody was waiting for
while the bot had nothing left to publish with. `POST /api/videos/:id/view` now answers
`{ counted: false, counting: false }` without reading a single counter, and the site stops sending the
request at all once `/api/settings` says so (`count_views`).

Turn it on when you actually want the numbers, either way:

- **dashboard → the *Views today* card → "Turn view counting on"** (stored at `cfg:views`);
- **Worker variable `COUNT_VIEWS=on`** — wins over the stored switch.

Two more switches live in the same places, and both exist because the free plan is the boundary:

- **dashboard → *Link this domain*** (KV key `cfg:site`): records the origin the bot should link to, so a
  domain move stops being a silent breakage. The `SITE_URL` variable always overrides it (and then the key is
  never read), `/health` prints which one is in use, and `cfg:site` is memoized per instance for 60 s so the
  dashboard cannot turn a page open into a KV read;
- **dashboard → *Feed cache* → "Check the cache"**: two public feed requests (one `?fresh=1`, one normal) and it
  reads back `X-Feed-Cache` / `X-Edge-Cache`. Whether Cloudflare's edge cache holds on a `*.workers.dev`
  hostname is not knowable from this repository; this is where it is known. No token, no KV beyond what the
  request would have cost anyway.

With counting on, the machinery is the original one: every video page (`/watch/…` and its `/v/<id>/` alias, in both modes,
and the catalogue's `/watch/:id`) posts once per load with a random browser-session id
(sessionStorage, nothing identifying), the Worker dedupes per video per session with a 24 h marker
(`view:<id>:<hash>`), the counter lives at `views:<id>`, ships in the feed as `views`, and the
daily buckets (`vday:<lagos-date>`, 7-day self-expiring) drive the card. The Videos tab sorts by
views/newest/title and totals them (`viewsTotal`); deleting a video clears its counter.

With counting off, a clip that was never counted shows **no number at all** ' cards, shorts,
rows, the watch page and search results all drop the chip, and Trending/Explore fall back to
newest-first and say so in their own subtitle. Until `2026-12-11.2` that gap was filled by
`deriveViews()` in `src/lib/stats.ts`: a hash of the video id, turned into an audience size
between 100 and ~100K and ramped up over two days. It was the only reason a catalogue of 256
unmeasured clips looked busy, and it is deleted rather than hidden ' a fabricated number on a
page Google indexes is a different kind of bug from an empty one. The public feed also stopped
reading counters entirely: since `2026-12-11.1` `handleFeed` touches no `views:*` key at all,
**even with counting on** (it was one KV read per clip per un-memoized request
— 5,002 reads at a full window). Real counts stay where they are useful: the counters keep
being written, `/api/admin/videos` still reports them, and `viewsTotal` still totals them. The
dashboard says *View counting is off* rather than showing a zero that looks like a bad day.
The card's 60 s poll also stops while counting is off — a meter that cannot move is not worth
reading.

Scraped videos are link-only: the Worker stores the source URL and metadata, never the file,
and the site plays them through its usual shielded player. Telegram bots can only fetch files
up to 20 MB, so larger files still go through public `t.me` links or a scraped embed URL — the
bot keeps no permanent copy of an oversized upload, it holds a five-minute note about it
("why not") and KV then deletes it on its own.
Note that some sites block server-side requests (403 / JavaScript challenge); the bot reports
that and suggests pasting the direct embed link instead.

### Advanced management (dashboard)

Everything below lives in the `/admin/` dashboard and the Worker's KV — runtime settings, never
baked into the build, so none of it needs a rebuild:

- **Manual embeds (no scrape)** — the *Add from link* tab's *Add embed video* form takes a
  third-party host's embed URL (`…/e/VIDEO_ID`, e.g. Streamtape or Doodstream) with the owner's
  own SEO title, description, categories and tags (`POST /api/admin/drafts/manual`, capability
  `manual-embed`). The Worker never fetches the host page and copies nothing from it; the URL is
  stored only as the click-shielded iframe source, so the video plays on the site with no redirect
  and no clickable source link. Add as a review draft, or publish in the same call.
- **Bulk link scraping** — the *Add from link* tab takes a multi-line list (up to 20 URLs, or a
  single gallery URL) and scrapes them one after another through the same `/api/admin/scrape`
  endpoint the bot uses. Each URL gets its own status as the run goes: `queued → scraping →`
  `scraped · N` / `blocked` (page refused us) / `duplicate` (its source is already published or
  drafted — the Worker reports the count). Private Telegram links (`t.me/c/…`, `t.me/+…`,
  `t.me/joinchat/…`) are refused on the spot — by the panel before any call and by the Worker
  before any fetch — with the way round: make the channel public, RE-COPY the post link (old
  `/c/` links stay member-only afterwards) and paste that; it also sidesteps the bot's 20 MB
  file cap, since a post link never passes the file through the bot.
  When the run finishes: **Publish all**, **Review each**
  (jumps to Drafts) or **Discard batch** (only the drafts this run created).
- **The catalogue is a window, not the whole store** — `MAX_INDEX = 5000` ids live in the
  KV key `idx`; every published clip stays as its own `v:<id>` record, and a new publish
  evicts the oldest from the window. 5,000 was the owner's choice (2026-12-10) over a cap that
  silently hides published clips; it costs feed weight (~600 bytes per clip, so a full window
  is a ~3 MB `/api/videos`) and, on `/browse/<category>`, a grid that renders every card it is
  given — card images are `loading="lazy"`, so that is DOM weight, not requests. It costs no extra
  KV operations: the whole window is one snapshot read. A self-heal pass (`reconcileIndex`, run when the
  dashboard opens) rebuilds that list from the records if it is ever lost or shortened:
  it walks **every** page of the KV listing (1,000 keys a page), treats a read *error* as
  "unknown" rather than "deleted", refuses any rewrite that would drop more than
  `max(25, 10 %)` of the index in one pass, and adopts newest-first. — up to
  `ADOPTION_READ_BUDGET = 10_000` record reads per pass, enough to rebuild a full 5,000-clip
  window in one dashboard open. That pass is the
  reason a lost `idx` is recoverable instead of fatal.
- **What your own actions cost in KV** — `GET /api/admin/kv-stats` reports the KV
  operations this Worker instance has done since it started, split per route and sorted by the
  biggest spender; the counter lives in memory, so asking costs no KV operation at all. Read it
  after a session of dashboard work and you know which route to look at. It is per instance, not
  account-wide — the account meter is Cloudflare's (Workers KV — Metrics) and it rolls at
  00:00 UTC, so a 50% warning today does not reset when you redeploy.
- **Bulk video management** — the *Videos* tab has search, a category filter and sorting
  (most views / newest / title A–Z), pagination, and checkbox selection with a bulk bar: delete
  many at once or recategorise the selection (`POST /api/admin/videos/bulk-delete` and
  `…/videos/bulk-patch`, one call per 200 ids). **A save refreshes nothing**: the row is patched
  from the reply the Worker already sends (`video`, and `videos` on bulk calls), so the cost of
  editing is constant in catalogue size — 15 renames are ~30 KV operations whether you hold
  256 clips or 5,000. The Worker still answers a full list from one cached key (`snap:v1`,
  ~6 operations instead of ~905), and re-reading the catalogue is now a **Refresh** button in
  the Videos header — use it after posting from Telegram or a rebuild. See
  [View counting (off by default)](#view-counting-off-by-default).
  Every row shows
  the thumbnail, view count,
  added date, per-row category/rename/delete, plus **copy link** (the canonical `/watch/<id>/<slug>/` URL) and
  **open page**.
- **Ads, per slot** — each slot has its own enable next to the global toggle, and a preview mode
  outlines every slot on the live site without running third-party code (see [Ads](#ads)).
- **Views** — per-video counters in KV surfaced in the feed, the admin API and the Videos tab,
  with a total (see [View counting](#view-counting)).
- **No infinite spinners, no dashboard bounce** — every dashboard call to the Worker runs under a
  deadline (15 s, 30 s for scrapes) and page-level settings reads are cut off after 2 s, so a
  Worker that accepts the connection but never answers produces a one-line actionable error
  instead of a page stuck on "Checking…"; the message names what to check: the Worker's `/health`
  and the Pages build variable `VITE_TELEGRAM_FEED_URL`. Independently, `/admin` and `/admin/`
  are served as a plain `200` by the middleware before anything is fetched: the dashboard never
  sees a redirect — not even Pages' permanent trailing-slash `308`, which a browser that cached
  an older one would otherwise replay forever without touching the network.
- **Version tolerance** — the dashboard normalises settings/videos/drafts responses (missing
  `ads`, `slots`, `views`, `total`, `drafts` all get their defaults) so a Worker deployed from an
  older commit can't crash it: features the old Worker lacks show defaults instead of an error
  page, and a banner names the missing fields up front. Saves are **verified by read-back**: a
  toggle that the old Worker silently ignores now fails loudly ("The Worker did not save the site
  mode…") instead of flipping back on the next refresh. Redeploy the Worker to actually use them.

## Screens

| Route | Description |
| --- | --- |
| `/` | Home feed: latest videos, your videos (if any), and the twelve fullest adult categories with counts. The catalogue grids (home, browse, related) rotate through a deterministic reshuffle every 2 minutes — inside a window every visitor and every open tab sees the same order, then it flips for everyone at once, so old clips keep resurfacing; Trending and Explore keep their own rankings |
| `/browse/:category` | Adult category feed (`POV`, `MILF`, `Big Tits`, `Blowjob`, …; matched by category or tag) |
| `/explore` | **Every** category the vocabulary holds — the bottom bar labels this tab "Categories", so it is the whole index, as small tiles with real clip counts — plus the discovery rows |
| `/trending` | Videos sorted by view count |
| `/subscriptions` | Subscribed channels + their uploads (subscribe/unsubscribe works) |
| `/library` | History / Watch later / Liked shortcuts + videos you added |
| `/history`, `/watch-later`, `/liked` | Collections, all persisted |
| `/results?q=…` | Search across adult videos, channels, categories and tags |
| `/watch/:id` | Player, like/save/share, expandable description, "Up next" rail. Capture-deterred: no native download button or PiP, right-click save disabled, the player blanks while the tab is unfocused, print-to-PDF renders black, and no raw file URL is ever shown under the video |

### One category list

`CATEGORIES` in `src/data/seed.ts` is the site's category vocabulary, and `categoryIndex()` in the same
file is the only list any surface walks: the sticky chip bar, `/explore`, the home grid and the sidebar
drawer all read it, busiest row first. Nothing may keep a copy of its own. Four copies used to exist
(fourteen tiles, twelve cards, eight sidebar links, each hand-written when the list was shorter), and
every one of them fell behind the vocabulary — so thirteen rows, including Anal, Webcam, Toys, Threesome,
Ebony, ASMR, Mature, Big Dick, Cumshot, Hotwife, Lesbian, Interracial and Creampie, sat on the feed, in
the bot and in the sitemap while the page labelled "Categories" never mentioned them. `npm run verify`
now fails a build where a component names categories itself, where the index is shorter than the
vocabulary, or where a row has no icon and gradient in `src/lib/categoryMeta.ts`. A row nobody has
tagged yet still appears, last, and says "no clips yet": a category the owner adds is on the site from
the moment it ships, which is also what the thin-row rule in `functions/_middleware.ts` assumes.

### A category save is verified, not assumed

The Worker is deployed by pasting `worker/worker.js` into the Cloudflare dashboard, so the code the
site talks to can be older than the code in this repository — and an old Worker answers `200 OK` to a
field it has never heard of. That is what made category edits look broken: the dashboard posted
`categories`, the Worker stored only `category`, the chips looked right for the length of the tab, and
a reload returned the clip to its single old row.

So the dashboard checks the echo instead of the status. `assertCategoriesSaved()` in
`src/lib/admin.ts` compares the browse rows the Worker returned with the rows that were asked for — on
a published clip and on a draft — and a mismatch is reported as a failed save that names the Worker's
own build (`/api/admin/settings` reports it, `GET /health` prints it, and `WORKER_CAPABILITIES` is
`video-categories` + `bulk-add-categories`). Bulk **Add to** does the same over the echoed records, and
the Videos tab shows a warning above the list the moment the connected Worker stops reporting the
capability. The remedy is one sentence: paste `worker/worker.js`, press Deploy.

`WORKER_BUILD` is now `2026-12-16.1`, bumped for exactly this reason. Multi-category shipped in the
previous build without the stamp moving, so `/health` could not tell a fresh paste from a stale one, and
the one check that would have caught it — stamp versus the last commit touching `worker.js` — is skipped
on a shallow checkout, which is every CI container and this sandbox. Two checks now need no git history:
the capabilities named in `worker/worker.js` must also be named by `src/lib/admin.ts`, and the stamp must
be at least `2026-12-16.1`.

There are no accounts, profiles or comment sections: nothing requires a login, and channel
names are attribution metadata only (`/channel/:id` routes do not exist). Videos you add are
stored unattributed in your own browser.
| `*` | 404 |

## Project structure

```
public/
  avatars/       channel avatars (SVG)
  thumbnails/    seeded video thumbnails
  logo.png       the owner's brand banner, on transparency (header, age gate, site card)
  logo-mark.png  the figure alone, square — the header at phone width
  favicon-32.png apple-touch-icon.png  the figure on a black tile, for tabs and home screens
  favicon.svg    the previous mark; still published so an old bookmark resolves, but nothing links it
  og-cover.jpg   the card a chat app shows for the home page (embeds logo.png)
scripts/brand/
  amateurbae-logo.png  the master artwork the four files above are cut from (npm run logo-assets)
src/
  components/    Header, Sidebar, CategoryBar, VideoCard/Grid/Row, CreateModal, AgeGate, ThemeToggle, KebabMenu…
  data/seed.ts   POV Central (attribution metadata only), the 13-video catalogue, adult categories (ad arrays are empty)
  lib/store.tsx  React context store persisted to localStorage
  lib/theme.tsx  light/dark theme provider (localStorage + prefers-color-scheme)
  lib/age.ts     18+ acceptance flag and hook
  lib/avatars.ts  generated uploader avatars (data-URI SVG, see below)
  lib/video.ts   URL parsing (YouTube/Vimeo/Telegram posts/direct files), view + duration formatting
  lib/hooks.ts   click-outside, escape, page title
  lib/settings.tsx site mode context (reads /api/settings, 5-minute refresh)
  lib/admin.ts   typed client for the Worker's admin API (token in sessionStorage)
  lib/site.ts    canonical site URL, deployment base path
  lib/meta.ts    per-video <title>/description/Open Graph/VideoObject data
  Root.tsx       one BrowserRouter: /v/<id>/ alias, /admin/, and the app's own route table
  pages/         one component per route (DirectVideoPage, AdminPage, NotFoundPage…)
scripts/
  prerender.mjs       static /watch/<id>/<slug>/ + /v/<id>/ pages, sitemap.xml, robots.txt,
                      _headers (X-Robots-Tag for the app's view modes), 404 shell,
                      and the IndexNow key file the engines read to accept submissions
                      written in the app’s own classes (STATIC in seo.mjs) — see “the pre-mount paint”
  verify.mjs          checks the built HTML against the indexing rules
  verify:dom          mounts the app in jsdom (needs `npm i --no-save jsdom`)
functions/_middleware.ts  Pages middleware: direct-mode 302, new-video fallback
worker/               Cloudflare Worker: Telegram bot, feed, drafts, admin API, mode, redirect, ads
```

## Troubleshooting: black screen

A completely black page means the HTML loaded but the JavaScript crashed or never ran — the body
is dark and `<div id="root">` is empty. Check, in this order:

1. **Console** (`F12` → Console, reload). A red `Cannot destructure property 'basename' … as it is null`
   means a router link was rendered outside a router — that gate/wordmark bug is fixed, but the same
   class of error blanks the page. Any other red line is the cause.
2. **View source** (`Ctrl/⌘ + U`) → look at `<base href="…">`. It must match the deployment path:
   `/` on a domain root (Cloudflare Pages, Vercel), `/<repo>/` on GitHub Pages. A wrong base makes
   every asset 404 and the page stays blank.
3. **Asset 404**: copy the `assets/index-….js` name from the source and open it directly. A 404 means
   the HTML is stale — hard reload (`Ctrl+Shift+R`) or a private window.
4. **Age gate**: the 18+ interstitial renders on a first visit to any new domain. If the gate itself
   throws, nothing paints — `npm run verify:bundle` covers exactly that scenario.
5. `npm run verify:bundle` locally reproduces the visitor experience against the real build.

## Notes

- The UI is fully responsive: 4-column feed at ≥1168 px, 3/2/1 columns below, off-canvas sidebar on
  mobile, and the watch page switches to a side rail at ≥1184 px.
- There are no ad or demo videos: the seeded catalogue contains only the 13 curated link-only
  videos in `SEED_VIDEOS` — 3 POV embeds, 3 Homemade embeds, 1 Homemade Telegram post, 3 Mzansi listings and 3 DarkNaija listings
  (`RECOMMENDED_ADS`/`TRENDING_ADS` are empty arrays).
- Inter is bundled locally via `@fontsource-variable/inter`, so no external font request is needed.
- **Theming.** Light and dark are both supported. Components never carry `dark:` variants or raw hex:
  they use the semantic tokens in `src/index.css` (`surface`, `panel`, `raise`, `sunken`, `field`, `line`,
  `ink`, `body`, `muted`, `faint`, `action`/`on-action`), and `.dark` overrides those variables on `<html>`.
  Toggling is therefore one class, and any new component is themed automatically by using a token.
  The choice persists in `afterdark.theme.v1`; while nothing is stored the app follows
  `prefers-color-scheme` live. A blocking script in `index.html` applies the class before first paint,
  so a reload never flashes white.
- **Age gate.** `<AgeGate>` in `main.tsx` renders nothing of the site — not the header, not a single
  thumbnail — until the visitor confirms they are 18+. Acceptance is stored as `afterdark.age.v1=yes`
  in localStorage (no account, no server call); "I am under 18" shows a refusal screen instead. The gate
  also carries a theme toggle, since it is the first screen visitors see.
- **Channels = uploaders.** Every listing is attributed to a channel, and a channel
  *is* the uploader: a name, one face from the avatar pool, a verified flag and a
  **fake** subscriber count. `src/data/seed.ts` carries a roster of **100** names, four per
  browse category (`POV Central` / `Her Lens POV` / `Lens Loaded POV` / `First Person Files`
  for POV), and `selectChannelRoster(poolSize)` keeps live only as many as the avatar pool
  can fund without two channels sharing a face: 2 per category from 50 faces, 3 from 75, all 4
  from 100. The pool is therefore the single dial — raising `UPLOADER_AVATAR_COUNT` grows the
  uploader roster with it, and a pool too small for the next tier keeps the current tier instead
  of duplicating faces. Crossing a tier does re-shuffle which sibling channel a video hashes
  onto (same category, different uploader). `channelForVideo(video)` in
  `src/lib/uploader.ts` does the assignment: an explicitly attributed video keeps its
  channel, while uploads and Telegram imports (`channelId: ''`) are spread across the
  *whole live roster*, chosen by hashing the video id over every channel. A hashtag-less
  bot import no longer concentrates on two channels — measured across 5 000 bot-style
  ids, all 50 channels receive uploads (busiest holds 2.4 %, spread min 69 / max 122).
  The pairing is stable across reloads and identical on every device, and nothing is
  stored. An import with no declared category inherits its uploader's niche; a declared
  one is kept. View counts (`src/lib/stats.ts`) are derived per video id: a log-uniform
  ceiling ramped from 18 % to 100 % over two days, nothing stored, so counts age on their
  own and match across devices. Subscriber counts are log-uniform (~2K–~800K, floored so
  no channel looks dead) and are invented, like the performers: no number here is real
  and none should be quoted as one. `faceForVideo(video)` returns the channel's face, so all
  uploads from one channel look like the same uploader; the per-video `avatar` field
  overrides it when you need to pin a specific face. Cards and rows show
  `name · subscribers`; the watch page, subscriptions rail and search results all read the
  same resolver. (There is no notifications menu: with no account and no server-side feed, a
  bell would only ever show invented rows — see the comment in `src/components/Header.tsx`.)
  Each channel has a page — `/channel/:id`, reachable by
  clicking any uploader name or face, plus the sidebar subscriptions, the subscriptions rail
  and search results — listing every video attributed to it (`videosForChannel`). There are
  still no visitor accounts.
  To rename or re-scope a channel, edit `CHANNEL_ROSTER` — ids are slugs of the names, and
  `pov-central` is the one id the code special-cases. Names beyond the live tier stay dormant
  until the pool is big enough for them.

- **Uploader avatars.** Every video shows a distinct avatar in the feed, the row list
  and the watch page. The pool is `public/avatars/uploader-01.jpg` … `uploader-63.jpg`:
  **AI-generated synthetic portraits** — they are not photographs of any real person, and no
  real likeness is attached to any listing. They are clothed, non-sexual headshots of adult
  women, sized 192×192 (~5–9 kB each, 572 kB for all 63) because they render at 20–40 px.
  `avatarFor(video.id)` hashes the id into the pool, so uploads acquire an avatar automatically
  with no configuration and the same video always shows the same face on every device.
  Seeded catalogue entries pin an explicit `avatar` in `data/seed.ts` so the demo feed shows
  four different faces; add that field to override the hash for any video.
  Two consequences of a real image pool: distinct faces are capped by the pool size, and
  viewers may read an avatar as the performer — consider labelling them as illustrative if
  that matters for your audience. Widen the pool by dropping more sequentially named JPGs in
  `public/avatars/` and raising `UPLOADER_AVATAR_COUNT` in `src/lib/avatars.ts`; a missing
  file falls back to the generator via `onError` rather than showing a broken image. `src/lib/avatars.ts` also keeps a procedural illustrated generator
  (122,880 combinations) used automatically if the pool is ever emptied.
- There is no UI trigger for adding a video: the modal, `addVideo` and URL parsing are intact, but the
  header/library/watch-page buttons were removed by design.

## Scripts

| Script | Purpose |
| --- | --- |
| `npm run dev` | Vite dev server on `0.0.0.0:5173` |
| `npm run build` | `tsc -b` type-check, production build, then prerender pages/sitemap/robots |
| `npm run preview` | Preview the production build |
| `npm run preview:static` | Serve `dist/` the way Pages does (directory URLs, 404 shell) |
| `npm run verify` | Assert the built site: sitemap coverage, per-page metadata, no links between videos |
| `npm run verify:render` | Server-render each video page and assert it contains no anchors/other videos |
| `npm run verify:dom` | jsdom check of the mode gate, the video page and the dashboard sign-in |
| `npm run verify:bundle` | runs the **built** bundle in jsdom: first visit, returning visitor, direct mode, unreachable/silent Worker, video page standalone in direct + its view POST + its mode-following hop when the site goes public, watch page never printing the Worker's own stream URL, dashboard (sign-in, a stalled Worker surfacing the timeout message instead of "Checking…", the signed-in videos table with views, and surviving an old Worker's settings shape), ad injection incl. per-slot switches and preview outlines. Build first with `VITE_TELEGRAM_FEED_URL=https://worker.test` — the scenarios impersonate that Worker |
| `npm run verify:domain` | Ask a **live host** the same questions (one hostname across canonicals, `<loc>`, `robots.txt`, the dashboard, the home page's card image byte-for-byte, the `301` off `--old`, the Worker's own `SITE_URL`/build stamp via `--worker`, and that the IndexNow key file answers `200` at the root with exactly the key — pass `--indexnow-key <key>` for a rotated one you have not committed). Needs the internet, so it is never in CI: `node scripts/check-domain.mjs https://yourdomain.com --old https://old.host --worker https://bot.workers.dev` |
| `npm run logo-assets` | Cut `scripts/brand/amateurbae-logo.png` into `public/logo.png`, `logo-mark.png`, `favicon-32.png` and `apple-touch-icon.png` (dev-only `sharp`). Refuses to write any of them over its byte budget, and `npm run verify` asserts the sizes, the shape and that the head still asks for them |
| `npm run og-cover` | Rasterise `scripts/og-cover.svg` into `public/og-cover.jpg` — the image a chat app shows for the home page. Fails rather than shipping a card that is not 1200×630 or is over the byte budget |
| `npm run og-cover:svg` | Regenerate that SVG from the site's own Inter font (`pip install fonttools brotli`); the type is stored as outlines so no build host needs fonts |
| `npm run verify:middleware` | drives `functions/_middleware.ts`: which URLs 302, which never do, new-video fallback, the dashboard served with a redirect-free `200` (even offline), and that a hung Worker is cut off instead of hanging the navigation |
| `npm test --prefix .` | `node worker/test_local.mjs` — the Worker's mocked test suite |

## Deployment

The app is a static build — `npm run build` emits `dist/` with no server requirements. It runs on
**clean paths** (`/watch/<id>/<slug>/`, `/browse/<slug>/`, `/shorts`, `/results?q=…`), and every
page that has to be indexable is a **real file**: `dist/watch/<id>/<slug>/index.html` per video,
`dist/v/<id>/index.html` for the old links, `dist/browse/<slug>/index.html` per category,
`dist/admin/index.html`, `404.html`, `sitemap.xml`, `robots.txt` and `_headers`.

Routes that are *not* built as files (`/explore`, `/shorts`, `/results?q=…`) need the host to
answer with the shell, which is what `public/_redirects` says for Cloudflare Pages and what
`netlify.toml` / `vercel.json` already do. GitHub Pages cannot rewrite at all: there those paths
fall through to `dist/404.html` (the same app shell, served with a 404 status) and still render —
they are navigation, not content, so nothing that should rank depends on it. A `#/watch/<id>` link
from the old build is rewritten to the clean path in `main.tsx` before anything mounts, so links
already sent out keep opening the clip they name. Set `VITE_SITE_URL` (repo variable for Pages) to the public origin
so canonical/OG URLs and the sitemap are absolute; it falls back to
`https://nior122.github.io/Afterdark`.

### GitHub Pages (included workflow)

`.github/workflows/deploy.yml` builds and publishes on every push to `main`.

1. Repo **Settings → Pages → Build and deployment → Source: GitHub Actions**
2. Merge this work into `main` (or run the workflow manually from the Actions tab)
3. The site appears at `https://<user>.github.io/<repo>/`

### Vercel

`vercel.json` is already configured (Vite framework preset, `dist` output, SPA rewrites, asset caching).

```bash
npm i -g vercel
vercel          # preview deployment
vercel --prod   # production
```

Or import the repository at <https://vercel.com/new> and press Deploy — no environment variables are
needed.

### Netlify

`netlify.toml` is already configured (build command, `dist` publish dir, SPA redirect, headers).
Import the repo at <https://app.netlify.com/start>, or:

```bash
npm i -g netlify-cli
netlify deploy --prod --dir=dist
```

### Any static host (S3, Cloudflare Pages, Firebase Hosting, nginx)

Upload the contents of `dist/` after `npm run build`. Because of the hash router, deep links resolve
to `index.html` automatically.

### Production checks

```bash
npm run build          # tsc -b + vite build
npm run preview        # serve dist/ at http://localhost:4173
```

- No environment variables, API keys, database or object storage are required.
- Videos added in the UI are stored per-browser in `localStorage`; deployments start with the 4
  seeded link-only videos on a fresh browser. Saved/liked/history IDs for removed catalogue videos are
  filtered out on load, removed channel subscriptions are dropped, and any legacy non-adult
  categories on locally saved videos are normalised to `POV`.
- YouTube embeds use `youtube-nocookie.com`; generic embed links are rendered in a sandboxed iframe
  with `referrerPolicy="no-referrer"`.

## Deployment status

- Clean production build (Vite 6, ~90 kB gzipped main chunk, React split into its own chunk).
- Works from the domain root **and** from a sub-path (relative `base`, hashed asset URLs).
- `npm run preview` verified: images, fonts, hash routing and deep links all load with zero console errors.

## Changelog

- `0c3834b` deployment config for GitHub Pages / Vercel / Netlify.
- `d766358` sandboxed generic embed players + branded placeholder poster.
- `875ac5e` initial build: home feed, watch page, create-by-URL, search, library.

## Hosting cheat-sheet

| Host | What to do |
| --- | --- |
| GitHub Pages | Settings → Pages → Source **GitHub Actions**, then merge into `main` (workflow deploys automatically) |
| Vercel | Import repo at vercel.com/new → Deploy (settings read from `vercel.json`) |
| Netlify | Import repo at app.netlify.com/start (settings read from `netlify.toml`) |
| Cloudflare Pages | Build `npm run build`, output `dist` |
| Any web server | Copy `dist/` — hash routing needs no rewrites |
