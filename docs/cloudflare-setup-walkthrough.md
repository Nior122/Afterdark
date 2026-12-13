# Cloudflare setup — a slow, click-by-click walkthrough

This is the beginner version of [telegram-bot-setup.md](telegram-bot-setup.md):
same thing, but every click is spelled out, with checkpoints so you know a step
worked before moving on.

You are setting up **three** things that talk to each other:

```
Telegram bot  ──►  Cloudflare Worker  ◄──  the website (GitHub Pages)
 (you send          (stores video ids,      (reads the Worker's feed,
  videos here)       serves the feed,        and asks it which site mode
                     runs the dashboard)     is on)
```

Nothing is installed on your computer. Everything happens in a browser.

**Time:** about 15 minutes the first time.
**Cost:** nothing (Cloudflare's free tier covers this many times over).

---

## Before you start — collect these

| You need | Where to get it | Notes |
| --- | --- | --- |
| A Cloudflare account | <https://dash.cloudflare.com/sign-up> | Free. Email + password only |
| Your bot token | Telegram → **@BotFather** → `/newbot` | Looks like `123456789:AAH…`. **Secret** |
| Your Telegram account | The app on your phone | This will be the "owner" who can publish |
| Access to the GitHub repo | `Nior122/Afterdark` | You already have it |

> 🔒 **Never paste your bot token, your `ADMIN_TOKEN` or your `WEBHOOK_SECRET`
> into this chat, a screenshot, an issue, or the website code.** They go only
> into Cloudflare's secret fields. If you want me to check your work, send me
> the **Worker URL** (`https://something.something.workers.dev`) — that one is
> public and harmless.

---

## Already have the Worker and bot? You only *update* it

Nothing gets recreated. The Worker is the same Worker, the KV namespace is the
same namespace, the bot token and webhook stay exactly as they are — you are
only replacing the code inside it and adding one new secret. **Five minutes,
three steps.**

1. Cloudflare → **Workers & Pages** → click your existing worker (e.g.
   `afterdark-bot`).
2. **Edit code** → click in the editor → `Ctrl/⌘ + A` → `Delete` → paste the
   latest <https://raw.githubusercontent.com/Nior122/Afterdark/main/worker/worker.js>
   → **Deploy**.
3. **Settings** → **Variables and Secrets** → **Add** → **Secret** →
   `ADMIN_TOKEN` = a long random string you invent (this is the dashboard
   password) → **Deploy**.

Then check it worked:

| Open | Old code | Updated code |
| --- | --- | --- |
| `/health` | `ok` | `ok · build 2026-12-11.7 · site https://amateurbae.com` — a date at least as new as the code you pasted, plus the site origin the bot links to |
| `/api/settings` | `Not found` (404) | `{"mode":"public","modes":["public","direct"],"updatedAt":…}` |

| Keep exactly as it is | Why |
| --- | --- |
| Worker **name** | Its URL is already wired into the website |
| KV namespace + `VIDEOS` binding | All published videos live there |
| `BOT_TOKEN`, `WEBHOOK_SECRET` secrets | Re-adding them is harmless but pointless |
| The `setWebhook` call from Part 5 | The URL hasn't changed — **do not re-run it** |
| Your owner account (`/start`) | Stored in KV; untouched |
| Repo variable `VITE_TELEGRAM_FEED_URL` | Already pointing at this Worker |

Do **not** delete the Worker, create a second KV namespace, or run `/start`
again — none of that is needed, and a second namespace is how people lose
their video list.

The **website** side is already updated: merging the new code rebuilt and
redeployed `nior122.github.io/Afterdark`, which is where `/v/<id>/`,
`sitemap.xml`, `/robots.txt` and `/admin/` came from. If the feed was working
before, it keeps working.

If anything looks wrong after the update, Cloudflare keeps previous versions
under your Worker's **Deployments** tab — you can roll back in one click.

---

## Part 1 — Cloudflare account and your `.workers.dev` address

1. Sign in at <https://dash.cloudflare.com>.
2. In the left sidebar click **Workers & Pages** (newer dashboards call this
   **Compute (Workers)**).
3. The first time, Cloudflare asks you to **choose a subdomain** — something
   like `yourname`. This becomes part of every Worker URL:
   `https://<worker-name>.<yourname>.workers.dev`.
4. Pick it, accept, and continue.

✅ **Checkpoint:** the page now shows a **Create** / **Create application**
button. That's the whole of Part 1.

---

## Part 2 — Create the Worker and paste the code

1. Click **Create** → **Workers** → **Create Worker** (older UI:
   **Create application** → **Create Worker**).
2. **Name:** `afterdark-bot` (lowercase, dashes only — the name becomes part of
   the URL). Leave the rest alone.
3. Click **Deploy**. It publishes a "Hello World" — that is expected.
4. Now click **Edit code** (or **Continue to project** → **Edit code**).
5. In the editor: click inside the code area, press `Ctrl/⌘ + A` to select all,
   press `Delete` so the box is completely empty.
6. Open the bot's source in a new tab:
   👉 <https://raw.githubusercontent.com/Nior122/Afterdark/main/worker/worker.js>
   Select everything there (`Ctrl/⌘ + A`), copy it, and paste it into the
   Cloudflare editor.
7. Click **Deploy** (top right). Wait for "Deployed" / "Success".

> The editor **saves a draft silently** — a paste that never reached step 7 changes
> nothing, and the file looks fine in the tab. `/health` is the only honest answer, and
> it is what the dashboard's *Worker build* line reads. Build `2026-12-11.7` is the one
> where the bot starts handing out `/watch/<id>/<title-slug>/` links: `/link <id>`, the
> **🔗 Open** button on every `/videos` row, and the end of a publish confirmation.
> Earlier builds work; they just print an id and leave you to build the URL, which was
> the `/v/<id>/` shape — it still opens, but the title is not in it.

✅ **Checkpoint:** open this in a new browser tab, with your own subdomain:

```
https://afterdark-bot.<yourname>.workers.dev/health
```

You should see exactly `ok` on a blank page.
If you see `Hello World` instead, the paste didn't take — repeat steps 5–7.

---

## Part 3 — Give the Worker a place to store data (KV)

The Worker does not keep videos; it keeps small records (ids, titles,
categories) in Cloudflare **KV**.

1. Sidebar → **Storage & Databases** → **KV** (older UI: **Workers & Pages →
   KV**) → **Create namespace**.
2. **Namespace name:** `afterdark-videos` → **Add**.
3. Go back to your Worker → **Settings** → **Bindings** (older UI:
   **Settings → Variables → KV Namespace Bindings**).
4. **Add** → **KV namespace**.
   - **Variable name:** `VIDEOS` — exactly this, all capitals. The code looks
     for this name; a typo here breaks everything later.
   - **KV namespace:** pick `afterdark-videos`.
5. Click **Save** / **Deploy** so the binding takes effect.

✅ **Checkpoint:** the Worker's **Settings → Bindings** list now shows
`VIDEOS → afterdark-videos`.

---

## Part 4 — Add the secrets (the passwords of this setup)

Worker → **Settings** → **Variables and Secrets** → **Add** → type **Secret**
(not "Text") for each row below.

| Name (exact) | What to put |
| --- | --- |
| `BOT_TOKEN` | the token from BotFather — paste it, no spaces |
| `WEBHOOK_SECRET` | a long random string **you invent**: 30+ letters and digits, no spaces (e.g. mash the keyboard, then add `7Kq` in the middle). You will paste this again in Part 5 |
| `ADMIN_TOKEN` | a **different** long random string — this is the password for your `/admin/` dashboard. 30+ characters |

Nothing else is required, and there is one variable you may add later. It is type
**Text** (it is not a password, and the Worker reads it as plain text):

| Name | Value | What it does |
| --- | --- | --- |
| `COUNT_VIEWS` | `on` (or leave the variable off) | Turns real view counting on, overriding the dashboard switch. Off is the default and the right answer on the free plan: a counted view is a KV write, and writes are capped at 1,000/day. A visitor costs nothing while this is off |
| `UPLOAD_REVIEW` | optional | **On by default.** Every video the bot receives — forwarded file or channel post — is held as a draft until you press ✅, and the bot asks for the caption/tags the upload lacked. `off` restores instant publishing of forwards. Scraped links keep their review card either way |
| `FEED_MEMO_MS` | optional | The Worker's own per-instance cache of the assembled feed, in ms. Default 60000; `0` turns it off. It is the only layer that works on `*.workers.dev` |
| `FEED_EDGE_CACHE` | optional | `off` stops `GET /api/videos` being written to Cloudflare's edge cache. On by default; the documented non-functional cases are the dashboard editor and Playground previews, and whether it holds on the live `*.workers.dev` hostname is what `X-Edge-Cache` on the response tells you |
| `FEED_EDGE_TTL_SEC` | optional | Freshness of that edge entry: 5—3600, default 60. Short deliberately, because a Cache API delete only reaches the data centre that ran the Worker |
| `SITE_URL` | `https://yourdomain.com` | The origin the bot's `/admin` link points at, and the site name in a card. It is a variable, so a domain move does not update it. If you would rather not open this page again, sign in to `/admin/` and press **Link this domain**: the dashboard registers the origin it is served from into KV (`cfg:site`) and the Worker uses that whenever this variable is empty. The variable always wins, and because the stored answer is configuration rather than content it is held per instance for 60 s: ten dashboard opens cost one KV read, and setting the variable costs none |
| `HEAL_MINUTES` | optional | How often the index self-heal may run on a dashboard open, default 30. `0` restores the old heal-on-every-open behaviour |
| `SETTINGS_MEMO_MS` | optional | Cache for `GET /api/settings`, default 10000 ms; `0` disables. Every page of the site asks that endpoint, and it used to cost five KV reads each time |

Two beginner-proof rules:

- **Secret**, never **Text**: variables of type "Text" are readable in the
  dashboard by anyone with access; secrets are write-only. (`COUNT_VIEWS` is the one
  exception — it is a plain text variable, because it is not a credential.)
- Write `WEBHOOK_SECRET` and `ADMIN_TOKEN` down in your phone's notes (or a
  password manager) before you click save — Cloudflare will not show them again.

Click **Add** after each one, then **Deploy**.

Optional — only if you want the dashboard's **Rebuild site** button (it
regenerates `sitemap.xml` without opening GitHub):

| Name | Value |
| --- | --- |
| `GITHUB_TOKEN` | GitHub → Settings → Developer settings → **Fine-grained tokens** → Generate new token → *Only select repositories:* `Nior122/Afterdark` → *Repository permissions* → **Actions: Read and write** → generate → copy `github_pat_…` |
| `GITHUB_REPO` | `Nior122/Afterdark` |

✅ **Checkpoint:** **Settings → Variables and Secrets** lists `BOT_TOKEN`,
`WEBHOOK_SECRET`, `ADMIN_TOKEN` (and optionally the two GitHub ones) with the
word **Secret** next to them.

---

## Part 5 — Tell Telegram where your Worker is

Telegram must forward messages to your Worker. You do that once, with a URL.

1. Copy the text below into your browser's address bar and replace **four**
   placeholders — `<BOT_TOKEN>`, `<YOURNAME>`, `<WORKER-NAME>` (if you used
   `afterdark-bot`, it's already right) and `<WEBHOOK_SECRET>`:

```
https://api.telegram.org/bot<BOT_TOKEN>/setWebhook?url=https://afterdark-bot.<YOURNAME>.workers.dev/telegram/webhook&secret_token=<WEBHOOK_SECRET>
```

2. Press Enter.

✅ **Checkpoint:** the page shows `{"ok":true,"result":true,"description":"Webhook was set"}`.

- `{"ok":false,...}` → the token or the secret has a typo, or a space slipped in.
- `401`/blank page → you left the angle brackets `< >` in the URL.

> ⚠️ That URL contains your bot token, so it is now in your browser history.
> That's fine and normal — just don't share the address bar or a screenshot.

Optional sanity check (safe to share): open
`https://api.telegram.org/bot<BOT_TOKEN>/getWebhookInfo` and look for
`"last_error_message"`. No error means Telegram is reaching your Worker.

---

## Part 6 — Claim the bot and try the new switch

1. Open Telegram, find your bot, send **`/start`**.
   The **first** person to do this becomes the owner. Do it now, from your own
   account, before sharing the bot's username with anyone.
2. Send **`/mode`**. You should get a card with two buttons:
   **Public catalogue** (✓) and **Direct links only**.
3. Tap **Direct links only**, then tap **Public catalogue** again. That is the
   whole toggle — it is stored in your Worker, so it can never be lost by a
   website rebuild.
4. Send **`/videos`** — it lists published videos, or says the list is empty.

✅ **Checkpoint:** `/mode` answers and the check mark moves when you tap.
If the bot stays silent, jump to **Troubleshooting** below.

---

## Part 7 — Connect the website to your Worker

The site is a static build; it learns the Worker's address at build time.

1. GitHub → `Nior122/Afterdark` → **Settings** → **Secrets and variables** →
   **Actions** → tab **Variables** → **New repository variable**.
   - **Name:** `VITE_TELEGRAM_FEED_URL`
   - **Value:** `https://afterdark-bot.<YOURNAME>.workers.dev` — no trailing
     slash, no `/api/videos` on the end.
2. *(Only if you use a custom domain)* add a second variable
   **`VITE_SITE_URL`** = `https://yourdomain.com`. Skip this while the site is
   on `nior122.github.io/Afterdark`.
3. Go to the **Actions** tab → **Deploy to GitHub Pages** (left side) →
   **Run workflow** → **Run workflow** (green button). Wait ~1 minute for the
   green tick.

✅ **Checkpoint:** open <https://nior122.github.io/Afterdark/admin/> and you
should see **Owner sign-in**.

---

## Part 8 — Sign in to the dashboard

1. Open `https://nior122.github.io/Afterdark/admin/`.
2. Paste your **`ADMIN_TOKEN`** (the one you invented in Part 4) → **Sign in**.
3. You now have, on one page:
   - **Site mode** — the same toggle as `/mode` in the bot, with a switch.
   - **Videos** — rename, change category, delete.
   - **Views today** — how many *real* (deduplicated) views the whole site got
     today, with the day before and the last seven days. It resets by itself at
     12:00 AM Nigerian time (WAT); the card counts down to that moment. Deleting
     a video never rewrites a day that already happened.
   - **Add from link** — paste a URL to scrape it into drafts.
   - **Drafts** — edit / publish / publish all / discard.
   - **Rebuild site** — regenerates the video pages and `sitemap.xml`
     (needs `GITHUB_TOKEN` + `GITHUB_REPO` from Part 4).

✅ **Checkpoint:** the Videos tab lists what the bot published.

> The dashboard token is kept only in that browser tab. Closing the tab signs
> you out; that's intended. There is nothing to "log out" of.

---

## Part 9 — Where to look afterwards

| Page | What it is |
| --- | --- |
| `https://amateurbae.com/` | the site (catalogue, or the neutral page when direct mode is on) — the Pages sub-path copy at `https://nior122.github.io/Afterdark/` still exists, see `docs/domain-migration.md` §11 |
| `https://amateurbae.com/watch/<id>/<slug>/` | one video — **the** link: its title in the path, prerendered with the card tags, the URL the sitemap advertises |
| `https://amateurbae.com/v/<id>/` | the same video at the older address, so links you already sent still open. It canonicals to the URL above |
| `https://amateurbae.com/admin/` | your dashboard |
| `https://afterdark-bot.<you>.workers.dev/health` | Worker alive check **+ which build is running** (the stamp) **+ which site it links to and where that came from** — `site https://… (variable)` or `(stored)`, or `site unset` with the fix spelled out. It is the only way to read that variable from outside, and `X-Edge-Cache`/`X-Feed-Cache` on `/api/videos` are how you read the caches |
| `https://afterdark-bot.<you>.workers.dev/api/settings` | what mode is currently on |

**Bought a domain for this site?** The order of the clicks matters more than the
clicks: [docs/domain-migration.md](domain-migration.md) — registrar rules, Pages
custom domains, the one build variable, retiring `rawclips.pages.dev` with a `301`,
and the Search Console property you have to create.

> **Sharing a link.** Every video page carries the tags chat apps read for a preview,
> so `.../watch/<id>/<slug>/` shows up as a big card with the thumbnail and the caption
> in WhatsApp, Telegram, iMessage and Discord. That is also the address in the bar while
> you watch — the app used to run behind `/#/watch/<id>`, where a chat app could read
> nothing at all (the part after `#` never reaches the site), so the link you copied and
> the page Google indexed were different documents. Now they are the same one, and the
> clip's own title is in it.
>
> Nothing was thrown away: links you pasted before still work. An old `.../#/watch/<id>`
> is rewritten to the clean path by the app before it mounts; an old `.../v/<id>/` answers
> 200 and points its `rel=canonical` at the titled URL. So copy from the **Share** button
> or from the address bar — they agree.
>
> **How big is "big"?** Under roughly 300×200, WhatsApp and Telegram stop drawing a
> large card and show a small square beside the text instead. A clip posted from
> Telegram has exactly that problem: the Bot API's video thumbnail is fixed at
> 180×320 and no larger one exists. So the **build** now composes a real preview
> card for every video — 1200×630 for a horizontal clip, 1000×1000 for a vertical
> one (a square shows about 2.5× more of a phone-shaped clip than a wide card, and
> no app crops it) — from the poster that video already has, blurred behind the
> uncropped frame. It is written next to the site at `/previews/<id>.jpg`, and the
> page's `og:image` points at it while the player keeps loading the small file. The
> title is not burned into the picture: the chat app prints `og:title` under the
> image itself, which is the layout you are after.
>
> Card generation uses `sharp`, an **optional** dependency: when it is missing the
> build prints `⚠️ no preview cards …` and every page keeps its source poster — a
> smaller preview, never a broken deploy.
>
> When no card can be built for a video, its page falls back to the biggest poster
> the Worker holds: `.../api/videos/<id>/thumb.jpg?poster=1`, which for a clip
> imported from a link is the source page's own image and otherwise the Telegram
> thumb. The visitor never sees the source URL — it is proxied — and that fallback
> is the one part that needs the current Worker deployed.
>
> The home page's own card uses `public/og-cover.jpg` (1200×630 JPG, ~77 kB today, full 4:4:4 chroma so the
> wordmark keeps no JPEG seam).
> It is in the repository rather than generated during the build so that a host
> without the dev toolchain still ships a card. To change it:
> `python3 scripts/og-cover-svg.py && npm run og-cover` — the SVG carries the type
> as outlines, so the render is identical on any machine, and `make-og-cover.mjs`
> refuses to write a JPEG that is not 1200×630 or is over the card byte budget.
> Delete the file and the site goes back to a text card by itself: the build only
> advertises an image that exists.

---

## Part 10 — Request limits: what costs quota and what is free

Nothing in this site is metered by page views **as long as Cloudflare is only
handing out files.** What costs quota is any request that runs *your code*:
`functions/_middleware.ts` (Pages Functions) and `afterdark-bot` (a Worker). Both
draw on the same **Workers Free plan: 100,000 requests per day**, resetting at
midnight UTC, plus 10 ms of CPU per invocation.

| what you pay quota for | free plan | when it runs out |
| --- | --- | --- |
| Pages Functions invocations (`_middleware.ts`) | 100,000/day, counted in the Workers quota | the project's **Fail open / closed** setting decides: *fail open* serves the static site and the redirect/`X-Robots-Tag`/new-video logic stops |
| Static asset requests (JS, CSS, fonts, images, `sitemap.xml`) | **free and unlimited** — *but only when no Function runs for them* | — |
| Worker requests (`/api/videos`, `/api/settings`, `/view`, the Telegram webhook) | 100,000/day | the feed and the counters start failing; the site falls back to its built-in catalogue |
| Workers KV reads | 100,000/day | reads fail → video lists come back empty for those requests |
| Workers KV **writes** | **1,000 writes to different keys per day**, plus 1 write/second per key | view counters stop advancing. Nothing else breaks — every counter write is best-effort |
| Pages builds | 500/month, 1 at a time | the auto-rebuild per publish + the nightly backstop get skipped until the month rolls |

### Why this repo ships a `_routes.json`

Cloudflare's own wording: *"On a purely static project, Pages offers unlimited
free requests. However, once you add Functions on a Pages project, all requests by
default will invoke your Function. To continue receiving unlimited free static
requests, exclude your project's static routes by creating a `_routes.json`
file."* ([Routing](https://developers.cloudflare.com/pages/functions/routing/))

This project adds Functions for the mode switch and the SEO fallback, so without
that file **every thumbnail, font file and JS chunk** was an invocation. One home
page view is 1 HTML + 2 JS + 1 CSS + up to 7 fonts + a couple of dozen
images/preview cards — tens of invocations per visitor, which is how a
100,000/day allowance becomes ~3,000 visitors/day.

`public/_routes.json` (it must be in the **build output**, not the repo root —
Vite copies `public/` there) keeps `include: ["/*"]` so pages still reach the
middleware, and excludes the asset paths: `/assets/*`, `/thumbnails/*`,
`/avatars/*`, `/previews/*`, every file with an asset extension, and
`/404.html`. After it, a page view costs **one** Functions invocation, the HTML
document — and the response is byte-identical, because `isNavigation()` in the
middleware already declines to act on any path with a file extension.

`public/_redirects` is the other half, and it is deliberately **narrow**. The site runs on
clean paths now (`/watch/<id>/<slug>/`, `/browse/<slug>/`, `/shorts`, `/results?q=…`), so a
URL with no file behind it has to be answered by the shell or the visitor gets a 404. Every
**video** and **category** path is answered by `functions/_middleware.ts`, which can attach
the clip's real `<title>`, Open Graph block and `VideoObject` to that shell; a blanket
`/* → /index.html` rule here would be applied *before* Functions run and would quietly turn
each of those pages back into the bare catalogue — no card for the chat app that unfurled it,
and a soft 404 for Google on a URL the sitemap advertises. So `_redirects` lists only the
navigation routes (`/explore`, `/shorts`, `/trending`, `/results`, `/channel/*`, …), which
carry nothing that needs indexing, and leaves everything else a real 404.

Rules to keep (all enforced by `npm run verify`):

- Never exclude `/`, `/v/*`, `/watch/*` or `/admin` — the redirect switch, the
  preview hop, the new-video fallback and the dashboard's no-308 guarantee run
  there.
- **A new folder under `public/` needs an `exclude` rule.** The suite walks
  `dist/` and fails if any emitted asset would still invoke a Function.
- Cloudflare's own ceilings: at least one `include`, ≤100 rules combined, ≤100
  characters each — a file that breaks them fails the deploy.
- `_redirects`/`_headers` rules are **not** applied to requests that a Function
  serves; this site has neither file, so nothing depends on that.

### What the Worker's own share looks like

Per page view the browser calls the Worker **twice** — `/api/settings` and
`/api/videos` — and that is all it needs to be. The middleware's own settings read
is cached for 60 s (`cf: { cacheTtl }`), so it is ~one call per minute, not per
visitor. That puts the free ceiling around a few tens of thousands of page
views/day.

It no longer posts a view. **Real view counting is off by default** in this build,
because a counted view is a KV *write*, and writes are the scarcest thing the free
plan gives (see the table above). Two switches control it, and the Worker answers
`{ counted: false }` without touching KV when it is off:

| switch | where | who it is for |
| --- | --- | --- |
| `COUNT_VIEWS=on` | Worker environment → Settings → Variables (re-deploy not needed, but it wins if both are set) | a hard on/off you can set once and forget |
| **Turn view counting on** | dashboard, on the *Views today* card (`cfg:views` in KV) | flipping it on for a week to see whether traffic is real |

Nothing else on the site changes when counting is off, and since the count is no
longer faked, "off" is now visibly off: a card, a short, a row and a watch page show
**no number at all** for a clip nobody counted, and Trending/Explore turn into a
newest-first list that says so in its own subtitle. Until `2026-12-11.2` the gap was filled
by `deriveViews()` in `src/lib/stats.ts` — a hash of the video id turned into an audience
size between 100 and ~100K, ramped up over two days, which is why a catalogue of 256 clips
with counting off still looked like a site with traffic. It was never a measurement, it was
the only thing standing between "0 views" and an empty chip, and a number a visitor cannot
distinguish from a real one is the kind of claim that costs a site its index. The dashboard
still says *counting is off* rather than showing a zero that looks like a bad day. Settings
responses carry `count_views`, so the browser stops sending the POST at all rather than
sending one that is refused for free.

If you do switch counting on, the maths that mattered before still do:
[the cap](https://developers.cloudflare.com/kv/platform/limits/) is *1,000 writes
to **different keys** per day* (plus 1 write/second to the *same* key). An accepted
view writes three keys — `views:<id>`, `vday:<day>` and the dedupe marker — but the
first two are the same keys all day, so they cost throttling, not quota. The
marker is a new key per viewer-session, so the ceiling is about **1,000 distinct
new viewer-sessions/day**. A viral minute can also push two writes to one counter
key inside a second, which Cloudflare rejects — that is why every counter write in
the Worker is wrapped in a best-effort `try`: the number stops, the video never
does.

What the site does **not** show any more: a number for an unmeasured clip. Until `2026-12-11.2`
`src/lib/stats.ts` hashed each video id into an audience size and every card printed it. That file is
deleted, the feed sends `views: ''` when nothing was counted, and each surface drops the chip instead
of the digit. One generated audience number is left on purpose: `fakeAudience()` in `src/data/seed.ts`
spreads follower counts across the *invented* channel roster, which is set dressing rather than a claim
about a real clip — deleting it would take the verified ticks and the channel pages with it. That is a
design call for you, not a quota fix, so it is recorded here and pinned in `npm run verify` so that it cannot
creep from personas onto clips, even though the pin itself is only a check on this repository.

### KV *reads*: the catalogue is one key, not one-per-clip

Reads are the roomier budget (100,000/day) and were being spent far faster than
writes. Measured on a 300-clip catalogue, against the Worker as it was:

| what you did | KV operations |
| --- | --- |
| open `https://<yoursite>/api/videos` (one visitor, one page) | **601 reads** |
| open the dashboard (`/api/admin/videos`) | **903 reads + 2 lists** |
| rename one clip (the save itself) | 3 reads + 5 writes |
| rename a clip **and let the dashboard refresh** | **≈913 operations** |
| a counted view from a new session | 4 reads + 3 writes |
| the feed **with view counting switched on** (one request) | **601 reads at 300 clips, 5,002 at 5,000** — now 2, and it can no longer be turned back on by a setting |

The list endpoints were reading `idx`, then one `v:<id>` record **and** one
`views:<id>` counter per clip, and the self-heal pass read every record a second
time. So 100 visitors ≈ 60,000 reads, and an afternoon spent fixing captions in
the dashboard spent the rest.

`worker/worker.js` now keeps a **catalogue snapshot** — one KV key (`snap:v1`)
holding the ids and the records the list endpoints were already building:

- **warm read = 2–6 operations** for the whole catalogue, at 300 clips or 3,000 (measured:
  a dashboard open 6, a public feed 2). That is *with view counting off*, which is the shipped
  default: switch it on and `/api/admin/videos` goes back to one read per clip, because showing
  you real numbers in the dashboard is the only place that fan-out still exists (the public feed
  never reads counters at all now, counting or not);
- **cold read** — the first request after a deploy, or after a change the Worker could not
  attribute to one record — reads each record once (~302 operations at 300 clips) and writes
  the snapshot. Before this build that same first request cost 601 for the feed and 905 for the
  dashboard, and the dashboard paid it on *every* open;
- writes are unchanged in kind: the record is still saved to `v:<id>` first, so the
  snapshot is a cache and never the source of truth. A snapshot that fails to write
  costs speed, not correctness;
- a rename, a category change or a publish **patches** the snapshot (2 operations)
  instead of dropping it, because the dashboard is the screen those edits happen on;
- the self-heal ("posted but nowhere", an oversized note left by an older deploy)
  runs as a diff against the snapshot — one `list` plus one read per record the snapshot
  has never seen, 2 operations on a stable catalogue instead of 900 — and since
  `2026-12-11.1` it is **throttled** rather than run on every dashboard open: once per
  `HEAL_MINUTES` (30), at once if the index disagrees with the snapshot, and at once when
  you press **Refresh** (`?heal=1`). See
  [How often the self-heal runs](#how-often-the-self-heal-runs);
- the snapshot expires after 24 h (`SNAP_TTL_SEC`) as a backstop for a record
  changed outside this Worker.

Beyond that the fix is one switch: the **Workers Paid plan, $5/month**, includes
10M requests and unlimited KV reads and writes for the whole account, which covers
both the Pages Functions and the bot Worker.

### The repair pass may never trust one page of a listing

KV answers a listing with **at most 1,000 keys per call** and flags the rest with
`list_complete: false` + a `cursor`. The Worker has a self-heal pass whose job is to
notice a clip that was stored but never made it into the index (`idx`) — and the
version that shipped as build `2026-12-10.2` asked for that listing **once**, treated
page 1 as the whole namespace, and then assumed anything it did not mention had been
deleted.

What that meant in practice, on a catalogue bigger than ~1,000 stored records: the
first dashboard open rewrote `idx` from a partial view, clips fell out of every list
on the site, and the same happened if a KV read merely failed, because `readVideo`
answers `null` both for *"no such record"* and for *"KV would not tell me"*. The
records themselves were never touched — only the index that lists them, which is why
this is recoverable. Four rules now hold it in place, each pinned by a test:

| rule | where |
| --- | --- |
| walk **every** page of the `v:` listing (`listVideoKeys`, up to 40 pages) and remember whether the walk finished | `worker/worker.js` |
| a partial listing may **add**, never delete — forgetting a record requires a complete walk | the `complete` flag in `reconcileIndex` |
| a read that **errors** keeps the id in the index; only a proven-missing record is dropped | `readVideoStatus` |
| one pass may not shrink `idx` by more than `max(25, 10%)` — a mass disappearance is treated as an outage, not as housekeeping | `indexShrinkAllowed` |

Adoption is also capped by the served window: when `idx` already holds `MAX_INDEX`
clips, the pass does **not** drag in other stored records, because adopting them means
evicting live ones. (An earlier cut of this code did exactly that and lost a whole
window of clips at once — there is a test for it now.) The scan is capped at
`ADOPTION_READ_BUDGET = 10_000` record reads per pass: enough to rebuild a full 5,000-clip window
in one open, while keeping a repair under a tenth of the daily read ceiling. When the index *is* short, adoption sorts what
it finds by `createdAt` **newest first**, so a rebuilt catalogue comes back as the
clips you posted last, in the order the site has always served them.

### How often the self-heal runs

`reconcileIndex` is the pass that finds a record that never made it into `idx`, drops one that was
deleted elsewhere and rebuilds a shortened index. It is a **repair**, not a refresh, and it is the
one remaining read that scales with the size of the namespace: it lists every `v:` key (a page is
1,000 keys, so a big catalogue is several listings) and reads every record the snapshot does not
already hold.

Builds up to `2026-12-10.5` ran it on **every dashboard open**. From `2026-12-11.1` it runs:

1. on the first open after `HEAL_MINUTES` (default 30; the stamp lives in the KV key `idx:healed`,
   so it is shared across instances, and one write per heal is the whole extra cost);
2. **immediately, whenever the index disagrees with the snapshot** — an empty or short `idx`
   while records are cached is the "my videos are gone" signature, and that case must never wait;
3. **immediately on the cold path** (no snapshot at all: it is reading every record anyway);
4. **immediately when you ask**: `GET /api/admin/videos?heal=1`, which is what the dashboard's
   **Refresh** button now sends.

Measured over five dashboard opens in a row on a warm snapshot, 5,000 clips: **25 namespace
listings and 20 reads before — 5 listings and 17 reads now** (one heal, then the window holds). At 256
clips it is 5 listings before, 1 after, and one extra KV write for the stamp.

So: a normal open is cheap, a broken index is still fixed on the spot, and if you published from
Telegram and the row is missing, Refresh heals it in the same click.

**If clips ever vanish from the site**, the records are almost certainly still there.
Open `https://<your-worker>/api/videos`: if it answers a shorter list than you expect,
re-paste the Worker (build `2026-12-10.3` or newer) and open `/admin/` once — that
rebuilds `idx` from the `v:` records. Do **not** use bulk delete in the dashboard while
diagnosing: that is the one action which removes the records themselves.

### The public feed: three caches, and why each one exists

`GET /api/videos` is the only endpoint every page of the site needs, so it is also the one that
used to convert traffic into KV reads. There are now three layers in front of the catalogue read,
and they are not interchangeable:

| layer | what it is | where it works | what it costs | turned off by |
| --- | --- | --- | --- | --- |
| **L1 in-isolate memo** | the assembled JSON kept in the Worker's memory for 60 s | everywhere, including `*.workers.dev` and the dashboard editor | nothing (no KV, no subrequest) | `FEED_MEMO_MS=0` |
| **L2 `caches.default`** | Cloudflare's edge cache, written with `cache.put()` | a deployed Worker on any hostname — the docs promise nothing only for the **dashboard editor and Playground previews**; whether an entry holds on `*.workers.dev` is a measurement, and `X-Edge-Cache` below is how you take it | 1 `match` + 1 `put` per miss, out of the 50 subrequests a free-plan request may make | `FEED_EDGE_CACHE=off` |
| **L3 the zone cache** | the CDN cache in front of Pages, used by the site's middleware (`cf.cacheTtl`, 60 s) | only for requests the Pages Function makes | nothing at the Worker | the Pages build, not code |

Why L2 is written the way it is, from the Cloudflare documentation (checked 2026-12-11):

* **The key is the URL, so the query string is stripped on purpose.** `handleFeed` ignores its
  parameters; keying on them would let a crawler mint an unlimited number of entries, each paying
  for a cold catalogue read of its own. Every request to the origin therefore shares exactly one
  entry: `https://<worker-origin>/api/videos`.
* **It is per data centre, and `cache.delete()` only purges the data centre that runs the Worker.** The
  words on the page are "the contents of the cache do not replicate outside of the originating data center"
  and, for deletes, "Assets purged in this way are only purged locally to the data center the Worker runtime
  was executed"; the Cache API also "does not interact with Tiered Cache". So a publish/rename/delete purges
  the entry this instance wrote *and* the TTL (60 s, `FEED_EDGE_TTL_SEC`) is what bounds staleness everywhere
  else. Global purging is a different API (zone purge: Purge Everything, purge by tag or prefix) and it needs
  a zone you own — that is Agent 2's territory, not this file's. One caveat from the same page: a URL with
  *a custom cache key set by a Worker* cannot be purged at all, which is why this Worker stores under the
  plain `https://<origin>/api/videos` and strips its own query string instead.
* **There is no serve-stale knob.** `cache.match()` returns `undefined` when the entry is missing *or* expired
  (the resulting `504` is real but only visible in Cloudflare logs, as `RequestSource: edgeWorkerCacheAPI`), so a
  miss costs a catalogue read. That is the whole argument for a short TTL, and for keeping L1, which can answer
  from memory while the edge entry is cold.
* **The write happens after the response**, through `ctx.waitUntil`, because `put()` counts against
  the same 50-subrequest budget as everything else and must never delay a visitor.
* **Never cached, because the Worker says so.** The default behaviour page lists what Cloudflare refuses to store:
  `Cache-Control: private|no-store|no-cache|max-age=0`, any `Set-Cookie`, and *any method that is not GET*. So
  `/api/admin/*`, `/api/settings`, the webhook and every mutation answer `no-store` on the response *and* on the
  preflight; a `POST /api/videos/:id/view` is non-cacheable by method alone and is labelled anyway, because the
  invariant is cheaper to keep than to audit. Media `/stream` is `private, max-age=31536000` and a `206` cannot be
  stored by `cache.put()` at all. Nothing here relies on a request header such as `Authorization` doing anything:
  that is not on the list, and an admin answer without a `Cache-Control` would be given heuristic freshness
  (200 → 120 minutes) by exactly the page quoted above.

To see it working, from a browser or curl against the Worker's own hostname. Every response
carries both markers, so the answer is never a guess:

```bash
UA='afterdark-cache-check/1 (owner diagnostics; +https://amateurbae.com)'

# L1 (memory): miss, then hits for 60 s inside one container
curl -si -A "$UA" https://<your-worker>/api/videos | grep -i x-feed-cache
# L2 (edge): miss means the write went in, hit means a *different* container read it back
curl -si -A "$UA" 'https://<your-worker>/api/videos?utm_source=x' | grep -i x-edge-cache
# bypass both, to see the Worker do the work
curl -si -A "$UA" 'https://<your-worker>/api/videos?fresh=1' | grep -iE 'x-(feed|edge)-cache'
# a private answer must refuse caching, whatever the platform default is
curl -si -A "$UA" https://<your-worker>/health | grep -i cache-control
```

| `X-Edge-Cache` | meaning |
| --- | --- |
| `hit` | served from Cloudflare's edge cache: zero KV operations, zero catalogue work |
| `miss` | read the catalogue and wrote the entry (the write is off the response path) |
| `bypass` | this request asked for `?fresh=1`, so the cache was not even read |
| `off` | `FEED_EDGE_CACHE=off` |
| `unavailable` | no Cache API in this runtime, or `match()` threw |

The same measurement is a button: sign in to `/admin/` and press **Check the cache** on the *Feed cache*
card. It runs exactly these two requests in the browser and prints what came back (— including the
`unavailable` and `bypass` cases a curl tends to skip), which is the shortest path between "the code is
deployed" and "the cache is doing anything here".

Two traps to know before you conclude anything from a `hit` or its absence:

* **Send a `User-Agent`.** A `*.workers.dev` hostname runs Browser Integrity Check on every
  request, including preview and version URLs, and default library agents (Python `urllib`,
  plain `curl` on some builds) get error `1010` *before the Worker runs*. A loop of 1010s looks
  exactly like a cache that never fills.
* **Do not read `cf-cache-status` as the signal.** The page that documents it ties `HIT` to a
  response that filled the cache through `fetch()`; a Worker-generated entry written with
  `cache.put()` and returned by the script is a different path. `X-Edge-Cache` is set by this
  code, so it means what it says. `cf-cache-status` is still worth noting if the Worker is ever
  put on a route in your own zone, where the zone cache (L3) starts to matter too.

`miss` forever on the `*.workers.dev` hostname would mean the edge layer is not holding there. It
costs nothing when it does not — that is why L1 exists — but it is the one number that cannot be
settled from the repository, so it belongs to whoever can run the curls above against the live
Worker (Agent 2), not to a comment in this file.

`?fresh=1` skips both caches and rebuilds, but still refreshes the stored copy. It is the switch
that answers "is it the cache or is it the code?" without waiting a minute.

**Public view counts are gone from this endpoint, and that was the expensive part.** Until
`2026-12-11.1` the feed read one `views:<id>` key per published clip whenever view counting was on.
Measured with a mock namespace, counting **on**: a feed request was **258 reads at 256 clips and
5,002 reads at 5,000 clips — now 2 reads at both sizes**. Two hundred feed requests used to be
half a day's budget. What did *not* change: `POST /api/videos/:id/view` still records views when
counting is enabled, the `views:*` keys are untouched (nothing is deleted, no migration), and
`/api/admin/videos` still shows you the real numbers. The public payload simply answers `views: 0`,
which the site already treats as "no real count": the cards fall back to the derived placeholder
(`src/lib/telegramFeed.ts`) and the JSON-LD omits `interactionStatistic` rather than inventing one
(`src/lib/meta.ts`). If you ever want the real number back on screen, switching counting on puts it
in the dashboard, not in the feed.

### The window: `MAX_INDEX = 5000`

`idx` holds at most **5,000** ids. Everything you publish stays in KV as its own `v:<id>` record;
the window is what the site *lists*, and a new publish quietly evicts the oldest entry. It was raised
from 500 on 2026-12-10 at the owner's request — a deliberate trade, because a cap that silently
hides published clips is worse than one that is too big:

| what it costs | how much |
| --- | --- |
| KV operations | **nothing extra** — the whole window is one `snap:v1` read |
| Snapshot size | ~1.2 KB per record; `SNAP_MAX_BYTES = 20 MB` covers 5,000 clips, so the cache does not quietly switch off (at the old 3 MB ceiling it would have, right when it mattered) |
| Feed weight | ~600 bytes per clip: a full window is ~3 MB of JSON per page load, memoized 60 s per instance and served `max-age=60`. At 256 clips it is a few hundred KB |
| The browser | `/browse/<category>` renders every clip it is given, so a few thousand cards is real DOM weight (images are `loading="lazy"`). If that ever hurts, cap the *grid*, not the index: the sitemap and the dashboard want the whole catalogue |

### "My videos are gone" — three checks, in this order

The list and the data are different keys, so a missing list is not lost footage. Run these before
touching anything in the dashboard:

1. `https://<your-worker>/api/videos` — does the **Worker** still list your clips? If it does,
   the Worker is fine and the problem is the site's build (check 3).
2. Cloudflare — **Storage & Databases — Workers KV** — your namespace — browse the keys:
   count the `v:` keys, then read `idx`. Records present while `idx` is empty or short is the failure
   this section describes — re-paste the Worker (build `2026-12-10.4` or newer) and open `/admin/`
   once, which rebuilds `idx` from the records, newest first. **Do not bulk-delete to "clear"
   anything**: that is the one action which really removes records.
3. Cloudflare — **Workers & Pages — your Pages project — Settings — Environment variables**
   — is `VITE_TELEGRAM_FEED_URL` set for **Production**, pointing at that same Worker? If it is
   missing, or points at a different Worker/namespace, the site was *built* without your feed: the
   catalogue falls back to sample content and `sitemap.xml` lists only the built-in seed clips. The
   tell-tale is counting the `/v/` URLs in `sitemap.xml` — 13 means the build never saw the Worker.

### "But nobody is visiting — why are the numbers moving?"

Eight things generate requests without a visitor. In the order they usually turn
out to be the culprit:

1. **A tab you left open.** Until this build the site asked the Worker for the
   mode every 5 minutes on *every* page (`src/lib/settings.tsx`), and the
   dashboard re-read the daily counter every 60 seconds while signed in
   (`src/pages/AdminPage.tsx`) — 288 and 1,440 requests/day respectively, forever,
   from a background tab nobody was looking at. **Both ticks are now gated on
   `document.visibilityState`**: a hidden tab is silent, and coming back
   re-reads immediately, so the numbers are fresh exactly when you are looking.
   `verify-bundle` has scenarios that fire the captured interval callbacks three
   times while hidden and assert the request count does not move. And with view
   counting off — the default — the dashboard stops polling the daily bucket
   entirely: a meter that cannot move is not worth seven KV reads a minute.
2. **Reloads and re-watches.** The view POST used to fire once per video *per page
   load*, and the Worker answered `{ counted: false }` after reading three KV keys.
   `src/lib/views.ts` now remembers which ids it already reported for the session
   (`afterdark.viewed.v1`), so a reload or a second watch costs nothing. The
   recorded view is identical — dedupe was already the Worker's job. If the Worker
   never answered (offline, or a 5xx), the id is un-remembered so a later load can
   still count it.
3. **Bots scanning a public hostname.** `rawclips.pages.dev` and
   `afterdark-bot.<you>.workers.dev` are guessable, so `/wp-login.php`, `/.env`,
   `/xmlrpc.php` and — after reading the bundle — `/api/admin/videos` get probed
   around the clock. Analytics never shows these as visitors, which is exactly why
   the request count looks like it is moving by itself.

   **The limit to know first:** the WAF is a *zone* feature, and you do not own the
   zone of a `*.pages.dev` or `*.workers.dev` hostname — Cloudflare does. So there
   is **no rate limit, custom rule or Bot Fight Mode you can switch on for these two
   addresses**: an earlier draft of this section said otherwise, and that was wrong.
   What the Free plan does offer, on a domain you own, is 5 WAF custom rules and
   **1** rate-limit rule — per-IP only, with a fixed 10-second counting window and a
   10-second block ([custom rules](https://developers.cloudflare.com/waf/custom-rules/),
   [rate limiting rules](https://developers.cloudflare.com/waf/rate-limiting-rules/)).
   That blunts a scan, not a siege, and the layer only exists once the site is on
   your own domain (~$10/yr).

   Until then the only defence is the one in this repo. `public/_routes.json` now
   excludes the scanner shapes outright — `/*.php`, `/*.asp`, `/*.aspx`, `/*.jsp`,
   `/*.sql`, `/*.bak`, `/*.log`, `/*.conf`, `/*.env`, `/*.yml`, `/cgi-bin/*`,
   `/wp-*`, `/xmlrpc*`, `/phpmyadmin*`, `/vendor/*`, `/server-status*`, `/.git*`,
   `/.env*`, `/.aws*`, `/.well-known/*`. No asset lives at those paths and the
   middleware never acted on them either, so each probe is now a **free static miss
   instead of a paid Pages Functions invocation**. On the Worker a guess still counts
   as one request whatever the code answers, so read the route chart first: if
   `/api/admin/*` guesses dominate your number, that is the day a custom domain
   earns its price.

4. **Working in the dashboard.** This is the one that made a quiet site spend half
   a day's KV quota with no visitors at all: every save in the Videos tab refetched
   the whole catalogue, and the list endpoints read a key per clip (plus one per
   view counter, plus a self-heal pass over everything). 100 renames were ≈ 91,300
   operations — nearly the entire 100,000/day read budget — and every one of them
   was *you*, not a visitor. The catalogue snapshot above made the *server* side of
   that cheap (a dashboard open is 3 reads and a list, not one read per clip), and
   build `2026-12-10.5` removed the client side: **a save no longer refetches
   anything.** The row you edited is updated from what you typed plus the fields the
   Worker echoes back in the save reply (`video`), deletes and category moves patch
   the rows they touch, and publishing a draft inserts the one new row. Re-reading
   the catalogue is now the **Refresh** button in the Videos header — use it after
   posting from Telegram, or after a rebuild, and not while editing. The rule this
   buys: **editing cost no longer depends on how many clips you have.** Measured with a
   mock KV namespace (`N=256` and `N=5000`, this build):

   | | 256 clips | 5,000 clips |
   | --- | ---: | ---: |
   | dashboard open, cold catalogue | 261 reads, 1 list | 5,005 reads, 5 lists |
   | dashboard open, warm | 4 reads, 1 list | 4 reads, 5 lists |
   | **15 renames, as the dashboard does them now** | **30 reads, 30 writes** | **30 reads, 30 writes** |
   | 100 asks to `/api/settings` | 4 reads | 4 reads |
   | a public feed page | 2 reads | 2 reads |
   | a view POST, counting off (the default) | 0 | 0 |

   **Why the cold row is the dangerous one, and what makes it cold.** A cold catalogue read is
   one KV read per clip: 5,005 operations in a single dashboard open at a full window, 5 % of the
   day. `snap:v1` exists so that happens once a day instead of once a click. It stops working
   silently in two cases you can actually hit:
   * **the snapshot does not fit.** Builds up to `2026-12-10.3` refused to cache anything over
     **3 MB**, which is roughly 1,200 real clips once captions are included. Past that size the
     cache was *deleted* rather than grown, so every open and every post-save refetch paid the
     full per-clip fan-out — fifteen renames at a 3,000-clip catalogue was about 45,000 reads,
     which is the 50 % e-mail. `2026-12-10.4` raised the ceiling to 20 MB (5,000 clips fit with
     room to spare); the new client removes the refetch as well, so the two together are what
     keep the cold path cold.
   * **the repair pass ran.** Rebuilding `idx` deliberately invalidates the snapshot (it is the
     one thing that must not be served from cache while it is being corrected), so the open
     *after* a repair is a full read. Press Rebuild once, wait for it, then stop.

   Anything else in the account that writes to the same namespace — a second Worker, an old
   project still pasted somewhere, `wrangler kv key put` in a script — can also cold-read it
   repeatedly, and no code in this repo can see that. That is what the ledger below is for.

   **The warning is already in your face? Then, in this order:**
   1. **Re-paste the Worker** (Part 2) so `build` reads `2026-12-10.5` or newer, and load
      `/admin/` **once**. That single open pays the cold fan-out and writes the snapshot; every
      open after it costs a handful of reads. Repeatedly reopening the dashboard today is the one
      thing that makes the warning worse.
   2. **Do not press Rebuild index, and do not bulk-delete**, while diagnosing (see
      "My videos are gone" above). Neither is needed to fix a quota problem.
   3. **Wait for 00:00 UTC.** The counter in that e-mail is a daily total for the *account*, not
      for a deployment: a re-paste cannot refund it, and writes are refused with HTTP 500
      (`Write failed: 429, Too Many Requests`) until it rolls. Reads keep working, so a site that
      is already built stays online through the block; publishing from Telegram does not.
   4. **If you cannot wait**, the $5/mo Workers subscription raises KV to 10M reads/day and
      removes the write cap immediately, with no code change.

   **Do not guess next time.** `GET /api/admin/kv-stats` (with your dashboard token) answers it
   directly:

   ```bash
   curl -s -H "Authorization: Bearer $ADMIN_TOKEN" https://<your-worker>/api/admin/kv-stats
   ```

   It returns the KV operations this Worker instance has done since it started, split per route
   (`admin GET videos`, `public settings`, `telegram webhook`, `media proxy`, ...) and sorted by
   what spent the most. Two honest limits, both printed in the reply: it is **per instance**, not
   account-wide, and the per-route split is approximate under concurrency — the *totals* are exact.
   It costs nothing to ask: the numbers are counted in memory, so the diagnostic cannot itself
   spend the quota it is measuring. If `admin GET videos` or `public settings` towers over the
   rest, you are looking at one of items 4 and 5 above.
5. **Every page of the site, through `/api/settings`.** The site (and the Pages
   middleware) asks the Worker which mode to render on every load, and that reply
   used to read **five KV keys each time**: mode, mode timestamp, redirect, ads, the
   view counter. That is traffic-proportional spending for a value that only ever
   changes when *you* edit it — 10,000 page views was 50,000 reads, half the daily
   budget, and a crawler counts as a page view. From `2026-12-10.5` the assembled
   reply is memoized in the Worker instance (10 s, `SETTINGS_MEMO_MS`, where `0`
   disables it) and every write path clears it, so your `/mode`, ad and counter
   changes land on the next request in that instance and within seconds everywhere
   else. The reply is still `no-store`, so no browser or CDN ever holds a stale mode.
6. **Telegram retrying your webhook.** If the Worker answers non-2xx to an update,
   Telegram re-delivers it for hours. It looks exactly like traffic. Ask the bot
   API directly: `GET https://api.telegram.org/bot<TOKEN>/getWebhookInfo` and read
   `pending_update_count` + `last_error_message`; a wall of `401` on
   `/telegram/webhook` in the Worker's status-code chart means `WEBHOOK_SECRET`
   and what Telegram was told no longer match (Part 5).
7. **The build, with nobody visiting.** Every deploy of the Pages project composes
   the SEO preview cards, and composing one means fetching that clip's poster from
   the Worker. On top of the per-clip fetch, each build asks `/api/videos` once and
   `/health` once. Publishes, a push, a manual run and the nightly backstop all pay
   that — a quiet night used to cost the full catalogue. Two things now stop it:
   **cards are reused**, and **the nightly run can skip**.
   - *Reuse* (`scripts/preview-card.mjs`): a build reads `/previews/state.json` off
     the live site and copies `/<previews|thumbs>/<id>.jpg` back out of the CDN for
     every clip whose publish stamp and poster URL are unchanged. Those are static
     Pages assets — free, unlimited, excluded from Functions by `_routes.json` — so
     the Worker sees zero requests for clips that did not change. Only new and
     edited clips are composed from source again. Switch it off with the build
     variable `VITE_CARD_REUSE=off` if you ever suspect a card is stale.
   - *Skip* (`.github/workflows/deploy.yml`): every build writes
     `/publish-stamp.json` holding the Worker build it rendered against. The nightly
     run compares that with the Worker's live `/health`; same stamp ⇒ nothing was
     published ⇒ no build, no feed fetch, no poster fetches, and the deploy job is
     skipped with it (otherwise a quiet night reads as a failed run). Pushes and
     manual runs never skip, and a Worker that does not answer builds anyway — the
     gate fails open.
   Cloudflare Pages still rebuilds on every push (that is its own trigger, not this
   repo's), so the per-clip saving on those builds comes from reuse, not skipping.
8. **A leftover trigger or project.** `worker/wrangler.toml` configures no cron
   schedule — but a rule added in the dashboard (Worker → Settings → **Triggers**)
   runs all day by itself, and the account-level request chart adds up *every*
   Worker and Pages project, including preview deployments and old experiments.

To find out which one you have, in about five minutes and with no code:
**Workers & Pages → `afterdark-bot` → Analytics/Metrics**, and break the requests
down **by route** and **by status code**. `/api/settings` at a steady 12/hour = an
open site tab; `/api/admin/views/daily` at 1/minute = the dashboard; 4xx floods on
paths that do not exist = scanners; 401/500 concentrated on
`/telegram/webhook` = retries. Then the Pages project's own **Functions
invocations** chart tells you whether the `_routes.json` above is doing its job.

### What to switch off if the number is still too high

Everything here is a build variable on the Pages project (Settings → Environment
variables → **redeploy**). None of it needs a Worker re-paste, and nothing else
about the site changes. Ranked by what each one actually buys:

| switch | set it to | requests saved | what you lose |
| --- | --- | --- | --- |
| **View counts** | `VITE_VIEWS=off` | 1 Worker request + 3 KV ops per play | "Views today" and the dashboard history stop growing. Counts already stored stay on the pages (`UserPlays`) and in the dashboard |
| **Build-time poster fetches** | `VITE_PREVIEW_LIMIT=300` | one Worker request per card/thumb the build makes — paid again on *every* build: each publish, and the nightly backstop | clips older than the newest 300 keep the Worker thumb and whatever card an earlier build made |
| **Grid images** | already shipped, nothing to set | **up to ~1 Worker request per visible card** — the largest line in a page view. `/thumbs/<id>.jpg` is a free static asset and the browser caches it for a day. Read the qualifier: this only pays once a build actually wrote those files. the deploy log ends with either `✓ N/M grid images are free static files` or `⚠️ 0/M … the saving simply is not live yet` — that line, not this table, is the proof | nothing: a clip with no build-time thumb falls back to the Worker, exactly as before |
| **Card fetches at build time** | shipped, on by default (`VITE_CARD_REUSE=off` to stop it) | one Worker request per *unchanged* clip per build, which on a 200-clip catalogue is 200 requests paid on every single deploy — including the nightly one | nothing you can see: an unchanged card is byte-identical, only its origin changes from Worker to your own CDN |
| **The nightly deploy itself** | shipped, automatic | the whole build when nothing was published: the feed fetch, every poster fetch, the Pages build minutes | nothing: there was nothing new to render. A Worker that will not answer forces the build anyway |
| **The mode read** | already shipped, nothing to set | one `/api/settings` per repeat load in the same tab (a fresh answer is reused for 10 minutes) | a mode you flip shows up to 10 minutes later on a reload — and instantly in a tab that is already open |

#### Which of these shrink on their own, and which wait for you

Being straight about the difference, because it is the whole question:

- **By itself, on the next deploy, with nothing for you to touch.** Card reuse
  (`/previews` + `/thumbs` copied from the CDN instead of the Worker), the nightly
  skip, the settings cache, `/thumbs/*` + `/previews/*` + the scanner paths staying
  out of Pages Functions. These need only a deploy of the code that already has them.
- **Only after you set one build variable and redeploy.** `VITE_VIEWS=off` (kills the
  play meter entirely) and `VITE_PREVIEW_LIMIT=300` (caps how many clips the build
  card-ifies). Both are opt-in on purpose: each one costs you a feature or coverage.
- **Never.** One `/api/videos` per page load is the catalogue itself — that request
  scales with visitors and no setting changes it. Scanner guesses still count as one
  request each on the Worker (the `_routes.json` trick only moves them off paid Pages
  Functions), and real traffic is what you are paying nothing for. There is no switch
  that makes live traffic stop counting; the free ceiling is 100,000 Worker requests a
  day and the only lever on that number is how many requests each visit generates.

How to watch one of them actually fall, rather than trusting this page: Workers &
Pages → `rawclips` → **Metrics → Functions invocations** and `afterdark-bot` →
Analytics → requests **by route**. Redeploy, then compare the same hour the next
day. `/api/settings` and the `*.php`-shaped 404s should drop without you doing
anything; the card lines only drop if the deploy log says cards were composed.

What **not** to cut, and why: `/api/videos` (one request per page load — it *is* the
site), the preview cards (a shared link without a picture is a link nobody opens),
the prerendered pages and `sitemap.xml` (the only reason Google indexes you), and
`/previews/` + `/thumbs/` (static assets: free, so keeping them costs nothing).

### Set fail-open before you need it

Pages project → **Settings → Runtime → Fail open / closed** → **fail open**. On the
free plan, that is the difference between "the redirect stops working for the rest
of the day" and "the site looks down".

Where to watch it: **Workers & Pages → `rawclips` → Analytics/Metrics** (Functions
invocations) and **→ `afterdark-bot` → Metrics** (Worker requests); account-level
totals sit under **Usage & Billing → Workers**. A Pages *preview* deployment serves
`noindex` automatically, so test builds never pollute Search Console — but their
requests still count.
---

## Troubleshooting

| Symptom | Cause and fix |
| --- | --- |
| `/health` shows `Hello World` | The code paste didn't replace everything. Part 2, steps 5–7 |
| `/health` shows `ok` but the bot never answers | Webhook not set or wrong secret → redo Part 5, then check `getWebhookInfo` |
| `/health` says `ok` with no `build …` after it, or an old date | You are still running the previous code: the paste did not deploy. Re-paste the file, then press **Deploy** (the editor saves a draft silently) |
| `/health` names the old hostname (or `site unset`) after a domain move | Two fixes, pick one. **From the dashboard:** sign in at the new `/admin/` and press **Link this domain** — it stores the origin in KV (`cfg:site`) and the bot links there on the next message, no deploy. **From Cloudflare:** Workers → your worker → Settings → Variables → edit `SITE_URL`, then **Deploy** (a variable change is inert until you deploy). The variable wins over what is stored, so if both are set and they disagree, the variable is what the bot uses. `node scripts/check-domain.mjs https://yourdomain.com --worker https://your.workers.dev` checks it for you |
| Bot answers `/start` with "not the owner" | Someone else already claimed it. Send `/start` from that account, or delete the `cfg:owner` key in KV (Storage → KV → `afterdark-videos` → `cfg:owner` → Delete) and send `/start` again |
| `/mode` says the switch is unavailable | The Worker is running old code. Re-paste the latest `worker/worker.js` and Deploy |
| I switched view counting off and the dashboard still shows numbers | Expected — `VITE_VIEWS=off` stops the site *reporting* new views; counts already in KV stay visible and the pages keep publishing them as `UserPlays` |
| Thumbnails stopped appearing after a build | The card step is optional by design: `⚠️ no preview cards …` in the build log means the posters were unreachable (or `VITE_PREVIEW_LIMIT` cut them off), so those clips use the Worker thumb again. Nothing is broken |
| `/videos` works but the site shows nothing new | Part 7 step 1–3: the `VITE_TELEGRAM_FEED_URL` variable, then re-run the deploy workflow |
| Dashboard says "admin-disabled" | `ADMIN_TOKEN` secret missing on the Worker → add it and Deploy |
| Dashboard says "Wrong token" | Typo, or a trailing space when pasting. Paste again carefully |
| Dashboard loads but every tab is empty and the console shows CORS | The Worker URL variable has a trailing slash or a path. It must be exactly `https://…workers.dev` |
| Mode switch flips, but the site keeps showing the catalogue | The site build has no `VITE_TELEGRAM_FEED_URL` (Part 7), or you're looking at a cached tab — reload it |
| New video is missing from `sitemap.xml` | Sitemaps are rebuilt at build time. Press **Rebuild site** in the dashboard (Part 4 GitHub secrets needed) or re-run the deploy workflow |
| "Too large" when forwarding a video | Telegram bots cannot download files over 20 MB. Compress it, or post a `t.me` link instead |
| Images/JS stop loading or pages 404 around the same time every day | The daily Functions allowance ran out: Part 10. Set **fail open**, confirm `public/_routes.json` still excludes the asset folders, and check invocations in the project's Metrics |
| Requests climbing while the site has no visitors | One of the six generators in Part 10 — an open tab (now gated on visibility), repeat view POSTs (now remembered per session), scanners, Telegram webhook retries, **the build itself** (poster fetches, now reused from the CDN), or a leftover cron. Route + status-code charts say which |
| A card looks stale after I edited a clip | It should not: reuse is keyed on `updatedAt` **and** the poster URL, so an edit invalidates it. If one survived, check that the Worker actually reports a changed `updatedAt`, or set `VITE_CARD_REUSE=off` for one deploy to force a full rebuild |
| The nightly deploy skipped and a clip is missing from the sitemap | The gate only skips when the Worker's `/health` build equals the stamp the deployed site was built against, so an unchanged stamp means no publishes. Force a run with **Actions → Deploy to GitHub Pages → Run workflow** (manual runs never skip) |
| `npm run verify` fails on "every one of the … static files in `dist/` is excluded" | You added a folder under `public/` (or a new asset extension). Add one `exclude` rule to `public/_routes.json` — that is the whole fix |

---

## Hard rules (the ones that waste an evening if broken)

1. Secrets go in **Secret** fields only — never in the code, never in chat.
2. After changing a binding, secret, or variable on the Worker, click
   **Deploy** again. Changes without a deploy are not live.
3. The KV binding name must be exactly `VIDEOS`.
4. The site variable is the Worker **origin** only — no path, no slash.
5. `ADMIN_TOKEN` and `WEBHOOK_SECRET` must be different strings.
6. A new asset folder in `public/` gets an `exclude` rule in
   `public/_routes.json`, or it is billed as a Function invocation (Part 10).
7. Nothing may poll on a timer that runs in a hidden tab: read
   `document.visibilityState` inside the callback (Part 10, "nobody is
   visiting"). A dashboard tab left open overnight is a request generator.

---

## Tear-down (if you ever want it gone)

Cloudflare dashboard → your Worker → **Settings** → **Delete**; then KV →
`afterdark-videos` → delete. The site falls back to its built-in catalogue and
public mode. Nothing on the website needs changing.
