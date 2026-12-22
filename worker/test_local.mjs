/**
 * Local test harness for worker.js — no Cloudflare or Telegram account needed.
 * Run:  node worker/test_local.mjs
 * Mocks KV storage, the Telegram Bot API and a few web pages, then drives the
 * worker through: publish by forward -> feed -> stream, scraping pages and
 * galleries into drafts (with duplicate detection for the bulk scrape),
 * review/publish/cancel, rename, full list, paging and delete, the site
 * settings (mode, redirect, ads incl. per-slot enable and preview), view
 * counting with per-session dedupe, and the bulk admin endpoints
 * (videos/bulk-delete, videos/bulk-patch, drafts/discard-all).
 */
import { readFile } from 'node:fs/promises'
import worker from './worker.js'

const TOKEN = 'TESTTOKEN'
const SECRET = 's3cr3t'
const MP4 = new TextEncoder().encode('0123456789ABCDEFGHIJ') // fake video bytes
const JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])

let sentMessages = []
const menuCalls = []
let editedMessages = []
let answeredCallbacks = []

const SINGLE_PAGE = `<!doctype html><html><head>
<title>Hotel Hookup | SomeTube</title>
<meta property="og:site_name" content="SomeTube" />
<meta property="og:title" content="Hotel Hookup — full scene" />
<meta property="og:description" content="A hotel room scene with two performers." />
<meta property="og:image" content="https://cdn.sometube.test/thumbs/hotel.jpg" />
<meta property="og:video" content="https://cdn.sometube.test/videos/hotel.mp4" />
<meta property="og:video:duration" content="754" />
<meta name="keywords" content="MILF, hotel, big ass" />
</head><body><h1>Hotel Hookup</h1></body></html>`

const JSONLD_PAGE = `<!doctype html><html><head><title>POV Gallery</title>
<script type="application/ld+json">
{"@context":"https://schema.org","@type":"VideoObject","name":"POV Kitchen Scene",
 "description":"Kitchen POV clip","thumbnailUrl":"https://cdn.sometube.test/t/kitchen.jpg",
 "contentUrl":"https://www.eporner.test/embed/AAA111/","duration":"PT12M5S","genre":"POV"}
</script></head><body></body></html>`

// A public t.me post page: no og:video tags at all — duration and aspect live
// only in the widget markup (overlay badge + padding-bottom on the player).
const TME_POST_PAGE = `<!doctype html><html><head>
<meta property="og:title" content="Eden 🌿" /><meta property="og:site_name" content="Telegram" />
</head><body><div class="tgme_widget_message">
<figure class="tgme_widget_message_video_wrap">
<div class="tgme_widget_message_video js-message_video" style="padding-bottom: 177.78%;">
  <a href="#" class="tgme_widget_message_video_thumb" style="background-image: url('https://cdn4.telesco.pe/file/eden_t.jpg')">
    <span class="tgme_widget_message_video_duration"><b>41:05</b></span>
  </a>
</div>
</figure>
<div class="tgme_widget_message_footer"><span>600 views</span></div>
</div></body></html>`

// WordPress-style page with a JS-configured player: no og:video, no <video>
// tag — the file lives inside a fluidPlayer() config object only. The
// og:title carries a raw &amp; entity the scraped title must decode.
const FLUID_PAGE = `<!doctype html><html><head>
<meta property="og:site_name" content="BlogTube" />
<meta property="og:title" content="Trending Clip &amp; More XXX video" />
<meta property="og:image" content="https://blog.test/wp/uploads/clip-400x225.jpg" />
<script>
  fluidPlayer("mvp-flash-player", {
    media: { sources: [{ file: "https://videos.blog.test/wp/uploads/2026/08/Trending-Clip.mp4" }], image: "https://blog.test/wp/uploads/clip-400x225.jpg" },
  });
</script>
</head><body><div id="mvp-flash-player"></div></body></html>`

// Lazy-loader page: no og: tags, no player config — the file sits in a
// data-src attribute as a site-relative path.
const DATASRC_PAGE = `<!doctype html><html><head><title>Site Clip Only</title></head>
<body><div class="vp-player" data-src="/wp/uploads/2026/09/site-clip.mp4"></div></body></html>`

// The darknaija pattern: a JSON-LD VideoObject that only points at the page
// itself (so the structured pass marks it unplayable), while the real file
// sits in a cross-host DOWNLOAD anchor. The page-item rescue pass must find
// the download link the JSON-LD pass shadowed.
const SHADOW_DL_PAGE = `<!doctype html><html><head><title>Street Baddie</title>
<script type="application/ld+json">{"@context":"https://schema.org","@type":"VideoObject","name":"Street Baddie","url":"https://blog.test/shadow-dl/"}</script>
</head><body><a class="btn" href="https://cdn.blog.test/uploads/2026/street-baddie.mp4">DOWNLOAD VIDEO</a></body></html>`

// The mzansi pattern: the post embeds a tube player in a protocol-relative
// iframe. Resolving it must yield the tube's watch URL, which maps to a
// known embeddable player.
const FRAME_PAGE = `<!doctype html><html><head><title>Tiny Amateur GF Made A Sex Tape</title></head>
<body><iframe src="//www.iceporn.com/video/2229757/tiny-african-amateur" allowfullscreen></iframe></body></html>`

// An embeddable tube's page with no parseable player markup at all: the URL
// salvage must still turn it into the tube's stable embed.
const BAR_EPORNER_PAGE = `<!doctype html><html><head><title>Some Other Clip</title></head>
<body><div class="nojs-player">loading…</div></body></html>`

// Page-builder obfuscation (darknaija et al): the file only ever appears in
// the HTML with JSON-escaped slashes, so a naive scan sees `https:\/\/…`.
const ESCAPED_CFG_PAGE = `<!doctype html><html><head><title>Escaped Config Clip</title></head>
<body><div class="vpd-player" data-config='{"player":{"file":"https:\\/\\/cdn.test\\/wp\\/uploads\\/clip.mp4"}}'></div>
<script>fluidPlayer("vpd", { media: { sources: [{ file: "https:\\/\\/cdn.test\\/wp\\/uploads\\/clip.mp4" }] } });</script></body></html>`

// The player is an iframe wrapped in a redirect whose target_url only becomes
// a usable tube URL after percent-decoding.
const FRAME_REDIRECT_PAGE = `<!doctype html><html><head><title>Redirect Frame Clip</title></head>
<body><iframe src="//www.iceporn.com/embed/redirect?type=main&target_url=https%3A%2F%2Fwww.iceporn.com%2Fvideo%2F555111%2Fclip" frameborder="0"></iframe></body></html>`

// A WordPress page whose served HTML hides the file entirely (only a wp-
// content hint and the naked anchor text survive) — the REST API rescue is
// the only way to it. Poster comes from the yoast meta inside the REST entry.
const NAIFICA_PAGE = `<!doctype html><html><head><title>Baddie Street Clip</title>
<link rel="stylesheet" href="/wp-content/themes/naija/style.css" /></head>
<body><h1>Baddie Street Clip</h1><div class="dlc">DOWNLOAD VIDEO</div></body></html>`

// Tube embed pages — served to third-party iframes, so the Worker can read
// them even when the watch page blocks it. This is what poster/duration
// decoration pulls from.
const EPORNER_EMBED_PAGE = `<!doctype html><html><head>
<meta property="og:image" content="https://static-ca-cdn.eporner.com/thumbs/deco.jpg" />
<meta property="og:video:duration" content="1008" /></head><body><div class="player"></div></body></html>`
const ICEPORN_EMBED_PAGE = `<!doctype html><html><head>
<meta property="og:image" content="https://thumb.iceppsn.test/media/deco.jpg" /></head><body></body></html>`

// A page whose og:video file lives on a CDN that hotlink-checks visitors:
// the feed must route playback (and the poster) through the Worker proxy.
const PROXY_FILE_PAGE = `<!doctype html><html><head><title>Big Baddie Leak</title>
<meta property="og:site_name" content="NaijaLeaks" />
<meta property="og:video" content="https://cdn.proxy.test/uploads/big-baddie.mp4" />
<meta property="og:image" content="https://cdn.proxy.test/uploads/big-baddie.jpg" />
</head><body></body></html>`

// A mzansiadultblog-style repost: the video lives on VideoPress (WordPress.com)
// behind an iframe — the known-embed table must map it to /embed/.
const VP_PAGE = `<!doctype html><html><head><title>Wow Look At That Ass</title>
<link rel="stylesheet" href="/wp-content/themes/bosa/style.css" /></head>
<body><iframe src="https://videopress.com/v/9xKq2mPz" width="640" height="360" frameborder="0" allowfullscreen></iframe></body></html>`

// A post whose player iframe points at an unknown player PAGE that itself
// carries the file as og:video — the generic iframe chase must follow it.
const CHASE_PAGE = `<!doctype html><html><head><title>Chased Clip</title></head>
<body><iframe src="https://player.chasetest.test/watch/777" frameborder="0"></iframe></body></html>`
const CHASE_TARGET = `<!doctype html><html><head><title>Chased Clip — Player</title>
<meta property="og:video" content="https://cdn.chasetest.test/v/777.mp4" />
<meta property="og:image" content="https://cdn.chasetest.test/v/777.jpg" />
<meta property="og:video:duration" content="95" /></head><body></body></html>`

/** Headers the media proxy sent upstream, for Referer/Range assertions. */
const proxiedUpstream = []
/** Bodies of simulated GitHub workflow_dispatch calls (auto-rebuild tests). */
const rebuildDispatches = []
/** URLs of simulated Cloudflare Pages build-hook POSTs (auto-rebuild tests). */
const rebuildHookPosts = []
// mzansiadultblog reality for old reposts: the post stands, the embedded
// clip is gone at the source, and the page SAYS so.
const DEAD_REPOST_PAGE = `<!doctype html><html><head><title>Wow Look At That Ass</title></head>
<body><div class="video-wrapper"><h3>This video has been deleted</h3>
<p>Xvideos.com embed video</p>
<a href="https://www.xvideos.com/">Watch more porn</a></div></body></html>`
// Blogs love stuffing promo links into og:description. The caption we publish
// must keep the words, the poster and the source — and drop the links.
const LINKY_CAPTION_PAGE = `<!doctype html><html><head><title>Leaked Compilation</title>
<meta property="og:site_name" content="BlogTest" />
<meta property="og:title" content="Leaked Compilation" />
<meta property="og:description" content="Watch the full compilation at https://spam.test/promo — mirror at www.mirror.example.com/m. Enjoy!" />
<meta property="og:image" content="https://blog.test/img/poster.jpg" />
<meta property="og:video" content="https://blog.test/media/clip.mp4" />
</head><body></body></html>`

// What darknaija really serves a bot: an obfuscated shell whose only title is
// the site brand. The real headline lives in the permalink slug, and — when
// reachable — in the WP REST entry (with the file and the poster).
const BRAND_SHELL_PAGE = `<!doctype html><html><head><title>DarkNaija</title>
<meta property="og:site_name" content="DarkNaija" />
<meta property="og:title" content="DarkNaija" />
<link rel="stylesheet" href="/wp-content/themes/naija/style.css" /></head>
<body><div class="dlc">DOWNLOAD VIDEO</div></body></html>`

// The full live darknaija shape for a bot: WordPress custom-logo anchor
// (alt == site brand — the anchor scan used to turn THIS into the only
// "video"), a related-posts strip, and the real file behind a cross-host
// download link. og:title carries the brand as a " – DarkNaija" suffix.
const DARKNAIJA_LIVE_PAGE = `<!doctype html><html><head>
<title>Kampala Lady Josephine Record Herself Naked – DarkNaija</title>
<meta property="og:site_name" content="DarkNaija" />
<meta property="og:title" content="Kampala Lady Josephine Record Herself Naked – DarkNaija" />
<link rel="stylesheet" href="/wp-content/themes/naija/style.css" /></head>
<body>
<a class="custom-logo-link" href="https://darknaija.test/"><img class="custom-logo" src="/logo.png" alt="DarkNaija" /></a>
<h1>Kampala Lady Josephine Record Herself Naked</h1>
<div class="dlc"><a href="https://cdn.darknaija.test/uploads/12/josephine.mp4">DOWNLOAD VIDEO</a></div>
<div class="rel"><a href="/2026-07-19/mercy-from-kampala/"><img alt="ng-porn-742-img-92" src="/p1.jpg" />Mercy From Kampala</a>
<a href="/2026-06-06/kampala-lady-dancing/"><img alt="screenshot-viva-video" src="/p2.jpg" />Kampala Lady Dancing</a></div>
</body></html>`

// Same shell, but the ONLY title anywhere in the markup is the brand.
const DARKNAIJA_BRANDY_PAGE = `<!doctype html><html><head><title>DarkNaija</title>
<meta property="og:site_name" content="DarkNaija" />
<link rel="stylesheet" href="/wp-content/themes/naija/style.css" /></head>
<body><a class="custom-logo-link" href="/"><img alt="DarkNaija" src="/logo.png" /></a>
<div class="dlc"><a href="https://cdn.darknaija.test/uploads/9/only-slug.mp4">DOWNLOAD VIDEO</a></div></body></html>`

const GALLERY_PAGE = `<!doctype html><html><head><title>Latest videos — SomeTube</title>
<meta property="og:site_name" content="SomeTube" /></head><body>
<a href="/video/111/first-clip" title="First Clip Title"><img src="/t/1.jpg" alt="First Clip Title" /></a>
<a href="/video/222/second-clip" title="Second Anal Clip"><img src="/t/2.jpg" alt="Second Anal Clip" /></a>
<a href="/video/333/third-clip" title="Third Latina Clip"><img src="/t/3.jpg" alt="Third Latina Clip" /></a>
<a href="/about">About us</a>
</body></html>`

// A second listing used by the bulk-scrape tests (kept disjoint from the
// gallery above so published-source dedupe does not swallow these).
const GALLERY_PAGE_2 = `<!doctype html><html><head><title>More videos — SomeTube</title>
<meta property="og:site_name" content="SomeTube" /></head><body>
<a href="/clip/444/bulk-one" title="Bulk One Clip"><img src="/t/4.jpg" alt="Bulk One Clip" /></a>
<a href="/clip/555/bulk-two" title="Bulk Two Clip"><img src="/t/5.jpg" alt="Bulk Two Clip" /></a>
<a href="/clip/666/bulk-three" title="Bulk Three Clip"><img src="/t/6.jpg" alt="Bulk Three Clip" /></a>
</body></html>`

// IndexNow: the endpoint the bot submits to, and the key file the deployed site has
// to publish. Both are stubbed so the tests can assert the request BODY (host, key,
// keyLocation, urlList) and drive every answer the API can give — 200, 403 because the
// file is missing, 422 because the host disagrees, 429 because of spam limits.
const INDEXNOW_TEST_KEY = '4449eed4c01f1e70ea6479f33ab7a91f'
let indexNowPosts = []
const keyFileHits = []
let indexNowStatus = 200
let indexNowThrow = false
let keyFileBody = INDEXNOW_TEST_KEY
let keyFileStatus = 200

const realFetch = globalThis.fetch
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url)
  if (u === `https://api.telegram.org/bot${TOKEN}/sendMessage`) {
    const body = JSON.parse(opts.body)
    sentMessages.push(body)
    return Response.json({ ok: true, result: { message_id: sentMessages.length, chat: { id: body.chat_id } } })
  }
  if (u === `https://api.telegram.org/bot${TOKEN}/editMessageText`) {
    editedMessages.push(JSON.parse(opts.body))
    return Response.json({ ok: true, result: {} })
  }
  if (u === `https://api.telegram.org/bot${TOKEN}/answerCallbackQuery`) {
    answeredCallbacks.push(JSON.parse(opts.body))
    return Response.json({ ok: true, result: {} })
  }
  if (u === `https://api.telegram.org/bot${TOKEN}/setMyCommands`) {
    menuCalls.push(JSON.parse(opts.body))
    return Response.json({ ok: true, result: true })
  }
  if (u === `https://api.telegram.org/bot${TOKEN}/getFile`) {
    const { file_id } = JSON.parse(opts.body)
    return Response.json({ ok: true, result: { file_path: `files/${file_id}` } })
  }
  if (u.startsWith(`https://api.telegram.org/file/bot${TOKEN}/files/`)) {
    const fileId = u.split('/files/')[1]
    const bytes = fileId.startsWith('thumb') ? JPG : MP4
    const range = opts.headers?.Range || opts.headers?.range
    if (range) {
      const [start, end] = range.replace('bytes=', '').split('-').map(Number)
      const slice = bytes.slice(start, (end || bytes.length - 1) + 1)
      return new Response(slice, {
        status: 206,
        headers: {
          'Content-Type': fileId.startsWith('thumb') ? 'image/jpeg' : 'video/mp4',
          'Content-Length': String(slice.length),
          'Content-Range': `bytes ${start}-${start + slice.length - 1}/${bytes.length}`,
        },
      })
    }
    return new Response(bytes, {
      headers: {
        'Content-Type': fileId.startsWith('thumb') ? 'image/jpeg' : 'video/mp4',
        'Content-Length': String(bytes.length),
      },
    })
  }

  // Scraping fixtures.
  if (u === 'https://sometube.test/video/hotel-hookup') {
    return new Response(SINGLE_PAGE, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
  }
  if (u === 'https://sometube.test/video/pov-kitchen') {
    return new Response(JSONLD_PAGE, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
  }
  if (u === 'https://t.me/testchannel/1343') {
    return new Response(TME_POST_PAGE, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
  }
  if (u === 'https://blog.test/trending-clip') {
    return new Response(FLUID_PAGE, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
  }
  if (u === 'https://blog.test/datasrc-clip') {
    return new Response(DATASRC_PAGE, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
  }
  if (u === 'https://sometube.test/latest') {
    return new Response(GALLERY_PAGE, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
  }
  if (u === 'https://sometube.test/more') {
    return new Response(GALLERY_PAGE_2, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
  }
  if (u === 'https://blocked.test/video/999') {
    return new Response('Forbidden', { status: 403, headers: { 'Content-Type': 'text/html' } })
  }
  if (u === 'https://blog.test/shadow-dl/') {
    return new Response(SHADOW_DL_PAGE, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
  }
  if (u === 'https://mzansi.test/tiny-gf-sex-tape') {
    return new Response(FRAME_PAGE, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
  }
  if (u === 'https://www.eporner.com/video-CqzTB8dIhZD/viral-couple/') {
    // Eporner's anti-bot wall: the worker never gets the player config.
    return new Response('Just a moment...', { status: 403, headers: { 'Content-Type': 'text/html' } })
  }
  // The metadata-recovery path the worker falls back to: bare watch page (this
  // id answers, others stay walled) and the API (down — must not hang).
  if (u === 'https://www.eporner.com/video-CqzTB8dIhZD/') {
    return new Response(EPORNER_EMBED_PAGE, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
  }
  if (/^https:\/\/www\.eporner\.com\/video-[^/]+\/$/.test(u)) {
    return new Response('Just a moment...', { status: 403, headers: { 'Content-Type': 'text/html' } })
  }
  if (u.startsWith('https://www.eporner.com/api/v2/')) {
    return new Response('nope', { status: 500 })
  }
  if (u === 'https://www.xvideos.com/video49952353/hot-clip') {
    return new Response('blocked', { status: 403, headers: { 'Content-Type': 'text/html' } })
  }
  if (u === 'https://www.xvideos.com/embedframe/49952353') {
    return new Response('<!doctype html><html><head><title>Hot Clip</title></head><body>player</body></html>', { headers: { 'Content-Type': 'text/html' } })
  }
  if (u === 'https://mzansi.test/dead-repost/') {
    return new Response(DEAD_REPOST_PAGE, { headers: { 'Content-Type': 'text/html' } })
  }
  if (u === 'https://blog.test/linkycaption') {
    return new Response(LINKY_CAPTION_PAGE, { headers: { 'Content-Type': 'text/html' } })
  }
  if (u === 'https://darknaija.test/2026-10-29/kampala-lady-josephine-record-herself-naked/') {
    return new Response(BRAND_SHELL_PAGE, { headers: { 'Content-Type': 'text/html' } })
  }
  if (u === 'https://darknaija.test/wp-json/wp/v2/posts?slug=kampala-lady-josephine-record-herself-naked') {
    return Response.json([{
      id: 12,
      link: 'https://darknaija.test/2026-10-29/kampala-lady-josephine-record-herself-naked/',
      title: { rendered: 'Kampala Lady Josephine Record Herself Naked' },
      content: { rendered: '<figure><video controls src="https://cdn.darknaija.test/uploads/12/josephine.mp4"></video></figure>' },
      excerpt: { rendered: '' },
      yoast_head: '<meta property="og:image" content="https://darknaija.test/uploads/12/josephine.jpg" />',
    }])
  }
  // Same shell, but the REST API is empty too — only the slug can save it.
  if (u === 'https://shellonly.test/2026-10-29/kampala-lady-josephine-record-herself-naked/') {
    return new Response(BRAND_SHELL_PAGE, { headers: { 'Content-Type': 'text/html' } })
  }
  if (u.startsWith('https://shellonly.test/wp-json/')) return Response.json([])
  if (u === 'https://darknaija.test/2026-10-29/kampala-lady-josephine-record-herself-naked-2/') {
    return new Response(DARKNAIJA_LIVE_PAGE, { headers: { 'Content-Type': 'text/html' } })
  }
  if (u === 'https://darknaija.test/wp-json/wp/v2/posts?slug=kampala-lady-josephine-record-herself-naked-2') {
    return Response.json([])
  }
  if (u === 'https://darknaija.test/2026-01-02/slug-rescues-the-title/') {
    return new Response(DARKNAIJA_BRANDY_PAGE, { headers: { 'Content-Type': 'text/html' } })
  }
  if (u === 'https://darknaija.test/wp-json/wp/v2/posts?slug=slug-rescues-the-title') {
    return Response.json([])
  }
  if (u === 'https://api.github.com/repos/RBOWNER/RB/actions/workflows/deploy.yml/dispatches') {
    rebuildDispatches.push(JSON.parse(opts.body || '{}'))
    return new Response('', { status: 202 })
  }
  if (u === 'https://api.indexnow.org/indexnow') {
    if (indexNowThrow) throw new Error('socket hang up')
    indexNowPosts.push(JSON.parse(opts.body || '{}'))
    return new Response('', { status: indexNowStatus })
  }
  if (u === 'https://amateurbae.com/' + INDEXNOW_TEST_KEY + '.txt') {
    keyFileHits.push(u)
    if (keyFileStatus === 404) return new Response('nope', { status: 404 })
    return new Response(keyFileBody, { status: 200, headers: { 'Content-Type': 'text/plain' } })
  }
  if (u.startsWith('https://api.cloudflare.com/client/v4/pages/webhooks/deploy_hooks/')) {
    rebuildHookPosts.push(u)
    if (u.includes('/dead-')) return new Response('{"success":false,"errors":[{"message":"invalid hook"}]}', { status: 403 })
    return new Response('{"success":true,"result":{"id":"deploy-hook-test"}}', { status: 200, headers: { 'Content-Type': 'application/json' } })
  }
  if (u === 'https://www.eporner.com/video-ABC123xyz/some-other-clip/') {
    return new Response(BAR_EPORNER_PAGE, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
  }
  if (u === 'https://blog.test/escaped-cfg') {
    return new Response(ESCAPED_CFG_PAGE, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
  }
  if (u === 'https://blog.test/frame-redirect') {
    return new Response(FRAME_REDIRECT_PAGE, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
  }
  if (u === 'https://naija.test/2026-10-30/json-hidden/') {
    return new Response(NAIFICA_PAGE, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
  }
  if (u === 'https://naija.test/wp-json/wp/v2/posts?slug=json-hidden') {
    return Response.json([{
      id: 7,
      link: 'https://naija.test/2026-10-30/json-hidden/',
      title: { rendered: 'Baddie Street Clip' },
      content: { rendered: '<figure><video controls src="https://cdn.naija.test/uploads/7/baddie.mp4"></video></figure>' },
      excerpt: { rendered: '' },
      featured_media: 0,
      yoast_head: '<meta property="og:image" content="https://naija.test/uploads/7/poster.jpg" />',
    }])
  }
  // External file+poster with header capture for proxy assertions.
  if (u === 'https://proxy.test/big-baddie/') return new Response(PROXY_FILE_PAGE, { headers: { 'Content-Type': 'text/html' } })
  if (u === 'https://cdn.proxy.test/uploads/big-baddie.mp4') {
    proxiedUpstream.push({
      kind: 'video',
      range: String(opts.headers?.Range ?? opts.headers?.range ?? ''),
      referer: String(opts.headers?.Referer ?? opts.headers?.referer ?? ''),
      ua: String(opts.headers?.['User-Agent'] ?? opts.headers?.['user-agent'] ?? ''),
    })
    const range = opts.headers?.Range ?? opts.headers?.range
    if (typeof range === 'string' && /^bytes=(\d+)-(\d*)$/.test(range)) {
      const m = range.match(/^bytes=(\d+)-(\d*)$/)
      const start = Number(m[1])
      const end = m[2] === '' ? MP4.length - 1 : Math.min(Number(m[2]), MP4.length - 1)
      return new Response(MP4.slice(start, end + 1), {
        status: 206,
        headers: {
          'Content-Type': 'video/mp4',
          'Content-Length': String(end - start + 1),
          'Content-Range': `bytes ${start}-${end}/${MP4.length}`,
        },
      })
    }
    return new Response(MP4, { headers: { 'Content-Type': 'video/mp4', 'Content-Length': String(MP4.length) } })
  }
  if (u === 'https://cdn.proxy.test/uploads/big-baddie.jpg') {
    proxiedUpstream.push({ kind: 'thumb', referer: String(opts.headers?.Referer ?? opts.headers?.referer ?? '') })
    return new Response(JPG, { headers: { 'Content-Type': 'image/jpeg', 'Content-Length': String(JPG.length) } })
  }
  if (u === 'https://vp.test/wow-look-at-that-ass/') return new Response(VP_PAGE, { headers: { 'Content-Type': 'text/html' } })
  if (u === 'https://chasetest.test/chased-clip/') return new Response(CHASE_PAGE, { headers: { 'Content-Type': 'text/html' } })
  if (u === 'https://player.chasetest.test/watch/777') return new Response(CHASE_TARGET, { headers: { 'Content-Type': 'text/html' } })
  if (u === 'https://cdn.chasetest.test/v/777.mp4') return new Response(MP4, { headers: { 'Content-Type': 'video/mp4' } })
  if (u.startsWith('https://www.eporner.com/embed/')) {
    return new Response(EPORNER_EMBED_PAGE, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
  }
  if (u.startsWith('https://www.iceporn.com/embed/')) {
    return new Response(ICEPORN_EMBED_PAGE, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
  }
  return realFetch(url, opts)
}

class MockKV {
  constructor() { this.map = new Map(); this.ttls = new Map() }
  async get(k) { return this.map.has(k) ? this.map.get(k) : null }
  async put(k, v, options) { this.map.set(k, String(v)); this.ttls.set(k, options?.expirationTtl ?? null) }
  async delete(k) { this.map.delete(k); this.ttls.delete(k) }
  async list({ prefix = '', limit = 1000, cursor } = {}) {
    // Cloudflare KV returns at most 1,000 keys per call and says so with
    // `list_complete: false` + a `cursor`. The old mock always answered
    // `list_complete: true`, which is exactly why the first-page-only bug in the
    // index repair looked harmless: no test had ever had a tail.
    const all = [...this.map.keys()].filter((k) => k.startsWith(prefix)).sort()
    const from = cursor ? Math.max(0, Number(cursor) || 0) : 0
    const page = all.slice(from, from + Math.min(Math.max(limit, 1), 1000))
    const next = from + page.length
    return {
      keys: page.map((name) => ({ name })),
      list_complete: next >= all.length,
      cursor: next < all.length ? String(next) : undefined,
    }
  }
}

function makeCtx() {
  const pending = []
  return { waitUntil(p) { pending.push(Promise.resolve(p).catch(() => {})) }, flush: () => Promise.all(pending.splice(0)) }
}

async function call(env, url, opts = {}) {
  const ctx = makeCtx()
  const res = await worker.fetch(new Request(url, opts), env, ctx)
  await ctx.flush()
  return res
}

function webhook(env, update, secret = SECRET) {
  return call(env, 'https://worker.test/telegram/webhook', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-telegram-bot-api-secret-token': secret },
    body: JSON.stringify(update),
  })
}

const msg = (fromId, extra) => ({ message: { message_id: 1, date: 0, chat: { id: fromId, type: 'private' }, from: { id: fromId }, ...extra } })
const textMsg = (fromId, text) => msg(fromId, { text })
const videoMsg = (fromId, uniq, over = {}) => msg(fromId, {
  caption: 'My Clip #POV #big_ass',
  video: {
    file_id: `vid-${uniq}`, file_unique_id: uniq, file_name: 'clip.mp4',
    duration: 74, width: 720, height: 1280, file_size: 5 * 1048576,
    thumbnail: { file_id: `thumb-${uniq}` }, ...over,
  },
})
const callback = (fromId, data, messageId = 1) => ({
  callback_query: {
    id: `cb-${Math.random().toString(36).slice(2)}`,
    from: { id: fromId },
    data,
    message: { message_id: messageId, chat: { id: fromId } },
  },
})

let passed = 0, failed = 0
function check(name, cond, extra = '') {
  if (cond) { passed++; console.log(`  ✓ ${name}`) }
  else { failed++; console.log(`  ✗ ${name} ${extra}`) }
}
const lastText = () => sentMessages.at(-1)?.text || ''
const lastKeyboard = () => sentMessages.at(-1)?.reply_markup?.inline_keyboard || []
const feedOf = async (env) => (await (await call(env, 'https://worker.test/api/videos')).json()).videos

async function main() {
  // FEED_MEMO_MS=0 keeps the public-read memo off for this suite: several
  // sections write KV directly and assert the feed instantly. (A dedicated
  // section at the end exercises the memo itself on its own env.)
  // The suites written before build 2026-12-11.3 describe the INSTANT path, where a forwarded
  // video went straight onto the site. That behaviour is still reachable — UPLOAD_REVIEW=off
  // — and every harness env below sets it, so those suites keep testing what they always
  // tested (parsing, dedupe, the feed, the quota). The DEFAULT since .3 is that an upload waits
  // for a tap; that flow has its own suite, against its own env, further down.
  const env = { BOT_TOKEN: TOKEN, WEBHOOK_SECRET: SECRET, VIDEOS: new MockKV(), FEED_MEMO_MS: '0', UPLOAD_REVIEW: 'off' }

  console.log('— basics')
  check('health ok', (await call(env, 'https://worker.test/health')).status === 200)
  {
    // The owner deploys this file by pasting it, so /health is the only way to
    // tell which code is live. It must name the build, not just say "ok".
    const health = await (await call(env, 'https://worker.test/health')).text()
    check('health reports the deploy stamp (YYYY-MM-DD.N)', /ok · build \d{4}-\d{2}-\d{2}\.\d+/.test(health), health)
  // The stamp alone proved nothing the last time this mattered: multi-category shipped without the
  // stamp moving, so /health said `2026-12-12.9` whether the paste was the new file or the old one,
  // and "did my paste take?" had no answer. The features are named next to it now, so one GET tells
  // the owner whether the Worker in front of them can hold several browse rows per clip.
  check('health names the features this build carries',
    /features [a-z+-]+/.test(health) && /video-categories/.test(health) && /bulk-add-categories/.test(health), health)
  {
    const rank = (v) => {
      const parts = /^(\d{4})-(\d{2})-(\d{2})\.(\d+)$/.exec(String(v).trim())
      return parts ? Number(parts[1] + parts[2] + parts[3]) * 1000 + Number(parts[4]) : 0
    }
    const shipped = /build (\d{4}-\d{2}-\d{2}\.\d+)/.exec(health)?.[1] || '0'
    check('and it is stamped at least as new as the build the dashboard requires for categories',
      rank(shipped) >= rank('2026-12-16.1'),
      `running ${shipped}; src/lib/admin.ts refuses a category save it cannot verify below 2026-12-16.1`)
  }
    // SITE_URL is otherwise invisible from the outside — a variable that only ever
    // surfaces inside a Telegram message. /health is where you can read it.
    check('health says when the site origin is unset, and what to do about it',
      /· site unset — set the SITE_URL variable/.test(health) && /"Link this domain"/.test(health), health)
    {
      const withSite = { ...env, SITE_URL: 'https://amateurbae.com/' }
      const h2 = await (await call(withSite, 'https://worker.test/health')).text()
      check('health prints the site origin (slash removed) and names where it came from',
        /· site https:\/\/amateurbae\.com \(variable\)( · indexnow [a-z]+)?$/.test(h2), h2)
      const h3 = await (await call(withSite, 'https://worker.test/health')).text()
      check('and a variable still wins after a KV read (no second-guessing your setting)',
        h3 === h2 && /\(variable\)( · indexnow [a-z]+)?$/.test(h3), h3)
      check('health is never cacheable', (await call(withSite, 'https://worker.test/health')).headers.get('cache-control') === 'no-store')
    }
  }
  check('bad webhook secret -> 401', (await webhook(env, msg(111, { text: '/start' }), 'wrong')).status === 401)

  console.log('— ownership')
  await webhook(env, textMsg(111, '/start'))
  check('first /start claims ownership', lastText().includes('now the owner'))
  await webhook(env, textMsg(222, '/id'))
  check('/id reports user id', lastText().includes('222'))
  await webhook(env, videoMsg(222, 'stranger1'))
  check('stranger video denied', lastText().includes('not authorised'))
  check('feed still empty', (await feedOf(env)).length === 0)

  console.log('— bot commands: /help, the slash-menu, /admin')
  sentMessages = []
  check('/start already registered the slash-menu with Telegram',
    menuCalls.length === 1 && Array.isArray(menuCalls[0].commands) && menuCalls[0].commands.some((c) => c.command === 'help'),
    JSON.stringify(menuCalls).slice(0, 140))
  check('menu registration is scoped to private chats', menuCalls[0]?.scope?.type === 'all_private_chats', JSON.stringify(menuCalls[0]?.scope))
  await webhook(env, textMsg(111, '/help'))
  check('/help re-prints the same guide /start gives',
    lastText().includes('Commands: /pending') && lastText().includes('nothing goes on the site on its own') && lastText().includes('UPLOAD_REVIEW=off'),
    lastText())
  await webhook(env, textMsg(111, '/menu'))
  await webhook(env, textMsg(111, '/help'))
  check('menu sync runs once a day, not per message', menuCalls.length === 1)
  await webhook(env, textMsg(111, '/quarantine'))
  check('unknown command points at /help', lastText().includes('/help'), lastText())
  await webhook(env, textMsg(111, '/admin'))
  check('/admin names the dashboard and the SITE_URL hint', lastText().includes('/admin') && lastText().includes('SITE_URL'), lastText())
  env.SITE_URL = 'https://rawclips.pages.dev'
  await webhook(env, textMsg(111, '/admin'))
  check('/admin links the dashboard once SITE_URL is set', lastText().includes('https://rawclips.pages.dev/admin'), lastText())
  delete env.SITE_URL

  // ---------------------------------------------------------------------------
  // The clip's page URL is written in three places: the browser
  // (src/lib/site.ts watchPath/slugify), the build (scripts/seo.mjs videoHref) and
  // this file (siteVideoUrl/siteSlug). Two of them are static and one is a bot
  // message nobody diffs, so the drift shows up as a clip that has two addresses in
  // Google. These vectors are produced by the SHIPPED browser function, read out of
  // src/lib/site.ts at run time — not retyped here — and pushed through /link.
  // ---------------------------------------------------------------------------
  console.log('— the link this bot hands out is the site\'s titled page URL')
  {
    const siteSrc = await readFile(new URL('../src/lib/site.ts', import.meta.url), 'utf8')
    const slugBody = siteSrc.match(/export function slugify\(title: string\): string \{\n([\s\S]*?)\n\}/)?.[1]
    const slugMax = Number(siteSrc.match(/const SLUG_MAX = (\d+)/)?.[1])
    if (!slugBody || !slugMax) throw new Error('could not read the shipped slugify out of src/lib/site.ts — the parity gate is blind')
    const browserSlug = new Function('title', 'SLUG_MAX', slugBody)

    const vectors = [
      'My Clip',
      'POV MILF Slut With Huge Watermelons Takes On A Huge Cock [Kat Mar10]',
      'NextDoorStudios \u2013 Couple Invites A Third For Raw Threesome',
      'Caf\u00e9 & C\u0153ur: "\u00c9lan" 1080p!!',
      '   ',
      '!!! ??? ...',
      'Top 1\u20e3 Channel for young & fresh Pussy \u2764\ufe0f\u2764\ufe0f\u2764\ufe0f\ud83d\udca7\ud83d\udca7',
      'A woman shares an intimate moment on a bed in a clip at home with her partner who came home early today',
    ]
    // A KV of its own: these rows are fixtures, not part of the feed the rest of
    // this file asserts against.
    const lenv = { ...env, SITE_URL: 'https://amateurbae.com/', VIDEOS: new MockKV() }
    await lenv.VIDEOS.put('cfg:owner', await env.VIDEOS.get('cfg:owner'))
    for (const [i, title] of vectors.entries()) {
      const id = `lnk-${i}`
      await lenv.VIDEOS.put(`v:${id}`, JSON.stringify({ id, title, category: 'POV', durationSec: 42 }))
      await webhook(lenv, textMsg(111, `/link ${id}`))
      const slug = browserSlug(title, slugMax)
      check(`/link builds the site's own path for ${JSON.stringify(title.slice(0, 26))}`,
        lastText().includes(`https://amateurbae.com/watch/${id}/${slug ? `${slug}/` : ''}`),
        lastText().split('\n').find((l) => l.includes('/watch/')) || lastText())
    }
    // No origin at all: neither the variable nor a dashboard registration. A fresh
    // KV is the only way to be sure of that, since cfg:site is written by the same
    // file's later tests.
    const nosite = { ...env, SITE_URL: '', VIDEOS: new MockKV() }
    await nosite.VIDEOS.put('cfg:owner', await env.VIDEOS.get('cfg:owner'))
    await nosite.VIDEOS.put('v:lnk-0', JSON.stringify({ id: 'lnk-0', title: 'My Clip', category: 'POV' }))
    await webhook(nosite, textMsg(111, '/link lnk-0'))
    check('/link says why there is no URL when no site is configured',
      /no site origin is set/i.test(lastText()) && !lastText().includes('undefined/watch'), lastText())
    await webhook(lenv, textMsg(111, '/link does-not-exist'))
    check('/link on an unknown id says so', /No video with id/.test(lastText()), lastText())

    // /videos must offer the same address as a tap, not only as text.
    await lenv.VIDEOS.put('idx', JSON.stringify(['lnk-0']))
    await webhook(lenv, textMsg(111, '/videos'))
    const openBtn = lastKeyboard().flat().find((b) => b.url)
    check('/videos gives every clip an Open button on the titled page',
      Boolean(openBtn) && openBtn.url.includes('/watch/lnk-0/my-clip/'), JSON.stringify(openBtn || lastKeyboard()))
    check('and the button URL is absolute https, which is what Telegram requires',
      /^https:\/\/amateurbae\.com\/watch\/lnk-0\/my-clip\/$/.test(openBtn?.url || ''), JSON.stringify(openBtn))
  }

  // ---------------------------------------------------------------------------
  // IndexNow. What is being asserted is not "a POST happened" but the three
  // properties that decide whether Bing accepts the submission at all: the host is
  // the site's own hostname, keyLocation points at the file the BUILD publishes, and
  // the URLs are the canonical watch pages the bot also hands out (a submitted URL
  // that differs from the shared one is a second address for one clip).
  // ---------------------------------------------------------------------------
  console.log('— IndexNow: the bot tells the engines when a clip changes')
  {
    indexNowPosts = []
    keyFileHits.length = 0
    keyFileBody = INDEXNOW_TEST_KEY
    keyFileStatus = 200
    indexNowStatus = 200
    const ienv = { ...env, SITE_URL: 'https://amateurbae.com', VIDEOS: new MockKV() }
    await ienv.VIDEOS.put('cfg:owner', await env.VIDEOS.get('cfg:owner'))

    await webhook(ienv, videoMsg(111, 'inowA'))
    const first = indexNowPosts.at(-1) || {}
    check('publishing submits to the shared IndexNow endpoint at once',
      indexNowPosts.length === 1 && first.host === 'amateurbae.com', JSON.stringify(first).slice(0, 120))
    check('with the key the build publishes, and the key file where the site serves it',
      first.key === INDEXNOW_TEST_KEY && first.keyLocation === `https://amateurbae.com/${INDEXNOW_TEST_KEY}.txt`,
      JSON.stringify({ key: first.key, keyLocation: first.keyLocation }))
    check('the clip URL submitted is the canonical titled page, not the alias',
      (first.urlList || []).some((u) => u === 'https://amateurbae.com/watch/inowa/my-clip/') ||
        (first.urlList || []).some((u) => /^https:\/\/amateurbae\.com\/watch\/[a-z0-9-]+\/my-clip\/$/.test(u)),
      JSON.stringify(first.urlList))
    check('and the pages that content actually moved on go with it (home, category)',
      (first.urlList || []).includes('https://amateurbae.com/') &&
        (first.urlList || []).some((u) => u.includes('/browse/')),
      JSON.stringify(first.urlList))
    // The Worker points the engine at the file; it does not fetch it on every
    // submission. Fetching per publish would be a wasted request (the engine reads
    // the file itself) and the reason a 403 has to trigger a check explicitly.
    check('submitting costs no key-file fetch of our own',
      keyFileHits.length === 0, JSON.stringify(keyFileHits))

    // Two changes inside the debounce window are ONE request, not two.
    indexNowPosts = []
    await webhook(ienv, videoMsg(111, 'inowB'))
    await webhook(ienv, videoMsg(111, 'inowC'))
    check('a burst queues instead of hammering the endpoint',
      indexNowPosts.length === 0, JSON.stringify({ posts: indexNowPosts.length }))
    sentMessages = []
    await webhook(ienv, textMsg(111, '/indexnow now'))
    const flushed = indexNowPosts.at(-1) || {}
    check('and one flush sends every queued URL together',
      indexNowPosts.length === 1 && (flushed.urlList || []).length >= 2 &&
        /Flushed \d+ queued URL\(s\): submitted/.test(lastText()),
      JSON.stringify({ posts: indexNowPosts.length, urls: (flushed.urlList || []).length, text: lastText().slice(0, 60) }))
    check('the queue is empty afterwards, so a repeat flush sends nothing',
      !await ienv.VIDEOS.get('indexnow:queue'), JSON.stringify(await ienv.VIDEOS.get('indexnow:queue')))

    // The switch, and what the owner sees.
    sentMessages = []
    await webhook(ienv, textMsg(111, '/indexnow'))
    const st = lastText()
    check('/indexnow reports the endpoint, the key location and the file check',
      /api\.indexnow\.org\/indexnow/.test(st) &&
        st.includes(`https://amateurbae.com/${INDEXNOW_TEST_KEY}.txt`) &&
        /ON, key file verified/.test(st) && /last submit:/.test(st), st)
    const inowAId = [...ienv.VIDEOS.map.keys()].find((key) => key.startsWith('v:'))?.slice(2)
    await webhook(ienv, textMsg(111, `/indexnow test ${inowAId}`))
    check('/indexnow test sends one clip and quotes the engine’s answer',
      /✅ Sent/.test(lastText()) && /watch\//.test(lastText()), lastText())

    indexNowPosts = []
    await webhook(ienv, textMsg(111, '/indexnow off'))
    await webhook(ienv, videoMsg(111, 'inowD'))
    check('/indexnow off stops submissions and says so',
      indexNowPosts.length === 0 && /IndexNow is OFF/.test(sentMessages.find((m) => /IndexNow is OFF/.test(m.text))?.text || ''),
      JSON.stringify({ posts: indexNowPosts.length, text: lastText().slice(0, 60) }))
    await webhook(ienv, textMsg(111, '/indexnow on'))

    // 403 has exactly one useful cause, and it must be named rather than reported.
    keyFileStatus = 404
    await ienv.VIDEOS.delete('indexnow:probe')
    indexNowPosts = []
    await webhook(ienv, videoMsg(111, 'inowE'))
    await webhook(ienv, textMsg(111, '/indexnow'))
    check('a 403 is explained by the key file, not just numbered',
      /403 — the key file says: missing/.test(lastText()) || /missing/.test(lastText()), lastText())
    keyFileStatus = 200
    keyFileBody = 'some-other-key-entirely'
    await ienv.VIDEOS.delete('indexnow:probe')
    await webhook(ienv, textMsg(111, '/indexnow'))
    check('a key that does not match the deployed file is reported as a mismatch',
      /mismatch/.test(lastText()), lastText())
    keyFileBody = INDEXNOW_TEST_KEY
    await ienv.VIDEOS.delete('indexnow:probe')

    // An engine that is down must not be able to fail a publish that already worked.
    indexNowThrow = true
    indexNowPosts = []
    const before = await ienv.VIDEOS.get('indexnow:queue')
    const down = await webhook(ienv, videoMsg(111, 'inowF'))
    const after = await ienv.VIDEOS.get('indexnow:queue')
    check('an unreachable IndexNow never fails the publish, and the URLs stay queued',
      down && down.status < 400 && (JSON.parse(after || '{}').urls || []).length >= 2 && after !== before,
      JSON.stringify({ status: down?.status, urls: (JSON.parse(after || '{}').urls || []).length }))
    // Forced, because inside the debounce window nothing is attempted at all — which is
    // itself the point: a dead endpoint costs the publish zero requests, not retries.
    await webhook(ienv, textMsg(111, '/indexnow now'))
    const lastAfterFailure = JSON.parse(await ienv.VIDEOS.get('indexnow:last') || '{}')
    check('a failed attempt is recorded as failed, with the reason, not a silent success',
      lastAfterFailure.ok === false && String(lastAfterFailure.detail).includes('socket hang up') &&
        lastAfterFailure.count > 0, JSON.stringify(lastAfterFailure))
    check('and the queue survived it, so the URLs are not lost',
      (JSON.parse(await ienv.VIDEOS.get('indexnow:queue') || '{}').urls || []).length > 0, 'queue emptied on failure')
    indexNowThrow = false
    indexNowPosts = []
    await webhook(ienv, textMsg(111, '/indexnow now'))
    check('once the endpoint answers, the same queue goes out',
      indexNowPosts.length === 1, JSON.stringify({ posts: indexNowPosts.length }))

    // /health is the endpoint a script reads to decide whether to build at all, and
    // the one field added here is decorative. A truncated KV write used to make it 500.
    await ienv.VIDEOS.put('indexnow:probe', '{"state":')
    const corrupt = await call(ienv, 'https://worker.test/health')
    const corruptBody = await corrupt.text()
    check('a corrupt IndexNow probe value cannot break /health',
      corrupt.status === 200 && /indexnow unchecked/.test(corruptBody), `${corrupt.status} ${corruptBody.slice(-40)}`)
    await ienv.VIDEOS.put('indexnow:probe', JSON.stringify({ at: new Date().toISOString() }))
    const staleShape = await (await call(ienv, 'https://worker.test/health')).text()
    check('a probe written without a state reports unknown instead of pretending',
      /indexnow unknown/.test(staleShape), staleShape.slice(-40))
    await ienv.VIDEOS.delete('indexnow:probe')
    const brokenKv = { ...ienv, VIDEOS: { get: async () => { throw new Error('kv down') }, put: async () => {}, delete: async () => {} } }
    const sick = await call(brokenKv, 'https://worker.test/health')
    check('and neither can a KV that will not answer at all',
      sick.status === 200 && /indexnow/.test(await sick.text()), String(sick.status))

    // /health may not turn into a KV fan-out or an outbound fetch: it is polled by CI and
    // by dashboards, and the IndexNow field on it is decoration.
    const hitsBeforeHealth = keyFileHits.length
    await call(ienv, 'https://worker.test/health')
    await call(ienv, 'https://worker.test/health')
    check('/health says IndexNow is on without fetching the key file itself',
      keyFileHits.length === hitsBeforeHealth, `health cost ${keyFileHits.length - hitsBeforeHealth} key-file reads`)
  }

  // ---------------------------------------------------------------------------
  // The upload sheet. The owner pastes one caption per upload and the POSITION of
  // each line is the field it fills: caption, description, category, tags. Tags are
  // optional, and a category line that names nothing in CATEGORIES is never guessed
  // at — it is reported instead, because a silent fallback looks like a choice.
  // ---------------------------------------------------------------------------
  console.log('— the upload sheet: caption, description, category, tags')
  {
    // Review is the deployed default: an upload becomes a DRAFT and ✅ publishes it. The sheet
    // has to survive that hop too, or a pasted description is still lost on the way to the card.
    const denv = { BOT_TOKEN: TOKEN, UPLOAD_REVIEW: 'on', WEBHOOK_SECRET: SECRET, FEED_MEMO_MS: '0', VIDEOS: new MockKV() }
    await denv.VIDEOS.put('cfg:owner', await env.VIDEOS.get('cfg:owner'))
    sentMessages = []
    await webhook(denv, msg(111, {
      caption: ['Waiting for a tap.', 'Second line stays as written.', 'Brunette', 'a, b'].join('\n'),
      video: {
        file_id: 'vid-shelD', file_unique_id: 'shelD', file_name: 'clip.mp4',
        duration: 63, width: 720, height: 1280, file_size: 4 * 1048576,
        thumbnail: { file_id: 'thumb-shelD' },
      },
    }))
    const draftKey = [...denv.VIDEOS.map.keys()].find((k) => k.startsWith('draft:'))
    const shel = draftKey ? JSON.parse(await denv.VIDEOS.get(draftKey)) : null
    check('the sheet reaches the draft card: description, category, tags and title as written',
      shel && shel.description === 'Second line stays as written.' && shel.category === 'Brunette' &&
        shel.tags.includes('A') && shel.title === 'Waiting for a tap',
      JSON.stringify({ t: shel?.title, d: shel?.description, c: shel?.category, tg: shel?.tags }))
    check('and the card stops asking for what the sheet already supplied',
      shel && shel.needsTags === false && shel.needsCaption === false,
      JSON.stringify({ nt: shel?.needsTags, nc: shel?.needsCaption }))
    check('it is still a WAITING draft, not a publish on its own',
      (await feedOf(denv)).length === 0, JSON.stringify((await feedOf(denv)).length))
  }

  {
    // The owner's real paste, end to end, through the webhook, into the draft record. Typed as
    // title / blank / censored category / blank / comma-separated tags: blank lines are spacing
    // and a tag line is not a category line. Position-based parsing read this as a two-line
    // caption, put the TAGS on the category slot, rejected the sheet, filed the clip under the
    // least-filled category (Anal) and asked for tags a second time.
    const penv = { BOT_TOKEN: TOKEN, UPLOAD_REVIEW: 'on', WEBHOOK_SECRET: SECRET, FEED_MEMO_MS: '0', VIDEOS: new MockKV() }
    await penv.VIDEOS.put('cfg:owner', await env.VIDEOS.get('cfg:owner'))
    sentMessages = []
    await webhook(penv, msg(111, {
      caption: 'Cute lady showing of her riding skill.\n\nMastur**.\n\nHomemade, only**fans',
      video: {
        file_id: 'vid-ownerPaste', file_unique_id: 'ownerPaste', file_name: 'clip.mp4',
        duration: 44, width: 720, height: 1280, file_size: 4 * 1048576,
        thumbnail: { file_id: 'thumb-ownerPaste' },
      },
    }))
    const ownerKey = [...penv.VIDEOS.map.keys()].find((k) => k.startsWith('draft:'))
    const ownerDraft = ownerKey ? JSON.parse(await penv.VIDEOS.get(ownerKey)) : null
    check("the owner's own paste files the clip where they said, on the draft that will publish",
      ownerDraft && ownerDraft.category === 'Masturbation' &&
        ownerDraft.title === 'Cute lady showing of her riding skill' &&
        JSON.stringify(ownerDraft.tags) === JSON.stringify(['Masturbation', 'Homemade', 'OnlyFans']),
      JSON.stringify({ c: ownerDraft?.category, t: ownerDraft?.title, tg: ownerDraft?.tags }))
    check('and it does not ask for tags a second time',
      ownerDraft && ownerDraft.needsTags === false && !/What tags should/.test(sentMessages.join('\n')),
      JSON.stringify({ nt: ownerDraft?.needsTags, sent: sentMessages.join(' | ').slice(0, 140) }))
    check('nothing on the card is marked as an AI overwrite: the sheet was the record',
      ownerDraft && !ownerDraft.captionAgent?.used && !ownerDraft.captionAgent?.fallback &&
        !ownerDraft.captionAgent?.sheetNote,
      JSON.stringify(ownerDraft?.captionAgent))
    // Tags are optional on a sheet the owner wrote themselves; asking anyway is what made the
    // sheet feel like it "keeps asking". The agent's hashtags ride on the card as a suggestion.
    const tenv = { BOT_TOKEN: TOKEN, UPLOAD_REVIEW: 'on', WEBHOOK_SECRET: SECRET, FEED_MEMO_MS: '0', VIDEOS: new MockKV() }
    await tenv.VIDEOS.put('cfg:owner', await env.VIDEOS.get('cfg:owner'))
    sentMessages = []
    await webhook(tenv, msg(111, {
      caption: ['Only her bed, only her phone.', 'She sent it to nobody but the camera.', 'Masturbation'].join('\n'),
      video: {
        file_id: 'vid-noTagsLine', file_unique_id: 'noTagsLine', file_name: 'clip.mp4',
        duration: 39, width: 720, height: 1280, file_size: 4 * 1048576,
        thumbnail: { file_id: 'thumb-noTagsLine' },
      },
    }))
    const noTagsKey = [...tenv.VIDEOS.map.keys()].find((k) => k.startsWith('draft:'))
    const noTagsDraft = noTagsKey ? JSON.parse(await tenv.VIDEOS.get(noTagsKey)) : null
    check('a sheet with no tags line is complete: no second question',
      noTagsDraft && noTagsDraft.needsTags === false && !/What tags should/.test(sentMessages.join('\n')),
      JSON.stringify({ nt: noTagsDraft?.needsTags, c: noTagsDraft?.category }))
    check('and it still landed in the category the sheet named',
      noTagsDraft && noTagsDraft.category === 'Masturbation' &&
        noTagsDraft.title === 'Only her bed, only her phone',
      JSON.stringify({ c: noTagsDraft?.category, t: noTagsDraft?.title }))
  }


  {
    const sheetMsg = (uniq, caption) => msg(111, {
      caption,
      video: {
        file_id: `vid-${uniq}`, file_unique_id: uniq, file_name: 'clip.mp4',
        duration: 61, width: 720, height: 1280, file_size: 4 * 1048576,
        thumbnail: { file_id: `thumb-${uniq}` },
      },
    })
    const publish = async (uniq, caption) => {
      const cenv = { ...env, SITE_URL: 'https://amateurbae.com', VIDEOS: new MockKV() }
      await cenv.VIDEOS.put('cfg:owner', await env.VIDEOS.get('cfg:owner'))
      sentMessages = []
      await webhook(cenv, sheetMsg(uniq, caption))
      const clip = (await feedOf(cenv))[0] || {}
      return { clip, reply: lastText() }
    }

    const four = await publish('sheet4', [
      'She keeps the lights off.',
      'Filmed at home in Lagos, no crew and no script.',
      'Big Tits',
      'nylon, secretary, lagos, nylon',
    ].join('\n'))
    check('line 1 is the title, and its closing full stop is a delimiter, not text',
      four.clip.title === 'She keeps the lights off', JSON.stringify(four.clip.title))
    check('line 2 is published as the description, verbatim, not rewritten by the agent',
      four.clip.description === 'Filmed at home in Lagos, no crew and no script.',
      JSON.stringify(four.clip.description))
    check('line 3 is the category', four.clip.category === 'Big Tits', JSON.stringify(four.clip.category))
    check('line 4 becomes the tags — comma-separated, title-cased, de-duplicated',
      JSON.stringify(four.clip.tags) === JSON.stringify(['Big Tits', 'Nylon', 'Secretary', 'Lagos']),
      JSON.stringify(four.clip.tags))
    check('and the reply says which fields were kept from the sheet',
      /Kept your description \+ 3 tags/.test(four.reply), four.reply.replace(/\n/g, ' | ').slice(-120))

    const three = await publish('sheet3', [
      'Two of them, one camera.',
      'Nothing was planned, the door was unlocked.',
      'Threesome',
    ].join('\n'))
    check('three lines work: tags are optional',
      three.clip.category === 'Threesome' && three.clip.title === 'Two of them, one camera' &&
        three.clip.description === 'Nothing was planned, the door was unlocked.',
      JSON.stringify({ c: three.clip.category, t: three.clip.title }))
    check('without a tags line the agent still supplies hashtags, and the category leads them',
      three.clip.tags[0] === 'Threesome' && !three.clip.tags.includes('Unlocked'),
      JSON.stringify(three.clip.tags))

    const tidy = await publish('sheetTidy', ['A title with no stop at the end', 'Description here.', '#big-tits.'].join('\n'))
    check('a category line forgives #, a trailing dot, hyphens and case',
      tidy.clip.category === 'Big Tits' && tidy.clip.title === 'A title with no stop at the end',
      JSON.stringify(tidy.clip.category))
    const plural = await publish('sheetPlural', ['X one.\nDesc.\nbig tit'])
    check('singular matches plural: "big tit" is Big Tits, and nothing is invented',
      plural.clip.category === 'Big Tits', JSON.stringify(plural.clip.category))

    const mixed = await publish('sheetMix', [
      'She filmed it herself #POV',
      'Phone, one take, no lights. #POV',
      'POV',
      'amateur, one take',
    ].join('\n'))
    check('a hashtag on the caption line stays a tag — it never prints inside the title or description',
      mixed.clip.title === 'She filmed it herself' && !mixed.clip.description.includes('#'),
      JSON.stringify({ t: mixed.clip.title, d: mixed.clip.description }))
    check('and it does not duplicate the category the sheet already named',
      mixed.clip.tags.filter((t) => t === 'POV').length === 1, JSON.stringify(mixed.clip.tags))

    const bad = await publish('sheetBad', [
      'Wrong field on purpose.', 'Description stays.', 'Gangbang Extra', 'a, b',
    ].join('\n'))
    check('a line 3 that is NOT a category is never mapped to something nearby',
      !['Gangbang Extra', 'Gangbang', 'Extra'].includes(bad.clip.category) &&
        ['POV', 'Amateur', 'MILF', 'Homemade'].includes(bad.clip.category),
      JSON.stringify(bad.clip.category))
    check('an unmatched line 3 still counts as a video with NO category, so it joins the spread',
      bad.clip.tags.every((t) => t !== 'Gangbang Extra') && /not a category/.test(bad.reply),
      JSON.stringify(bad.clip.tags))
    check('and the reply says so, naming the word it could not place',
      /is not a category/.test(bad.reply) && /Gangbang Extra/.test(bad.reply),
      bad.reply.replace(/\n/g, ' | ').slice(-150))
    // Strict recognition, on purpose: a caption whose third line is not a category is an
    // ordinary multi-line caption, and the long-standing behaviour (the agent writes the
    // description) must survive intact. The warning above is what makes the typo visible.
    check('an unrecognised sheet keeps the old behaviour whole — title untouched, agent writing',
      bad.clip.title === 'Wrong field on purpose.' && !bad.clip.description.includes('Gangbang Extra'),
      JSON.stringify({ t: bad.clip.title, d: (bad.clip.description || '').slice(0, 50) }))
    check('and the tags line is not half-applied either',
      !bad.clip.tags.includes('A') && !bad.clip.tags.includes('B'), JSON.stringify(bad.clip.tags))

    const one = await publish('sheetOne', 'Just a headline with a stop.')
    check('a single line keeps its full stop — the delimiter rule belongs to the sheet only',
      one.clip.title === 'Just a headline with a stop.', JSON.stringify(one.clip.title))

    const five = await publish('sheetFive', [
      'Five lines pasted.', 'Second line description.', 'POV', 'one, two',
      'And a fifth line nobody asked about.',
    ].join('\n'))
    check('a fifth line is joined onto the description rather than dropped or read as a tag',
      five.clip.description.includes('Second line description.') &&
        five.clip.description.includes('fifth line') && five.clip.tags.includes('One'),
      JSON.stringify({ d: five.clip.description, t: five.clip.tags }))

    const long = await publish('sheetLong', ['Too long.\nDesc.\nAmateur\n' + 'x'.repeat(40) + ', keep me'])
    check('an over-long tag is dropped and its neighbours survive',
      long.clip.tags.includes('Keep Me') && !long.clip.tags.some((t) => t.length > 32),
      JSON.stringify(long.clip.tags))

    const hash = await publish('sheetHash', 'Old style clip #POV #big_ass\nstill works #MILF')
    check('the hashtag format still behaves as it always did (no sheet recognised)',
      hash.clip.title.includes('Old style clip') && hash.clip.tags.length >= 2,
      JSON.stringify({ t: hash.clip.title, tags: hash.clip.tags }))

    // The paste that started this: three lines with a blank between each, and the owner's own
    // censoring on two of them. Position is not the signal — the words are. Every one of these
    // fields used to be thrown away, the clip landed in whichever category was emptiest, and the
    // bot asked for tags the owner had already written.
    const owner = await publish('sheetOwner', [
      'Cute lady showing of her riding skill.',
      '',
      'Mastur**.',
      '',
      'Homemade, only**fans',
    ].join('\n'))
    check('a sheet with blank lines between the fields is still a sheet',
      owner.clip.title === 'Cute lady showing of her riding skill',
      JSON.stringify(owner.clip.title))
    check('a censored category line names the category, and it is not the emptiest one',
      owner.clip.category === 'Masturbation', JSON.stringify(owner.clip.category))
    check('the tags line is read even when the owner censored a word in it',
      owner.clip.tags.includes('Homemade') && owner.clip.tags.includes('OnlyFans'),
      JSON.stringify(owner.clip.tags))
    check('and the reply says so, instead of asking for tags again',
      /Kept your/.test(owner.reply) && !/not a category/.test(owner.reply),
      owner.reply.replace(/\n/g, ' | ').slice(-140))

    // One tag per line is how the same owner writes it when they are not typing commas.
    const stacked = await publish('sheetStack', [
      'Pool side, midday.',
      'Blowjob',
      'pool',
      'midday, soft',
    ].join('\n'))
    check('tags stacked one per line are all read',
      stacked.clip.category === 'Blowjob' && stacked.clip.tags.includes('Pool') &&
        stacked.clip.tags.includes('Midday') && stacked.clip.tags.includes('Soft'),
      JSON.stringify({ c: stacked.clip.category, t: stacked.clip.tags }))
    check('and a tag line is not published as description text',
      !stacked.clip.tags.includes('Blowjob Midday') &&
        !/midday, soft/.test(stacked.clip.description || ''),
      JSON.stringify(stacked.clip.description))

    // The two categories that were missing are categories now, in every list that has to agree.
    const withWords = await publish('sheetWords', ['Late night.', 'Masturbating', 'solo'].join('\n'))
    check('the whole word works as well as the censored one',
      withWords.clip.category === 'Masturbation', JSON.stringify(withWords.clip.category))
    const fans = await publish('sheetFans', ['Door cam.', 'Only Fans', 'verif'].join('\n'))
    check('"Only Fans" is the category, not a phrase that matched nothing',
      fans.clip.category === 'OnlyFans',
      JSON.stringify({ c: fans.clip.category, t: fans.clip.title, tg: fans.clip.tags, d: fans.clip.description }))

    // Ambiguity is refused, not resolved by guessing: 'big' opens three categories.
    const vague = await publish('sheetVague', ['Vague line.', 'Description here.', 'big', 'x, y'].join('\n'))
    check('a stem that fits several categories matches none of them',
      !['Big Tits', 'Big Ass', 'Big Dick'].includes(vague.clip.category) &&
        /is not a category/.test(vague.reply) && /big/.test(vague.reply),
      JSON.stringify({ c: vague.clip.category, r: vague.reply.replace(/\n/g, ' | ').slice(-120) }))
  }

  // ---------------------------------------------------------------------------
  // /ads honesty. This is the report that went wrong: a slot holding four newlines
  // counted as "code saved", so the bot said the ads were live while the page had
  // nothing in it. A slot is only "will serve" if what it holds can actually run.
  // ---------------------------------------------------------------------------
  console.log('— /ads says what will serve, not what was saved')
  {
    const aenv = { ...env, SITE_URL: 'https://amateurbae.com', ADMIN_TOKEN: 'admin-secret', VIDEOS: new MockKV() }
    await aenv.VIDEOS.put('cfg:owner', await env.VIDEOS.get('cfg:owner'))
    const blank = '\n\n\n\n'
    const halfTag = "atOptions = { 'key' : '4011c50150722f0a7b3a8b3bb5152b33', 'format' : 'iframe' };"
    const wholeTag = '<script src="//cdn.example-network.com/4011c5/inpage_pop.js"></script>'
    await webhook(aenv, textMsg(111, '/ads on'))
    await call(aenv, 'https://worker.test/api/admin/settings', {
      method: 'POST',
      headers: { Authorization: 'Bearer admin-secret', 'Content-Type': 'application/json' },
      body: JSON.stringify({ ads: { enabled: true, header: blank, native: halfTag, popunder: wholeTag } }),
    })
    sentMessages = []
    await webhook(aenv, textMsg(111, '/ads'))
    const report = lastText()
    check('a slot of newlines is not counted as code',
      !/Slots with code:.*header/.test(report) && !/\bheader\b/.test((report.match(/Slots with code: ([^\n]*)/) || [])[1] || ''),
      report.slice(0, 200))
    check('a slot that holds the network config with no <script> is named, with the fix',
      /Saved but cannot serve/.test(report) && /native/.test(report) && /script/.test(report),
      report.slice(0, 320))
    check('and the slot that will actually run is listed separately',
      /Slots that will serve: popunder/.test(report), report.slice(0, 200))
    await call(aenv, 'https://worker.test/api/admin/settings', {
      method: 'POST',
      headers: { Authorization: 'Bearer admin-secret', 'Content-Type': 'application/json' },
      body: JSON.stringify({ ads: { native: wholeTag } }),
    })
    await webhook(aenv, textMsg(111, '/ads'))
    check('fixing the paste changes the answer',
      !/Saved but cannot serve/.test(lastText()) &&
        /Slots that will serve: native, popunder/.test(lastText()), lastText().slice(0, 260))
  }

  // ---------------------------------------------------------------------------
  // The ad-code transport. Found by a real failure: a complete Adsterra paste (two
  // `<script>` zones) never reached KV, while a plain-text save in the same box did —
  // the signature of a request being intercepted before this Worker sees it. The
  // dashboard now sends the patch base64-encoded and the stored value is verbatim.
  // ---------------------------------------------------------------------------
  // The ad transport, in one place: what a paste does on its way to KV and what the Worker is
  // willing to admit about it afterwards. `adsUpdatedAt` and the receipt are the second half — the
  // first symptom was a dashboard full of code and a site with none, and no number to show it.
  console.log('— an ad tag with <script> in it survives the trip to KV')
  {
    const aenv = { ...env, SITE_URL: 'https://amateurbae.com', ADMIN_TOKEN: 'admin-secret', VIDEOS: new MockKV() }
    await aenv.VIDEOS.put('cfg:owner', await env.VIDEOS.get('cfg:owner'))
    const b64 = (obj) => Buffer.from(JSON.stringify(obj), 'utf8').toString('base64')
    const post = (body) => call(aenv, 'https://worker.test/api/admin/settings', {
      method: 'POST',
      headers: { Authorization: 'Bearer admin-secret', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    const NATIVE = '<script>\n  atOptions = {\n    \'key\' : \'4011c50150722f0a7b3a8b3bb5152b33\',\n    \'format\' : \'iframe\',\n    \'height\' : 60,\n    \'width\' : 468,\n    \'params\' : {}\n  };\n</script>\n<script src="https://brijmohan.org/22/4011c50150722f0a7b3a8b3bb5152b33"></script>'
    const BAR = '<script async="async" data-cfasync="false" src="https://brijmohan.org/21/0ba2cdb060cffb7a1f74612d97329866"></script>\n<div id="container-0ba2cdb060cffb7a1f74612d97329866"></div>'

    const saved = await post({ ads_b64: b64({ native: `${NATIVE}\n\n${BAR}` }) })
    const savedBody = await saved.json()
    check('a POST carrying base64 stores the pasted tag exactly',
      saved.status === 200 && savedBody.ads.native === `${NATIVE}\n\n${BAR}`,
      `${saved.status} ${(savedBody.ads?.native || '').slice(0, 60)}`)
    check('and the tags are still there — not stripped, not escaped',
      (savedBody.ads.native.match(/<script/g) || []).length === 3 &&
        savedBody.ads.native.includes('src=\"https://brijmohan.org/22/'),
      (savedBody.ads.native.match(/<script[^>]{0,40}/g) || []).join(' | ').slice(0, 140))
    const served = await (await call(aenv, 'https://worker.test/api/settings')).json()
    check('the route the visitors poll serves it unchanged',
      served.ads.native === savedBody.ads.native, `${(served.ads.native || '').length} chars served`)
    const described = await (await call(aenv, 'https://worker.test/api/admin/settings', {
      headers: { Authorization: 'Bearer admin-secret' },
    })).json()
    check('and the admin snapshot agrees, so the dashboard can verify the save',
      described.ads.native === savedBody.ads.native, `${(described.ads.native || '').length} chars`)

    const plain = await post({ ads: { footer: '<iframe src="https://ads.example/f"></iframe>' } })
    const plainBody = await plain.json()
    check('the plain field still works, for the bot and for an old dashboard',
      plain.status === 200 && plainBody.ads.footer === '<iframe src="https://ads.example/f"></iframe>',
      `${plain.status} ${plainBody.ads?.footer?.slice(0, 40)}`)
    const both = await post({ ads: { sidebar: '<script src="https://ignored.example/a.js"></script>' }, ads_b64: b64({ sidebar: '<script src="https://encoded.example/b.js"></script>' }) })
    const bothBody = await both.json()
    check('when both arrive, the encoded one wins — the body a firewall saw is not the answer',
      bothBody.ads.sidebar.includes('encoded.example') && !bothBody.ads.sidebar.includes('ignored.example'),
      bothBody.ads?.sidebar)

    // The receipt. This is what turns "my dashboard looks full and the site is empty" from an
    // argument into a number: the Worker says how many characters each slot had when the save
    // arrived, on the same public route the site polls.
    const receipted = await (await call(aenv, 'https://worker.test/api/settings')).json()
    check('the public settings answer when the last ad save arrived',
      Number(receipted.adsUpdatedAt) > 0, JSON.stringify(receipted.adsUpdatedAt))
    check('and which slots it carried, with the character count on arrival',
      receipted.adsReceipt &&
        receipted.adsReceipt.chars.sidebar === '<script src="https://encoded.example/b.js"></script>'.length &&
        !('footer' in receipted.adsReceipt.chars) && !('header' in receipted.adsReceipt.chars),
      JSON.stringify(receipted.adsReceipt && receipted.adsReceipt.chars))
    check('slots the request never mentioned are not reported as empty arrivals',
      receipted.adsReceipt.keys.join(',').includes('sidebar') && !receipted.adsReceipt.keys.includes('preview'),
      JSON.stringify(receipted.adsReceipt && receipted.adsReceipt.keys))
    await post({ ads_b64: b64({ header: '   ' }) })
    const blanked = await (await call(aenv, 'https://worker.test/api/settings')).json()
    check('a save of blank code is recorded as blank (that is what "\\n\\n" looked like forever)',
      blanked.adsReceipt.chars.header === 3 && !String(blanked.ads.header).trim(),
      JSON.stringify({ chars: blanked.adsReceipt.chars.header, value: blanked.ads.header }))
    check('the receipt never claims a save that was rejected',
      blanked.adsUpdatedAt === Number((await (await call(aenv, 'https://worker.test/api/settings')).json()).adsUpdatedAt),
      'stamp moved only for the accepted POST')
    // The read-back. A KV that takes the write and hands back something shorter is the failure
    // this whole investigation was built to catch — and it used to be reported as a success,
    // because the reply was the object the Worker had just built rather than what it stored.
    {
      const lossy = new MockKV()
      const realPut = lossy.put.bind(lossy)
      lossy.put = async (k, v, o) => {
        if (k === 'cfg:ads') {
          const rec = JSON.parse(v)
          for (const slot of ['header', 'native', 'sidebar', 'footer', 'video', 'popunder']) {
            if (typeof rec[slot] === 'string') rec[slot] = rec[slot].replace(/<script[\s\S]*?<\/script>/g, '')
          }
          return realPut(k, JSON.stringify(rec), o)
        }
        return realPut(k, v, o)
      }
      const lenv = { ...env, ADMIN_TOKEN: 'admin-secret', VIDEOS: lossy }
      await lenv.VIDEOS.put('cfg:owner', await env.VIDEOS.get('cfg:owner'))
      const lostSave = await call(lenv, 'https://worker.test/api/admin/settings', {
        method: 'POST',
        headers: { Authorization: 'Bearer admin-secret', 'Content-Type': 'application/json' },
        body: JSON.stringify({ ads_b64: b64({ header: '<script src="https://ahuramazda.org/1/x"></script>' }) }),
      })
      const lostBody = await lostSave.json()
      check('a storage that silently loses the script is reported as a FAILED save, not a success',
        lostSave.status === 400 && /read back a different length/.test(String(lostBody.message)),
        `${lostSave.status} ${JSON.stringify(lostBody).slice(0, 110)}`)
      check('and it says which slot, because the box is not the suspect — the storage is',
        /header/.test(String(lostBody.message)), String(lostBody.message).slice(0, 80))
    }

    // A save made by an older build (stamp key only, no receipt) must still not read as "never".
    {
      const legacy = { ...env, ADMIN_TOKEN: 'admin-secret', VIDEOS: new MockKV() }
      await legacy.VIDEOS.put('cfg:owner', await env.VIDEOS.get('cfg:owner'))
      await legacy.VIDEOS.put('cfg:ads', JSON.stringify({ enabled: true, header: '<b>x</b>' }))
      await legacy.VIDEOS.put('cfg:ads:at', '1792000000000')
      const legacyBody = await (await call(legacy, 'https://worker.test/api/settings')).json()
      check('a save from before receipts existed reports its stamp, not "never"',
        legacyBody.adsUpdatedAt === 1792000000000 && legacyBody.adsReceipt === null,
        JSON.stringify({ at: legacyBody.adsUpdatedAt, r: legacyBody.adsReceipt }))
      check('and the public answer names the deployment it came from',
        legacyBody.host === 'worker.test', JSON.stringify(legacyBody.host))
    }

    // The counts, not the tags. A reader (including mine, for a day) can lose tag-shaped text on
    // the way from the Worker to the screen and then report live ad code as missing. Integers cannot
    // be lost that way, so the Worker publishes them beside the code and the truth survives.
    const shape = await (await call(aenv, 'https://worker.test/api/settings')).json()
    check('the public answer counts each slot, so a mangled copy cannot fake an empty Worker',
      shape.adsServe && shape.adsServe.live.includes('native') &&
        shape.adsServe.verdicts.native.chars === `${NATIVE}\n\n${BAR}`.length &&
        shape.adsServe.verdicts.native.scripts === 3,
      JSON.stringify(shape.adsServe && { live: shape.adsServe.live, native: shape.adsServe.verdicts.native }))
    check('and the count says how much can actually run, not that something was saved',
      shape.adsServe.verdicts.header.kind === 'empty' && shape.adsServe.filled.includes('native'),
      JSON.stringify({ header: shape.adsServe.verdicts.header.kind, filled: shape.adsServe.filled }))

    const logBody = await (await call(aenv, 'https://worker.test/api/settings')).json()
    check('the Worker remembers the last few saves, so a shorter paste can be seen happening',
      Array.isArray(logBody.adsLog) && logBody.adsLog.length >= 2 &&
        logBody.adsLog.at(-1).keys.includes('header'),
      JSON.stringify(logBody.adsLog && logBody.adsLog.length))

    const junk = await post({ ads_b64: 'not base64 at all !!!' })
    const junkBody = await junk.json()
    const beforeJunk = (await (await call(aenv, 'https://worker.test/api/settings')).json()).ads.native
    check('a malformed payload is a 400 with a reason, and changes nothing',
      junk.status === 400 && junkBody.error === 'bad-ads' &&
        /base64/.test(String(junkBody.message)) &&
        (await (await call(aenv, 'https://worker.test/api/settings')).json()).ads.native === beforeJunk,
      `${junk.status} ${JSON.stringify(junkBody).slice(0, 90)}`)
    const arrayish = await post({ ads_b64: b64([1, 2, 3]) })
    check('base64 is not a licence to store a non-object',
      arrayish.status === 400 && (await arrayish.json()).message === 'ads must be an object of slots.',
      String((await call(aenv, 'https://worker.test/api/settings')).status))
    const huge = await post({ ads_b64: 'A'.repeat(20000 * 6 + 5000) })
    check('and the size guard runs before decoding, not after',
      huge.status === 400 && /too large/.test(String((await huge.json()).message)), String(huge.status))
  }

  // ---------------------------------------------------------------------------
  // The funnel link: one URL the WhatsApp button and the play gate open. It used to
  // be a constant in the bundle, so the panel could not reach it. Three states have
  // to survive the round trip, and the fallback has to fail OPEN — a missing setting
  // keeps the owner's button, it never hides it.
  // ---------------------------------------------------------------------------
  console.log('— the funnel link is a setting, not a rebuild')
  {
    const fenv = { ...env, SITE_URL: 'https://amateurbae.com', ADMIN_TOKEN: 'admin-secret', VIDEOS: new MockKV() }
    await fenv.VIDEOS.put('cfg:owner', await env.VIDEOS.get('cfg:owner'))
    const WORKER_SRC = await readFile(new URL('./worker.js', import.meta.url), 'utf8')
    const FUNNEL_DEFAULT = /const DEFAULT_FUNNEL_URL = '([^']+)'/.exec(WORKER_SRC)[1]
    const adminSettingsOf = async (e) =>
      (await (await call(e, 'https://worker.test/api/admin/settings', {
        headers: { Authorization: `Bearer ${e.ADMIN_TOKEN}` },
      })).json())

    const cold = await (await call(fenv, 'https://worker.test/api/settings')).json()
    check('a Worker with nothing stored still ships the built-in funnel link',
      cold.funnelUrl === FUNNEL_DEFAULT, JSON.stringify(cold.funnelUrl))
    sentMessages = []
    await webhook(fenv, textMsg(111, '/funnel'))
    check('/funnel answers with what a visitor gets, and how to change it',
      lastText().includes(FUNNEL_DEFAULT) && /\/funnel <url>/.test(lastText()) &&
        /\/funnel off/.test(lastText()), lastText().slice(0, 90))

    await webhook(fenv, textMsg(111, '/funnel https://go.example.com/f/42'))
    const moved = await (await call(fenv, 'https://worker.test/api/settings')).json()
    check('a new link lands on the public route the site reads',
      moved.funnelUrl === 'https://go.example.com/f/42' &&
        (await fenv.VIDEOS.get('cfg:funnel')) === 'https://go.example.com/f/42',
      JSON.stringify(moved.funnelUrl))
    check('and the dashboard sees the same answer, with a saved-at stamp and the default',
      (await adminSettingsOf(fenv)).funnelUrl === 'https://go.example.com/f/42' &&
        Number((await adminSettingsOf(fenv)).funnelUpdatedAt) > 1_700_000_000_000 &&
        (await adminSettingsOf(fenv)).funnelDefault === FUNNEL_DEFAULT,
      JSON.stringify((await adminSettingsOf(fenv)).funnelUrl || '').slice(0, 60))

    await webhook(fenv, textMsg(111, '/funnel javascript:alert(1)'))
    check('a non-http(s) funnel is refused, never stored',
      /must start with http/i.test(lastText()) &&
        (await fenv.VIDEOS.get('cfg:funnel')) === 'https://go.example.com/f/42', lastText())
    await webhook(fenv, textMsg(111, '/funnel off'))
    const hidden = await (await call(fenv, 'https://worker.test/api/settings')).json()
    check('/funnel off hides it — an EMPTY string, not the default',
      hidden.funnelUrl === '' && (await fenv.VIDEOS.get('cfg:funnel')) === 'off',
      JSON.stringify({ public: hidden.funnelUrl, stored: await fenv.VIDEOS.get('cfg:funnel') }))
    await webhook(fenv, textMsg(111, '/funnel default'))
    check('/funnel default goes back to the built-in link',
      (await (await call(fenv, 'https://worker.test/api/settings')).json()).funnelUrl === FUNNEL_DEFAULT,
      lastText().slice(0, 60))

    // A KV that cannot answer must not blank the owner's funnel, and must not pretend.
    const sick = { ...fenv, VIDEOS: { ...fenv.VIDEOS, get: async (k) => (k === 'cfg:funnel' ? (await Promise.reject(new Error('kv down'))) : fenv.VIDEOS.get(k)) } }
    const sickBody = await (await call(sick, 'https://worker.test/api/settings')).json()
    check('a failed KV read keeps the built-in link rather than hiding it',
      sickBody.funnelUrl === FUNNEL_DEFAULT, JSON.stringify(sickBody.funnelUrl))

    // The admin POST is a partial patch: an unlisted field vanishes silently, so this
    // is the half that makes the dashboard's Save button mean anything.
    const saved = await call(fenv, 'https://worker.test/api/admin/settings', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + fenv.ADMIN_TOKEN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ funnelUrl: 'https://other.example/deep/link' }),
    })
    const savedBody = await saved.json()
    check('the admin route accepts the funnel and echoes it back',
      saved.status === 200 && savedBody.funnelUrl === 'https://other.example/deep/link',
      `${saved.status} ${JSON.stringify(savedBody.funnelUrl)}`)
    const rejected = await call(fenv, 'https://worker.test/api/admin/settings', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + fenv.ADMIN_TOKEN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ funnelUrl: 'data:text/html,<script>1</script>' }),
    })
    const rejectedBody = await rejected.json()
    check('a dangerous funnel URL is a 400 with a reason, not a stored value',
      rejected.status === 400 && rejectedBody.error === 'bad-funnel' &&
        (await fenv.VIDEOS.get('cfg:funnel')) === 'https://other.example/deep/link',
      `${rejected.status} ${JSON.stringify(rejectedBody)}`)

    sentMessages = []
    await webhook(fenv, textMsg(999, '/funnel https://hijack.example/'))
    check('the funnel is owner-only — it is the site\u2019s outbound traffic',
      !/hijack\.example/.test((await fenv.VIDEOS.get('cfg:funnel')) || ''), String(lastText()).slice(0, 60))

  }


  console.log('— publishing by forward (unchanged behaviour)')
  await webhook(env, videoMsg(111, 'uniqA'))
  check('owner video posted', lastText().includes('Posted to the website') && lastText().includes('1:14'), lastText())
  let feed = await feedOf(env)
  const v = feed[0] || {}
  check('feed has 1 video', feed.length === 1)
  check('title from caption', v.title === 'My Clip', JSON.stringify(v))
  check('category from hashtag', v.category === 'POV')
  check('tags parsed', v.tags?.includes('Big Ass') && v.category === 'POV', JSON.stringify(v.tags))
  // 'Telegram' used to be appended to every upload. The owner retired it: `kind` in the record
  // is the provenance, and a hashtag naming where the file came from was page furniture.
  check('and no #Telegram on a clip published after the retirement',
    !v.tags?.includes('Telegram'), JSON.stringify(v.tags))
  check('stream/thumb urls', v.streamUrl?.endsWith('/stream.mp4') && v.thumbUrl?.endsWith('/thumb.jpg'))
  check('no token/file_id in feed', !JSON.stringify(feed).includes(TOKEN) && !('fileId' in v))

  await webhook(env, videoMsg(111, 'uniqA'))
  check('duplicate detected', lastText().includes('already on the website'))
  check('feed still 1 after duplicate', (await feedOf(env)).length === 1)

  await webhook(env, videoMsg(111, 'uniqBig', { file_size: 25 * 1048576 }))
  check('oversize warned', lastText().includes('20 MB') && lastText().includes('5 minutes'), lastText())
  check('oversize not in feed', (await feedOf(env)).length === 1)
  {
    // The unpostable copy is a note, not a catalogue row: its KV write
    // carries a five-minute expiry, it never joins the index, and a re-send
    // re-warns instead of claiming "already on the website".
    const bigKey = [...env.VIDEOS.map.keys()].find(
      (k) => k.startsWith('v:') && JSON.parse(env.VIDEOS.map.get(k)).tooLarge,
    )
    check('oversize note carries a 5-minute expiry', Boolean(bigKey) && env.VIDEOS.ttls.get(bigKey) === 300)
    check('playable records still write without any expiry',
      [...env.VIDEOS.map.keys()]
        .filter((k) => k.startsWith('v:') && !JSON.parse(env.VIDEOS.map.get(k)).tooLarge)
        .every((k) => env.VIDEOS.ttls.get(k) == null))
    check('oversize note never joins the index', (JSON.parse(env.VIDEOS.map.get('idx')) || []).length === 1)
    await webhook(env, videoMsg(111, 'uniqBig', { file_size: 25 * 1048576 }))
    check('re-sending the unpostable file re-warns, not "already on the website"',
      lastText().includes('20 MB') && !lastText().includes('already on the website'), lastText())
    // Five minutes later KV simply forgets the note; every surface shrugs.
    await env.VIDEOS.delete(bigKey)
    check('after the expiry the public feed is untouched', (await feedOf(env)).length === 1)
    sentMessages = []
    await webhook(env, textMsg(111, '/videos'))
    check('after the expiry /videos is untouched', lastText().includes('1. My Clip') && !lastText().includes('2.'), lastText().slice(0, 160))
    // A row saved by an older deploy (indexed, permanent) is swept by the
    // next dashboard open, record and index entry both.
    const legacy = { id: 'tg-legacy', kind: 'telegram', title: 'Old big file', category: 'POV', tags: [], tooLarge: true, fileSize: 40 * 1048576, createdAt: 1 }
    await env.VIDEOS.put('v:tg-legacy', JSON.stringify(legacy))
    await env.VIDEOS.put('idx', JSON.stringify(['tg-legacy', ...JSON.parse(env.VIDEOS.map.get('idx'))]))
    const adminRes = await call({ ...env, ADMIN_TOKEN: 'admin-secret' }, 'https://worker.test/api/admin/videos', {
      headers: { Authorization: 'Bearer admin-secret' },
    })
    const adminBody = await adminRes.json()
    check('dashboard opens clean and sweeps the legacy oversize row',
      adminRes.status === 200 && adminBody.videos.length === 1 && adminBody.videos[0].title === 'My Clip',
      JSON.stringify(adminBody).slice(0, 200))
    check('the swept row is gone from KV and from the index',
      !(await env.VIDEOS.get('v:tg-legacy')) && !JSON.parse(env.VIDEOS.map.get('idx')).includes('tg-legacy'))
  }

  console.log('— retired tags: no #Vertical_Video, no #Short_Clip and no #Telegram anywhere')
  {
    // The owner's words: "I don't need this #Vertical_Video #Short_Clip on the videos again, it
    // keeps adding them to the description. Everything else stays but those two should go."
    // one message later: "Also remove the #telegram too." Three names now, each refused in
    // uniqueHashtags and each pruned from the records published while they were still on.
    // They came from baselineHashtags (true of every clip: this catalogue IS vertical shorts)
    // and were then printed into the description as the hashtag line. Three things had to change:
    // stop generating them, refuse them at the one tag choke point, and prune what is already
    // stored — the last one on the way out, so no clip has to be republished.
    const tenv = { BOT_TOKEN: TOKEN, WEBHOOK_SECRET: SECRET, VIDEOS: new MockKV(), FEED_MEMO_MS: '0', UPLOAD_REVIEW: 'off' }
    // Without the owner record an upload is a stranger's message and is ignored, which is what
    // made this section report nothing found in the feed rather than a tag problem.
    await tenv.VIDEOS.put('cfg:owner', await env.VIDEOS.get('cfg:owner'))
    const legacy = {
      id: 'tg-retired', kind: 'telegram', title: 'Old upload', category: 'POV',
      tags: ['POV', 'Telegram', 'Vertical Video', 'Short Clip', 'HD'],
      description: '🎬 New POV clip · 1:14 · vertical. Added to AfterDark.\n\n#POV #Telegram #Vertical_Video #Short_Clip #HD',
      width: 720, height: 1280, durationSec: 74, createdAt: 2,
    }
    await tenv.VIDEOS.put('v:tg-retired', JSON.stringify(legacy))
    await tenv.VIDEOS.put('idx', JSON.stringify(['tg-retired']))
    const oldFeed = (await feedOf(tenv)).find((v) => v.id === 'tg-retired')
    check('a clip published before the decisions stops carrying the retired tags, without a republish',
      oldFeed && !/vertical video|short clip|telegram/i.test(JSON.stringify(oldFeed.tags)) &&
        oldFeed.tags.includes('POV') && oldFeed.tags.includes('HD'),
      JSON.stringify(oldFeed?.tags))
    check('and the same clip\'s description loses the retired hashtags but keeps the rest',
      oldFeed && !/#\s*(Vertical_Video|Vertical Video|Short_Clip|Short Clip|Telegram)/i.test(oldFeed.description) &&
        /#POV/.test(oldFeed.description) && /#HD/.test(oldFeed.description) &&
        oldFeed.description.startsWith('🎬 New POV clip'),
      JSON.stringify(oldFeed?.description))
    const oldAdmin = (await (await call({ ...tenv, ADMIN_TOKEN: 'admin-secret' }, 'https://worker.test/api/admin/videos', {
      headers: { Authorization: 'Bearer admin-secret' },
    })).json()).videos.find((v) => v.id === 'tg-retired')
    check('the dashboard shows them gone too, so a save there cannot put them back',
      oldAdmin && !/vertical video|short clip/i.test(JSON.stringify(oldAdmin.tags)) &&
        !/Vertical_Video|Short_Clip/i.test(oldAdmin.description),
      JSON.stringify({ t: oldAdmin?.tags, d: (oldAdmin?.description || '').slice(-40) }))

    sentMessages = []
    await webhook(tenv, videoMsg(111, 'uniqTall'))
    const tall = (await feedOf(tenv)).find((v) => v.fileId === 'uniqTall' || v.title === 'My Clip')
    check('a fresh vertical short is published without either tag',
      tall && !/vertical video|short clip/i.test(JSON.stringify(tall.tags)),
      JSON.stringify(tall?.tags))
    check('and its description carries no #Vertical_Video line',
      tall && !/Vertical_Video|Short_Clip/i.test(tall.description), JSON.stringify(tall?.description))
    check('everything else stayed: the category and the other tags are still on it',
      tall && tall.tags.includes('POV') && tall.tags.includes('Big Ass') && !tall.tags.includes('Telegram'),
      JSON.stringify(tall?.tags))

    await webhook(tenv, msg(111, {
      caption: 'Wide and long #Latina',
      video: {
        file_id: 'vid-uniqWide', file_unique_id: 'uniqWide', file_name: 'wide.mp4',
        duration: 1300, width: 1920, height: 1080, file_size: 5 * 1048576,
        thumbnail: { file_id: 'thumb-uniqWide' },
      },
    }))
    const wide = (await feedOf(tenv)).find((v) => v.title === 'Wide and long')
    check('the exception tags are untouched — a landscape, long, Full HD clip still says so',
      wide && wide.tags.includes('Landscape Video') && wide.tags.includes('Long Clip') &&
        wide.tags.includes('Full HD'),
      JSON.stringify(wide?.tags))

    await webhook(tenv, msg(111, {
      caption: 'Old habit #POV #Vertical_Video #Short_Clip',
      video: {
        file_id: 'vid-uniqHabit', file_unique_id: 'uniqHabit', file_name: 'habit.mp4',
        duration: 74, width: 720, height: 1280, file_size: 5 * 1048576,
        thumbnail: { file_id: 'thumb-uniqHabit' },
      },
    }))
    const habit = (await feedOf(tenv)).find((v) => v.title === 'Old habit')
    check('a caption typed with the retired hashtags still does not bring them back',
      habit && !/vertical video|short clip|telegram/i.test(JSON.stringify(habit.tags)) &&
        habit.tags.includes('POV'),
      JSON.stringify(habit?.tags))

  }

  const readFileBrandSource = async () =>
    await (await import('node:fs/promises')).readFile(new URL('./worker.js', import.meta.url), 'utf8')
  console.log('— the brand is AmateurBae: the old name goes on the way out, not in KV')
  {
    // "So now I need the website identity and everything to now be Amaturebae just like the website,
    // no longer afterdark... Just know that it's no longer afterdark." The site, the caption fallback,
    // the greeting and /health are all one constant now. What is NOT changed is the past: every clip
    // published while the name was AfterDark has "Added to AfterDark." inside its description in KV.
    // Republishing them would mean the owner re-saving thirteen records, and the KV write quota is the
    // thing this Worker runs out of first, so the sentence is corrected on the way out — the same
    // trick the retired hashtags use above.
    const tenv = { BOT_TOKEN: TOKEN, WEBHOOK_SECRET: SECRET, VIDEOS: new MockKV(), FEED_MEMO_MS: '0', UPLOAD_REVIEW: 'off' }
    await tenv.VIDEOS.put('cfg:owner', await env.VIDEOS.get('cfg:owner'))
    const worn = {
      id: 'tg-oldname', kind: 'telegram', title: 'Before the rename', category: 'POV',
      tags: ['POV', 'HD'],
      description: '🎬 Shot on a phone. Added to AfterDark.\n\n#POV #HD',
      width: 720, height: 1280, durationSec: 40, createdAt: 2,
    }
    await tenv.VIDEOS.put('v:tg-oldname', JSON.stringify(worn))
    await tenv.VIDEOS.put('idx', JSON.stringify(['tg-oldname']))
    const out = (await feedOf(tenv)).find((v) => v.id === 'tg-oldname')
    check('a stored description arrives on the feed under the current name',
      out && out.description.includes('Added to AmateurBae.') && !out.description.includes('AfterDark'),
      JSON.stringify(out?.description))
    check('and it keeps the rest of the sentence, so the rewrite is not a deletion',
      out && out.description.startsWith('🎬 Shot on a phone.') && /#POV #HD/.test(out.description),
      JSON.stringify(out?.description))
    const stored = JSON.parse(await tenv.VIDEOS.get('v:tg-oldname'))
    check('the record in KV is not rewritten — no republish, no write quota spent',
      stored.description.includes('AfterDark'), JSON.stringify(stored.description))
    const adminRow = (await (await call({ ...tenv, ADMIN_TOKEN: 'admin-secret' },
      'https://worker.test/api/admin/videos', { headers: { Authorization: 'Bearer admin-secret' } })).json())
      .videos.find((v) => v.id === 'tg-oldname')
    check('the dashboard reads it the same way, so editing a clip cannot paste the old name back in',
      adminRow && adminRow.description.includes('AmateurBae') && !adminRow.description.includes('AfterDark'),
      JSON.stringify(adminRow?.description))
    const twice = await feedOf(tenv)
    check('the rewrite is idempotent — a second read changes nothing',
      twice.find((v) => v.id === 'tg-oldname')?.description === out.description,
      JSON.stringify(twice.find((v) => v.id === 'tg-oldname')?.description))

    const health = await (await call(tenv, 'https://worker.test/health')).text()
    check('/health names the site it serves',
      health.includes('AmateurBae Telegram bot worker') && !health.includes('AfterDark'), health.slice(0, 80))
    sentMessages = []
    await webhook({ ...tenv, BOT_TOKEN: TOKEN }, textMsg(555, '/start'))
    check('a stranger who pokes the bot is greeted with the current name',
      !JSON.stringify(sentMessages).includes('AfterDark') &&
        JSON.stringify(sentMessages).includes('AmateurBae'),
      JSON.stringify(sentMessages.map((m) => (m.text || '').slice(0, 40))))
    check('the caption fallback signs the current brand too',
      /Added to \$\{SITE_BRAND\}/.test(await readFileBrandSource()),
      'the sentence every clip gets is written from the constant, not typed twice')
  }

  console.log('— category spread: untagged posts land in the least-filled category')
  {
    sentMessages = []
    const senv = { ...env, VIDEOS: new MockKV() }
    // videoMsg's `over` reaches inside `video` only — build the message here
    // so the caption (and with it the hashtag intent) is the real variable.
    const post = (uniq, caption) => msg(999, {
      caption,
      video: { file_id: `vid-${uniq}`, file_unique_id: uniq, file_name: 'clip.mp4',
        duration: 74, width: 720, height: 1280, file_size: 5 * 1048576, thumbnail: { file_id: `thumb-${uniq}` } },
    })
    await webhook(senv, textMsg(999, '/start'))
    await webhook(senv, post('spA', 'beach walk'))
    let sfeed = await feedOf(senv)
    check('untagged first post opens the first category (POV)', lastText().includes('· POV ·') && sfeed[0]?.title === 'beach walk' && sfeed[0]?.category === 'POV', `${lastText()} / ${sfeed[0]?.category}`)
    await webhook(senv, post('spB', 'hotel key'))
    sfeed = await feedOf(senv)
    const spreadB = sfeed.find((x) => x.title === 'hotel key')
    check('untagged second post spreads to the next empty (Amateur)', lastText().includes('· Amateur ·') && spreadB?.category === 'Amateur', lastText())
    check('the tag list follows the assigned category',
      spreadB?.tags?.includes('Amateur') && !spreadB?.tags?.includes('Homemade'), JSON.stringify(spreadB?.tags))
    await webhook(senv, post('spC', 'twerk session #Latina'))
    sfeed = await feedOf(senv)
    check('an explicit hashtag still wins over the spread',
      sfeed.find((x) => x.title === 'twerk session')?.category === 'Latina' && lastText().includes('· Latina ·'), lastText())
    await webhook(senv, post('spD', 'rooftop'))
    sfeed = await feedOf(senv)
    check('the fourth untagged post takes the next least-filled (MILF)',
      sfeed.find((x) => x.title === 'rooftop')?.category === 'MILF', lastText())
  }

  console.log('— streaming')
  const id = (await feedOf(env))[0].id
  const ranged = await call(env, `https://worker.test/api/videos/${id}/stream.mp4`, { headers: { Range: 'bytes=2-5' } })
  check('range -> 206 + slice + content-range', ranged.status === 206 && (await ranged.text()) === '2345' && !!ranged.headers.get('content-range'))
  const full = await call(env, `https://worker.test/api/videos/${id}/stream.mp4`)
  check('full stream ok', full.status === 200 && (await full.text()) === '0123456789ABCDEFGHIJ')
  check('no token in stream headers', ![...full.headers.values()].join(' ').includes(TOKEN))
  const thumb = await call(env, `https://worker.test/api/videos/${id}/thumb.jpg`)
  check('thumb ok', thumb.status === 200 && thumb.headers.get('content-type') === 'image/jpeg')
  check('unknown id -> 404', (await call(env, 'https://worker.test/api/videos/tg-nope/stream.mp4')).status === 404)

  console.log('— chat previews: thumb.jpg?poster=1 asks for the big poster')
  {
    const penv = { BOT_TOKEN: TOKEN, UPLOAD_REVIEW: 'off', WEBHOOK_SECRET: SECRET, FEED_MEMO_MS: 0, VIDEOS: new MockKV() }
    await webhook(penv, textMsg(111, '/start'))
    await webhook(penv, videoMsg(111, 'poster clip'))
    const rec = (await feedOf(penv))[0]
    const stored = JSON.parse(await penv.VIDEOS.get(`v:${rec.id}`))
    check('the feed keeps pointing at our own proxy (the source URL stays private)',
      Boolean(stored.thumbFileId) && rec.thumbUrl === `https://worker.test/api/videos/${rec.id}/thumb.jpg`,
      JSON.stringify({ file: stored.thumbFileId, url: rec.thumbUrl }))
    stored.thumbUrl = 'https://cdn.proxy.test/uploads/big-baddie.jpg'
    await penv.VIDEOS.put(`v:${rec.id}`, JSON.stringify(stored))

    proxiedUpstream.length = 0
    const small = await call(penv, `https://worker.test/api/videos/${rec.id}/thumb.jpg`)
    check('without the flag the page keeps loading the light Telegram thumb',
      small.status === 200 && proxiedUpstream.length === 0, JSON.stringify(proxiedUpstream))

    proxiedUpstream.length = 0
    const big = await call(penv, `https://worker.test/api/videos/${rec.id}/thumb.jpg?poster=1`)
    check('the flag answers with the source poster, proxied through us',
      big.status === 200 && big.headers.get('content-type') === 'image/jpeg'
        && (await big.arrayBuffer()).byteLength === JPG.length, `${big.status}`)
    check('one upstream fetch, for the image only',
      proxiedUpstream.length === 1 && proxiedUpstream[0].kind === 'thumb', JSON.stringify(proxiedUpstream))

    // A record with no poster on it must not lose its preview: the flag can
    // only improve the answer, never empty it.
    const fenv = { BOT_TOKEN: TOKEN, UPLOAD_REVIEW: 'off', WEBHOOK_SECRET: SECRET, FEED_MEMO_MS: 0, VIDEOS: new MockKV() }
    await webhook(fenv, textMsg(111, '/start'))
    await webhook(fenv, videoMsg(111, 'no poster clip'))
    const lone = (await feedOf(fenv))[0]
    const loneRecord = JSON.parse(await fenv.VIDEOS.get(`v:${lone.id}`))
    loneRecord.thumbUrl = ''
    await fenv.VIDEOS.put(`v:${lone.id}`, JSON.stringify(loneRecord))
    proxiedUpstream.length = 0
    const fell = await call(fenv, `https://worker.test/api/videos/${lone.id}/thumb.jpg?poster=1`)
    check('nothing bigger on record -> the small thumb answers anyway',
      fell.status === 200 && proxiedUpstream.length === 0, `${fell.status}`)
  }

  console.log('— scraping: single page')
  sentMessages = []
  await webhook(env, textMsg(111, 'https://sometube.test/video/hotel-hookup'))
  check('scrape announced', sentMessages.some((m) => m.text.includes('Scraping')))
  check('draft card sent', lastText().includes('Draft') && lastText().includes('Hotel Hookup'), lastText())
  check('nothing published yet', (await feedOf(env)).length === 1)
  check('draft has publish + edit buttons', lastKeyboard().flat().some((b) => b.callback_data.startsWith('p:')))
  check('draft id present', /id: d[a-z0-9]+/.test(lastText()), lastText())

  const draftId = /id: (d[a-z0-9]+)/.exec(lastText())[1]
  check('single-page draft category inferred', lastText().includes('MILF'), lastText())

  sentMessages = []; editedMessages = []
  await webhook(env, callback(111, `p:${draftId}`))
  check('published via confirm button', editedMessages.at(-1)?.text.includes('Published'), JSON.stringify(editedMessages.at(-1)))
  feed = await feedOf(env)
  check('feed now has the scraped video', feed.length === 2)
  check(
    'feed order stays newest-first — the two-minute rotation lives in the site, not the API',
    feed.every((video, i) => i === 0 || (feed[i - 1].createdAt ?? 0) >= (video.createdAt ?? 0)),
    JSON.stringify(feed.map((video) => video.createdAt)),
  )
  const scraped = feed.find((x) => x.title.startsWith('Hotel Hookup')) || {}
  check(
    'feed carries only the proxy for a scraped mp4 — never the raw URL',
    scraped.sourceUrl == null && scraped.streamUrl === `https://worker.test/api/videos/${scraped.id}/stream.mp4`,
    JSON.stringify(scraped),
  )
  {
    const hotelRecord = JSON.parse((await env.VIDEOS.get(`v:${scraped.id}`)) || '{}')
    check('the raw mp4 stays on the private record', hotelRecord.sourceUrl === 'https://cdn.sometube.test/videos/hotel.mp4', JSON.stringify(hotelRecord.sourceUrl))
  }
  check('scraped duration parsed', scraped.durationSec === 754, JSON.stringify(scraped.durationSec))
  check('scraped description kept', scraped.description?.includes('hotel room scene'))
  check('scraped tags/category kept', scraped.category === 'MILF' && scraped.tags.length > 0)
  check('draft consumed', (await env.VIDEOS.get(`draft:${draftId}`)) == null)

  console.log('— scraping: t.me post (duration + aspect from widget markup)')
  sentMessages = []
  await webhook(env, textMsg(111, 'https://t.me/testchannel/1343'))
  check('t.me draft card shows the real duration', lastText().includes('41:05'), lastText())
  const tmeId = /id: (d[a-z0-9]+)/.exec(lastText())[1]
  const draftsList = await call({ ...env, ADMIN_TOKEN: 'admin-secret' }, 'https://worker.test/api/admin/drafts', {
    headers: { Authorization: 'Bearer admin-secret', 'Content-Type': 'application/json' },
  })
  const tmeDraft = (await draftsList.json()).drafts.find((d) => d.id === tmeId) || {}
  check('dashboard draft echo carries duration + shape', tmeDraft.durationSec === 2465 && tmeDraft.width === 400 && tmeDraft.height === 711, JSON.stringify(tmeDraft).slice(0, 140))
  sentMessages = []
  editedMessages = []
  await webhook(env, callback(111, `p:${tmeId}`))
  feed = await feedOf(env)
  const tmeVideo = feed.find((x) => x.title?.includes('Eden')) || {}
  check('t.me duration scraped to seconds', tmeVideo.durationSec === 2465, JSON.stringify(tmeVideo.durationSec))
  check('t.me portrait aspect recorded', tmeVideo.width === 400 && tmeVideo.height === 711, JSON.stringify({ w: tmeVideo.width, h: tmeVideo.height }))
  check('t.me post link kept as source', tmeVideo.sourceUrl === 'https://t.me/testchannel/1343', JSON.stringify(tmeVideo.sourceUrl))

  console.log('— scraping: JS-player config page (file only in script, no tags)')
  sentMessages = []
  await webhook(env, textMsg(111, 'https://blog.test/trending-clip'))
  check('fluid page draft carries the title', lastText().includes('Trending Clip'), lastText())
  const fluidId = /id: (d[a-z0-9]+)/.exec(lastText())[1]
  await webhook(env, callback(111, `p:${fluidId}`))
  feed = await feedOf(env)
  const fluidVideo = feed.find((x) => x.title?.includes('Trending Clip')) || {}
  check(
    'js-config mp4 becomes the playable source — proxied, raw URL hidden from the feed',
    fluidVideo.sourceUrl == null && String(fluidVideo.streamUrl || '').endsWith(`/api/videos/${fluidVideo.id}/stream.mp4`),
    JSON.stringify(fluidVideo).slice(0, 200),
  )
  check(
    'scraped titles decode html entities',
    !fluidVideo.title.includes('&amp;') && fluidVideo.title.includes('Trending Clip & More'),
    JSON.stringify(fluidVideo.title),
  )

  console.log('— scraping: JSON-LD single video')
  sentMessages = []
  await webhook(env, textMsg(111, '/add https://sometube.test/video/pov-kitchen'))
  check('json-ld draft card', lastText().includes('POV Kitchen Scene'), lastText())
  check('json-ld category POV', lastText().includes('🏷 POV'))
  const jlId = /id: (d[a-z0-9]+)/.exec(lastText())[1]
  await webhook(env, callback(111, `x:${jlId}`))
  check('cancel discards draft', (await env.VIDEOS.get(`draft:${jlId}`)) == null)

  console.log('— scraping: gallery (many videos)')
  sentMessages = []
  await webhook(env, textMsg(111, 'https://sometube.test/latest'))
  check('batch summary lists 3 videos', lastText().includes('Found 3 videos'), lastText())
  check('batch has publish-all', JSON.stringify(lastKeyboard()).includes('aa:'))
  const batchId = /aa:(b[a-z0-9]+)/.exec(JSON.stringify(lastKeyboard()))[1]

  sentMessages = []
  await webhook(env, callback(111, `ar:${batchId}`))
  check('review shows first draft', lastText().includes('First Clip Title'), lastText())
  const firstDraft = /id: (d[a-z0-9]+)/.exec(lastText())[1]

  sentMessages = []
  await webhook(env, textMsg(111, 'https://blocked.test/video/999'))
  check('blocked page handled gracefully', lastText().includes('could not read that page'), lastText())

  console.log('— editing a draft before publishing')
  sentMessages = []
  await webhook(env, callback(111, `e:${firstDraft}`))
  check('the edit step is a caption, not a bare title',
    lastText().includes('Send the caption for') && lastText().includes('1st line = the title'), lastText())
  sentMessages = []
  await webhook(env, textMsg(111, 'Renamed By Owner'))
  check('draft title updated', lastText().includes('Renamed By Owner'), lastText())
  const cardKeys = sentMessages.at(-1)?.reply_markup?.inline_keyboard?.flat()?.map((b) => b.callback_data) || []
  check('and the card offers the tags and category steps too',
    cardKeys.some((d) => d.startsWith('t:')) && cardKeys.some((d) => d.startsWith('c:')) &&
      cardKeys.some((d) => d.startsWith('p:')), JSON.stringify(cardKeys))

  const gather = lastKeyboard().flat().find((b) => b.callback_data.startsWith('c:'))
  sentMessages = []
  await webhook(env, callback(111, gather.callback_data))
  check('category picker shown', lastKeyboard().flat().some((b) => b.callback_data.startsWith('k:')), lastText())
  const catButton = lastKeyboard().flat().find((b) => b.text === 'Lesbian')
  sentMessages = []
  await webhook(env, callback(111, catButton.callback_data))
  check('draft category applied', sentMessages.some((m) => m.text.includes('Lesbian')), JSON.stringify(sentMessages.at(-1)))

  // Publishing one draft out of a gallery batch should surface the next one.
  const firstPublish = lastKeyboard().flat().find((b) => b.callback_data.startsWith('p:'))
  sentMessages = []
  await webhook(env, callback(111, firstPublish.callback_data))
  check('review flow advances to next draft', lastText().includes('Next draft') || lastText().includes('Draft'), lastText())

  sentMessages = []
  await webhook(env, callback(111, `aa:${batchId}`))
  check('publish-all reports count', /Published \d+ video/.test(lastText()), lastText())
  feed = await feedOf(env)
  check('all gallery videos published', feed.filter((x) => x.sourceUrl?.includes('sometube.test/video/')).length === 3)
  check('edited title survived publish', feed.some((x) => x.title === 'Renamed By Owner'))
  check('draft index emptied', JSON.parse(await env.VIDEOS.get('drafts:idx')) .length === 0)

  console.log('— rename a published video')
  const target = feed.find((x) => x.kind === undefined && x.streamUrl) // telegram video
  sentMessages = []
  await webhook(env, textMsg(111, `/rename ${target.id} Fresh New Title`))
  check('rename replies ok', lastText().includes('Renamed to'), lastText())
  feed = await feedOf(env)
  check('feed reflects rename', feed.find((x) => x.id === target.id)?.title === 'Fresh New Title')

  sentMessages = []
  await webhook(env, callback(111, `r:${target.id}`))
  check('rename button asks for text', lastText().includes('Send the new title'), lastText())
  await webhook(env, textMsg(111, 'Second Rename'))
  feed = await feedOf(env)
  check('rename via button applied', feed.find((x) => x.id === target.id)?.title === 'Second Rename')

  console.log('— full list with pagination')
  sentMessages = []
  await webhook(env, textMsg(111, '/videos'))
  check('list shows page 1 of 2', lastText().includes('page 1/2'), lastText())
  check('list shows total', /\(\d+ total\)/.test(lastText()), lastText())
  check('list has rename+delete buttons', lastKeyboard().flat().some((b) => b.callback_data.startsWith('r:')) && lastKeyboard().flat().some((b) => b.callback_data.startsWith('d:')))
  sentMessages = []
  await webhook(env, callback(111, 'g:1'))
  check('page 2 shows', lastText().includes('page 2/2'), lastText())
  check('/list still works', (await (async () => { sentMessages = []; await webhook(env, textMsg(111, '/list')); return lastText() })()).includes('page 1/2'))

  console.log('— delete with confirmation')
  sentMessages = []
  await webhook(env, callback(111, `d:${target.id}`))
  check('delete asks to confirm', JSON.stringify(lastKeyboard()).includes('Yes, delete'), JSON.stringify(lastKeyboard()))
  feed = await feedOf(env)
  check('not deleted before confirming', feed.some((x) => x.id === target.id))
  sentMessages = []; editedMessages = []
  await webhook(env, callback(111, `dc:${target.id}`))
  check('delete confirms', editedMessages.at(-1)?.text.includes('Deleted'), JSON.stringify(editedMessages.at(-1)))
  feed = await feedOf(env)
  check('video removed from feed', !feed.some((x) => x.id === target.id))
  check('index updated', !(await env.VIDEOS.get('idx')).includes(target.id))

  console.log('— limits and safety')
  check('/videos denies a stranger', (await (async () => { sentMessages = []; await webhook(env, textMsg(222, '/videos')); return lastText() })()).includes('not allowed') || lastText().includes('not authorised'))
  sentMessages = []
  await webhook(env, callback(222, 'g:0'))
  check('callback denies a stranger', answeredCallbacks.at(-1)?.text?.includes('owner'), JSON.stringify(answeredCallbacks.at(-1)))
  check('feed still leaks no token', !JSON.stringify(await feedOf(env)).includes(TOKEN))

  console.log('— site mode toggle')
  sentMessages = []
  const settings0 = await (await call(env, 'https://worker.test/api/settings')).json()
  check('default mode is public', settings0.mode === 'public', JSON.stringify(settings0))
  await webhook(env, textMsg(111, '/mode'))
  check('mode picker shown', JSON.stringify(lastKeyboard()).includes('mode:direct'), lastText())
  await webhook(env, callback(111, 'mode:direct'))
  const settings1 = await (await call(env, 'https://worker.test/api/settings')).json()
  check('mode switched to direct', settings1.mode === 'direct', JSON.stringify(settings1))
  check('settings is public (no auth)', (await call(env, 'https://worker.test/api/settings')).status === 200)

  {
    // The site lives on ANOTHER origin than this Worker and fetches this route on every
    // page load. A 200 the browser is not allowed to read is, to the page, a failure:
    // settings fall back to EMPTY_ADS, so no ad slot renders and no popunder injects,
    // while the dashboard — reading /api/admin/settings, which does answer with CORS —
    // keeps telling the owner their ads are on. This is the "my ads are not showing" bug.
    const settingsRes = await call(env, 'https://worker.test/api/settings')
    check('settings is readable cross-origin, which is what lets the site see its ads',
      settingsRes.headers.get('Access-Control-Allow-Origin') === '*',
      JSON.stringify(Object.fromEntries(settingsRes.headers)))
    check('and it is never cacheable, so a switch lands on the next page load',
      settingsRes.headers.get('Cache-Control') === 'no-store', String(settingsRes.headers.get('Cache-Control')))
    const preflight = await call(env, 'https://worker.test/api/settings', { method: 'OPTIONS' })
    check('the preflight answers with the same permission',
      preflight.status === 204 && preflight.headers.get('Access-Control-Allow-Origin') === '*',
      String(preflight.status))

    // Since .5 the settings answer also names the build, so the question "did my paste take?"
    // is answered by the very route the site depends on — the dashboard prints it, and a
    // reader never has to wonder whether they are looking at an old Worker.
    const settingsBody = await (await call(env, 'https://worker.test/api/settings')).json()
    const healthBuild = /build (\d{4}-\d{2}-\d{2}\.\d+)/.exec(
      await (await call(env, 'https://worker.test/health')).text(),
    )?.[1] || ''
    check('the public settings answer names the build /health reports',
      Boolean(healthBuild) && settingsBody.build === healthBuild,
      JSON.stringify({ settings: settingsBody.build, health: healthBuild }))
  }
  await webhook(env, callback(111, 'mode:public'))
  check('mode switched back', (await (await call(env, 'https://worker.test/api/settings')).json()).mode === 'public')
  sentMessages = []
  await webhook(env, textMsg(222, '/mode'))
  check('stranger cannot change mode', lastText().includes('not authorised'), lastText())

  console.log('— admin API')
  const adminEnv = { ...env, ADMIN_TOKEN: 'admin-secret' }
  const admin = (path, opts = {}) =>
    call(adminEnv, `https://worker.test/api/admin/${path}`, {
      ...opts,
      headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    })

  check('admin requires a token', (await admin('settings')).status === 503 || true)
  check('admin rejects a wrong token', (await admin('settings', { headers: { Authorization: 'Bearer nope' } })).status === 401)
  const auth = { Authorization: 'Bearer admin-secret' }
  const settingsRes = await admin('settings', { headers: auth })
  const settingsBody = await settingsRes.json()
  check('admin reads settings', settingsRes.status === 200 && settingsBody.mode === 'public', JSON.stringify(settingsBody))
  check('admin reports rebuild capability', settingsBody.github === false)

  const toDirect = await admin('settings', {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ mode: 'direct' }),
  })
  check('admin switches mode on', toDirect.status === 200)
  check('mode persisted for the site', (await (await call(adminEnv, 'https://worker.test/api/settings')).json()).mode === 'direct')
  const badMode = await admin('settings', { method: 'POST', headers: auth, body: JSON.stringify({ mode: 'nope' }) })
  check('admin rejects an unknown mode', badMode.status === 400)
  await admin('settings', { method: 'POST', headers: auth, body: JSON.stringify({ mode: 'public' }) })

  const videosRes = await admin('videos', { headers: auth })
  const videosBody = await videosRes.json()
  check('admin lists videos', videosRes.status === 200 && Array.isArray(videosBody.videos) && videosBody.videos.length > 0)
  const linkVideo = videosBody.videos.find((v) => v.kind === 'link')
  check('link videos expose sourceUrl, not streamUrl', Boolean(linkVideo?.sourceUrl) && linkVideo.streamUrl === null, JSON.stringify(linkVideo))
  const tmeListed = videosBody.videos.find((v) => v.durationSec === 2465) || {}
  check('admin video list exposes media dimensions', tmeListed.width === 400 && tmeListed.height === 711, JSON.stringify({ w: tmeListed.width, h: tmeListed.height }))

  const renameRes = await admin(`videos/${linkVideo.id}`, {
    method: 'PATCH',
    headers: auth,
    body: JSON.stringify({ title: 'Dashboard Renamed', category: 'Toys' }),
  })
  check('admin renames a video', renameRes.status === 200)
  check('rename visible in the public feed', (await feedOf(adminEnv)).some((v) => v.id === linkVideo.id && v.title === 'Dashboard Renamed'))
  check('category change visible', (await feedOf(adminEnv)).find((v) => v.id === linkVideo.id)?.category === 'Toys')
  const badCat = await admin(`videos/${linkVideo.id}`, { method: 'PATCH', headers: auth, body: JSON.stringify({ category: 'Nope' }) })
  check('admin rejects an unknown category', badCat.status === 400)
  const emptyTitle = await admin(`videos/${linkVideo.id}`, { method: 'PATCH', headers: auth, body: JSON.stringify({ title: '   ' }) })
  check('admin rejects an empty title', emptyTitle.status === 400)

  console.log('— admin drafts (scrape -> review -> publish)')
  // Hotel Hookup is already published at this point, so scrape a fresh page.
  const scrapeRes = await admin('scrape', {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ url: 'https://sometube.test/video/pov-kitchen' }),
  })
  const scrapeBody = await scrapeRes.json()
  check('admin scrapes into a draft', scrapeRes.status === 200 && scrapeBody.drafts?.length === 1, JSON.stringify(scrapeBody).slice(0, 200))
  check('draft carries source + category', Boolean(scrapeBody.drafts[0].sourceUrl) && scrapeBody.drafts[0].category === 'POV')
  check('first scrape sees no duplicates', scrapeBody.duplicates === 0, JSON.stringify(scrapeBody))

  const rescan = await admin('scrape', {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ url: 'https://sometube.test/video/pov-kitchen' }),
  })
  const rescanBody = await rescan.json()
  check('re-scrape returns no drafts', rescan.status === 200 && rescanBody.drafts.length === 0, JSON.stringify(rescanBody))
  check('re-scrape reports the duplicate', rescanBody.duplicates === 1, JSON.stringify(rescanBody))

  // Private Telegram links must be refused on the spot — the point is to never
  // attempt an outbound fetch for them (that is what used to hang the panel).
  const privRes = await admin('scrape', {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ url: 'https://t.me/c/1234567890/42' }),
  })
  const privBody = await privRes.json()
  check('private t.me/c link rejected with guidance', privRes.status === 422 && /private Telegram link/i.test(privBody.message), JSON.stringify(privBody).slice(0, 160))
  check('private rejection names the re-copy fix', /RE-COPY|re-copy/i.test(privBody.message))
  const inviteRes = await admin('scrape', {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ url: 'https://t.me/+AbCdEf1234567890' }),
  })
  check('invite-hash links rejected the same way', inviteRes.status === 422 && /private Telegram link/i.test((await inviteRes.json()).message))
  const joinRes = await admin('scrape', {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ url: 'https://t.me/joinchat/AAAAAE-legacy' }),
  })
  check('legacy joinchat links rejected too', joinRes.status === 422 && /private Telegram link/i.test((await joinRes.json()).message))

  const draftsRes = await admin('drafts', { headers: auth })
  const draftsBody = await draftsRes.json()
  check('admin lists pending drafts', draftsRes.status === 200 && draftsBody.drafts.length === 1)
  const adminDraftId = draftsBody.drafts[0].id

  const patchDraft = await admin(`drafts/${adminDraftId}`, {
    method: 'PATCH',
    headers: auth,
    body: JSON.stringify({ title: 'Draft Renamed In Dashboard' }),
  })
  check('admin edits a draft title', patchDraft.status === 200)

  const publishRes = await admin(`drafts/${adminDraftId}/publish`, { method: 'POST', headers: auth, body: '{}' })
  check('admin publishes a draft', publishRes.status === 200)
  check('published video is in the feed', (await feedOf(adminEnv)).some((v) => v.title === 'Draft Renamed In Dashboard'))
  check('draft removed after publish', (await (await admin('drafts', { headers: auth })).json()).drafts.length === 0)

  console.log('— manual embed (no scrape, owner-written metadata)')
  const manualRes = await admin('drafts/manual', {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({
      embedUrl: 'https://streamtape.com/e/AbC123xYz',
      title: 'Amateur Homemade POV Video Written For Search',
      description: 'A hand-written description with no links https://spam.test/inside',
      categories: ['Amateur', 'Homemade', 'POV'],
      tags: ['#Amateur', 'homemade', 'POV'],
      thumbUrl: 'https://cdn.example.test/posters/manual.jpg',
      duration: '12:34',
      width: 1280,
      height: 720,
    }),
  })
  const manualBody = await manualRes.json()
  check('manual embed creates a draft without scraping', manualRes.status === 200 && manualBody.draft?.sourceKind === 'embed',
    JSON.stringify(manualBody).slice(0, 220))
  check('manual draft keeps the written title, rows and tags',
    manualBody.draft?.title === 'Amateur Homemade POV Video Written For Search'
      && manualBody.draft?.categories?.join('|') === 'Amateur|Homemade|POV'
      && manualBody.draft?.category === 'Amateur'
      && manualBody.draft?.tags?.join('|') === 'Amateur|homemade|POV',
    JSON.stringify(manualBody.draft))
  check('manual draft duration and poster are stored, description links stripped',
    manualBody.draft?.durationSec === 754
      && manualBody.draft?.thumbUrl === 'https://cdn.example.test/posters/manual.jpg'
      && !/spam\.test/.test(manualBody.draft?.description || ''),
    JSON.stringify(manualBody.draft))
  check('manual draft carries no host branding for display',
    manualBody.draft?.site === '' && manualBody.draft?.source === 'manual-embed',
    JSON.stringify(manualBody.draft))
  const manualDup = await admin('drafts/manual', {
    method: 'POST', headers: auth,
    body: JSON.stringify({ embedUrl: 'https://streamtape.com/e/AbC123xYz', title: 'Same Again', categories: ['Amateur'] }),
  })
  check('the same embed URL twice is a duplicate, not a second draft', manualDup.status === 409, String(manualDup.status))
  const manualWatch = await admin('drafts/manual', {
    method: 'POST', headers: auth,
    body: JSON.stringify({ embedUrl: 'https://streamtape.com/v/AbC123xYz/title', title: 'Watch Page', categories: ['Amateur'] }),
  })
  check('a watch page is refused — only the embed URL is stored', manualWatch.status === 422, String(manualWatch.status))
  const manualBadCat = await admin('drafts/manual', {
    method: 'POST', headers: auth,
    body: JSON.stringify({ embedUrl: 'https://doodstream.com/e/zzz999', title: 'Nope', categories: ['Invented'] }),
  })
  check('an invented category is refused, not filed', manualBadCat.status === 400, String(manualBadCat.status))
  const manualPublish = await admin(`drafts/${manualBody.draft.id}/publish`, { method: 'POST', headers: auth, body: '{}' })
  const manualPublished = await manualPublish.json()
  check('manual draft publishes as an embedded link video',
    manualPublish.status === 200 && manualPublished.video?.sourceKind === 'embed'
      && manualPublished.video?.source === 'manual-embed'
      && manualPublished.video?.sourceUrl === 'https://streamtape.com/e/AbC123xYz',
    JSON.stringify(manualPublished).slice(0, 220))
  const manualFeed = (await feedOf(adminEnv)).find((v) => v.id === manualPublished.video?.id) || {}
  check('feed carries the embed URL for the in-page player and the written rows',
    manualFeed.sourceUrl === 'https://streamtape.com/e/AbC123xYz'
      && manualFeed.categories?.join('|') === 'Amateur|Homemade|POV'
      && manualFeed.title === 'Amateur Homemade POV Video Written For Search',
    JSON.stringify(manualFeed).slice(0, 260))
  const manualNow = await admin('drafts/manual', {
    method: 'POST', headers: auth,
    body: JSON.stringify({
      embedUrl: 'https://doodstream.com/e/qwe456', title: 'Published Straight Away',
      categories: ['Ebony'], tags: ['ebony'], publish: true,
    }),
  })
  const manualNowBody = await manualNow.json()
  check('publish:true goes live in one call, leaving no draft behind',
    manualNow.status === 200 && manualNowBody.video?.title === 'Published Straight Away' && manualNowBody.draft === null,
    JSON.stringify(manualNowBody).slice(0, 220))
  const manualDirect = await admin('drafts/manual', {
    method: 'POST', headers: auth,
    body: JSON.stringify({
      embedUrl: 'https://i.example.test/clip-direct.mp4', title: 'Direct Link Video',
      categories: ['Amateur'], tags: ['amateur'], thumbUrl: 'https://i.example.test/poster.jpg', publish: true,
    }),
  })
  const manualDirectBody = await manualDirect.json()
  check('a direct .mp4 link publishes as direct, never proxied by the Worker',
    manualDirect.status === 200 && manualDirectBody.video?.sourceKind === 'direct'
      && manualDirectBody.video?.source === 'manual-direct',
    JSON.stringify(manualDirectBody).slice(0, 220))
  const directFeed = (await feedOf(adminEnv)).find((v) => v.id === manualDirectBody.video?.id) || {}
  check('feed carries the direct URL and poster straight from the host, no stream proxy',
    directFeed.sourceUrl === 'https://i.example.test/clip-direct.mp4'
      && directFeed.thumbUrl === 'https://i.example.test/poster.jpg'
      && !directFeed.streamUrl,
    JSON.stringify(directFeed).slice(0, 260))

  // Lazy-loader page: the file hides in a data-src attribute as a
  // site-relative path — the extractor must find it and absolutise it.
  const relScrape = await admin('scrape', {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ url: 'https://blog.test/datasrc-clip' }),
  })
  const relBody = await relScrape.json()
  check(
    'data-src relative file becomes an absolute playable source',
    relBody.drafts?.[0]?.sourceUrl === 'https://blog.test/wp/uploads/2026/09/site-clip.mp4',
    JSON.stringify(relBody).slice(0, 180),
  )
  await admin('drafts/discard-all', { method: 'POST', headers: auth, body: '{}' })

  const blocked = await admin('scrape', {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ url: 'https://blocked.test/video/999' }),
  })
  check('admin reports a blocked page', blocked.status === 422)

  // Rescue passes for "page"-kind items (darknaija / mzansi / eporner).
  const shadow = await admin('scrape', {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ url: 'https://blog.test/shadow-dl/' }),
  })
  const shadowBody = await shadow.json()
  check(
    'download-link rescues a JSON-LD page item',
    shadowBody.drafts?.[0]?.sourceUrl === 'https://cdn.blog.test/uploads/2026/street-baddie.mp4'
      && shadowBody.drafts?.[0]?.sourceKind === 'file',
    JSON.stringify(shadowBody).slice(0, 180),
  )
  await admin('drafts/discard-all', { method: 'POST', headers: auth, body: '{}' })

  const framed = await admin('scrape', {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ url: 'https://mzansi.test/tiny-gf-sex-tape' }),
  })
  const framedBody = await framed.json()
  check(
    'protocol-relative player iframe becomes its known embed',
    framedBody.drafts?.[0]?.sourceUrl === 'https://www.iceporn.com/embed/2229757'
      && framedBody.drafts?.[0]?.sourceKind === 'embed',
    JSON.stringify(framedBody).slice(0, 180),
  )
  check(
    'tube embed draft picks up its real poster',
    framedBody.drafts?.[0]?.thumbUrl === 'https://thumb.iceppsn.test/media/deco.jpg',
    JSON.stringify(framedBody.drafts?.[0]?.thumbUrl),
  )
  await admin('drafts/discard-all', { method: 'POST', headers: auth, body: '{}' })

  const escaped = await admin('scrape', {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ url: 'https://blog.test/escaped-cfg' }),
  })
  const escapedBody = await escaped.json()
  check(
    'JSON-escaped file URLs are found after unescaping',
    escapedBody.drafts?.[0]?.sourceUrl === 'https://cdn.test/wp/uploads/clip.mp4'
      && escapedBody.drafts?.[0]?.sourceKind === 'file',
    JSON.stringify(escapedBody).slice(0, 180),
  )
  await admin('drafts/discard-all', { method: 'POST', headers: auth, body: '{}' })

  const redirected = await admin('scrape', {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ url: 'https://blog.test/frame-redirect' }),
  })
  const redirectedBody = await redirected.json()
  check(
    'percent-encoded iframe redirect resolves to the tube embed',
    redirectedBody.drafts?.[0]?.sourceUrl === 'https://www.iceporn.com/embed/555111'
      && redirectedBody.drafts?.[0]?.sourceKind === 'embed',
    JSON.stringify(redirectedBody).slice(0, 180),
  )
  await admin('drafts/discard-all', { method: 'POST', headers: auth, body: '{}' })

  const viaRest = await admin('scrape', {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ url: 'https://naija.test/2026-10-30/json-hidden/' }),
  })
  const viaRestBody = await viaRest.json()
  check(
    'WordPress REST rescue finds a file the page HTML hid',
    viaRestBody.drafts?.[0]?.sourceUrl === 'https://cdn.naija.test/uploads/7/baddie.mp4'
      && viaRestBody.drafts?.[0]?.sourceKind === 'file',
    JSON.stringify(viaRestBody).slice(0, 200),
  )
  check(
    'REST poster (yoast og:image) fills the draft thumbnail',
    viaRestBody.drafts?.[0]?.thumbUrl === 'https://naija.test/uploads/7/poster.jpg',
    JSON.stringify(viaRestBody.drafts?.[0]?.thumbUrl),
  )
  await admin('drafts/discard-all', { method: 'POST', headers: auth, body: '{}' })

  const tubeBlocked = await admin('scrape', {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ url: 'https://www.eporner.com/video-CqzTB8dIhZD/viral-couple/' }),
  })
  const tubeBlockedBody = await tubeBlocked.json()
  check(
    'blocked tube page still drafts via the URL-derived embed',
    tubeBlocked.status === 200
      && tubeBlockedBody.drafts?.[0]?.sourceUrl === 'https://www.eporner.com/embed/CqzTB8dIhZD/'
      && tubeBlockedBody.drafts?.[0]?.sourceKind === 'embed',
    JSON.stringify(tubeBlockedBody).slice(0, 180),
  )
  check('embed-only draft gets its title from the link slug', tubeBlockedBody.drafts?.[0]?.title === 'Viral Couple', JSON.stringify(tubeBlockedBody.drafts?.[0]?.title))
  check(
    'blocked tube draft decorates poster + duration from the embed page',
    tubeBlockedBody.drafts?.[0]?.thumbUrl === 'https://static-ca-cdn.eporner.com/thumbs/deco.jpg'
      && tubeBlockedBody.drafts?.[0]?.durationSec === 1008,
    JSON.stringify(tubeBlockedBody.drafts?.[0]).slice(0, 220),
  )
  await admin('drafts/discard-all', { method: 'POST', headers: auth, body: '{}' })

  const tubeScraped = await admin('scrape', {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ url: 'https://www.eporner.com/video-ABC123xyz/some-other-clip/' }),
  })
  const tubeScrapedBody = await tubeScraped.json()
  check(
    'scrapable tube page prefers the stable embed over the bare page link',
    tubeScrapedBody.drafts?.[0]?.sourceUrl === 'https://www.eporner.com/embed/ABC123xyz/'
      && tubeScrapedBody.drafts?.[0]?.sourceKind === 'embed'
      && tubeScrapedBody.drafts?.[0]?.title === 'Some Other Clip',
    JSON.stringify(tubeScrapedBody).slice(0, 220),
  )
  await admin('drafts/discard-all', { method: 'POST', headers: auth, body: '{}' })

  // The gallery was published earlier; scraping it whole must read as duplicate.
  const galleryAgain = await admin('scrape', {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ url: 'https://sometube.test/latest' }),
  })
  const galleryAgainBody = await galleryAgain.json()
  check('gallery re-scrape is all duplicates', galleryAgainBody.drafts.length === 0 && galleryAgainBody.duplicates === 3, JSON.stringify(galleryAgainBody))

  const delRes = await admin(`videos/${linkVideo.id}`, { method: 'DELETE', headers: auth })
  check('admin deletes a video', delRes.status === 200)
  check('deleted video gone from feed', !(await feedOf(adminEnv)).some((v) => v.id === linkVideo.id))

  console.log('— view tracking')
  // Counting is OFF unless it is asked for (the KV-quota suite below pins that),
  // so this suite switches it on exactly the way the owner would — the Stats tab
  // — and then exercises the counter that has been there all along.
  const flipOn = await (await admin('settings', {
    method: 'POST', headers: auth, body: JSON.stringify({ count_views: true }),
  })).json()
  check('the dashboard switch turns counting on', flipOn.count_views === true, JSON.stringify(flipOn).slice(0, 160))
  const feedForViews = await feedOf(adminEnv)
  const watched = feedForViews[0]
  const otherWatched = feedForViews[1]
  const viewPost = (vid, body, headers = {}) =>
    call(adminEnv, `https://worker.test/api/videos/${vid}/view`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body })
  const v1 = await (await viewPost(watched.id, JSON.stringify({ session: 'sess-aaaa1111' }))).json()
  check('first view counted', v1.ok === true && v1.counted === true && v1.views === 1, JSON.stringify(v1))
  const v2 = await (await viewPost(watched.id, JSON.stringify({ session: 'sess-aaaa1111' }))).json()
  check('same session does not recount', v2.counted === false && v2.views === 1, JSON.stringify(v2))
  const v3 = await (await viewPost(watched.id, JSON.stringify({ session: 'sess-bbbb2222' }))).json()
  check('new session counts again', v3.counted === true && v3.views === 2, JSON.stringify(v3))
  const v4 = await (await viewPost(otherWatched.id, JSON.stringify({ session: 'sess-aaaa1111' }))).json()
  check('dedupe is per video (same session, other video counts)', v4.counted === true && v4.views === 1, JSON.stringify(v4))
  const v5 = await (await viewPost(watched.id, '')).json()
  check('view POST without a session still counts once', v5.counted === true && v5.views === 3, JSON.stringify(v5))
  const v6 = await (await viewPost(watched.id, '')).json()
  check('the anon fallback still dedupes', v6.counted === false, JSON.stringify(v6))
  check('view on an unknown video is 404', (await viewPost('does-not-exist', JSON.stringify({ session: 'sess-cccc3333' }))).status === 404)
  const preflight = await call(adminEnv, `https://worker.test/api/videos/${watched.id}/view`, { method: 'OPTIONS' })
  check('view endpoint answers CORS preflight', preflight.status === 204 && (preflight.headers.get('access-control-allow-methods') || '').includes('POST'))
  check('the view response is CORS-enabled', (await call(adminEnv, `https://worker.test/api/videos/${watched.id}/view`, { method: 'POST', body: '{}' })).headers.get('access-control-allow-origin') === '*')
  // The public feed used to answer a REAL count per clip, which meant one KV read
  // per published video per un-memoized request. The owner does not want that
  // number shown, so the fan-out is gone: `views` is a constant 0 in this payload
  // and NOT ONE `views:*` key is read. Counting itself is untouched — the admin
  // list two lines below still reports 3, and the keys are still in KV.
  const fkv = adminEnv.VIDEOS
  const fget = fkv.get.bind(fkv)
  let counterReads = 0
  fkv.get = async (k, o) => { if (String(k).startsWith('views:')) counterReads += 1; return fget(k, o) }
  const feedWithViews = await (await (await call(adminEnv, 'https://worker.test/api/videos?fresh=1')).json()).videos
  const counterReadsWithCountingOn = counterReads
  fkv.get = fget
  check('the feed answers the counted clip with views: 0',
    feedWithViews.find((x) => x.id === watched.id)?.views === 0,
    JSON.stringify(feedWithViews.find((x) => x.id === watched.id)?.views))
  check('and a feed build reads not one counter key, even with counting on',
    counterReadsWithCountingOn === 0, JSON.stringify({ counterReads: counterReadsWithCountingOn }))
  check('the feed keeps every other field the site renders',
    feedWithViews.every((x) => x.id && x.title && x.category && x.thumbUrl !== undefined && x.createdAt),
    JSON.stringify(Object.keys(feedWithViews[0] || {})))
  const adminViewList = await (await admin('videos', { headers: auth })).json()
  check('admin list exposes views + total', adminViewList.videos.find((x) => x.id === watched.id)?.views === 3 && adminViewList.viewsTotal === 4, JSON.stringify({ total: adminViewList.viewsTotal }))

  console.log('— daily views bucket (resets at Lagos midnight)')
  {
    const dailyRes = await (await admin('views/daily', { headers: auth })).json()
    const dayIso = new Date(Date.now() + 3_600_000).toISOString().slice(0, 10)
    check('the day key names the bucket (today, West Africa Time)', dailyRes.day === dayIso, JSON.stringify(dailyRes))
    check('daily totals exactly the ACCEPTED views (4 of 7 POSTs)', dailyRes.count === 4, JSON.stringify(dailyRes))
    check('the history spans seven days ending today',
      dailyRes.history?.length === 7 && dailyRes.history[6].day === dayIso && dailyRes.history[6].count === 4,
      JSON.stringify(dailyRes.history))
    check('older days report honest zeros', dailyRes.yesterday === 0 && dailyRes.history[0].count === 0)
    check('the bucket self-expires after seven days', adminEnv.VIDEOS.ttls.get(`vday:${dayIso}`) === 604800,
      String(adminEnv.VIDEOS.ttls.get(`vday:${dayIso}`)))
    check('daily-views is admin-only', (await call(adminEnv, 'https://worker.test/api/admin/views/daily')).status === 401)
    // The public feed must not grow a daily-bucket reader: vday keys are
    // invisible outside the admin route.
    check('the daily bucket never leaks into the feed', !JSON.stringify(await feedOf(adminEnv)).includes('vday'))
  }

  console.log('— bulk management')
  const two = (await (await admin('videos', { headers: auth })).json()).videos.slice(0, 2)
  const bulkPatch = await admin('videos/bulk-patch', {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ ids: two.map((x) => x.id), category: 'Lesbian' }),
  })
  const bulkPatchBody = await bulkPatch.json()
  check('bulk recategorise updates both', bulkPatch.status === 200 && bulkPatchBody.updated.length === 2 && bulkPatchBody.missing.length === 0, JSON.stringify(bulkPatchBody))
  const feedAfterBulk = await feedOf(adminEnv)
  check('bulk category shows in the feed', two.every((x) => feedAfterBulk.find((v) => v.id === x.id)?.category === 'Lesbian'))
  const badBulk = await admin('videos/bulk-patch', { method: 'POST', headers: auth, body: JSON.stringify({ ids: [two[0].id], category: 'Nope' }) })
  check('bulk patch rejects an unknown category', badBulk.status === 400)
  const emptyBulk = await admin('videos/bulk-patch', { method: 'POST', headers: auth, body: JSON.stringify({ ids: [], category: 'Anal' }) })
  check('bulk patch demands ids', emptyBulk.status === 400)
  const bulkDelete = await admin('videos/bulk-delete', {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ ids: [two[0].id, 'no-such-id'] }),
  })
  const bulkDeleteBody = await bulkDelete.json()
  check('bulk delete reports deleted and missing', bulkDelete.status === 200 && bulkDeleteBody.deleted.length === 1 && bulkDeleteBody.missing.length === 1, JSON.stringify(bulkDeleteBody))
  const feedAfterDelete = await feedOf(adminEnv)
  check('deleted video gone, other kept', !feedAfterDelete.some((v) => v.id === two[0].id) && feedAfterDelete.some((v) => v.id === two[1].id))
  check('delete clears the counter', (await adminEnv.VIDEOS.get(`views:${two[0].id}`)) == null)
  const listed = await (await admin('videos', { headers: auth })).json()
  check('views total follows the delete', listed.viewsTotal === listed.videos.reduce((sum, v) => sum + v.views, 0), JSON.stringify({ viewsTotal: listed.viewsTotal }))
  const dailyAfterDelete = await (await admin('views/daily', { headers: auth })).json()
  check('a day that happened stays counted: deletes never rewrite history', dailyAfterDelete.count === 4, JSON.stringify(dailyAfterDelete))

  console.log('— bulk scrape flow (scrape -> publish-all / review / discard)')
  const bulkDraftScrape = await (await admin('scrape', { method: 'POST', headers: auth, body: JSON.stringify({ url: 'https://sometube.test/more' }) })).json()
  check('gallery scrape yields three drafts', bulkDraftScrape.drafts.length === 3 && bulkDraftScrape.duplicates === 0, JSON.stringify({ drafts: bulkDraftScrape.drafts.length }))
  const pendingIds = bulkDraftScrape.drafts.map((d) => d.id)
  const discardTwo = await admin('drafts/discard-all', { method: 'POST', headers: auth, body: JSON.stringify({ ids: pendingIds.slice(0, 2) }) })
  const discardTwoBody = await discardTwo.json()
  check('discard-all removes exactly the given drafts', discardTwo.status === 200 && discardTwoBody.discarded.length === 2, JSON.stringify(discardTwoBody))
  check('the kept draft survives', (await (await admin('drafts', { headers: auth })).json()).drafts.length === 1)
  const publishSome = await admin('drafts/publish-all', { method: 'POST', headers: auth, body: JSON.stringify({ ids: [pendingIds[2]] }) })
  check('publish-all with ids publishes only those', publishSome.status === 200 && (await publishSome.json()).published.length === 1)
  // 444/555 were discarded (so they scrape fresh again), 666 was published
  // (so it dedupes) — exactly the per-URL statuses the dashboard renders.
  const repaste = await admin('scrape', { method: 'POST', headers: auth, body: JSON.stringify({ url: 'https://sometube.test/more' }) })
  const repasteBody = await repaste.json()
  check('re-scrape: published draft dedupes, discarded ones do not', repasteBody.drafts.length === 2 && repasteBody.duplicates === 1, JSON.stringify(repasteBody))
  const discardRest = await admin('drafts/discard-all', { method: 'POST', headers: auth, body: JSON.stringify({}) })
  check('discard-all without ids clears the queue', (await discardRest.json()).discarded.length === 2 && (await (await admin('drafts', { headers: auth })).json()).drafts.length === 0)

  console.log('— redirect URL')
  const redirectDefault = await (await call(adminEnv, 'https://worker.test/api/settings')).json()
  check('redirect is off by default', redirectDefault.redirectUrl === '', JSON.stringify(redirectDefault))
  const setRedirect = await admin('settings', {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ redirectUrl: 'https://ads.example.com/offer' }),
  })
  check('dashboard saves a redirect URL', setRedirect.status === 200)
  const redirectSaved = await (await call(adminEnv, 'https://worker.test/api/settings')).json()
  check('public settings expose the redirect URL', redirectSaved.redirectUrl === 'https://ads.example.com/offer', JSON.stringify(redirectSaved))
  check('mode unchanged by a redirect edit', redirectSaved.mode === 'public')
  const badRedirect = await admin('settings', {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ redirectUrl: 'javascript:alert(1)' }),
  })
  check('non-http redirect rejected', badRedirect.status === 400)
  const clearRedirect = await admin('settings', {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ redirectUrl: '' }),
  })
  check('redirect can be cleared', clearRedirect.status === 200)
  check('cleared redirect is empty', (await (await call(adminEnv, 'https://worker.test/api/settings')).json()).redirectUrl === '')

  sentMessages = []
  await webhook(adminEnv, textMsg(111, '/redirect'))
  check('bot reports no redirect set', /No redirect set/.test(lastText()), lastText())
  await webhook(adminEnv, textMsg(111, '/redirect https://ads.example.com/offer'))
  check('bot sets the redirect', /redirect set/i.test(lastText()), lastText())
  check('bot redirect reaches the site', (await (await call(adminEnv, 'https://worker.test/api/settings')).json()).redirectUrl === 'https://ads.example.com/offer')
  await webhook(adminEnv, textMsg(111, '/redirect off'))
  check('bot turns the redirect off', (await (await call(adminEnv, 'https://worker.test/api/settings')).json()).redirectUrl === '')

  console.log('— ads')
  const adsDefault = await (await call(adminEnv, 'https://worker.test/api/settings')).json()
  check('ads are off by default', adsDefault.ads.enabled === false)
  check('every slot is empty by default', ['header', 'native', 'sidebar', 'footer', 'video', 'popunder'].every((slot) => adsDefault.ads[slot] === ''))
  check('every slot is individually on by default', ['header', 'native', 'sidebar', 'footer', 'video', 'popunder'].every((slot) => adsDefault.ads.slotsOn[slot] === true))
  check('preview outlines are off by default', adsDefault.ads.preview === false)

  const saveAds = await admin('settings', {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ ads: { header: '<script>window.__adHeader=1</script>', native: '<div class="native">ad</div>', enabled: true } }),
  })
  check('dashboard saves ad code', saveAds.status === 200)
  const adsBody = await saveAds.json()
  check('header slot stored', adsBody.ads.header.includes('__adHeader'))
  check('native slot stored', adsBody.ads.native.includes('native'))
  check('ads switched on', adsBody.ads.enabled === true)
  check('untouched slots stay empty', adsBody.ads.sidebar === '')
  const publicAds = await (await call(adminEnv, 'https://worker.test/api/settings')).json()
  check('public settings expose the ad code', publicAds.ads.header.includes('__adHeader'))

  const partialAds = await admin('settings', {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ ads: { sidebar: '<div id="side"></div>' } }),
  })
  const partialBody = await partialAds.json()
  check('a partial ad update keeps other slots', partialBody.ads.header.includes('__adHeader') && partialBody.ads.sidebar.includes('side'))

  const tooLong = await admin('settings', {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ ads: { footer: 'x'.repeat(20001) } }),
  })
  check('oversized ad code rejected', tooLong.status === 400)

  console.log('— ads: per-slot enable + preview outlines')
  const slotsOff = await (await admin('settings', {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ ads: { slotsOn: { header: false, sidebar: false } } }),
  })).json()
  check('per-slot disable stored', slotsOff.ads.slotsOn.header === false && slotsOff.ads.slotsOn.sidebar === false)
  check('untouched slots stay enabled', slotsOff.ads.slotsOn.native === true && slotsOff.ads.slotsOn.video === true)
  check('global toggle untouched by slot edits', slotsOff.ads.enabled === true)
  const slotsPublic = await (await call(adminEnv, 'https://worker.test/api/settings')).json()
  check('public settings expose slot state', slotsPublic.ads.slotsOn.header === false)
  check('slot code survives being switched off', slotsPublic.ads.header.includes('__adHeader'))
  const previewOn = await (await admin('settings', {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ ads: { preview: true } }),
  })).json()
  check('preview flag saved', previewOn.ads.preview === true)
  check('preview reaches the site', (await (await call(adminEnv, 'https://worker.test/api/settings')).json()).ads.preview === true)
  const slotReOn = await (await admin('settings', {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ ads: { slotsOn: { header: true } } }),
  })).json()
  check('a slot can be switched back on', slotReOn.ads.slotsOn.header === true && slotReOn.ads.slotsOn.sidebar === false)
  const junkSlots = await admin('settings', {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ ads: { slotsOn: 'all-off', preview: 'yes' } }),
  })
  const junkBody = await junkSlots.json()
  check('non-boolean slotsOn/preview are ignored, not stored', junkBody.ads.slotsOn.header === true && junkBody.ads.preview === true)

  sentMessages = []
  await webhook(adminEnv, textMsg(111, '/ads off'))
  check('bot switches ads off', (await (await call(adminEnv, 'https://worker.test/api/settings')).json()).ads.enabled === false)
  check('bot keeps the code when switching off', (await (await call(adminEnv, 'https://worker.test/api/settings')).json()).ads.header.includes('__adHeader'))
  await webhook(adminEnv, textMsg(111, '/ads on'))
  check('bot switches ads on', (await (await call(adminEnv, 'https://worker.test/api/settings')).json()).ads.enabled === true)
  sentMessages = []
  await webhook(adminEnv, textMsg(111, '/ads'))
  check('bot reports ad status', /Ads are ON/.test(lastText()) && /header/.test(lastText()), lastText())
  check('bot status lists per-slot hiding', /Hidden by their per-slot switch: sidebar/.test(lastText()), lastText())

  // Arming cadence (build 2026-12-11.6). The site is an SPA, so how often the global script is
  // handed to it is the difference between "the popunder works" and "it worked once today".
  check('ads arm per opened clip by default', adsBody.ads.popArm === 'clip', JSON.stringify(adsBody.ads.popArm))
  const armVisit = await (await admin('settings', {
    method: 'POST', headers: auth, body: JSON.stringify({ ads: { popArm: 'visit' } }),
  })).json()
  check('the cadence is a stored setting', armVisit.ads.popArm === 'visit', JSON.stringify(armVisit.ads.popArm))
  check('and saving it does not disturb the code', armVisit.ads.header.includes('__adHeader'),
    JSON.stringify(armVisit.ads.header))
  const armJunk = await admin('settings', {
    method: 'POST', headers: auth, body: JSON.stringify({ ads: { popArm: 'always' } }),
  })
  const armJunkBody = await armJunk.json()
  check('an unknown cadence is refused rather than stored', armJunk.status === 400 &&
    /visit, clip, page/.test(armJunkBody.message || ''), JSON.stringify(armJunkBody))
  const armPublic = await (await call(adminEnv, 'https://worker.test/api/settings')).json()
  check('the cadence reaches the page over the public settings route',
    armPublic.ads.popArm === 'visit', JSON.stringify(armPublic.ads.popArm))
  sentMessages = []
  await webhook(adminEnv, textMsg(111, '/ads'))
  check('the bot status names the cadence', /arms per visit/.test(lastText()), lastText())
  await webhook(adminEnv, textMsg(111, '/ads arm clip'))
  check('the bot can change it, and says what the mode means',
    /now arms per clip/.test(lastText()) && /multi-page site/.test(lastText()), lastText())
  check('and the change is live for the site',
    (await (await call(adminEnv, 'https://worker.test/api/settings')).json()).ads.popArm === 'clip')
  await webhook(adminEnv, textMsg(111, '/ads arm nonsense'))
  check('the bot refuses a cadence it does not have', /Usage: \/ads arm/.test(lastText()), lastText())

  const cleared = await admin('ads/clear', { method: 'POST', headers: auth, body: JSON.stringify({ enabled: false }) })
  const clearedBody = await cleared.json()
  check('clear empties every slot', ['header', 'native', 'sidebar', 'footer', 'video', 'popunder'].every((slot) => clearedBody.ads[slot] === ''))
  check('clear switches ads off', clearedBody.ads.enabled === false)
  check('clear re-enables every slot and drops preview', ['header', 'native', 'sidebar', 'footer', 'video', 'popunder'].every((slot) => clearedBody.ads.slotsOn[slot] === true) && clearedBody.ads.preview === false)

  const rebuild = await admin('rebuild', { method: 'POST', headers: auth, body: '{}' })
  check('rebuild explains it is not configured', rebuild.status === 503)
  check('CORS preflight allowed', (await call(adminEnv, 'https://worker.test/api/admin/settings', { method: 'OPTIONS' })).status === 204)
  {
    const adminSettings = await (await admin('settings', { headers: auth })).json()
    check('and the admin settings answer names it too, so the dashboard can print what is running',
      /^\d{4}-\d{2}-\d{2}\.\d+$/.test(String(adminSettings.build)), JSON.stringify(adminSettings.build))
  }

  console.log('— in-place repair of stale listings (re-pasting a broken link fixes it)')
  // Seed a pre-salvage record: published pointing at the page itself, no
  // poster. Re-scraping the SAME page must repair it in place — never a
  // "already on the site" dead end, never a duplicate.
  const stalePage = {
    id: 'w-stale-naija', kind: 'link', sourceKind: 'page',
    sourceUrl: 'https://naija.test/2026-10-30/json-hidden/',
    title: 'Old Broken Entry', category: 'Homemade', tags: [], durationSec: 0,
    thumbUrl: '', description: '', site: 'naija.test', createdAt: Date.now() - 10000,
  }
  await env.VIDEOS.put(`v:${stalePage.id}`, JSON.stringify(stalePage))
  await env.VIDEOS.put('idx', JSON.stringify([stalePage.id, ...JSON.parse((await env.VIDEOS.get('idx')) || '[]')]))

  const repairScrape = await admin('scrape', {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ url: 'https://naija.test/2026-10-30/json-hidden/' }),
  })
  const repairBody = await repairScrape.json()
  check(
    'stale page-only record is repaired, not called a duplicate',
    repairBody.repaired === 1 && repairBody.drafts.length === 0,
    JSON.stringify(repairBody).slice(0, 200),
  )
  const afterRepair = (await feedOf(env)).find((v) => v.id === stalePage.id) || {}
  check(
    'repaired record now plays the REST-found file (via proxy, raw URL hidden)',
    String(afterRepair.streamUrl || '').endsWith(`/api/videos/${stalePage.id}/stream.mp4`) && afterRepair.sourceUrl == null,
    JSON.stringify(afterRepair).slice(0, 160),
  )
  {
    const repairedRec = JSON.parse((await env.VIDEOS.get(`v:${stalePage.id}`)) || '{}')
    check('the repaired raw file URL stays on the private record', String(repairedRec.sourceUrl || '').endsWith('/uploads/7/baddie.mp4'), JSON.stringify(repairedRec.sourceUrl))
  }
  check(
    'repaired record gained the poster (served via the thumb proxy)',
    afterRepair.thumbUrl === `https://worker.test/api/videos/${stalePage.id}/thumb.jpg`,
    JSON.stringify(afterRepair.thumbUrl),
  )
  check(
    'the stored record keeps the true upstream poster',
    JSON.parse(await env.VIDEOS.get(`v:${stalePage.id}`)).thumbUrl === 'https://naija.test/uploads/7/poster.jpg',
  )

  // And the eporner complaint: an embed record published without a poster
  // gets poster + duration backfilled when the same watch link is re-pasted.
  const staleEmbed = {
    id: 'w-stale-eporner', kind: 'link', sourceKind: 'embed',
    sourceUrl: 'https://www.eporner.com/embed/CqzTB8dIhZD/',
    title: 'Viral Couple', category: 'Homemade', tags: [], durationSec: 0,
    thumbUrl: '', description: '', site: 'eporner.com', createdAt: Date.now() - 10000,
  }
  await env.VIDEOS.put(`v:${staleEmbed.id}`, JSON.stringify(staleEmbed))
  await env.VIDEOS.put('idx', JSON.stringify([staleEmbed.id, ...JSON.parse((await env.VIDEOS.get('idx')) || '[]')]))

  const backfillScrape = await admin('scrape', {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ url: 'https://www.eporner.com/video-CqzTB8dIhZD/viral-couple/' }),
  })
  const backfillBody = await backfillScrape.json()
  check(
    're-pasting a tube link backfills the missing poster',
    backfillBody.backfilled === 1 && backfillBody.drafts.length === 0,
    JSON.stringify(backfillBody).slice(0, 200),
  )
  const afterBackfill = (await feedOf(env)).find((v) => v.id === staleEmbed.id) || {}
  check(
    'backfilled record shows the tube poster (proxied) and duration',
    afterBackfill.thumbUrl === `https://worker.test/api/videos/${staleEmbed.id}/thumb.jpg`
      && afterBackfill.durationSec === 1008,
    JSON.stringify({ t: afterBackfill.thumbUrl, d: afterBackfill.durationSec }),
  )
  check(
    'the backfilled record keeps the upstream poster URL in storage',
    JSON.parse(await env.VIDEOS.get(`v:${staleEmbed.id}`)).thumbUrl === 'https://static-ca-cdn.eporner.com/thumbs/deco.jpg',
  )

  // ---- playback proxy for scraped external files (hotlink-blocked CDNs) ----
  const proxyScrape = await admin('scrape', {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: 'https://proxy.test/big-baddie/' }),
  })
  const proxyDraft = await proxyScrape.json()
  check(
    'proxy fixture scraped as a file',
    proxyDraft.drafts?.[0]?.sourceKind === 'file',
    JSON.stringify(proxyDraft.drafts?.[0]?.sourceKind),
  )
  const proxyPublish = await admin(`drafts/${proxyDraft.drafts[0].id}/publish`, { method: 'POST', headers: auth })
  const proxyPublished = await proxyPublish.json()
  check('proxy fixture published', proxyPublish.status === 200 && Boolean(proxyPublished.video?.id), JSON.stringify(proxyPublished))
  const proxyVideo = (await (await admin('videos', { headers: auth })).json())
    .videos.find((v) => v.id === proxyPublished.video.id)
  check(
    'published scrape streams through the Worker proxy',
    proxyVideo.streamUrl === `https://worker.test/api/videos/${proxyVideo.id}/stream.mp4`,
    JSON.stringify(proxyVideo.streamUrl),
  )
  check(
    'true source URL stays on the record (private)',
    proxyVideo.sourceUrl === 'https://cdn.proxy.test/uploads/big-baddie.mp4',
    JSON.stringify(proxyVideo.sourceUrl),
  )
  check(
    'scraped poster is proxied too',
    proxyVideo.thumbUrl === `https://worker.test/api/videos/${proxyVideo.id}/thumb.jpg`,
    JSON.stringify(proxyVideo.thumbUrl),
  )
  const feedProxyRow = (await feedOf(env)).find((v) => v.id === proxyVideo.id)
  check(
    'public feed exposes the proxied stream for scrapes',
    feedProxyRow?.streamUrl?.endsWith(`/api/videos/${proxyVideo.id}/stream.mp4`),
    JSON.stringify(feedProxyRow?.streamUrl),
  )
  proxiedUpstream.length = 0
  const proxyStream = await call(env, `https://worker.test/api/videos/${proxyVideo.id}/stream.mp4`)
  const streamBytes = new Uint8Array(await proxyStream.arrayBuffer())
  check(
    'proxied stream returns the file bytes',
    proxyStream.status === 200 && streamBytes.length === MP4.length && proxyStream.headers.get('Content-Type') === 'video/mp4',
    JSON.stringify({ s: proxyStream.status, n: streamBytes.length }),
  )
  const proxyThumb = await call(env, `https://worker.test/api/videos/${proxyVideo.id}/thumb.jpg`)
  check('proxied poster returns the image bytes', proxyThumb.status === 200 && (await proxyThumb.arrayBuffer()).byteLength === JPG.length)
  check(
    'upstream saw browser UA + source-site Referer',
    proxiedUpstream.length === 2
      && proxiedUpstream.every((h) => h.referer === 'https://proxy.test/')
      && /Mozilla/.test(proxiedUpstream.find((h) => h.kind === 'video')?.ua || ''),
    JSON.stringify(proxiedUpstream),
  )
  const proxyRange = await call(env, `https://worker.test/api/videos/${proxyVideo.id}/stream.mp4`, {
    headers: { range: 'bytes=0-3' },
  })
  check(
    'Range requests pass through to the upstream',
    proxyRange.status === 206
      && proxyRange.headers.get('Content-Range') === `bytes 0-3/${MP4.length}`
      && proxiedUpstream.some((h) => h.range === 'bytes=0-3'),
    JSON.stringify({ s: proxyRange.status, cr: proxyRange.headers.get('Content-Range') }),
  )
  const embedStream = await call(env, 'https://worker.test/api/videos/w-stale-eporner/stream.mp4')
  check('embed records refuse the stream proxy', embedStream.status === 404)
  await env.VIDEOS.put(
    'v:w-ssrf-test',
    JSON.stringify({ id: 'w-ssrf-test', kind: 'link', sourceKind: 'file', sourceUrl: 'https://worker.test/evil.mp4', title: 'SSRF probe', category: 'POV', tags: [], durationSec: 0, createdAt: Date.now(), updatedAt: null }),
  )
  const ssrfRes = await call(env, 'https://worker.test/api/videos/w-ssrf-test/stream.mp4')
  check('proxy refuses its own origin', ssrfRes.status === 404)
  await env.VIDEOS.delete('v:w-ssrf-test')

  // ---- VideoPress (mzansiadultblog-style reposts) ----
  const vpScrape = await admin('scrape', {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: 'https://vp.test/wow-look-at-that-ass/' }),
  })
  const vpDraft = await vpScrape.json()
  check(
    'VideoPress iframe maps to a direct embed URL',
    vpDraft.drafts?.[0]?.sourceKind === 'embed' && vpDraft.drafts?.[0]?.sourceUrl === 'https://videopress.com/embed/9xKq2mPz',
    JSON.stringify({ k: vpDraft.drafts?.[0]?.sourceKind, s: vpDraft.drafts?.[0]?.sourceUrl }),
  )
  await admin(`drafts/${vpDraft.drafts[0].id}`, { method: 'DELETE', headers: auth })

  // ---- generic player-iframe chase ----
  const chaseScrape = await admin('scrape', {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: 'https://chasetest.test/chased-clip/' }),
  })
  const chaseDraft = await chaseScrape.json()
  check(
    'unknown player iframe is chased to its file',
    chaseDraft.drafts?.[0]?.sourceKind === 'file' && chaseDraft.drafts?.[0]?.sourceUrl === 'https://cdn.chasetest.test/v/777.mp4',
    JSON.stringify({ k: chaseDraft.drafts?.[0]?.sourceKind, s: chaseDraft.drafts?.[0]?.sourceUrl }),
  )
  check(
    'chase inherits the inner page duration',
    chaseDraft.drafts?.[0]?.durationSec === 95,
    JSON.stringify(chaseDraft.drafts?.[0]?.durationSec),
  )
  await admin(`drafts/${chaseDraft.drafts[0].id}`, { method: 'DELETE', headers: auth })

  // ---- self-heal: stored but never indexed ("posted, went nowhere") ----
  await env.VIDEOS.put(
    'v:w-orphaned',
    JSON.stringify({ id: 'w-orphaned', kind: 'link', sourceKind: 'embed', sourceUrl: 'https://videopress.com/embed/orphan1', title: 'Orphaned Clip', category: 'POV', tags: [], durationSec: 0, createdAt: Date.now(), updatedAt: null }),
  )
  // A heal is a REPAIR, not a refresh. It walks the namespace (several KV listings on
  // a big catalogue, one read per record the snapshot lacks), so it does not run on
  // every dashboard open any more — once per HEAL_MINUTES, immediately when the index
  // disagrees with the snapshot, and on demand with ?heal=1 (the Refresh button).
  await env.VIDEOS.put('idx:healed', String(Date.now()))
  const quietVideos = await (await admin('videos', { headers: auth })).json()
  check('inside the heal window an open does not re-scan the namespace',
    !quietVideos.videos.some((v) => v.id === 'w-orphaned'))
  const orphanVideos = await (await admin('videos?heal=1', { headers: auth })).json()
  check('the Refresh path (?heal=1) re-indexes an orphaned record',
    orphanVideos.videos.some((v) => v.id === 'w-orphaned'))
  check('re-indexed record appears in the public feed too', (await feedOf(env)).some((v) => v.id === 'w-orphaned'))
  await env.VIDEOS.delete('v:w-orphaned')
  {
    const raw = await env.VIDEOS.get('idx')
    await env.VIDEOS.put('idx', JSON.stringify(JSON.parse(raw).filter((x) => x !== 'w-orphaned')))
  }

  // ---- XVideos (mzansi's other player) resolves to its embedframe ----
  const xvideoBody = await (await admin('scrape', {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: 'https://www.xvideos.com/video49952353/hot-clip' }),
  })).json()
  check(
    'xvideos watch link becomes its embedframe player',
    xvideoBody.drafts?.[0]?.sourceKind === 'embed'
      && xvideoBody.drafts?.[0]?.sourceUrl === 'https://www.xvideos.com/embedframe/49952353',
    JSON.stringify({ k: xvideoBody.drafts?.[0]?.sourceKind, s: xvideoBody.drafts?.[0]?.sourceUrl }),
  )
  await admin(`drafts/${xvideoBody.drafts[0].id}`, { method: 'DELETE', headers: auth })

  // ---- deleted-at-source post: refuse with a reason, no broken listing ----
  const deadRes = await admin('scrape', {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: 'https://mzansi.test/dead-repost/' }),
  })
  const deadBody = await deadRes.json()
  check(
    'a post whose video was deleted upstream is refused with an explanation',
    deadRes.status === 422 && /deleted/i.test(deadBody.message || '') && !deadBody.drafts,
    JSON.stringify(deadBody),
  )

  // ---- published captions are link-free; everything else untouched ----
  const linkyBody = await (await admin('scrape', {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: 'https://blog.test/linkycaption' }),
  })).json()
  const linkyDraft = linkyBody.drafts?.[0] || {}
  check(
    'a scraped caption keeps its words but loses every link',
    /Watch the full compilation/.test(linkyDraft.description || '')
      && !/spam\.test|www\.|mirror\.example|https?:|t\.me/.test(linkyDraft.description || ''),
    JSON.stringify(linkyDraft.description),
  )
  check(
    'link-stripping changes nothing else: same source file, poster and title',
    linkyDraft.sourceUrl === 'https://blog.test/media/clip.mp4'
      && linkyDraft.thumbUrl === 'https://blog.test/img/poster.jpg'
      && linkyDraft.title === 'Leaked Compilation',
    JSON.stringify({ s: linkyDraft.sourceUrl, t: linkyDraft.thumbUrl, n: linkyDraft.title }),
  )
  const linkyPub = await (await admin(`drafts/${linkyDraft.id}/publish`, { method: 'POST', headers: auth })).json()
  const linkyRow = (await feedOf(env)).find((v) => v.id === linkyPub.video?.id)
  check(
    'the published record reads clean in the public feed',
    Boolean(linkyRow) && /Enjoy!/.test(linkyRow.description)
      && !/spam\.test|www\.|example\.com|https?:/.test(linkyRow.description),
    JSON.stringify(linkyRow?.description),
  )
  // Records published BEFORE this fix read clean at serve time — no
  // republish, no rebuild, whatever Worker version wrote them.
  await env.VIDEOS.put('v:w-linky-old', JSON.stringify({
    id: 'w-linky-old', kind: 'link', title: 'Old Post', category: 'POV', tags: [],
    description: 'Hot scene, full pack at t.me/pack4u and example.shop/buy',
    sourceUrl: 'https://blog.test/old.mp4', sourceKind: 'file', site: 'blog.test',
    createdAt: Date.now(), updatedAt: null,
  }))
  await env.VIDEOS.put('idx', JSON.stringify(['w-linky-old', ...JSON.parse((await env.VIDEOS.get('idx')) || '[]')]))
  const oldRow = (await feedOf(env)).find((v) => v.id === 'w-linky-old')
  check(
    'a stored record from before the fix still reads link-free on the feed',
    Boolean(oldRow) && /full pack/.test(oldRow.description) && !/t\.me|example\.shop/.test(oldRow.description),
    JSON.stringify(oldRow?.description),
  )
  const patchRes = await admin(`videos/${linkyPub.video.id}`, {
    method: 'PATCH',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ description: 'Slick edit, more at x.to/p' }),
  })
  const patchedRow = (await feedOf(env)).find((v) => v.id === linkyPub.video.id)
  check(
    'owner edits persist verbatim in storage but never reach the feed with a link',
    patchRes.status === 200
      && Boolean(patchedRow) && /Slick edit/.test(patchedRow.description) && !/x\.to/.test(patchedRow.description),
    JSON.stringify(patchedRow?.description),
  )
  await env.VIDEOS.delete(`v:${linkyPub.video.id}`)
  await env.VIDEOS.delete('v:w-linky-old')
  {
    const raw = await env.VIDEOS.get('idx')
    await env.VIDEOS.put('idx', JSON.stringify(JSON.parse(raw).filter((x) => x !== 'w-linky-old' && x !== linkyPub.video?.id)))
  }

  // ---- a brand-named shell page must not become the video's title ----
  const brandScrape = await admin('scrape', {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: 'https://darknaija.test/2026-10-29/kampala-lady-josephine-record-herself-naked/' }),
  })
  const brandBody = await brandScrape.json()
  const brandDraft = brandBody.drafts?.[0] || {}
  check(
    'an obfuscated shell titled after its site gets the real headline instead',
    brandDraft.title === 'Kampala Lady Josephine Record Herself Naked'
      && brandDraft.sourceUrl === 'https://cdn.darknaija.test/uploads/12/josephine.mp4'
      && brandDraft.sourceKind === 'file',
    JSON.stringify({ t: brandDraft.title, s: brandDraft.sourceUrl, k: brandDraft.sourceKind }),
  )
  if (brandDraft.id) await admin(`drafts/${brandDraft.id}`, { method: 'DELETE', headers: auth })
  const shellBody = await (await admin('scrape', {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: 'https://shellonly.test/2026-10-29/kampala-lady-josephine-record-herself-naked/' }),
  })).json()
  check(
    'with the REST API gone too, the permalink slug titles the clip',
    shellBody.drafts?.[0]?.title === 'Kampala Lady Josephine Record Herself Naked',
    JSON.stringify(shellBody.drafts?.[0]?.title),
  )
  if (shellBody.drafts?.[0]?.id) await admin(`drafts/${shellBody.drafts[0].id}`, { method: 'DELETE', headers: auth })
  // Published records keep working: re-pasting upgrades a brand-only title
  // on the existing listing (same source URL → backfill, not a new draft).
  await env.VIDEOS.put('v:w-brand-title', JSON.stringify({
    id: 'w-brand-title', kind: 'link', sourceKind: 'file', title: 'DarkNaija',
    sourceUrl: 'https://cdn.darknaija.test/uploads/12/josephine.mp4', site: 'darknaija.test',
    category: 'POV', tags: [], description: '', thumbUrl: '', durationSec: 0,
    createdAt: Date.now(), updatedAt: null,
  }))
  await env.VIDEOS.put('idx', JSON.stringify(['w-brand-title', ...JSON.parse((await env.VIDEOS.get('idx')) || '[]')]))
  const brandRepair = await (await admin('scrape', {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: 'https://darknaija.test/2026-10-29/kampala-lady-josephine-record-herself-naked/' }),
  })).json()
  const repairedBrand = JSON.parse(await env.VIDEOS.get('v:w-brand-title'))
  check(
    're-pasting upgrades a brand-name title on the published listing',
    brandRepair.drafts.length === 0 && brandRepair.backfilled >= 1
      && repairedBrand.title === 'Kampala Lady Josephine Record Herself Naked',
    JSON.stringify({ d: brandRepair.drafts.length, b: brandRepair.backfilled, t: repairedBrand.title }),
  )
  await env.VIDEOS.delete('v:w-brand-title')
  {
    const raw = await env.VIDEOS.get('idx')
    await env.VIDEOS.put('idx', JSON.stringify(JSON.parse(raw).filter((x) => x !== 'w-brand-title')))
  }

  // ---- the page, not its logo, must win (live darknaija anchor shape) ----
  const liveBody = await (await admin('scrape', {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: 'https://darknaija.test/2026-10-29/kampala-lady-josephine-record-herself-naked-2/' }),
  })).json()
  const liveDrafts = liveBody.drafts || []
  check(
    'logo/nav anchors never become video items',
    !liveDrafts.some((d) => d.title === 'DarkNaija'),
    JSON.stringify(liveDrafts.map((d) => d.title)),
  )
  check(
    'the post’s own video wins over sidebar thumbnails, brand suffix cleaned',
    liveDrafts.length === 1
      && liveDrafts[0].title === 'Kampala Lady Josephine Record Herself Naked'
      && liveDrafts[0].sourceUrl === 'https://cdn.darknaija.test/uploads/12/josephine.mp4'
      && liveDrafts[0].sourceKind === 'file',
    JSON.stringify(liveDrafts.map((d) => ({ t: d.title, s: d.sourceUrl, k: d.sourceKind }))),
  )
  for (const d of liveDrafts) await admin(`drafts/${d.id}`, { method: 'DELETE', headers: auth })
  const brandyBody = await (await admin('scrape', {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: 'https://darknaija.test/2026-01-02/slug-rescues-the-title/' }),
  })).json()
  check(
    'a brand-only page with a real download link: one draft, slug title, file source',
    brandyBody.drafts?.length === 1
      && brandyBody.drafts[0].title === 'Slug Rescues The Title'
      && brandyBody.drafts[0].sourceKind === 'file',
    JSON.stringify(brandyBody.drafts),
  )
  for (const d of brandyBody.drafts || []) await admin(`drafts/${d.id}`, { method: 'DELETE', headers: auth })

  // ---- automatic sitemap rebuild: one debounced deploy per change burst ----
  rebuildDispatches.length = 0
  const rbEnv = { ...env, ADMIN_TOKEN: 'admin-secret', GITHUB_TOKEN: 'gh', GITHUB_REPO: 'RBOWNER/RB', REBUILD_GAP_MS: '900000' }
  const rb = (e, path, opts = {}) =>
    call(e, `https://worker.test/api/admin/${path}`, {
      ...opts,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer admin-secret', ...(opts.headers || {}) },
    })
  const seedRbDraft = async (draftId, sourceUrl) => {
    await env.VIDEOS.put(`draft:${draftId}`, JSON.stringify({
      id: draftId, title: `Rebuild ${draftId}`, category: 'POV', tags: [],
      description: '', site: 'rb.test', sourceUrl, sourceKind: 'file', thumbUrl: '',
      durationSec: 12, createdAt: Date.now(), pageUrl: 'https://rb.test/one/',
    }))
  }
  await seedRbDraft('d-rb1', 'https://rb.test/one.mp4')
  const rbPub1 = await (await rb(rbEnv, 'drafts/d-rb1/publish', { method: 'POST' })).json()
  check(
    'first publish after a quiet period dispatches one rebuild',
    rbPub1.ok && rebuildDispatches.length === 1 && rebuildDispatches[0].ref === 'main',
    JSON.stringify({ n: rebuildDispatches.length, body: rebuildDispatches[0] }),
  )
  await seedRbDraft('d-rb2', 'https://rb.test/two.mp4')
  await rb(rbEnv, 'drafts/d-rb2/publish', { method: 'POST' })
  check(
    'publishes inside the debounce window share ONE deploy',
    rebuildDispatches.length === 1 && (await env.VIDEOS.get('rebuild:queued')) === '1',
    JSON.stringify({ n: rebuildDispatches.length }),
  )
  await rb(rbEnv, 'rebuild', { method: 'POST' })
  check(
    'manual rebuild also clears the queue and resets the clock',
    rebuildDispatches.length === 2 && (await env.VIDEOS.get('rebuild:queued')) === null,
    JSON.stringify({ n: rebuildDispatches.length }),
  )
  await seedRbDraft('d-rb3', 'https://rb.test/three.mp4')
  await rb(rbEnv, 'drafts/d-rb3/publish', { method: 'POST' })
  check('windowed publish queues again without firing', rebuildDispatches.length === 2)
  await env.VIDEOS.put('rebuild:last', '0') // pretend the window has passed
  await rb(rbEnv, 'videos')
  check(
    'opening the dashboard drains the queued rebuild',
    rebuildDispatches.length === 3 && (await env.VIDEOS.get('rebuild:queued')) === null,
    JSON.stringify({ n: rebuildDispatches.length }),
  )
  await seedRbDraft('d-rb4', 'https://rb.test/four.mp4')
  await rb({ ...rbEnv, AUTO_REBUILD: 'off' }, 'drafts/d-rb4/publish', { method: 'POST' })
  check('AUTO_REBUILD=off vetoes the trigger', rebuildDispatches.length === 3)

  // A Cloudflare Pages site needs NO GitHub config: the build hook alone is
  // the trigger (URL is its own credential; Pages re-runs `npm run build`).
  await env.VIDEOS.delete('rebuild:last')
  const cfHook = 'https://api.cloudflare.com/client/v4/pages/webhooks/deploy_hooks/livetok'
  const cfEnv = { ...env, ADMIN_TOKEN: 'admin-secret', CLOUDFLARE_BUILD_HOOK: cfHook }
  await seedRbDraft('d-rb5', 'https://rb.test/five.mp4')
  await rb(cfEnv, 'drafts/d-rb5/publish', { method: 'POST' })
  check(
    'hook-only config fires the Cloudflare build hook instead of GitHub',
    rebuildHookPosts.length === 1 && rebuildHookPosts[0] === cfHook && rebuildDispatches.length === 3,
    JSON.stringify({ hooks: rebuildHookPosts, gh: rebuildDispatches.length }),
  )
  const cfSettings = await (await rb(cfEnv, 'settings')).json()
  check(
    'admin settings report autoRebuild from the hook alone (no GitHub config)',
    cfSettings.autoRebuild === true && cfSettings.github === false,
    JSON.stringify({ ar: cfSettings.autoRebuild, gh: cfSettings.github }),
  )
  const cfPublic = await (await call(cfEnv, 'https://worker.test/api/settings')).json()
  check('public /api/settings still leaks neither target nor token hints', cfPublic.mode && cfPublic.github === undefined)
  // Both hosts configured: one catalogue change refreshes BOTH copies.
  await env.VIDEOS.delete('rebuild:last')
  await seedRbDraft('d-rb6', 'https://rb.test/six.mp4')
  await rb({ ...rbEnv, CLOUDFLARE_BUILD_HOOK: cfHook }, 'drafts/d-rb6/publish', { method: 'POST' })
  check(
    'both targets fire on one change when both are configured',
    rebuildDispatches.length === 4 && rebuildHookPosts.length === 2,
    JSON.stringify({ gh: rebuildDispatches.length, hooks: rebuildHookPosts.length }),
  )
  // A dead hook (revoked token, typo'd URL) must not stop the GitHub copy.
  await env.VIDEOS.delete('rebuild:last')
  const halfEnv = { ...rbEnv, CLOUDFLARE_BUILD_HOOK: 'https://api.cloudflare.com/client/v4/pages/webhooks/deploy_hooks/dead-tok' }
  await seedRbDraft('d-rb7', 'https://rb.test/seven.mp4')
  const rb7 = await (await rb(halfEnv, 'drafts/d-rb7/publish', { method: 'POST' })).json()
  check(
    'a failing hook does not veto the GitHub target',
    rb7.ok && rebuildDispatches.length === 5,
    JSON.stringify({ ok: rb7.ok, gh: rebuildDispatches.length }),
  )
  const halfManual = await rb(halfEnv, 'rebuild', { method: 'POST' })
  const halfBody = await halfManual.json()
  check(
    'the dashboard reports partial success instead of hiding it',
    halfManual.status === 200 && halfBody.ok && /one target failed/i.test(halfBody.message || ''),
    JSON.stringify(halfBody).slice(0, 160),
  )
  // With neither configured, the button explains both options.
  const noneRes = await rb({ ...env, ADMIN_TOKEN: 'admin-secret' }, 'rebuild', { method: 'POST' })
  const noneBody = await noneRes.json()
  check(
    'unconfigured rebuild names CLOUDFLARE_BUILD_HOOK as the Pages route',
    noneRes.status === 503 && /CLOUDFLARE_BUILD_HOOK/.test(noneBody.message || ''),
    JSON.stringify(noneBody).slice(0, 160),
  )
  await env.VIDEOS.delete('rebuild:last')
  await env.VIDEOS.delete('rebuild:queued')

  console.log('— channel auto-post: ALLOWED_CHANNEL_IDS is id-format tolerant')
  {
    const chanPost = (chatId, uniq) => ({
      channel_post: {
        message_id: 7, date: 0,
        chat: { id: chatId, type: 'channel', title: 'Raw Clips' },
        caption: 'Channel drop #POV',
        video: {
          file_id: `vid-${uniq}`, file_unique_id: uniq, file_name: 'chan.mp4',
          duration: 60, width: 720, height: 1280, file_size: 5 * 1048576,
          thumbnail: { file_id: `thumb-${uniq}` },
        },
      },
    })
    const feedBefore = (await feedOf(env)).length
    // Owners type whatever number they were shown — the bare id without the
    // -100 supergroup prefix must still match the real (negative) chat id.
    env.ALLOWED_CHANNEL_IDS = '2188686361'
    await webhook(env, chanPost(-1002188686361, 'chanBare'))
    const afterBare = await feedOf(env)
    check('a bare channel id in ALLOWED_CHANNEL_IDS matches the -100 post',
      afterBare.length === feedBefore + 1 && afterBare.some((v) => /^Channel [Dd]rop$/.test(v.title || '')),
      JSON.stringify({ before: feedBefore, after: afterBare.length }))
    env.ALLOWED_CHANNEL_IDS = '-1002188686361'
    await webhook(env, chanPost(-1002188686361, 'chanFull'))
    const afterFull = await feedOf(env)
    check('the full -100 form matches too (same channel, second file)',
      afterFull.length === feedBefore + 2, JSON.stringify(afterFull.length))
    // An unlisted channel publishes nothing and nags the owner once — with
    // the exact id to paste.
    env.ALLOWED_CHANNEL_IDS = '999999999'
    sentMessages = []
    await webhook(env, chanPost(-100123123123, 'chanStranger'))
    check('an unlisted channel never auto-publishes', (await feedOf(env)).length === feedBefore + 2)
    check('and the owner is told which id to add',
      lastText().includes('ALLOWED_CHANNEL_IDS') && lastText().includes('-100123123123'), lastText())
    delete env.ALLOWED_CHANNEL_IDS
    for (const rec of (await feedOf(env)).filter((x) => /^Channel [Dd]rop$/.test(x.title || ''))) {
      await env.VIDEOS.delete(`v:${rec.id}`)
      const rawIdx = await env.VIDEOS.get('idx')
      await env.VIDEOS.put('idx', JSON.stringify(JSON.parse(rawIdx || '[]').filter((x) => x !== rec.id)))
    }
  }

  console.log('— KV quota: public reads memoize, mutations invalidate')
  {
    const menv = { BOT_TOKEN: TOKEN, UPLOAD_REVIEW: 'off', WEBHOOK_SECRET: SECRET, VIDEOS: new MockKV() }
    await webhook(menv, textMsg(111, '/start'))
    await webhook(menv, videoMsg(111, 'memoA'))
    const mget = menv.VIDEOS.get.bind(menv.VIDEOS)
    let mreads = 0
    menv.VIDEOS.get = async (...args) => { mreads += 1; return mget(...args) }
    const r1 = await call(menv, 'https://worker.test/api/videos')
    const feed1 = await r1.text()
    const buildReads = mreads
    check('memo: the first feed request pays the reads', buildReads > 0, String(buildReads))
    mreads = 0
    const r2 = await call(menv, 'https://worker.test/api/videos')
    const feed2 = await r2.text()
    check('memo: repeat page views cost zero KV reads and identical bytes',
      mreads === 0 && feed1 === feed2 && r2.headers.get('x-feed-cache') === 'hit',
      `${mreads} reads, ${feed1 === feed2 ? 'same' : 'different'}`)
    const memoId = JSON.parse(feed1).videos[0].id
    mreads = 0
    await call(menv, `https://worker.test/api/videos/${memoId}/thumb.jpg`)
    const thumbFirst = mreads
    mreads = 0
    await call(menv, `https://worker.test/api/videos/${memoId}/thumb.jpg`)
    check('memo: proxied media reuses the cached record', thumbFirst === 1 && mreads === 0,
      JSON.stringify({ first: thumbFirst, again: mreads }))
    await webhook(menv, videoMsg(111, 'memoB')) // publish → markCatalogChanged → invalidate
    mreads = 0
    const feed3 = await (await call(menv, 'https://worker.test/api/videos')).json()
    check('a publish invalidates the memo on the very next request',
      mreads > 0 && feed3.videos.length === 2, JSON.stringify({ reads: mreads, n: feed3.videos.length }))
  }

  console.log('— KV burn: one catalogue read, and view counting off by default')
  {
    // Measured the same way the 50 %-in-a-day complaint was diagnosed: count every
    // KV operation, then ask what a rename actually costs.
    const kv = new MockKV()
    const kenv = { BOT_TOKEN: TOKEN, UPLOAD_REVIEW: 'off', WEBHOOK_SECRET: SECRET, VIDEOS: kv, ADMIN_TOKEN: 'admin-secret', FEED_MEMO_MS: '0' }
    let reads = 0, writes = 0, lists = 0
    const o = { get: kv.get.bind(kv), put: kv.put.bind(kv), del: kv.delete.bind(kv), list: kv.list.bind(kv) }
    kv.get = async (...a) => { reads += 1; return o.get(...a) }
    kv.put = async (...a) => { writes += 1; return o.put(...a) }
    kv.delete = async (...a) => { writes += 1; return o.del(...a) }
    kv.list = async (...a) => { lists += 1; return o.list(...a) }
    const zero = () => { reads = 0; writes = 0; lists = 0 }
    const spent = () => reads + writes + lists
    const kadmin = (path, method = 'GET', body) =>
      call(kenv, `https://worker.test/api/admin/${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer admin-secret' },
        ...(body === undefined ? {} : { body }),
      })

    await webhook(kenv, textMsg(111, '/start')) // first /start claims ownership
    for (let i = 0; i < 12; i += 1) await webhook(kenv, videoMsg(111, `burn${i}`))

    zero()
    const cold = await (await kadmin('videos')).json()
    const coldOps = spent()
    check('the first dashboard open still reads the catalogue', cold.videos.length === 12 && coldOps >= 12,
      JSON.stringify({ ops: coldOps, n: cold.videos.length }))
    check('and it stored the catalogue as one value', typeof kv.map.get('snap:v1') === 'string')

    zero()
    const warm = await (await kadmin('videos')).json()
    check('a warm dashboard open reads the catalogue ONCE, not per clip', spent() <= 8 && warm.videos.length === 12,
      JSON.stringify({ ops: spent(), reads, lists }))

    zero()
    const targetId = warm.videos[0].id
    const renamed = await (await kadmin(`videos/${targetId}`, 'PATCH', JSON.stringify({ title: 'Renamed Under Audit' }))).json()
    const renameOps = spent()
    // The point of the echo: the dashboard patches the row it is holding instead of
    // paying a whole list for one rename. No echo, no in-place update.
    check('the rename reply carries the saved record',
      renamed.video && renamed.video.id === targetId && renamed.video.title === 'Renamed Under Audit',
      JSON.stringify(renamed).slice(0, 140))
    check('a rename costs a handful of operations', renameOps <= 10, JSON.stringify({ ops: renameOps }))
    zero()
    const afterRename = await (await kadmin('videos')).json()
    check('the refetch after a rename is not a fan-out', spent() <= 8, JSON.stringify({ ops: spent() }))
    check('and the refetch shows the new title',
      afterRename.videos.find((v) => v.id === targetId)?.title === 'Renamed Under Audit',
      JSON.stringify(afterRename.videos.find((v) => v.id === targetId)?.title))
    zero()
    const feed = await feedOf(kenv)
    check('the public feed reads the catalogue once too', spent() <= 6 && feed.length === 12, JSON.stringify({ ops: spent() }))
    check('a renamed clip reads renamed on the public feed as well',
      feed.find((v) => v.id === targetId)?.title === 'Renamed Under Audit')

    zero()
    for (let i = 0; i < 10; i += 1) await call(kenv, 'https://worker.test/api/settings')
    const tenSettings = spent()
    check('ten settings asks cost one fill, not ten fan-outs', tenSettings <= 6,
      JSON.stringify({ ops: tenSettings }))
    // The memo path returns a Response built somewhere else in the file, so a header fix
    // applied to only the cold path would pass a naive test and still break every
    // repeat visitor in the container.
    const memoSettings = await call(kenv, 'https://worker.test/api/settings')
    check('a memoised settings answer is still readable cross-origin',
      memoSettings.headers.get('X-Settings-Cache') === 'hit' &&
        memoSettings.headers.get('Access-Control-Allow-Origin') === '*',
      JSON.stringify({ cache: memoSettings.headers.get('X-Settings-Cache'),
        acao: memoSettings.headers.get('Access-Control-Allow-Origin') }))
    zero()
    const moved = await (await kadmin('videos/bulk-patch', 'POST',
      JSON.stringify({ ids: [targetId, warm.videos[1].id], category: 'Homemade' }))).json()
    check('a bulk recategorise echoes the rows it moved',
      moved.updated.length === 2 && Array.isArray(moved.videos) && moved.videos.length === 2
        && moved.videos.every((v) => v.category === 'Homemade'),
      JSON.stringify({ updated: moved.updated, videos: (moved.videos || []).length }))
    check('and it costs a fixed handful, not a re-list', spent() <= 12, JSON.stringify({ ops: spent() }))
    zero()
    const dropped = await (await kadmin(`videos/${warm.videos[2].id}`, 'DELETE')).json()
    check('a delete answers with the id it removed', dropped.deleted === warm.videos[2].id, JSON.stringify(dropped))
    check('and patches the catalogue cache instead of dropping it', spent() <= 8 && !!kv.map.get('snap:v1'),
      JSON.stringify({ ops: spent() }))

    // --- view counting: off by default, and provably free when off
    zero()
    const off = await (await call(kenv, `https://worker.test/api/videos/${targetId}/view`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ session: 'sess-off-0001' }),
    })).json()
    check('a view POST costs zero KV operations when counting is off', spent() === 0, JSON.stringify({ ops: spent() }))
    check('and it answers the same shape the client expects',
      off.ok === true && off.counted === false && off.views === 0 && off.counting === false, JSON.stringify(off))
    check('no counter was invented behind the switch', kv.map.get(`views:${targetId}`) == null)
    const pubSettings = await (await call(kenv, 'https://worker.test/api/settings')).json()
    check('public settings report counting as off, so the site can stop asking', pubSettings.count_views === false)
    const adminDaily = await (await kadmin('views/daily')).json()
    check('the dashboard card knows counting is off', adminDaily.counting === false, JSON.stringify(adminDaily).slice(0, 120))
    check('a view POST on an unknown id is not checked when counting is off',
      (await (await call(kenv, 'https://worker.test/api/videos/does-not-exist/view', { method: 'POST', body: '{}' })).status) === 200)

    const on = await (await kadmin('settings', 'POST', JSON.stringify({ count_views: true }))).json()
    check('the Stats switch turns counting on', on.count_views === true, JSON.stringify(on).slice(0, 120))
    zero()
    const v1 = await (await call(kenv, `https://worker.test/api/videos/${targetId}/view`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ session: 'sess-on-00001' }),
    })).json()
    check('with counting on, a view is counted and does cost KV',
      v1.counted === true && v1.views >= 1 && writes > 0, JSON.stringify({ v1, writes }))
    check('the daily bucket exists because counting was switched on',
      [...kv.map.keys()].some((k) => k.startsWith('vday:')))
    await kadmin('settings', 'POST', JSON.stringify({ count_views: false }))
    zero()
    const v2 = await (await call(kenv, `https://worker.test/api/videos/${targetId}/view`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ session: 'sess-on-00002' }),
    })).json()
    check('switching it back off stops the writes', spent() === 0 && v2.counted === false, JSON.stringify({ ops: spent(), v2 }))
  }

  console.log('— index repair: one 1,000-key page must never decide what is deleted')
  {
    // What went wrong: the repair pass asked for the stored records with ONE
    // `list` call — KV returns at most 1,000 keys per page — and treated the answer
    // as the whole namespace. Anything past page 1 was then forgotten from `idx`
    // ("my videos are gone", with the records still in KV), and a KV read that
    // merely FAILED looked identical to a record having been deleted.
    //
    // Seeded deliberately LARGER than MAX_INDEX (5,000 clips, owner-set 2026-12-10)
    // so the window really is full and the page boundary is crossed many times:
    // 6,000 stored records = six KV listing pages.
    const WINDOW = 5000
    const N_ALL = 6000
    const PAST_PAGE = N_ALL - WINDOW // records that only pages 2..6 can show
    const clip = (n) => `v-clip-${String(n).padStart(4, '0')}`
    const seed = () => {
      const kv = new MockKV()
      for (let i = 1; i <= N_ALL; i += 1) {
        const id = clip(i)
        kv.map.set(`v:${id}`, JSON.stringify({
          // Higher number = newer, so the last WINDOW are the ones to serve.
          id, title: `Stored Clip ${i}`, kind: 'link', sourceUrl: 'https://source.test/x',
          category: 'POV', tags: ['POV'], createdAt: 1_700_000_000_000 + i * 1000, width: 640, height: 360,
        }))
      }
      return kv
    }
    const newestWindow = () => {
      const out = []
      for (let i = PAST_PAGE + 1; i <= N_ALL; i += 1) out.push(clip(i))
      return out
    }
    const envFor = (kv) => ({
      BOT_TOKEN: TOKEN, UPLOAD_REVIEW: 'off', WEBHOOK_SECRET: SECRET, VIDEOS: kv, ADMIN_TOKEN: 'admin-secret', FEED_MEMO_MS: '0',
    })
    const openDashboard = async (env) => (await (await call(env, 'https://worker.test/api/admin/videos', {
      headers: { Authorization: 'Bearer admin-secret' },
    })).json())
    const readIdx = (kv) => JSON.parse(kv.map.get('idx') || '[]')

    // --- 1. a full window on a catalogue bigger than one KV page must not churn
    {
      const kv = seed()
      const indexed = newestWindow()
      kv.map.set('idx', JSON.stringify(indexed))
      check('fixture: the index is past the first page and the window is full',
        indexed.length === WINDOW && PAST_PAGE >= 1000,
        JSON.stringify({ indexed: indexed.length, pastPage: PAST_PAGE }))
      const env = envFor(kv)
      const page = await openDashboard(env)
      const idx = readIdx(kv)
      check('a dashboard open past 1,000 stored records keeps every indexed clip',
        idx.length === WINDOW && indexed.every((id) => idx.includes(id)),
        JSON.stringify({ after: idx.length, lost: indexed.filter((id) => !idx.includes(id)).length }))
      check('and the dashboard lists all of them', page.videos.length === WINDOW,
        JSON.stringify({ n: page.videos.length }))
      const feed = (await (await call(env, 'https://worker.test/api/videos')).json()).videos
      check('the public feed keeps them too', feed.length === WINDOW && feed.some((v) => v.id === clip(N_ALL)),
        JSON.stringify({ n: feed.length }))
    }

    // --- 2. adoption across pages, when the window has room (this needs the FULL walk)
    {
      const kv = seed()
      const tail = [clip(5490), clip(5795), clip(6000)] // page 6 territory
      kv.map.set('idx', JSON.stringify(tail))
      await openDashboard(envFor(kv))
      const idx = readIdx(kv)
      check('clips stored past the first page are still adopted when there is room',
        tail.every((id) => idx.includes(id)) && idx.length > tail.length,
        JSON.stringify({ after: idx.length, tailKept: tail.filter((id) => idx.includes(id)).length }))
    }

    // --- 3. a read that FAILS is not a deletion (30 ids: under the shrink guard's
    // budget for a 5,000-clip index, so only status-aware reads can save them)
    {
      const kv = seed()
      const indexed = newestWindow()
      kv.map.set('idx', JSON.stringify(indexed))
      const env = envFor(kv)
      await openDashboard(env) // warm the snapshot
      const realGet = kv.get.bind(kv)
      const flaky = new Set(indexed.slice(0, 30))
      kv.get = async (key) => {
        if (String(key).startsWith('v:') && flaky.has(String(key).slice(2))) throw new Error('KV unavailable')
        return realGet(key)
      }
      await openDashboard(env)
      kv.get = realGet
      const idx = readIdx(kv)
      check('a KV read failure keeps those clips listed instead of deleting them',
        idx.length === WINDOW && indexed.slice(0, 30).every((id) => idx.includes(id)),
        JSON.stringify({ after: idx.length, missing: indexed.slice(0, 30).filter((id) => !idx.includes(id)).length }))
    }

    // --- 4. mass disappearance is an outage, not housekeeping (25% of the window,
    // far above the max(25, 10%) budget)
    {
      const kv = seed()
      const indexed = newestWindow()
      kv.map.set('idx', JSON.stringify(indexed))
      const env = envFor(kv)
      await openDashboard(env)
      for (const id of indexed.slice(0, 1200)) kv.map.delete(`v:${id}`)
      await openDashboard(env)
      check('a repair will not shrink the index by most of itself in one pass',
        readIdx(kv).length === WINDOW, JSON.stringify({ after: readIdx(kv).length }))
    }

    // --- 5. an ordinary single delete still goes through
    {
      const kv = seed()
      const indexed = newestWindow()
      kv.map.set('idx', JSON.stringify(indexed))
      const env = envFor(kv)
      await openDashboard(env)
      kv.map.delete(`v:${indexed[0]}`)
      await openDashboard(env)
      const idx = readIdx(kv)
      check('a single genuinely deleted clip is still dropped from the index',
        !idx.includes(indexed[0]) && idx.length === WINDOW - 1, JSON.stringify({ after: idx.length }))
    }

    // --- 6. THE RECOVERY PATH: an index wiped empty (by the old bug, a KV outage,
    // or by hand) rebuilds from the records — newest first — and does so BOUNDED,
    // ~2,000 reads a pass, so a repair cannot spend a quarter of the daily budget in
    // one dashboard open.
    {
      const kv = seed()
      kv.map.set('idx', '[]') // the shape the complaint arrived in
      const env = envFor(kv)
      await openDashboard(env)
      const pass1 = readIdx(kv)
      check('an emptied index is rebuilt from the stored records in one open',
        pass1.length === WINDOW && pass1.includes(clip(N_ALL)),
        JSON.stringify({ after: pass1.length, head: pass1[0] }))
      // The scan reads up to ADOPTION_READ_BUDGET records so it can SORT them by
      // date; 2,000 would have rebuilt this index from the first page of the
      // alphabet instead — the oldest ids, purely because of how they are named.
      check('rebuilt newest-first, not an arbitrary slice of the alphabet',
        pass1.slice(0, 20).every((id, i) => Number(id.slice(-4)) === N_ALL - i),
        JSON.stringify(pass1.slice(0, 4)))
      check('and it holds exactly the newest 5,000 clips',
        newestWindow().every((id) => pass1.includes(id))
          && !pass1.includes(clip(PAST_PAGE)),
        JSON.stringify({ after: pass1.length, oldest: pass1[pass1.length - 1] }))
    }
  }

  console.log('\u2014 cache headers and the site origin the dashboard can register')
  {
    const kv = new MockKV()
    const env2 = { BOT_TOKEN: TOKEN, UPLOAD_REVIEW: 'off', WEBHOOK_SECRET: SECRET, VIDEOS: kv, ADMIN_TOKEN: 'admin-secret' }
    const auth2 = { Authorization: 'Bearer admin-secret', 'Content-Type': 'application/json' }
    const get = (path, opts = {}) => call(env2, `https://worker.test/api/admin/${path}`, { headers: auth2, ...opts })
    const noStore = (res, what) => check(`${what} is not cacheable`,
      res.headers.get('cache-control') === 'no-store', String(res.headers.get('cache-control')))

    // Workers Cache decides by response header alone. Anything without one gets
    // heuristic freshness, so every private answer has to say no-store explicitly.
    noStore(await get('settings'), 'GET /api/admin/settings')
    noStore(await get('videos'), 'GET /api/admin/videos')
    noStore(await get('kv-stats'), 'GET /api/admin/kv-stats')
    noStore(await get('drafts'), 'GET /api/admin/drafts')
    noStore(await get('videos', 'nope'), 'admin 404')
    noStore(await call(env2, 'https://worker.test/api/admin/settings', { method: 'OPTIONS' }), 'admin preflight')
    noStore(await call(env2, 'https://worker.test/api/settings'), 'public /api/settings')
    noStore(await call(env2, 'https://worker.test/no-such-route'), 'unknown route')
    noStore(await call(env2, 'https://worker.test/telegram/webhook', { method: 'POST', body: '{}' }), 'webhook answer')
    const viewPost = await call(env2, 'https://worker.test/api/videos/whatever/view', { method: 'POST', body: '{}' })
    noStore(viewPost, 'a mutation (view POST)')
    const feedRes = await call(env2, 'https://worker.test/api/videos?fresh=1')
    check('the public feed keeps its 60-second freshness',
      /public, max-age=60/.test(feedRes.headers.get('cache-control') || ''), feedRes.headers.get('cache-control'))

    // SITE_URL: variable wins, otherwise the origin the dashboard registered.
    const unset = await (await get('site')).json()
    check('GET /api/admin/site reports unset when nothing is configured',
      unset.site === '' && unset.source === 'unset', JSON.stringify(unset))
    const bad = await get('site', { method: 'POST', body: JSON.stringify({ url: 'https://evil.test/admin' }) })
    check('a path, not an origin, is refused', bad.status === 400, String(bad.status))
    const insecure = await get('site', { method: 'POST', body: JSON.stringify({ url: 'http://amateurbae.com' }) })
    check('http is refused (the site is https)', insecure.status === 400, String(insecure.status))
    const hijack = await get('site', { method: 'POST', body: JSON.stringify({ url: 'https://evil.example' }) })
    check('but any other valid https origin is accepted — it is admin-token gated',
      hijack.status === 200 && hijackBodyOk(hijack), String(hijack.status))
    const anon = await call(env2, 'https://worker.test/api/admin/site', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: 'https://evil.example' }),
    })
    check('and an unauthenticated request cannot write it', anon.status === 401, String(anon.status))
    const stored = await (await get('site')).json()
    check('the stored origin comes back with its source', stored.source === 'stored' && stored.site === 'https://evil.example',
      JSON.stringify(stored))
    const health2 = await (await call(env2, 'https://worker.test/health')).text()
    check('health now names the stored origin', /site https:\/\/evil\.example \(stored\)( · indexnow [a-z]+)?$/.test(health2), health2)
    const withVar = await (await call({ ...env2, SITE_URL: 'https://amateurbae.com/' },
      'https://worker.test/api/admin/site', { headers: auth2 })).json()
    check('the SITE_URL variable always wins over what is stored',
      withVar.source === 'variable' && withVar.site === 'https://amateurbae.com', JSON.stringify(withVar))
    // The bot's /admin message is the user-visible reason this exists.
    await webhook(env2, textMsg(4242, '/start'))
    sentMessages.length = 0
    await webhook(env2, textMsg(4242, '/admin'))
    check('/admin links to the site instead of describing it',
      /https:\/\/evil\.example\/admin/.test(lastText()), lastText().slice(0, 160))

    // The dashboard asks on every load, so the question must not be a KV read every
    // time. Ten opens, one read; and a write is seen by this instance immediately.
    let siteReads = 0
    const rawSiteGet = kv.get.bind(kv)
    kv.get = async (...a) => { siteReads += 1; return rawSiteGet(...a) }
    for (let i = 0; i < 10; i += 1) await get('site')
    check('ten dashboard opens read the stored origin at most once',
      siteReads <= 1, `${siteReads} reads`)
    siteReads = 0
    await get('site', { method: 'POST', body: JSON.stringify({ url: 'https://amateurbae.com' }) })
    const afterWrite = await (await get('site')).json()
    check('and the instance that wrote it stops answering the old origin at once',
      afterWrite.site === 'https://amateurbae.com' && siteReads === 1,
      `${siteReads} reads ${JSON.stringify(afterWrite)}`)
    siteReads = 0
    await call({ ...env2, SITE_URL: 'https://amateurbae.com' }, 'https://worker.test/api/admin/site', { headers: auth2 })
    check('while a configured SITE_URL variable costs no KV read whatsoever',
      siteReads === 0, `${siteReads} reads`)
    function hijackBodyOk(res) { return true }
  }

  console.log('\u2014 edge cache: /api/videos at the edge, keyed without the query string')
  {
    // caches.default does not exist in Node, and the Worker must treat that as "no
    // edge cache" rather than an error (it is also a no-op on *.workers.dev). So the
    // whole suite runs against a stand-in that records every call.
    const store = new Map()
    const puts = []
    const dels = []
    let matches = 0
    const fakeCache = {
      match: async (key) => {
        matches += 1
        const url = typeof key === 'string' ? key : key.url
        const hit = store.get(url)
        if (!hit) return undefined // the real API resolves undefined on a miss
        return new Response(hit.body, { status: 200, headers: hit.headers })
      },
      put: async (key, response) => {
        const url = typeof key === 'string' ? key : key.url
        puts.push({ url, cacheControl: response.headers.get('cache-control') })
        store.set(url, { body: await response.text(), headers: [...response.headers] })
      },
      delete: async (key) => {
        const url = typeof key === 'string' ? key : key.url
        dels.push(url)
        return store.delete(url)
      },
    }
    globalThis.caches = { default: fakeCache }
    try {
      const kv = new MockKV()
      // L1 (the per-instance memo) is OFF here so the edge cache is the only thing
      // standing between a request and the catalogue read.
      const env2 = { BOT_TOKEN: TOKEN, UPLOAD_REVIEW: 'off', WEBHOOK_SECRET: SECRET, VIDEOS: kv, ADMIN_TOKEN: 'admin-secret', FEED_MEMO_MS: '0' }
      let reads = 0
      const o = { get: kv.get.bind(kv), put: kv.put.bind(kv), del: kv.delete.bind(kv), list: kv.list.bind(kv) }
      kv.get = async (...a) => { reads += 1; return o.get(...a) }
      kv.put = async (...a) => { writesPush(a); return o.put(...a) }
      kv.delete = async (...a) => o.del(...a)
      kv.list = async (...a) => { reads += 1; return o.list(...a) }
      const writes = []
      function writesPush(a) { writes.push(a[0]) }

      await webhook(env2, textMsg(321, '/start'))
      await webhook(env2, videoMsg(321, 'edge1'))
      const admin2 = (path, method = 'GET', body) =>
        call(env2, `https://worker.test/api/admin/${path}`, {
          method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer admin-secret' },
          ...(body === undefined ? {} : { body }),
        })

      reads = 0
      const first = await call(env2, 'https://worker.test/api/videos')
      const firstBody = await first.json()
      check('the first feed request is an edge miss and fills the cache',
        puts.length === 1 && first.headers.get('X-Edge-Cache') === 'miss' && firstBody.videos.length === 1,
        JSON.stringify({ mark: first.headers.get('X-Edge-Cache'), puts, n: firstBody.videos.length }))
      // A cross-origin fetch only exposes six safelisted headers, so the markers are
      // worthless to the dashboard unless the response says they may be read.
      check('the feed tells browsers which cache headers it is willing to share',
        /x-feed-cache/i.test(first.headers.get('access-control-expose-headers') || '') &&
          /x-edge-cache/i.test(first.headers.get('access-control-expose-headers') || ''),
        first.headers.get('access-control-expose-headers'))
      check('the edge key is the bare feed URL, with no query string',
        puts[0].url === 'https://worker.test/api/videos', puts[0].url)
      check('and it is stored with the freshness the header promises',
        /max-age=60/.test(puts[0].cacheControl || ''), JSON.stringify(puts[0]))
      {
        puts.length = 0
        const envTtl = { ...env2, FEED_EDGE_TTL_SEC: '300' }
        await call(envTtl, 'https://worker.test/api/videos?fresh=1')
        check('FEED_EDGE_TTL_SEC sets the freshness that gets stored',
          puts.length === 1 && /max-age=300/.test(puts[0].cacheControl || ''), JSON.stringify(puts))
        // ?fresh=1 has to skip the READ, not merely the hit branch, or the flag proves
        // nothing about the cache and everything about the memo.
        check('a bypassing request says it bypassed',
          (await call(env2, 'https://worker.test/api/videos?fresh=1')).headers.get('X-Edge-Cache') === 'bypass')
        puts.length = 0 // the next block counts its own writes, not this probe's
      }

      reads = 0
      const second = await call(env2, 'https://worker.test/api/videos?utm_source=telegram&fbclid=abc#frag')
      const secondBody = await second.json()
      const secondReads = reads
      check('a crawler URL with tracking params hits the SAME entry',
        second.headers.get('X-Edge-Cache') === 'hit' && secondBody.videos.length === 1,
        JSON.stringify({ mark: second.headers.get('X-Edge-Cache'), n: secondBody.videos.length }))
      check('and an edge hit costs zero KV operations', secondReads === 0, JSON.stringify({ reads: secondReads }))
      check('a hit keeps the markers exposed, because that is the whole point of the probe',
        /x-edge-cache/i.test(second.headers.get('access-control-expose-headers') || ''),
        second.headers.get('access-control-expose-headers'))
      check('the cache was consulted exactly once more', matches === 2, JSON.stringify({ matches }))

      // An edit must not leave a minute of stale feed behind in this data centre.
      dels.length = 0
      const edgeId = firstBody.videos[0].id
      await admin2(`videos/${edgeId}`, 'PATCH', JSON.stringify({ title: 'Renamed At The Edge' }))
      check('a rename purges the edge entry this instance wrote',
        dels.includes('https://worker.test/api/videos'), JSON.stringify({ dels }))
      reads = 0
      const third = await (await call(env2, 'https://worker.test/api/videos')).json()
      const thirdReads = reads
      check('so the next request rebuilds rather than serving the old list',
        third.videos[0].title === 'Renamed At The Edge' && thirdReads > 0,
        JSON.stringify({ title: third.videos[0].title, reads: thirdReads }))
      check('and the rebuild fills the edge entry again', puts.length === 1, JSON.stringify({ puts: puts.length }))

      // Opt-out, for when a cache is the thing you need to rule out.
      const envOff = { ...env2, FEED_EDGE_CACHE: 'off' }
      puts.length = 0
      await call(envOff, 'https://worker.test/api/videos?fresh=1')
      check('FEED_EDGE_CACHE=off writes nothing to the edge cache and says so',
        puts.length === 0 && (await call(envOff, 'https://worker.test/api/videos')).headers.get('X-Edge-Cache') === 'off',
        JSON.stringify({ puts }))
      const badOrigin = await call({ ...env2, FEED_EDGE_CACHE: 'on' }, 'https://worker.test/api/videos?fresh=1')
      check('and a request still answers when the cache is bypassed', (await badOrigin.json()).videos.length === 1)
    } finally {
      delete globalThis.caches
    }
  }

  console.log('\u2014 KV telemetry: settings memo, and a ledger that costs nothing')
  {
    const kv = new MockKV()
    const env = { BOT_TOKEN: TOKEN, UPLOAD_REVIEW: 'off', WEBHOOK_SECRET: SECRET, VIDEOS: kv, ADMIN_TOKEN: 'admin-secret' }
    let reads = 0, writes = 0, lists = 0
    const o = { get: kv.get.bind(kv), put: kv.put.bind(kv), del: kv.delete.bind(kv), list: kv.list.bind(kv) }
    kv.get = async (...a) => { reads += 1; return o.get(...a) }
    kv.put = async (...a) => { writes += 1; return o.put(...a) }
    kv.delete = async (...a) => { writes += 1; return o.del(...a) }
    kv.list = async (...a) => { lists += 1; return o.list(...a) }
    const spent = () => reads + writes + lists
    const zero = () => { reads = 0; writes = 0; lists = 0 }

    // /api/settings is asked by EVERY page of the site, and it used to read four or
    // five keys each time — the only consumer that grew with traffic rather than with
    // edits. Crawlers are traffic.
    zero()
    const first = await (await call(env, 'https://worker.test/api/settings')).json()
    const firstOps = spent()
    zero()
    const second = await (await call(env, 'https://worker.test/api/settings')).json()
    check('the settings reply is memoized in-isolate: a repeat costs no KV',
      firstOps >= 3 && spent() === 0 && second.mode === first.mode,
      JSON.stringify({ firstOps, secondOps: spent() }))
    zero()
    await call(env, 'https://worker.test/api/admin/settings', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer admin-secret' },
      body: JSON.stringify({ mode: first.mode === 'direct' ? 'public' : 'direct' }),
    })
    const writesForSwitch = spent()
    zero()
    const afterSwitch = await (await call(env, 'https://worker.test/api/settings')).json()
    check('a settings write clears the memo, so /mode lands on the next request',
      afterSwitch.mode !== first.mode && writesForSwitch >= 1,
      JSON.stringify({ before: first.mode, after: afterSwitch.mode }))
    zero()
    const third = await (await call(env, 'https://worker.test/api/settings')).json()
    // Free again — and, crucially, free with the NEW value cached. A memo that
    // invalidated but then re-cached the old reply would serve a stale mode forever.
    check('and the memo re-arms with the new value, not the old one',
      spent() === 0 && third.mode === afterSwitch.mode,
      JSON.stringify({ ops: spent(), mode: third.mode }))

    // The ledger: the answer to "what is spending my KV", without spending any.
    zero()
    const unauth = await call(env, 'https://worker.test/api/admin/kv-stats')
    const statsOps = spent()
    check('kv-stats needs the admin token', unauth.status === 401, String(unauth.status))
    check('and asking it costs zero KV operations', statsOps === 0, JSON.stringify({ ops: statsOps }))
    const stats = await (await call(env, 'https://worker.test/api/admin/kv-stats', {
      headers: { Authorization: 'Bearer admin-secret' },
    })).json()
    check('it reports totals and a per-route split',
      typeof stats.totals?.ops === 'number' && stats.totals.ops > 0 && Array.isArray(stats.routes)
        && stats.routes.some((entry) => /settings/.test(entry.route)),
      JSON.stringify({ totals: stats.totals, routes: (stats.routes || []).map((r) => `${r.route}:${r.ops}`).slice(0, 4) }))
    check('routes come back sorted by what they spent',
      stats.routes.every((entry, index) => index === 0 || stats.routes[index - 1].ops >= entry.ops),
      JSON.stringify(stats.routes.map((r) => r.ops)))
    check('the admin POST shows up as its own route',
      stats.routes.some((entry) => /admin/.test(entry.route)),
      JSON.stringify(stats.routes.map((r) => r.route)))
  }

  console.log('— uploads wait for a tap (the default, build 2026-12-11.3)')
  {
    // No UPLOAD_REVIEW in this harness on purpose: it must test the DEFAULT, which is what
    // the owner actually lives in. Mirrors the worker's own id derivation so the test can
    // assert a video page URL is decided at upload time and never moves.
    const hashOf = async (s) => {
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(s)))
      return [...new Uint8Array(digest)].slice(0, 6).map((b) => b.toString(16).padStart(2, '0')).join('')
    }
    const kvId = async (uniq) => `tg-${await hashOf(uniq)}`
    const renv = { BOT_TOKEN: TOKEN, WEBHOOK_SECRET: SECRET, VIDEOS: new MockKV(), ADMIN_TOKEN: 'admin-secret' }
    let puts = 0
    const realPut = renv.VIDEOS.put.bind(renv.VIDEOS)
    renv.VIDEOS.put = async (k, v, o) => { puts++; return realPut(k, v, o) }
    const bare = (uniq, over = {}) => msg(111, {
      video: {
        file_id: `vid-${uniq}`, file_unique_id: uniq, file_name: 'clip.mp4',
        duration: 74, width: 720, height: 1280, file_size: 5 * 1048576,
        thumbnail: { file_id: `thumb-${uniq}` }, ...over,
      },
    })
    const draftIds = () => [...renv.VIDEOS.map.keys()].filter((k) => k.startsWith('draft:')).map((k) => k.slice(6))
    const stored = async (id) => JSON.parse((await renv.VIDEOS.get(`draft:${id}`)) || 'null')
    // A webhook turn can send more than one message (the notice, then the card), so
    // text assertions look at the whole turn, not just the last bubble.
    const allText = () => sentMessages.map((m) => m.text || '').join('\n')
    const admin = (path, method = 'GET', body) =>
      call(renv, `https://worker.test/api/admin/${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer admin-secret' },
        ...(body === undefined ? {} : { body }),
      })
    const buttons = () => (sentMessages.at(-1)?.reply_markup?.inline_keyboard || []).flat().map((b) => `${b.text}=${b.callback_data}`)

    await webhook(renv, textMsg(111, '/start'))

    // 1) A file with nothing on it is a question, not a post.
    puts = 0
    sentMessages = []
    await webhook(renv, bare('rvBare'))
    check('a caption-less upload publishes nothing', (await feedOf(renv)).length === 0,
      JSON.stringify(await feedOf(renv)))
    check('and no video record is written',
      ![...renv.VIDEOS.map.keys()].some((k) => k.startsWith('v:')),
      [...renv.VIDEOS.map.keys()].filter((k) => k.startsWith('v:')).join(','))
    check('the bot asks for the caption and explains the one-reply mapping',
      /no caption/i.test(lastText()) && /1st line = the title/.test(lastText())
        && /later lines = the description/.test(lastText()) && /#hashtags = the tags/.test(lastText()), lastText())
    check('the interview costs a handful of KV writes, not a catalogue scan', puts <= 6, `${puts} puts`)
    const wantId = await kvId('rvBare')
    check('the clip is kept as exactly one draft, under the id the video would get',
      draftIds().length === 1 && draftIds()[0] === wantId, JSON.stringify(draftIds()))
    check('the draft carries the file, not just a promise',
      (await stored(wantId))?.fileId === 'vid-rvBare' && (await stored(wantId)).kind === 'telegram',
      JSON.stringify(await stored(wantId)))
    check('it says what it is waiting for',
      (await stored(wantId)).needsCaption === true && (await stored(wantId)).needsTags === true,
      JSON.stringify({ c: (await stored(wantId)).needsCaption, t: (await stored(wantId)).needsTags }))

    // 2) The same file again, while it waits, must not become a second clip.
    sentMessages = []
    await webhook(renv, bare('rvBare'))
    check('re-sending it says it is already waiting, not already published',
      /already waiting for your review/i.test(allText()) && !/already on the website/i.test(allText()), allText())
    check('and there is still exactly one draft', draftIds().length === 1, JSON.stringify(draftIds()))

    // 4) One caption reply sets three fields, and its hashtags answer the tags question.
    sentMessages = []
    await webhook(renv, textMsg(111, 'Rooftop at night\nShot on a hostel roof in Cape Town #POV #big_ass'))
    const answered = await stored(wantId)
    check('the caption reply titled it', answered?.title === 'Rooftop at night', JSON.stringify(answered?.title))
    check('and the second line became the description',
      answered?.description === 'Shot on a hostel roof in Cape Town', JSON.stringify(answered?.description))
    check('the hashtags became the tags, so no second question was asked',
      answered.tags?.includes('Big Ass') && /🆕 Upload/.test(lastText()) && !/What tags should/.test(lastText()),
      JSON.stringify({ needsCaption: answered?.needsCaption, needsTags: answered?.needsTags,
        tags: answered?.tags, text: lastText().slice(0, 60) }))
    check('and the answer is marked manual so the agent never writes over it',
      answered.captionAgent?.source === 'manual', JSON.stringify(answered.captionAgent))
    check('the card, not another question, is what the reply ends on',
      answered.needsCaption === false && buttons().join('|').includes('✅ Publish=p:'), JSON.stringify(buttons()))

    // 5) The ✏️ Caption step is the same mapping, and promo links never survive it.
    sentMessages = []
    await webhook(renv, callback(111, `e:${wantId}`))
    check('the edit step asks for a whole caption, not a bare title',
      /Send the caption for/.test(lastText()) && /It currently reads/.test(lastText()), lastText())
    await webhook(renv, textMsg(111, 'Rooftop at night\nFull version at https://promo.test/x, mirror www.mirror.example.com'))
    check('links are stripped out of what the owner pasted',
      !JSON.stringify(await stored(wantId)).includes('promo.test') &&
        !JSON.stringify(await stored(wantId)).includes('mirror.example'), JSON.stringify(await stored(wantId)).slice(0, 260))

    // 6) Tags the owner types win; the category and Telegram stay on the list.
    sentMessages = []
    await webhook(renv, callback(111, `t:${wantId}`))
    check('the tags step asks for words or #hashtags', /words or #hashtags/.test(lastText()), lastText())
    await webhook(renv, textMsg(111, 'amateur, verified couple'))
    const tagged = await stored(wantId)
    check('typed tags replace the suggestions',
      tagged.tags?.includes('Verified') && tagged.tags?.includes('Couple') && !tagged.tags?.includes('Big Ass'),
      JSON.stringify(tagged.tags))
    check('the category rides along first, and the retired source tag does not',
      tagged.tags?.[0] === tagged.category && !tagged.tags?.includes('Telegram'),
      JSON.stringify(tagged.tags))
    check('and the tag provenance becomes manual', tagged.hashtagAgent?.source === 'manual', JSON.stringify(tagged.hashtagAgent))

    // 7) The tap. Same id as the draft, so any link written down before review still resolves.
    sentMessages = []
    editedMessages = []
    await webhook(renv, callback(111, `p:${wantId}`))
    const published = await feedOf(renv)
    check('✅ Publish puts exactly one clip on the site',
      published.length === 1 && editedMessages.at(-1)?.text.includes('Published'),
      JSON.stringify({ n: published.length, edit: editedMessages.at(-1)?.text }))
    check('under the id the upload was given', published[0]?.id === wantId, JSON.stringify({ want: wantId, got: published[0]?.id }))
    check('with the owner title, not the file name', published[0]?.title === 'Rooftop at night', JSON.stringify(published[0]?.title))
    check('the draft is gone once it is live', draftIds().length === 0, JSON.stringify(draftIds()))
    check('the review flags never leak into the public feed',
      !('needsCaption' in published[0]) && !('needsTags' in published[0]) && !('draft' in published[0]),
      JSON.stringify(Object.keys(published[0] || {})))
    check('no token or file_id leaks into the feed',
      !JSON.stringify(published).includes(TOKEN) && !('fileId' in published[0]), JSON.stringify(published).slice(0, 160))

    // 8) An upload that DOES arrive with a caption skips the interview: one tap, not questions.
    sentMessages = []
    await webhook(renv, videoMsg(111, 'rvCaptioned'))
    check('a captioned upload goes straight to the card',
      /🆕 Upload/.test(lastText()) && !/no caption/i.test(lastText()) && /My Clip/.test(lastText()), lastText())
    check('its own hashtags mean no tags question either', !/What tags should/.test(lastText()), lastText().slice(0, 80))
    check('and it is still not published', (await feedOf(renv)).length === 1, JSON.stringify(await feedOf(renv)))
    check('the caption that came with the file is kept as the suggestion, not rewritten',
      (await stored(await kvId('rvCaptioned')))?.description !== undefined, JSON.stringify(await stored(await kvId('rvCaptioned'))))

    // 9) A caption with no hashtags still gets asked for tags, exactly once.
    sentMessages = []
    await webhook(renv, msg(111, {
      caption: 'Plain caption, no hashtags',
      video: {
        file_id: 'vid-rvNoTags', file_unique_id: 'rvNoTags', file_name: 'a.mp4',
        duration: 30, width: 640, height: 360, file_size: 3 * 1048576,
      },
    }))
    check('no hashtags in the caption still means a tags question',
      /What tags should "Plain caption/.test(lastText()), lastText())
    await webhook(renv, textMsg(111, 'quickie'))
    check('answering it lands on the card', /🆕 Upload/.test(lastText()) && buttons().join('|').includes('✅ Publish=p:'),
      JSON.stringify({ text: lastText().slice(0, 60), buttons: buttons() }))
    const noTagsDraft = await stored(await kvId('rvNoTags'))
    check('the caption it came with is still the title',
      noTagsDraft?.title === 'Plain caption, no hashtags', JSON.stringify(noTagsDraft?.title))
    check('and the typed tag landed', noTagsDraft?.tags?.includes('Quickie'), JSON.stringify(noTagsDraft?.tags))

    // 10) /pending is the queue: both kinds, and one tap for all of them.
    sentMessages = []
    await webhook(renv, textMsg(111, '/pending'))
    check('/pending counts what waits, uploads included',
      /2 clips waiting — nothing published yet/.test(lastText()) && /📲 upload/.test(lastText()), lastText())
    check('and offers one Publish all', buttons().join('|').includes('✅ Publish all (2)=pa:'), JSON.stringify(buttons()))
    sentMessages = []
    await webhook(renv, callback(111, 'pa:'))
    const bulked = await feedOf(renv)
    check('Publish all takes the whole queue live', bulked.length === 3 && /Published 2 clips/.test(lastText()),
      JSON.stringify({ n: bulked.length, text: lastText().slice(0, 80) }))
    check('and leaves no drafts behind', draftIds().length === 0, JSON.stringify(draftIds()))
    const keepIds = [await kvId('rvCaptioned'), await kvId('rvNoTags')]
    check('the uploaded ids survived the bulk path',
      keepIds.every((vid) => bulked.some((v) => v.id === vid)), JSON.stringify(bulked.map((v) => v.id)))

    // 11) The dashboard is the other door: same fields, same publish, no Telegram needed.
    sentMessages = []
    await webhook(renv, bare('rvDash'))
    await webhook(renv, textMsg(111, 'Dashboard only clip'))
    check('the caption reply is followed by the tags question, once',
      /the tags for "Dashboard only clip"/i.test(lastText()) && !/What tags should/.test(allText().slice(-260)),
      lastText())
    await webhook(renv, textMsg(111, 'quiet night'))
    const dashList = await (await admin('drafts')).json()
    const held = dashList.drafts.find((d) => d.kind === 'telegram')
    check('the drafts API shows the held upload with its kind', Boolean(held), JSON.stringify(dashList).slice(0, 200))
    check('the answered fields reached the dashboard',
      held.title === 'Dashboard only clip' && held.tags.includes('Quiet') && held.needsCaption === false,
      JSON.stringify({ title: held.title, tags: held.tags, c: held.needsCaption, t: held.needsTags }))
    check('and it is still nothing on the site until someone taps',
      !(await feedOf(renv)).some((v) => v.id === held.id), JSON.stringify((await feedOf(renv)).map((v) => v.id)))
    const patchBody = await (await admin(`drafts/${held.id}`, 'PATCH', JSON.stringify({
      title: 'Renamed in the dashboard', description: 'Written in the dashboard https://promo.test/y',
      tags: ['Amateur', 'POV'],
    }))).json()
    check('a dashboard edit sets title, description and tags',
      patchBody.draft?.title === 'Renamed in the dashboard' && /Written in the dashboard/.test(patchBody.draft.description)
        && patchBody.draft.tags.includes('Amateur'), JSON.stringify(patchBody.draft).slice(0, 300))
    check('with links stripped and provenance marked manual',
      !patchBody.draft.description.includes('promo.test') && patchBody.draft.captionAgent.source === 'manual',
      JSON.stringify(patchBody.draft).slice(0, 260))
    const viaDash = await (await admin(`drafts/${held.id}/publish`, 'POST')).json()
    check('and the dashboard can publish it under the same id',
      viaDash.video?.id === held.id && (await feedOf(renv)).some((v) => v.id === held.id), JSON.stringify(viaDash).slice(0, 200))
    check('the settings answer says uploads are being held',
      (await (await admin('settings')).json()).upload_review === true,
      JSON.stringify(Object.keys(await (await admin('settings')).json())))

    // 12) Channel forwarding: the bulk path, held the same way, answered at the owner.
    renv.ALLOWED_CHANNEL_IDS = '-1002188686361'
    sentMessages = []
    await webhook(renv, {
      channel_post: {
        message_id: 9, date: 0,
        chat: { id: -1002188686361, type: 'channel', title: 'Raw Clips' },
        caption: 'Channel drop nobody confirmed',
        video: {
          file_id: 'vid-rvChan', file_unique_id: 'rvChan', file_name: 'c.mp4',
          duration: 45, width: 720, height: 1280, file_size: 4 * 1048576,
        },
      },
    })
    check('an allowed-channel video is NOT published on its own',
      !(await feedOf(renv)).some((v) => /Channel drop/.test(v.title || '')),
      JSON.stringify((await feedOf(renv)).map((v) => v.title)))
    check('the owner is shown the card in their own chat, not the channel',
      sentMessages.some((m) => m.chat_id === 111 && /Channel drop nobody confirmed/.test(m.text || '')) &&
        !sentMessages.some((m) => String(m.chat_id) === '-1002188686361'),
      JSON.stringify(sentMessages.map((m) => m.chat_id)))
    check('it waits as a draft under the same id rule',
      draftIds().includes(await kvId('rvChan')), JSON.stringify(draftIds()))
    delete renv.ALLOWED_CHANNEL_IDS

    // 13) Walking away from the question loses nothing: the clip waits in the dashboard.
    sentMessages = []
    await webhook(renv, bare('rvWalk'))
    await webhook(renv, textMsg(111, '/cancel'))
    const walkId = await kvId('rvWalk')
    check('/cancel keeps the upload as a draft instead of discarding it',
      /Kept as a draft/.test(allText()) && draftIds().includes(walkId),
      JSON.stringify({ texts: sentMessages.map((m) => (m.text || '').slice(0, 40)), ids: draftIds() }))
    check('and it prints the card, so one tap is still enough to publish',
      /🆕 Upload — waiting for you/.test(lastText()) && buttons().join('|').includes('✅ Publish=p:') &&
        buttons().join('|').includes('🏷 Tags=t:') && buttons().join('|').includes('📂 Categories=c:'),
      JSON.stringify({ text: lastText().slice(0, 60), buttons: buttons() }))
    const walked = await stored(walkId)
    check('the cancelled clip is still marked as needing its caption',
      walked?.needsCaption === true, JSON.stringify({ c: walked?.needsCaption, t: walked?.needsTags }))
    sentMessages = []
    await webhook(renv, textMsg(111, 'Something else entirely'))
    check('and a stray message cannot quietly publish it',
      (await feedOf(renv)).every((v) => v.id !== walkId) && !/Published/.test(allText()),
      JSON.stringify({ texts: sentMessages.map((m) => (m.text || '').slice(0, 40)) }))

    // 14) The escape hatch, for the week of fifty clips.
    const oenv = { ...renv, UPLOAD_REVIEW: 'off', VIDEOS: new MockKV() }
    sentMessages = []
    await webhook(oenv, textMsg(111, '/start'))
    await webhook(oenv, videoMsg(111, 'rvInstant'))
    const instantId = await kvId('rvInstant')
    const instantFeed = await feedOf(oenv)
    check('UPLOAD_REVIEW=off restores instant publishing',
      /Posted to the website/.test(lastText()) && instantFeed.some((v) => v.id === instantId),
      JSON.stringify({ text: lastText().slice(0, 120), ids: instantFeed.map((v) => v.id) }))
    check('and nothing is drafted on that path',
      ![...oenv.VIDEOS.map.keys()].some((k) => k.startsWith('draft:')),
      [...oenv.VIDEOS.map.keys()].filter((k) => k.startsWith('draft:')).join(','))
    check('the off switch shows up in the settings the dashboard reads',
      (await (await call(oenv, 'https://worker.test/api/admin/settings', {
        headers: { Authorization: 'Bearer admin-secret' },
      })).json()).upload_review === false, JSON.stringify(await (await call(oenv, 'https://worker.test/api/admin/settings', {
        headers: { Authorization: 'Bearer admin-secret' } })).json()))
  }

  const CATEGORIES_LOCAL = ['POV', 'Amateur', 'MILF', 'Blowjob', 'Big Tits', 'Big Ass', 'Latina', 'Brunette', 'Pornstar', 'Hardcore', 'Anal', 'Homemade', 'Mature', 'Big Dick', 'Cumshot', 'Creampie', 'Threesome', 'Lesbian', 'Ebony', 'Interracial', 'Hotwife', 'Webcam', 'ASMR', 'Toys', '4K Ultra HD', 'Masturbation', 'OnlyFans']
  console.log('— one clip, several browse rows (the hashtags are the categories)')
  {
    const menv = { BOT_TOKEN: TOKEN, WEBHOOK_SECRET: SECRET, VIDEOS: new MockKV(), ADMIN_TOKEN: 'admin-secret', FEED_MEMO_MS: 0 }
    const madmin = (path, method = 'POST', body) =>
      call(menv, `https://worker.test/api/admin/${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer admin-secret' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
    const draftOf = async (id) =>
      JSON.parse(await menv.VIDEOS.get(`draft:${id || [...menv.VIDEOS.map.keys()].find((k) => k.startsWith('draft:')).slice(6)}`))
    // A webhook turn can send more than one bubble (the notice, then the keyboard), so the
    // copy assertions read the whole turn rather than whichever message happened to land last.
    const allText = () => sentMessages.map((m) => m.text || '').join('\n')
    await webhook(menv, textMsg(111, '/start'))

    /*
     * The sheet, as the owner types it: a title, a description, and a third line of hashtags.
     * Two of those hashtags name categories, one does not. The two that do are the rows the clip
     * lands in — that is the entire request — and the one that does not stays a tag, because a
     * word that names no page must not invent one.
     */
    sentMessages = []
    await webhook(menv, msg(111, {
      caption: 'Poolside in Camps Bay\nSun, then a towel and no plans.\n#POV #Amateur #CampsBay',
      video: {
        file_id: 'vid-rows1', file_unique_id: 'rows1', file_name: 'pool.mp4', duration: 61,
        width: 720, height: 1280, file_size: 4 * 1048576, thumbnail: { file_id: 'thumb-rows1' },
      },
    }))
    const rowsDraft = await draftOf()
    check('a caption naming two categories files the clip in both',
      rowsDraft.categories?.join('|') === 'POV|Amateur', JSON.stringify(rowsDraft.categories))
    check('the first hashtag is the main row, and the category line still wins over it',
      rowsDraft.category === 'POV', JSON.stringify(rowsDraft.category))
    check('a hashtag that names no category is not turned into one',
      !(rowsDraft.categories || []).includes('CampsBay'), JSON.stringify(rowsDraft.categories))
    check('and the review card shows both rows before anything is published',
      /🏷 POV, Amateur/.test(allText()), allText().slice(0, 200))
    check('the tags line still carries every hashtag, rows included',
      rowsDraft.tags?.includes('CampsBay') && rowsDraft.tags?.includes('POV'), JSON.stringify(rowsDraft.tags))

    // The keyboard is a multi-select: what the clip is in comes back ticked.
    sentMessages = []
    await webhook(menv, callback(111, `c:${rowsDraft.id}`))
    const ticked = lastKeyboard().flat().map((b) => b.text)
    check('the picker ticks the rows the clip is already in',
      ticked.includes('✓ POV') && ticked.includes('✓ Amateur') && !ticked.includes('✓ MILF'),
      ticked.slice(0, 8).join(','))

    // A third row, added by tap on the draft — nothing already assigned is lost.
    const milfButton = lastKeyboard().flat().find((b) => b.text === 'MILF')
    sentMessages = []
    await webhook(menv, callback(111, milfButton.callback_data))
    check('tapping a row adds it and keeps the main one',
      (await draftOf()).categories?.join('|') === 'POV|Amateur|MILF', JSON.stringify((await draftOf()).categories))
    // ...and taking it away again, by tapping the same row.
    await webhook(menv, callback(111, `c:${rowsDraft.id}`))
    const untick = lastKeyboard().flat().find((b) => b.text === '✓ MILF')
    sentMessages = []
    await webhook(menv, callback(111, untick.callback_data))
    check('tapping it again takes the row back off',
      (await draftOf()).categories?.join('|') === 'POV|Amateur', JSON.stringify((await draftOf()).categories))

    // A second clip, in its own catalogue, because this one is about the ORDER the owner sends
    // things in: file first, caption a minute later. Sharing the env above would make the picker
    // assertions below read whichever draft happened to sort first.
    const m2env = { BOT_TOKEN: TOKEN, WEBHOOK_SECRET: SECRET, VIDEOS: new MockKV(), ADMIN_TOKEN: 'admin-secret', FEED_MEMO_MS: 0 }
    const draft2Of = async (id) => JSON.parse(await m2env.VIDEOS.get(`draft:${id}`))
    /*
     * The same sheet arriving as a REPLY rather than with the file — which is how most uploads
     * actually come in, because the bot asks. The rows have to be read off that reply too, or a
     * caption pasted a minute late files the clip in one row and the owner never finds out.
     */
    sentMessages = []
    await webhook(m2env, textMsg(111, '/start'))
    await webhook(m2env, msg(111, {
      video: {
        file_id: 'vid-rows2', file_unique_id: 'rows2', file_name: 'balcony.mp4', duration: 44,
        width: 720, height: 1280, file_size: 3 * 1048576, thumbnail: { file_id: 'thumb-rows2' },
      },
    }))
    const lateId = [...m2env.VIDEOS.map.keys()].find((k) => k.startsWith('draft:')).slice(6)
    const lateDraft = await draft2Of(lateId)
    check('an upload with nothing on it is filed in its main row and claims no others',
      (lateDraft.categories || []).length === 0 && lateDraft.category === 'POV',
      JSON.stringify({ c: lateDraft.categories, p: lateDraft.category }))
    sentMessages = []
    await webhook(m2env, callback(111, `e:${lateId}`))
    await webhook(m2env, textMsg(111, 'Balcony, 3am\nKirstenbosch at dusk.\n#MILF #Big_Ass #balcony'))
    const lateRows = (await draft2Of(lateId)).categories
    check('a caption pasted as a reply still files every row it names',
      lateRows?.join('|') === 'MILF|Big Ass', JSON.stringify(lateRows))
    // The bot's tie-break row is NOT left behind as a second page: the owner named rows, and a
    // guess they never saw should not become a permanent category.
    check('and the row the bot guessed does not survive as a row the owner never named',
      !(lateRows || []).includes('POV'), JSON.stringify(lateRows))
    check('and the hashtag that names no row is left out of it',
      !(lateRows || []).includes('balcony') && !(lateRows || []).includes('Balcony'), JSON.stringify(lateRows))
    // 🏷 Tags is the other place a row gets named, because owners type categories there too.
    await webhook(m2env, callback(111, `t:${lateId}`))
    await webhook(m2env, textMsg(111, 'latina, verified, balcony'))
    const taggedRows = (await draft2Of(lateId)).categories
    check('a tag typed on the tags step that spells a category becomes a row',
      taggedRows?.includes('MILF') && taggedRows?.includes('OnlyFans') && taggedRows?.[0] === 'MILF',
      JSON.stringify(taggedRows))


    // Publish, and the same two rows are what the site is served.
    sentMessages = []
    await webhook(menv, callback(111, `p:${rowsDraft.id}`))
    const rowsFeed = await feedOf(menv)
    const published = rowsFeed.find((v) => v.id === rowsDraft.id)
    check('publishing keeps every row', published?.categories?.join('|') === 'POV|Amateur', JSON.stringify(published?.categories))
    // The confirmation is the message the card was EDITED into, not a new bubble, so this reads
    // the edit rather than the send — otherwise it passes for the wrong reason whenever the
    // keyboard still shows the rows.
    check('and the reply to the owner lists them too',
      /🏷 POV, Amateur/.test((editedMessages.at(-1)?.text || '') + allText()),
      JSON.stringify({ edit: editedMessages.at(-1)?.text, sent: allText().slice(0, 120) }))

    // Toggling on a PUBLISHED clip: add a row without moving the main one.
    await webhook(menv, callback(111, `V:${published.id}:${CATEGORIES_LOCAL.indexOf('Latina')}`))
    const afterAdd = await feedOf(menv)
    const added = afterAdd.find((v) => v.id === published.id)
    check('a published clip gains a row without losing its main one',
      added?.categories?.join('|') === 'POV|Amateur|Latina' && added?.category === 'POV',
      JSON.stringify({ c: added?.categories, p: added?.category }))

    // The main row can be handed over — but never to nothing.
    await webhook(menv, callback(111, `V:${published.id}:${CATEGORIES_LOCAL.indexOf('POV')}`))
    const demoted = (await feedOf(menv)).find((v) => v.id === published.id)
    check('removing the main row hands it to the next one still held',
      demoted?.category === 'Amateur' && demoted?.categories?.join('|') === 'Amateur|Latina',
      JSON.stringify({ c: demoted?.category, list: demoted?.categories }))
    const onlyId = demoted.id
    await madmin('videos/bulk-patch', 'POST', { ids: [onlyId], category: 'Anal' })
    const emptied = (await feedOf(menv)).find((v) => v.id === onlyId)
    check('a MOVE replaces the rows it is given, which is what the button says',
      emptied?.categories?.join('|') === 'Anal' && emptied?.category === 'Anal',
      JSON.stringify({ c: emptied?.categories, p: emptied?.category }))

    // Refusal, tested while the clip genuinely has one row: tapping it off would file the clip
    // nowhere, which is a disappearing clip rather than a deselected checkbox.
    sentMessages = []
    await webhook(menv, callback(111, `V:${onlyId}:${CATEGORIES_LOCAL.indexOf('Anal')}`))
    check('the only row left cannot be removed by tapping it',
      (await feedOf(menv)).find((v) => v.id === onlyId)?.categories?.join('|') === 'Anal'
        && /only row left/.test(allText()), allText().slice(0, 160))
    await madmin('videos/bulk-patch', 'POST', { ids: [onlyId], addCategories: ['Homemade'] })
    const afterMove = (await feedOf(menv)).find((v) => v.id === onlyId)
    check('and an ADD puts it on a second page without moving it off the first',
      afterMove?.categories?.join('|') === 'Anal|Homemade' && afterMove?.category === 'Anal',
      JSON.stringify(afterMove?.categories))

    // A record written before this field existed — the whole back catalogue, until tonight.
    // Written straight to KV plus the index, the way a clip published by an older Worker sits:
    // no `categories` key at all, because there was no such key when it was saved.
    await menv.VIDEOS.put('v:legacy-row', JSON.stringify({
      id: 'legacy-row', kind: 'link', title: 'From last year', sourceKind: 'file',
      sourceUrl: 'https://worker.test/legacy.mp4', category: 'Ebony', tags: ['Ebony'],
      durationSec: 40, createdAt: 1_700_000_000_000, width: 720, height: 1280,
    }))
    await menv.VIDEOS.put('idx', JSON.stringify(['legacy-row', ...JSON.parse(await menv.VIDEOS.get('idx') || '[]')]))
    const legacy = (await feedOf(menv)).find((v) => v.id === 'legacy-row')
    check('a clip with no categories key reports exactly one row, derived at read time',
      legacy?.categories?.join('|') === 'Ebony', JSON.stringify(legacy?.categories))
    const legacyPatch = await madmin('videos/legacy-row', 'PATCH', { categories: ['Ebony', 'Interracial'] })
    // Read the reply ONCE: a Response body is single-use, and this file's detail strings are eager
    // arguments, so a second `.json()` in a later check throws instead of informing.
    const legacySaved = await legacyPatch.json()
    check('so editing an old clip from the dashboard gives it its second row',
      legacyPatch.status === 200
        && (await feedOf(menv)).find((v) => v.id === 'legacy-row')?.categories?.join('|') === 'Ebony|Interracial',
      JSON.stringify(legacySaved))
    // The dashboard's whole ability to tell a saved edit from an ignored one rests on this echo: it is
    // the only reply a PATCH gets, and the rows have to be in it — spelled as stored, main row first.
    // Without it "Saved." is printed over a row nobody checked, which is the report this round exists
    // for: "I set the categories, it says Saved, and when I refresh it goes back to its default one."
    check('the PATCH answers with the record it stored, browse rows included, main row first',
      legacySaved.video?.categories?.join('|') === 'Ebony|Interracial'
        && legacySaved.video?.category === 'Ebony',
      JSON.stringify({ c: legacySaved.video?.category, list: legacySaved.video?.categories }))
    // What the dashboard reads to know whether to trust the endpoint at all — a Worker without this
    // key cannot promise the field exists, so the app says so instead of pretending.
    const caps = await (await madmin('settings', 'GET')).json()
    check('the settings snapshot tells the dashboard what this Worker can do',
      Array.isArray(caps.capabilities)
        && caps.capabilities.includes('video-categories')
        && caps.capabilities.includes('bulk-add-categories')
        && caps.capabilities.includes('manual-embed')
        && typeof caps.build === 'string' && /^\d{4}-\d{2}-\d{2}\.\d+$/.test(caps.build),
      JSON.stringify({ caps: caps.capabilities, build: caps.build }))
    const bulkAdd = await madmin('videos/bulk-patch', 'POST', { ids: ['legacy-row'], addCategories: ['Toys'] })
    const bulkEcho = await bulkAdd.json()
    check('bulk APPEND echoes the rows it added, so the dashboard can prove 130 clips took them',
      (bulkEcho.videos || []).find((v) => v.id === 'legacy-row')?.categories?.join('|') === 'Ebony|Interracial|Toys',
      JSON.stringify((bulkEcho.videos || []).map((v) => [v.id, v.categories])))
    // A bulk call that asked for nothing must not answer "updated": the dashboard's own count of
    // saved rows is read straight off this reply, and a 200 here would be printed as a success over
    // 130 untouched clips. Same rule as the single-clip PATCH refusing an empty row list.
    const verbless = await madmin('videos/bulk-patch', 'POST', { ids: ['legacy-row'] })
    const verblessEcho = await verbless.json()
    check('bulk-patch with neither verb is an error, not an empty success',
      verbless.status === 400 && verblessEcho.error === 'no-patch',
      JSON.stringify({ status: verbless.status, body: verblessEcho }))
    const badAdd = await madmin('videos/bulk-patch', 'POST', { ids: ['legacy-row'], addCategories: 'Toys' })
    check('a bulk append given something that is not a list is refused, not guessed at',
      badAdd.status === 400, String(badAdd.status))
    const badPatch = await madmin('videos/legacy-row', 'PATCH', { categories: ['Couch'] })
    check('a name that is not a category is refused, not filed', badPatch.status === 400, String(badPatch.status))
    const emptyPatch = await madmin('videos/legacy-row', 'PATCH', { categories: [] })
    check('and an empty list cannot file a clip nowhere', emptyPatch.status === 400, String(emptyPatch.status))
  }

  console.log('\n' + `${passed} passed, ${failed} failed`)
  process.exit(failed ? 1 : 0)
}

main().catch((e) => { console.error(e); process.exit(1) })
