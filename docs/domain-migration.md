# Buying a domain and putting this site on it

The question this file answers: *I bought (or am about to buy) a domain and I want
it hosted on Cloudflare like the site already is — what do I actually do after the
purchase?*

Short answer: **one build variable, then a handful of clicks.** Nothing in this
codebase hardcodes a hostname — not the pages, not the sitemap, not the admin
dashboard, not the Worker. `VITE_SITE_URL` is the only place the outside world's
address is written down, and everything else (canonicals, `og:url`,
`sitemap.xml`, `robots.txt`, JSON-LD `url` fields, and now the redirect that
catches the old hostname) is derived from it. The parts you have to do by hand are
the Cloudflare dashboard, the Search Console property, and the links you have
already sent out.

The click-order matters more than the clicks themselves. Done out of order, a
Pages custom domain returns **522** for twenty minutes and people conclude the
domain is broken.

---

## 0 · What changes, and what does not

| Follows `VITE_SITE_URL` automatically | Must be re-entered by you |
| --- | --- |
| `<link rel=canonical>` on all 27 built pages | `VITE_SITE_URL` itself, on the Pages project |
| `og:url` / `twitter:` block on every page | the *other* Pages build variables (they do not migrate between projects) |
| `sitemap.xml` (every `<loc>`) + `robots.txt`'s `Sitemap:` line | `SITE_URL` in the **Worker**'s environment — a different dashboard, a different box (or the dashboard's own **Link this domain** button, which writes KV `cfg:site`) |
| The live SEO head the middleware builds for videos published after a build | a Search Console property for the new host |
| The `301` that moves any *other* hostname onto the canonical one | nothing in the bot, and nothing per-clip: video links are `/watch/<id>/<slug>/` now and the older `/v/<id>/` and `/#/watch/<id>` shapes still open the same clip (see §6) |

`worker/worker.js` keeps its `*.workers.dev` address and its Telegram webhook.
Moving the website does **not** move the Worker, and it should not — the Worker's
host is what the video player and the Telegram feed already know. If you ever
rename it, that is a second, separate migration.

---

## 1 · Before the purchase takes

Cloudflare Registrar will refuse a registration unless the account is ready, and
the reasons are dull rather than technical:

1. **Your account email is verified.** ICANN requires registrant verification. If
   the verification mail sits unread, the registration either fails or — worse —
   the domain is put on a **clientHold with parking nameservers** and the site
   stops resolving until you click the link. Do this step first, before you start
   shopping for names.
2. **A valid payment method is on file.** Not "add it later at checkout".
3. **Contact details that are real.** Registrant first/last name (≥2 letters),
   email, phone with country code, street address, city, state/province, country,
   postal code. ASCII only. Organisation is optional for most TLDs. Cloudflare
   redacts this from public WHOIS where the registry allows it, but inaccurate
   contact data is a suspension reason, not a cosmetic one.
4. **Decide the TLD before you search.** Cloudflare does not carry every ending,
   and it never lists an internationalised (non-ASCII) domain. The dashboard shows
   the exact price per TLD — Cloudflare charges the registry fee with no markup,
   which is why a `.com` costs noticeably less there than at a promotional
   registrar and why a `.org` or a new gTLD does not. Look at the **renewal**
   number in that list, not the intro number you would see elsewhere.

### What you are agreeing to

* **Auto-renew is ON by default** for every registration. Leave it on. Cloudflare
  charges the card roughly 30 days before expiry and retries three times; a failed
  renewal is almost always a dead card. If it lapses anyway there is a ~40-day
  grace window, then a ~30-day redemption period with a restore fee, then deletion.
* **Cloudflare must be your DNS.** A domain registered at Cloudflare Registrar has
  to run on Cloudflare nameservers for its whole life — you cannot keep DNS at
  another provider while registered there. For this site that is a feature (the
  apex domain works with Pages because of it), but it is a lock-in to decide about
  knowingly.
* **You cannot move it away for 60 days.** ICANN blocks any transfer of a domain
  registered within the last 60 days — and a change to the registrant name,
  organisation or email restarts that clock. Do all your contact edits in one go.
* **Registration is a purchase of a year, not a trial.** Cloudflare's registration
  docs describe no refund window, so budget the name as spent the moment you
  confirm it.
* There is no separate WHOIS-privacy product to switch on: redaction is the default
  behaviour where the registry allows it.

---

## 2 · Attach the domain to the Pages project

Do this **from the Pages project**, not by hand in DNS. This is the step people
skip, and it is exactly what produces the 522: a CNAME you typed yourself, pointing
at `rawclips.pages.dev`, for a hostname Pages has never heard of.

1. **Workers & Pages → `rawclips` (your project) → Custom domains → Set up a domain.**
2. Type the **apex** — `yourdomain.com`, no `https://`, no `www`, no trailing
   slash. Continue.
3. The zone for a domain you just registered at Cloudflare Registrar already exists
   and already points at Cloudflare's nameservers, so the screen offers to create
   the DNS record itself. Accept it. **You do not write a record, an A/AAAA pair, a
   CAA entry, or an IP address.** For an apex, Cloudflare uses CNAME flattening,
   which is what makes a root domain work with Pages at all.
4. **Activate domain.** It sits at *Verifying* for a minute or two, then goes
   *Active*. If it is still verifying after ~15 minutes, the blockers are: a Worker
   route or Cloudflare Access policy already on that hostname (remove it), a
   hand-made conflicting record, or a CAA record that excludes the CA Cloudflare
   picked (each custom domain gets its own certificate; observed issuers include
   Google Trust Services, so `pki.goog`, `letsencrypt.org` and `ssl.com` are the
   names a CAA allow-list has to contain).
5. **Add `www.yourdomain.com` the same way.** A wildcard (`*.yourdomain.com`) is not
   supported as a Pages custom domain, so each hostname you want is added by name.

The certificate is issued automatically. You never upload, paste, or renew one.

### If you bought it somewhere else instead

Nothing here depends on Cloudflare being your registrar — but an **apex** domain on
Pages does depend on Cloudflare running your DNS. So either move the nameservers, or
accept a subdomain.

**Move the nameservers (this is what makes `yourdomain.com` itself work):**

1. **Turn off DNSSEC at your current registrar first**, if it is on. Signatures tied
   to the old provider will not validate once Cloudflare answers, and the symptom is
   a domain that simply stops resolving. Cloudflare's own guidance is to wait ~24
   hours after disabling it before changing nameservers; you can switch DNSSEC back
   on with one click once the zone is Active.
2. **Websites → Add a site** (onboard a domain) → type the apex → pick the **Free**
   plan. Cloudflare scans the old zone and imports records — and warns the scan is
   not guaranteed to find everything, so compare MX/TXT yourself if the domain
   carries mail.
3. Cloudflare shows you **two nameservers**. Copy them exactly, paste them into your
   registrar's domain control panel replacing the old pair, save.
4. Wait for the zone to go **Pending → Active** (minutes, officially up to 24 hours;
   there is an email when it flips). You cannot add the custom domain in Pages before
   this, and the Pages screen will not let you.
5. Now run §2 from step 1 — `Custom domains → Set up a domain` — exactly as above.

**Keep the nameservers where they are:** only a **subdomain** works. Add
`www.yourdomain.com` in Pages first, then create the CNAME it tells you to create at
your DNS provider pointing at `rawclips.pages.dev`. Doing it in the other order —
the record before the Pages association — is the documented cause of a **522**. The
apex (`yourdomain.com` with no `www`) is not available this way on Pages, because
an apex cannot legally hold a CNAME and Cloudflare's flattening needs the zone.

### SSL/TLS mode

Leave the zone's encryption mode at **Full**. **Flexible** is the one setting that
genuinely breaks this site: Pages answers on HTTPS, so Flexible asks Cloudflare to
talk HTTP to it, and the result is an endless `ERR_TOO_MANY_REDIRECTS` loop that
looks like the middleware's fault. (It is not — the middleware's redirects are
`301`/`302` with an explicit `Location`, and it never emits a loop.)

---

## 3 · Tell the build who you are

**Pages project → Settings → Environment variables (Production) → `VITE_SITE_URL`:**

```
VITE_SITE_URL = https://yourdomain.com
```

Bare origin. No trailing slash (the build strips it anyway), no path, no `www`.
If it carries a path, the canonical-host redirect in `functions/_middleware.ts`
deliberately does nothing — it refuses to invent path arithmetic — so the hostname
would be duplicated rather than moved. `npm run verify` now catches the drift
between the variable and the URLs the build publishes.

Then redeploy so the variable reaches the prerender step (a build variable changes
nothing until a build runs with it).

**Everything else you had set has to be re-checked, not re-created** — as long as
you attach the domain to the *same* Pages project, which is what §2 does. Build
variables live on the project; they do not migrate. So:

* If you stayed on one project: `VITE_TELEGRAM_FEED_URL`, `VITE_DIRECT_MODE`,
  `VITE_GOOGLE_SITE_VERIFICATION`, `VITE_PREVIEW_LIMIT`, `VITE_VIEWS` are all still
  there. Only `VITE_SITE_URL` changes.
* If you made a *new* Pages project for the new domain: every one of those is
  missing on the new project, including the ones you set months ago. That is how a
  migrated site quietly loses its grid thumbs and starts spending Worker requests
  again. Copy them across, then read the build log — it prints whether the thumbs
  shipped.
* **The Worker's own `SITE_URL` is a different setting in a different place**
  (Workers & Pages → the Worker → Settings → Variables), and it is the one field a
  migration genuinely forgets: a variable does not move with the code, and nothing the
  site serves reveals what it says. It is what the bot's `/admin` message links to.
  Two ways to fix it, and you only need one:
  1. **from the new dashboard** — sign in at `https://yourdomain.com/admin/` and press
     **Link this domain**. That stores the origin into KV (`cfg:site`) and the bot uses
     it immediately, no deploy, no Cloudflare screen;
  2. **from Cloudflare** — set `SITE_URL=https://yourdomain.com` and press **Deploy**
     (a variable change is inert until you deploy).
  If both are set, **the variable wins**: it is the stated intent, and a stale KV entry
  must not silently override a decision you made in the dashboard. `/health` prints the
  origin *and* which of the two it used, so `curl https://<worker>/health` settles a
  half-migration in one line — and `scripts/check-domain.mjs https://yourdomain.com
  --worker https://<worker>` compares it against the host it is checking.
  Leaving it unset is not fatal: the feed and the bot still work, and `/admin` in the bot
  degrades to plain text naming the path instead of a clickable link.

---

## 4 · Prove it before you tell Google

Local, with the same variable the build will get:

```bash
VITE_SITE_URL=https://yourdomain.com VITE_TELEGRAM_FEED_URL=https://afterdark-bot.<you>.workers.dev \
  npm run build && npm run verify
```

Then look at the output rather than trusting it:

```bash
head -c 400 dist/sitemap.xml                       # every <loc> on the new host
grep -o 'rel="canonical" href="[^"]*"' dist/v/*/index.html | head
```

`npm run verify` fails the build if any canonical, `og:url`, `<loc>` or `robots.txt`
entry names a hostname other than the one it was told to use, and if a leftover
preview hostname (`pages.dev`, `workers.dev`, `github.io`) survives anywhere the
crawler is pointed.

Live, after the deploy:

```bash
curl -sI https://yourdomain.com/            | head -3   # 200, and the canonical inside says yourdomain.com
curl -s  https://yourdomain.com/robots.txt              # Sitemap: https://yourdomain.com/sitemap.xml
curl -sI https://rawclips.pages.dev/v/<id>/ | head -4   # 301 → https://yourdomain.com/v/<id>/
curl -sI https://www.yourdomain.com/        | head -4   # 301 → https://yourdomain.com/
```

Those two `301`s are `canonicalHop()` in `functions/_middleware.ts`: once
`VITE_SITE_URL` names a host, *every other host that answers is treated as a copy
of the site* and is moved to the original — permanently, with the path and query
intact, and without spending a Worker request or a database read to decide. That is
also what makes `www` behave: add both hostnames to Pages (§2 step 5), set the apex
as `VITE_SITE_URL`, and `www` redirects itself. No Cloudflare rule, no extra
hostname plumbing, and it survives a move to a third domain later.

Two deliberate exceptions, both there to protect *you*:

* **`/admin` is never moved.** The dashboard branch runs first, so you can always
  reach the control panel from the Pages hostname — including the day you forget
  why the new domain is not answering yet.
* **A `301` outlives its headers.** The response is only cacheable for an hour
  (`public, max-age=3600`, so a mistake heals on its own), but the *status code* is
  the permanent one: browsers and Google remember the move long after that. So be
  sure of `VITE_SITE_URL` before publishing — and if you change your mind, the rule
  follows the variable on the next deploy, while visitors who already learned the old
  hop may keep coming to the host they were sent to.

---

## 5 · Google: this part is a new property, not a setting

Search Console does not "move" a site. A hostname is the unit of verification, so:

1. <https://search.google.com/search-console> → **Add property** →
   **Domain** property → `yourdomain.com`. This one property covers `www` and every
   subdomain forever. It asks for a single `TXT` record — add it in **yourdomain.com
   → DNS** in the Cloudflare dashboard (Cloudflare's DNS propagates in seconds, not
   hours) and click *Verify*.
2. Also add the **URL prefix** property `https://yourdomain.com/` if you want the
   sitemap and most reports in their usual shape.
3. **Sitemaps** → submit `https://yourdomain.com/sitemap.xml`.
4. **URL Inspection** on `https://yourdomain.com/` and three video pages →
   *Request indexing*. Do not request hundreds at once; the queue is not a boost.
5. **Change of Address** tool (Settings → Change of address, *in the old property*)
   — this is the one case it is built for: a whole host moving to a different domain,
   with `301`s already live. Its rules, from Google's own page:
   * you must be an **owner** of both properties, under the **same** Google account;
   * the **source** must be a **domain-level** property — `https://rawclips.pages.dev`
     qualifies, a path like `https://host/Afterdark/` does not;
   * it does not move subdomains, so if `www` ever carried traffic, run it per host;
   * it checks for real `301`s before it accepts, which is why §4 comes first.
   If you never verified the old host, you can: a pages.dev hostname cannot be
   DNS-verified (you do not own `pages.dev`), but a URL-prefix property accepts the
   meta tag this repo already emits — set `VITE_GOOGLE_SITE_VERIFICATION` to the
   token, deploy, and verify `https://rawclips.pages.dev/`. Then submit the move.
   **Bing is the one place a move needs a hand.** Its token is bound to a hostname and it
   lives as a literal line in `index.html` (not a build variable), so for a genuinely new
   registered domain: <https://www.bing.com/webmasters> → **Add a domain** → copy the new
   `msvalidate.01` content over the old one in `index.html` → deploy. One line, and every
   built page carries it; `npm run verify` fails the build if a document ends up with zero
   or two. If the new host is a subdomain of a domain you verified as a *domain property*,
   nothing to do.
   If that feels like more trouble than it is worth, skip it: the `301`s and the new
   sitemap are the load-bearing signals, and the tool only speeds up what they
   already tell Google. Keep the old property either way, so you can watch the
   impressions fall on `pages.dev` and rise on the new host. **Keep the redirects up
   for at least 180 days** — past that, Google treats the old host as unrelated.
6. If the site is still in its first weeks: expect nothing. A new domain starts with
   zero history, and the `301`s preserve *relative* signals rather than transferring
   them. Weeks, not days.

---

## 6 · The links you already sent

Everything you pasted into Telegram, WhatsApp or X before the move points at
`rawclips.pages.dev`. It still works: the first hop is the new `301`, and the chat
app follows it when it fetches the card. Nothing needs re-sending. The one thing
that does change retroactively is *appearance* — a bot that shows the resolved URL
in its preview will start showing the new domain, which is the whole reason to do
this.

If the site is in **direct mode** (admin → Public mode → redirect): `redirectTarget`
in the middleware refuses to redirect a visitor onto the site's own origin, so the
offer URL must be checked by hand on the new host. If you ever point that setting at
`https://yourdomain.com/...` you have built a loop that the code will politely
decline to follow — and the visitor sees a page instead of your offer.

---

## 7 · Keep `rawclips.pages.dev`

Do not delete the Pages project, do not "detach" the default hostname (you cannot —
it is the project's address), and do not buy a redirect for it. Cloudflare's own
guidance for retiring `*.pages.dev` is Cloudflare Access on the previews or an
account-level Bulk Redirect; both are unnecessary here because the middleware already
answers the wrong hostname with a `301`, on the production deployment, for free.

What the preview hostname is still for: branch previews you can click without
touching production, and the URL in this Arena session. Both keep working, and both
now bounce to the real domain once `VITE_SITE_URL` is set — which is what you want
from a crawler's point of view, and mildly annoying when you wanted to look at the
preview. Set `VITE_SITE_URL` on the **Production** environment only, and preview
builds keep serving their own host.

---

## 8 · What can still go wrong

| Symptom | Cause | Fix |
| --- | --- | --- |
| `522` on the new domain | the DNS record was made by hand instead of in Pages → Custom domains | delete the record, run §2 |
| Redirect loop, `ERR_TOO_MANY_REDIRECTS` | zone encryption mode is **Flexible** | set it to **Full** |
| Site loads but canonicals/`<loc>` still say the old host | no deploy ran after `VITE_SITE_URL` was added | trigger a build; `verify` will fail loudly |
| Player page or Telegram link names the old host | the **Worker's** `SITE_URL` variable was not updated (it is a variable, so nothing carries it over) | Worker → Settings → Variables → **Deploy**, or press **Link this domain** in the new `/admin/` (KV `cfg:site`, no deploy). `curl https://<worker>/health` says which one the Worker is using |
| New domain 301s back to `rawclips.pages.dev` | `VITE_SITE_URL` on the Pages project still names the old host — see §10 | Set it, redeploy, re-check |
| Apex works, `www` does not | `www` was never added as a custom domain | §2 step 5 |
| Domain resolves to a Cloudflare parking page | the registrant email verification was never completed | click it — the nameservers come back automatically |
| New domain 404s on `/browse/pov/` | the build ran before the category pages shipped, or a stale cache | rebuild; purge the cache for that URL |
| Zero impressions after two weeks | normal for a fresh host, and doubly normal for adult content | keep publishing; markup raises legibility, not the ceiling |

---

## 9 · Costs, and the things nobody volunteers

* The domain year is the only money in this runbook. Pages, the zone, the
  certificates and the redirects are all on the Free plan.
* **A registrar is not a host and not a DNS manager you can shop around.** Cloudflare
  Registrar means Cloudflare DNS. If you ever want Cloudflare in front of a site
  hosted somewhere else, you buy the name elsewhere or transfer it out after 60 days.
* **Adult content.** Legal adult material is not prohibited by Cloudflare's
  registrar or hosting terms, and nothing here depends on hiding it — the site
  self-labels with `rating=adult`, `RTA-5042-1996-1400-1577-RTA` and
  `isFamilyFriendly: false`. What that honestly costs you: SafeSearch filters those
  pages from default results, so the head terms in this niche are not yours; the
  traffic that is winnable is branded and long-tail searches, category pages, image
  results, and traffic from outside Google. Ad networks and payment processors are a
  separate problem and Cloudflare does not solve them. Buy the name you can say out
  loud; do not expect Google to hand you the niche.
* Do not "SEO" the move: no new `robots.txt` experiments, no `noindex` on the old
  host (a `noindex` on a page you want redirected *blocks* the signal the `301` is
  trying to deliver), no mass re-writing of titles at the same time. One change per
  deploy, so when the numbers move you know which change moved them.

## 10 · This site, concretely: `amateurbae.com`

Measured on **2026-12-09**, the day it was bought (Verisign RDAP for `.com`, plus a Google
DNS-over-HTTPS lookup of the delegation — facts about the domain, not guesses from this repo).
This table is kept as the starting state; the live state as of 2026-12-10 is
**§11 — the move is done, measured**:

| what | value | what it means |
| --- | --- | --- |
| registered | 2026-12-09T19:45:26Z, expires 2027-12-09 | bought hours ago; the ICANN **60-day transfer lock** runs until ~2027-02-07 |
| registrar | **NameSilo, LLC** (IANA 1479) | *not* Cloudflare Registrar → §2's "bought it somewhere else" branch is the one that applies |
| status | `clientTransferProhibited` | the normal registrar lock; harmless while the domain stays put |
| DNSSEC | `delegationSigned: false` | **off** — no DS record to remove, so the nameserver switch needs no 24-hour wait |
| nameservers | `ns1.cloudoon.com`, `ns2.cloudoon.net`, `ns3.cloudoon.org` | pointed at a hosting provider's DNS, not Cloudflare and not NameSilo's defaults |
| resolution | **SERVFAIL** — "name servers did not respond" (49.12.105.164, 158.69.211.95, 57.128.250.247); `www` → REFUSED | the delegated servers are not answering for the zone, so **the domain does not resolve anywhere yet.** No visitor, no crawler, no certificate |

So today the only thing standing between this domain and the site is step 1 below. Do not
start at Pages — a custom domain added to Pages while DNS is dead sits at *Verifying* and
confuses the picture.

### The order for this domain

1. **Replace the nameservers at NameSilo.** Log in → **Domain Manager** → tick
   `amateurbae.com` → **Change Nameservers** (top bar) → **remove the three Cloudoon
   entries entirely** (leaving them alongside does not work) → paste the **two**
   nameservers Cloudflare showed you when you ran **Websites → Add a site →
   `amateurbae.com` → Free plan** → **Submit**. DNSSEC is already off, so nothing else to
   disable. NameSilo pushes the change immediately; global propagation is officially up to
   24–48 h, in practice minutes on Cloudflare.
2. **Wait for the zone to say Active** in Cloudflare (an email arrives). Until then
   `dig amateurbae.com` still fails and that is normal.
3. **Pages → `rawclips` → Custom domains → Set up a domain** → `amateurbae.com` → accept
   the record Cloudflare proposes → **Activate domain**. Then repeat for
   **`www.amateurbae.com`** — that second hostname is what the middleware turns into a
   `301` instead of a duplicate site.
4. **Set the variable on the Pages project** (Settings → Environment variables →
   Production, plaintext so it shows in the build log):
   ```
   VITE_SITE_URL = https://amateurbae.com
   ```
   Then redeploy. Every canonical, `og:url`, `<loc>` and the `robots.txt` pointer become
   `amateurbae.com`, and `rawclips.pages.dev` starts answering `301`.
5. **Set the Worker's `SITE_URL` variable** (Workers & Pages → `afterdark-bot` →
   Settings → Variables) to `https://amateurbae.com` too. This one is easy to forget
   because it lives in a different screen: it is what the player page and the admin's
   "open in Telegram" links are built from.
6. **Confirm the other Pages variables survived** (`VITE_TELEGRAM_FEED_URL`,
   `VITE_DIRECT_MODE`, `VITE_GOOGLE_SITE_VERIFICATION`, `VITE_PREVIEW_LIMIT`,
   `VITE_VIEWS`) — they live on the project, and §2 keeps you on the same project, so they
   should. Read the build log: it prints whether the grid thumbs shipped.
7. **Prove it, from your own machine:**
   ```bash
   node scripts/check-domain.mjs https://amateurbae.com --old https://rawclips.pages.dev
   ```
   It fetches the live site and reports, with the observed value next to every line: one
   hostname across canonical/`og:url`/`<loc>`/robots, a video page and a category page that
   answer 200 and are indexable, the dashboard unmoved and still `noindex`, the card image
   actually loading, which Worker build the live stamp reports, whether `http` is forced to
   `https`, whether `www` is a `301` rather than a second copy — and whether
   `rawclips.pages.dev` finally moves here instead of serving a duplicate.
8. **Search Console:** add the **Domain** property `amateurbae.com`, verify with the single
   `TXT` record in Cloudflare DNS, submit `https://amateurbae.com/sitemap.xml`, then URL
   Inspection on the home page and three video pages. Then §5 step 5 for the Change of
   Address tool.
9. **Decide about the GitHub copy.** `https://nior122.github.io/Afterdark/` is a *sub-path*
   deployment, which is why `src/lib/site.ts` and `scripts/prerender.mjs` still fall back to
   it: that fallback also sets the asset base path, so pointing it at a domain-root origin
   would break the GitHub copy's file URLs. Leave it building with its own origin (or
   disable GitHub Pages in the repository settings and stop the workflow's deploy job) —
   what you must not do is set `VITE_SITE_URL=https://amateurbae.com` for the GitHub build.

### If the new domain bounces back to `rawclips.pages.dev`

That is the state this project was in, and the shape of the fix is worth writing down
because the symptom points at the wrong suspect ("the old hostname must be hardcoded
somewhere"). Two measurements settled it:

| checked | result | conclusion |
| --- | --- | --- |
| `amateurbae.com` NS records | `aliza.ns.cloudflare.com`, `rob.ns.cloudflare.com` | the nameserver switch happened; Cloudflare is serving the zone |
| `https://amateurbae.com/sitemap.xml` | it answers, and **every `<loc>` reads `https://rawclips.pages.dev/...`** | the deployed build ran with `VITE_SITE_URL=https://rawclips.pages.dev` |

So the domain redirects because **the Pages build variable still names the free
hostname**, and the host hop added in §4 obeys it: a request arriving on a host that
is not the configured origin gets a `301` to the configured origin. The rule was
written to move `.pages.dev → your domain` and it has no opinion about direction; it
only knows what the variable says.

Three things to do, in this order:

1. **Pages → `rawclips` → Settings → Environment variables → Production** → set
   `VITE_SITE_URL = https://amateurbae.com` (the variable has to exist *before* the
   deploy, since Pages reads it at build time).
2. **Redeploy** — a variable change does nothing to a build that already ran. After this,
   the canonicals, `og:url`, `sitemap.xml`, `robots.txt` and the `301` all point at the
   domain, and the direction flips: `rawclips.pages.dev` now moves visitors *to*
   `amateurbae.com`.
3. **Worker → `afterdark-bot` → Settings → Variables → `SITE_URL`** =
   `https://amateurbae.com`, then **Deploy**. Separate box, separate failure: the player
   pages and the admin's "open in Telegram" links are built from it.

Then prove it:

```bash
node scripts/check-domain.mjs https://amateurbae.com --old https://rawclips.pages.dev
```

**Nothing in this repository hardcodes `rawclips.pages.dev`.** The string appears in the
nightly workflow only as the default target of a "is the deployed copy fresh?" probe, in
the docs as prose, in one test fixture, and in one code comment. `src/lib/site.ts` and
`scripts/prerender.mjs` fall back to `https://nior122.github.io/Afterdark`, which is a
different host and a sub-path — not the Pages name.

### Why the bounce is now impossible (and what still needs the rebuild)

`functions/_middleware.ts` gained `siteOrigin()` and a platform-host guard: a hostname a
platform hands out for free (`*.pages.dev`, `*.workers.dev`, `*.github.io`, `*.vercel.app`,
`*.netlify.app`) is treated as an alias of a deployment, never as the identity of a site. So
when the variable names a platform hostname **and the request arrives on a real domain**, the
domain wins: no hop, and the runtime-built video head canonicalises to the host that answered.
The guard is one-directional — a branch preview still defers to its project's `pages.dev`
name, and a real domain is still the canonical that everything else moves onto.

Do not read that as a substitute for step 1. The guard stops the *bounce*; the **prerendered**
pages keep whatever origin they were built with, so until a build runs with the new variable,
`amateurbae.com` serves pages whose `rel=canonical` and `og:url` name `rawclips.pages.dev` —
which tells Google the old host is the real one. That is worse for a site you are trying to
rank than the redirect was. Set the variable, deploy, then run the checker.

### What a crawler sees before the delegation answers

*(This is what `amateurbae.com` was for its first day; §11 has the state after the move.
Kept because every freshly bought domain starts here, and because it is the honest answer to
"what happens if I never finish step 2".)*

Nothing. While the nameservers answer SERVFAIL the domain cannot be indexed, cannot be
verified in Search Console (the DNS `TXT` record is not readable until Cloudflare is serving
the zone) and cannot be tested at all. Meanwhile the old host is the only real copy of the
site, every link already sent works, and an unfinished move costs nothing beyond the domain
fee — so there is no urgency past step 1.

What is NOT harmless is finishing the DNS and skipping the rebuild. That is the state where
the new domain answers real visitors and serves them pages whose `rel=canonical` and `og:url`
name the old host: the move looks complete from outside and tells Google the opposite.

## 11 · The move is done: measured on the live host (2026-12-10)

Not a claim about the code — what the running site answers. Each line is a fetch of the
deployment, the same shape `scripts/check-domain.mjs` prints.

| probed | observed | verdict |
| --- | --- | --- |
| `amateurbae.com` A records | `172.67.151.220`, `104.21.1.19` (Cloudflare proxy), TTL 300 | DNS live, zone active, proxied |
| TLS + edge | `TLSv1.3`, `h2`, `colo=IAD`, `h=amateurbae.com` | the certificate is issued and trusted |
| `https://amateurbae.com/sitemap.xml` | every `<loc>` on `https://amateurbae.com` — home, 15 category pages, one per video, `<lastmod>2026-12-10` | **`VITE_SITE_URL` took effect and a build ran with it** |
| `https://amateurbae.com/robots.txt` | `Sitemap: https://amateurbae.com/sitemap.xml`, `Disallow: /admin` | the pointer moved too |
| `https://www.amateurbae.com/` | **301 → `https://amateurbae.com/`**, final 200 | `www` is a hop, not a second copy — no Cloudflare rule was needed |
| `https://rawclips.pages.dev/` | **301 → `https://amateurbae.com/`**, final 200 | the direction flipped: the old host now defers |
| a `/v/<id>/` page | 200, **no redirect**, `og:title` + description present, `og:image` = `https://amateurbae.com/previews/<id>.jpg` at **1200×630, 39.5 kB** | shareable pages and chat cards live on the new domain |

So: one hostname, permanent redirects off the two aliases, and the prerendered metadata
rebuilt. Everything §2–§5 asked for is in place.

### Still open, and why

1. **Search Console.** Nothing outside Google can tell you whether the property exists.
   Add the **Domain** property `amateurbae.com` (the DNS `TXT` now verifies in seconds),
   submit `https://amateurbae.com/sitemap.xml`, and URL-Inspect the home page plus three
   video pages. Then §5 step 5 for the Change of Address tool, if you also verify
   `https://rawclips.pages.dev` as a URL-prefix property.
2. **The Worker's `SITE_URL`, checked instead of guessed.** The Worker holds its own copy of
   the site origin, and no page on the site is built from it — it only ever surfaces inside a
   bot reply, which is why a finished domain move can leave the bot linking the old host in
   silence. `GET /health` now prints it:

   ```bash
   curl -s https://afterdark-bot.<you>.workers.dev/health
   # AmateurBae Telegram bot worker: ok · build 2026-12-10.1 · site https://amateurbae.com
   node scripts/check-domain.mjs https://amateurbae.com --worker https://afterdark-bot.<you>.workers.dev
   ```

   `site unset` or an old hostname means: Workers → Settings → Variables → set
   `SITE_URL = https://amateurbae.com`, then **Deploy** — a variable change on a Worker does
   nothing until you deploy it. The same line reports the build stamp, so it also answers
   "is the Worker I am talking to the Worker in this repository?"
3. **Watch the index grow, not the redirects.** Nothing left to configure on the hostname.
4. **Some `<image:loc>` entries still name a third-party CDN.** A clip gets a self-hosted
   card only while it is inside `VITE_PREVIEW_LIMIT` (and only if `sharp` installed on the
   build host); the rest of the sitemap points at the source poster — `cdn4.telesco.pe`,
   `static-ca-cdn.eporner.com` and friends. Google accepts a third-party image URL, but a host
   that hotlink-blocks or expires its thumbs contributes nothing, and the entry silently
   disappears from Image Search. `npm run verify` prints how the split falls in the current
   build; raising `VITE_PREVIEW_LIMIT` (and re-running the build) is the lever, not editing the
   sitemap.
5. **The GitHub Pages copy** (`https://nior122.github.io/Afterdark/`) still builds with its
   own sub-path origin, on purpose — see §10's note about the asset base path. It is a third
   copy of the site now; either retire it in the repository settings or leave it and accept
   that it will never consolidate, because GitHub Pages cannot run the middleware that would
   redirect it.

### Closed after the measurements above

Two things the table could not fix on its own, both shipped since:

* **The home page now has a card image.** It arrived with `"image": null` for one reason:
  `public/og-cover.jpg` did not exist, and the build only advertises an image it can find. It
  is 1200×630, 77 kB today, encoded with full 4:4:4 chroma (at the usual 4:2:0 a seam cuts through
  the wordmark's letters), and it lives in the repository rather than being generated during
  the build, so a host without the dev toolchain still ships it. Regenerate with
  `python3 scripts/og-cover-svg.py && npm run og-cover`. The head also carries
  `og:image:width`/`height`/`type`/`alt` measured from the file, and both suites check that
  claim against the bytes rather than against the build's intentions.
* **The Worker's `SITE_URL` is readable from outside** (item 2 above): "did the bot move with
  the site?" is a `curl`, not a memory.

### What to expect from here

The domain was registered on 2026-12-09, so it has **one day** of history and no backlinks of
its own. The redirects preserve what existed on the old host; they do not create trust. Weeks,
not days, before the picture settles — and for an adult catalogue, SafeSearch keeps the head
terms out of reach whatever the markup says. The measurable wins you already have are the
correct ones: indexable per-video URLs, a sitemap that names the right host, cards that render
in chat apps, and a single canonical hostname.

## Where the code agrees

* `src/lib/site.ts` — the origin, read once, `import.meta.env.VITE_SITE_URL`.
* `scripts/prerender.mjs` — refuses to pretend: it prints a warning naming the
  fallback host when `VITE_SITE_URL` is unset.
* `scripts/seo.mjs` — `absoluteUrl()`, `videoPageUrl()`, `categoryPageUrl()`,
  `sitemapXml()`, `robotsTxt()`: every published URL, from one origin.
* `functions/_middleware.ts` — `canonicalHop()` (§4) and the live-head branch that
  uses the same variable for videos published after the last build.
* `scripts/check-domain.mjs` — `npm run verify:domain -- https://yourdomain.com`: the same
  questions asked of the *live* host instead of of `dist/`. Not in CI on purpose; it is for
  the evening you move.
* `scripts/verify.mjs` — "one hostname" block: the build fails if the URLs it
  publishes disagree with each other, or if a preview hostname survives.
* `docs/google-search-console.md` — the index-side half of this: verification,
  sitemaps, and what markup does and does not buy you.
