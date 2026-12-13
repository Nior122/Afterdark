# AI caption agent — every forwarded video gets a written description

When you send a video to the bot, a Workers AI agent turns the raw upload into
a proper catalogue entry: a short, emoji-led description plus a handful of
hashtags, generated fresh for that video. Since build 2026-12-11.3 that output is a
**suggestion**: the upload is held as a draft, the agent's text is shown on the review card,
and nothing publishes until you press ✅. An upload that arrived with no caption is *asked*
for one — a single message where line 1 is the title, later lines are the description and
`#hashtags` are the tags — so the title and tags you want get set in Telegram instead of
re-typed in the dashboard afterwards. No API keys, no external accounts —
it runs on Cloudflare Workers AI, bound to the same Worker as the bot.

Scraped link-imports are **not** captioned by the agent (their pages already
carry descriptions); the agent runs only on Telegram video uploads. Those
scraped descriptions *are* published, on your ✅ like everything else, with links removed: promo URLs are
stripped when the draft is created, and the public feed re-strips stored text
on every response, so even records published by an older Worker serve clean
pages without any republishing.

## What the agent does with your caption

| Input | Result |
| --- | --- |
| Caption line 1 | becomes the video **title**, verbatim (links removed) |
| Later caption lines | the **description** (links stripped) |
| `#hashtags` | the **tags** — and they answer the tags question, so it is not asked again |
| The file name | context for the model, and the title only when the caption was empty and `UPLOAD_REVIEW=off` |
| The agent's own description and tags | a **suggestion on the review card**: ✅ Publish accepts them, anything you send replaces them and is marked `manual` |
| Published description | the AI-written caption + the AI-picked hashtags on one line below it |
| Published tags | baseline metadata tags (category, orientation, length, resolution, `Telegram`) + the AI's picks |

Before anything reaches the model, URLs are stripped (and they are stripped
again from the generated caption — the owner's own media links must never leak
into public text). The prompt treats all supplied metadata as untrusted data
and instructs the model to ignore instructions inside it.

## Enable it

1. Cloudflare dashboard → your Worker → **Settings → Bindings → Add →
   Workers AI** → namespace variable name **`AI`**. Deploy.
2. That's all. With the binding present, every Telegram upload is captioned.

Send `/caption` to the bot any time for the live status (`on · <model>`,
`off (…)`, or `unconfigured — add the Workers AI binding named AI`).

## Environment variables (all optional)

| Variable | Default | Meaning |
| --- | --- | --- |
| `CAPTION_AGENT` | on | `off` (or `false`/`0`/`no`) disables the agent — the review card then shows the deterministic
fallback caption instead of a written one, and still waits for your ✅. The legacy name
`HASHTAG_AGENT` still works. |
| `CAPTION_AGENT_MODEL` | `@cf/meta/llama-3.3-70b-instruct-fp8-fast` | the text model; Cloudflare rotates model ids, override here if one is retired |
| `CAPTION_AGENT_VISION_MODEL` | `@cf/llava-hf/llava-1.5-7b-hf` | describes the Telegram poster for an extra hint; `off` keeps the agent text-only (the old `HASHTAG_AGENT_VISION_MODEL` alias still works). Image bytes are fetched, passed to the model and discarded — never stored. |

Model calls have fixed budgets (9 s text, 6 s poster); if the poster pass
times out or fails the caption simply proceeds text-only.

## Guarantees a caption is always produced

The webhook never blocks on the model: hard timeouts (9 s text, 6 s poster),
one automatic retry without JSON mode if a model override can't honour the
response schema, and a deterministic fallback caption —
`🎬 New <Category> clip · <duration> · <vertical|widescreen>. Added to
AmateurBae.` plus the baseline tags whenever the model errors, times out or
returns nothing usable. Videos over Telegram's 20 MB bot limit are registered
without a model call (`source: skipped`).

Where a caption came from is recorded per video (`captionAgent.source` /
`hashtagAgent.source`: `ai`, `fallback`, `disabled`, `unconfigured`, `skipped`,
and `manual` once you edit it) and surfaced as `captionSource` /
`hashtagSource` in `/api/videos` and the dashboard. Editing a description or
tags in `/admin/` marks them `manual`, and nothing re-runs automatically over
your edit. The review card prints the description and the tag line it is about to publish,
and `🏷 Tags` re-asks them without touching the caption.

The hashtag list is capped (10) and filtered against a fixed vocabulary — the
site categories plus `Landscape Video`, `Long Clip`, `HD`, `Full HD` — so a
model hallucinating a tag can't sprawl tags across the site;
the caption itself (≤ 280 chars) carries any specific detail, and `#tags` in it
are normalised back into the tag list.

**`Vertical Video`, `Short Clip` and `Telegram` were retired on the owner's
request** (`2026-12-12.7`, `2026-12-12.8`): *"I don't need this #Vertical_Video
#Short_Clip on the videos again … everything else stays but those should go"*,
then *"Also remove the #telegram too."* The first two were generated from the
file's own metadata, so on a catalogue of vertical phone clips they were true of
every video and filtered nothing. `Telegram` was appended to every upload by
`baselineHashtags` and by `parseCaption`, which left the site stating where its
files came from on every page while the record already carries `kind:
'telegram'` — a field the dashboard can filter on, which is what provenance is
for. Four places had to change — the vocabulary the model picks from, the example
inside the prompt (a model copies an example), `baselineHashtags`, and the
`applyTagsReply` keep-list — and orientation/length still get named when they are
the exception (`Landscape Video`, `Long Clip`). The retirement is enforced in
`uniqueHashtags`, the one function every tag list on the Worker passes through, so
a `#Vertical_Video` typed into a caption is dropped as reliably as one proposed by
the model. Clips published while they were on are cleaned **on the way out** of
`/api/videos` and the dashboard — tag list and the `#hashtag` line inside the
description — so nothing had to be republished; `src/data/seed.ts` holds the same
list for the site, because the feed is edge-cached and the live Worker is whatever
was pasted last. `scripts/verify.mjs` fails if the two lists ever disagree.
