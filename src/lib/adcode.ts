/**
 * What a pasted ad snippet will actually DO once it is in the page.
 *
 * The Ads tab pastes this next to each textarea, because the failure it describes is
 * invisible everywhere else: the slot switch reads ON, the code looks saved, the network's
 * dashboard says "no fill", and the real reason is that what got pasted cannot run. Three
 * shapes cause nearly all of it —
 *
 *   raw-js  the JavaScript half of a network tag (`atOptions = { … };`) pasted without its
 *           `<script>` wrapper. `innerHTML` turns it into a text node: it shows as words
 *           (or nothing, in a centred box) and never executes.
 *   inert   markup with no executable or clickable element in it — an empty `<div>`, or a
 *           `<script></script>` whose body is blank. A reserved gap where an ad was meant
 *           to be, and no request ever leaves the page.
 *   text    a bare URL. Same as inert, but the owner believes they pasted a banner.
 *
 * `live` is the only state that can serve: a script with a `src`, a non-empty inline
 * script, an iframe, an image, or a link.
 *
 * MIRRORS `describeAdCode()` in worker/worker.js, which answers the same question for
 * `/ads` in the bot from the stored value instead of the draft. The worker cannot import
 * from src/, so `scripts/verify.mjs` runs both against one set of vectors and fails the
 * build if they ever disagree — the owner must not get "this will serve" from the panel and
 * "nothing is saved" from the bot.
 */
export interface AdCodeVerdict {
  /** Anything at all was pasted, including whitespace-only. */
  filled: boolean
  /** Will a visitor's page fetch, run, show or click something. */
  runs: boolean
  kind: 'empty' | 'raw-js' | 'text' | 'inert' | 'live'
  chars: number
  scripts: number
  iframes: number
  links: number
  note: string
}

export function describeAdCode(code: string): AdCodeVerdict {
  const text = String(code || '')
  const trimmed = text.trim()
  if (!trimmed) {
    return { filled: false, runs: false, kind: 'empty', chars: text.length, scripts: 0, iframes: 0, links: 0, note: 'no code saved' }
  }
  // Tag counts written out as literals, with no helper function: scripts/verify.mjs lifts
  // this body into `new Function` and runs it against worker/worker.js's copy, and a single
  // TypeScript annotation anywhere inside it would make that gate throw instead of compare.
  const scripts = (trimmed.match(/<\s*script\b/gi) || []).length
  const scriptSrc = (trimmed.match(/<\s*script\b[^>]*?\bsrc\s*=/gi) || []).length
  const inlineBodies = [...trimmed.matchAll(/<\s*script\b[^>]*?>([\s\S]*?)<\s*\/\s*script\s*>/gi)]
    .filter((match) => match[1].trim()).length
  const iframes = (trimmed.match(/<\s*iframe\b/gi) || []).length
  const imgs = (trimmed.match(/<\s*img\b/gi) || []).length
  const links = (trimmed.match(/<\s*a\b/gi) || []).length
  const embeds = (trimmed.match(/<\s*embed\b/gi) || []).length
  const runs = scriptSrc > 0 || inlineBodies > 0 || iframes > 0 || imgs > 0 || embeds > 0 || links > 0
  const parts = { scripts, iframes, links }
  if (!/<[a-z!/]/i.test(trimmed)) {
    const looksLikeJs = /[;={}]|\bvar\b|\bfunction\b|atOptions/i.test(trimmed)
    return {
      filled: true, runs: false, kind: looksLikeJs ? 'raw-js' : 'text', chars: trimmed.length, ...parts,
      note: looksLikeJs
        ? 'plain JavaScript with no <script> wrapper — the page will show it as text, not run it. Paste the network’s WHOLE snippet, including its <script src="…"> loader line.'
        : 'no HTML tag in here — nothing to render',
    }
  }
  if (!runs) {
    return { filled: true, runs: false, kind: 'inert', chars: trimmed.length, ...parts, note: 'markup only, no script/iframe/img/link — an empty box, no request' }
  }
  const what = [
    scriptSrc ? `${scriptSrc} script${inlineBodies ? ` (+${inlineBodies} inline)` : ''}` : inlineBodies ? `${inlineBodies} inline script${inlineBodies > 1 ? 's' : ''}` : '',
    iframes ? `${iframes} iframe${iframes > 1 ? 's' : ''}` : '',
    imgs ? `${imgs} image${imgs > 1 ? 's' : ''}` : '',
    links ? `${links} link${links > 1 ? 's' : ''}` : '',
  ].filter(Boolean)
  return { filled: true, runs: true, kind: 'live', chars: trimmed.length, ...parts, note: what.join(', ') }
}
