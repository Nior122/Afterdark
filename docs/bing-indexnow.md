# Bing IndexNow: telling search engines the moment a clip changes

Google gets its news from `sitemap.xml` plus a rebuild. Bing (and Yandex, Seznam, and Naver —
they all share one endpoint) has a better mechanism, and it is the one this site uses:
**IndexNow**. You POST a list of URLs to `api.indexnow.org/indexnow`, and Bing queues them for
crawling. A clip published at 21:04 is in the index tonight, not whenever a crawler decides to
check the sitemap.

It is worth being precise about what this is *not*: it is not Google's mechanism, it is not an
SEO ranking feature, and it is not a submission you have to remember to make. Publishing a video
submits it. Deleting one submits its page as a removal signal. That is the whole feature.

## The one rule that makes it work

IndexNow only accepts URLs on a host you can prove you own, and the proof is **a text file at the
site root whose body is a 32-hex-digit key**:

```
https://amateurbae.com/4449eed4c01f1e70ea6479f33ab7a91f.txt   →   4449eed4c01f1e70ea6479f33ab7a91f
```

The same key goes in the POST body. If the engine can read the file and the bodies match, the
submission is accepted. **If the file is missing, every submission is answered `403`** and Bing
goes back to crawling the sitemap whenever it feels like it — silently, with nothing wrong in the
app. That asymmetry (invisible here, total there) is why this repo has three guards on it:

| Guard | What it catches |
| --- | --- |
| `scripts/prerender.mjs` | writes `dist/<key>.txt` on every build and shouts if `VITE_INDEXNOW_KEY` differs from the Worker's committed default |
| `npm run verify` | the file exists in `dist/`, its body is exactly the key, the Worker and the build agree on one value, `_routes.json` serves it statically instead of routing it to a function, and the key is *not* leaked into `sitemap.xml`/`robots.txt` |
| `npm run verify:domain` | what the **live host** answers: `200`, exact body, served as a plain file and not the SPA |

`public/_routes.json` excludes `/*.txt`, so the key file is a static asset — Pages serves it
without touching `functions/`, which is also why it survives an app cold start.

## How the site uses it

`worker/worker.js` owns the submissions, hung off `markCatalogChanged` — the same function that
already purges the edge cache and schedules the rebuild, so publishing a clip through the bot,
the dashboard, or the import route all take the same path.

- **URLs.** For a publish: the site root, the canonical `/watch/<id>/<slug>/` page (the same URL
  the bot's own "Open" button builds — a submitted URL that differs from the shared one gives one
  clip two addresses), and the clip's `/browse/<slug>/` category page. For a delete: the bare
  `/watch/<id>/` page, whose `404` head is the removal signal. Every URL is filtered to the site
  origin and to `https:`; nothing else can be submitted, by construction.
- **Debounced.** The first change after a quiet window goes out immediately; changes inside the
  window merge into one bulk request. A bot that ingests twenty clips in a minute spends one
  IndexNow request, not twenty — every submission is charged against the host's crawl quota, so
  spamming it is the one way to make this work worse.
- **Queued in KV** (`indexnow:queue`, 24 h expiry, 2 000 URLs) and retried by the next change, the
  admin `videos` dispatch, or `/indexnow now`.
- **Never able to fail a publish.** Every internal failure is swallowed. A search engine being
  down, rate-limiting, or misconfigured cannot turn a video that published successfully into an
  error.

The key is committed in the repo (`INDEXNOW_KEY_DEFAULT` in `worker/worker.js`, mirrored in
`scripts/seo.mjs`). That is deliberate: **the key is not a credential.** Ownership is proved by
publishing it publicly, so anyone can read it anyway; all a leaked key buys an attacker is the
ability to ask Bing to re-crawl your own URLs. Treat it as a public identifier, and do not waste a
secret on it.

## Commands

In the bot, owner-only (the same gate as `/mode`):

| Command | |
| --- | --- |
| `/indexnow` | status: switch, key, key file location, queue depth, last submit, and a live read of the key file |
| `/indexnow on` / `/indexnow off` | the switch, stored in KV (`cfg:indexnow`) with no redeploy; a plain Worker variable `INDEXNOW=off` outranks it |
| `/indexnow test <id>` | submit one clip right now and quote the engine's answer |
| `/indexnow now` | flush the queue, ignoring the debounce window |
| `/indexnow all` | submit every published clip's page once — use after enabling it, or after a domain move |

`GET /health` ends with `· indexnow ok` (or `missing` / `mismatch` / `unreachable` / `off` /
`unchecked`). That word comes from the last cached key-file read — two KV reads, never a fetch —
because `/health` is polled by scripts and dashboards and must not cost owner KV operations or
outbound requests to answer.

## Answers you will see

| Response | What it actually means |
| --- | --- |
| `403` | the key file is not readable at the root, or says a different key. The bot then reads the file itself and reports `403 — the key file says: missing/mismatch/unreachable`. Almost always: a deploy that predates the file, or Pages and the Worker holding different keys. |
| `422` | the URLs are not on the submitted host. `VITE_SITE_URL` (the build's canonical origin) and the Worker's `SITE_URL` disagree — a domain move half-done. |
| `429` | too many submissions for the host. The queue retries on the next change; nothing is lost. |
| `200`, `201`, `202` | accepted. Only `200` also says the engine *read* the key file. |

## Rotating the key

Needed only if the site ever moved hosts and you want a clean break. Set both halves **in the same
sitting**, because the file and the submission must agree or IndexNow goes dark:

1. **Pages** → Settings → Environment variables → add/replace `VITE_INDEXNOW_KEY` (Production),
   then trigger a deploy. That build publishes the new file; the old key's file disappears with it.
2. **The Worker**, before that deploy finishes — this repo's Worker is pasted into the dashboard, so:
   Workers → *afterdark-telegram-bot* → Settings → Variables and Secrets → add a **plain Variable**
   `INDEXNOW_KEY` with the identical value → Save and deploy. (CLI equivalent: uncomment the line in
   `worker/wrangler.toml` and `npx wrangler deploy`.)

There is a window of a few minutes between the two in which submissions return `403`. Nothing breaks
— the queue keeps the URLs and the next change after the deploy resubmits them — but do not rotate
during a bulk import.

Then `node scripts/check-domain.mjs https://yourdomain.com --indexnow-key <newkey>` proves the
live host, and `/indexnow` proves the Worker. If you skip step 2 the site keeps working and
submissions return `403` — `/health` will say `indexnow mismatch`, which is the only reason that
word exists.

To turn the feature off entirely (a quota experiment, or a soft-launched host): `/indexnow off` in
the bot, which stores the switch in KV (`cfg:indexnow`) and needs no redeploy. The other way is
`INDEXNOW=off` as a plain Worker variable, which wins over KV — useful when you want the whole
deployment, not one namespace, to be silent. Either way the key file stays published and nothing
else changes, and `/health` ends with `indexnow off` so a quiet Bing is visible from outside.
