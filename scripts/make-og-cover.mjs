#!/usr/bin/env node
/**
 * Rasterise `scripts/og-cover.svg` into `public/og-cover.jpg`.
 *
 *   npm run og-cover
 *
 * That SVG is the card a chat app shows for the home page (see the comment in
 * `scripts/prerender.mjs`: the site card only advertises an image when the file
 * exists, and until now it never did). The design and the reasons for it live in
 * `scripts/og-cover-svg.py`, which regenerates the SVG from the site's own
 * Inter font with the type outlined — so this step needs no font on the host and
 * no network: SVG in, JPEG out.
 *
 * What this file is responsible for:
 *
 *   1. exact 1200×630 output (the ratio chat apps reserve for a large card),
 *   2. a byte budget, by searching JPEG quality downward from 90 — the same
 *      ceiling `scripts/preview-card.mjs` holds its own cards to (220 KB),
 *      because crawlers fetch this file for every shared link,
 *   3. refusing to write something that would make `og:image` a lie: if the
 *      result is not 1200×630, or is over budget, or is suspiciously flat, the
 *      build fails instead of shipping a broken card.
 *
 * It writes into `public/`, deliberately: the file must be in the repository so
 * a build on a host without the dev toolchain (or without `sharp` at all) still
 * ships the card. Regenerate it when the brand or the tagline changes.
 */
import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..')
const SVG = join(HERE, 'og-cover.svg')
const OUT = join(ROOT, 'public', 'og-cover.jpg')
const WIDTH = 1200
const HEIGHT = 630
/** The preview-card budget. Small: every shared link refetches this. */
const MAX_BYTES = 220_000

let sharp
try {
  sharp = (await import('sharp')).default
} catch {
  console.error(
    'sharp is not installed, so the card cannot be rasterised.\n' +
      '  npm install --no-save sharp   # then re-run: npm run og-cover\n' +
      'The committed public/og-cover.jpg is unchanged, so builds keep working.',
  )
  process.exit(1)
}

if (!existsSync(SVG)) {
  console.error('scripts/og-cover.svg is missing. Regenerate it first:\n  python3 scripts/og-cover-svg.py')
  process.exit(1)
}
if (!existsSync(join(ROOT, 'node_modules/@fontsource-variable/inter'))) {
  console.warn('note: @fontsource-variable/inter is absent — if you meant to redraw the SVG too, run `npm install` first.')
}

const source = await readFile(SVG)
const canvas = sharp(source, { density: 300 }).resize(WIDTH, HEIGHT, { fit: 'cover', position: 'centre' })

// Quality search: the smallest quality that still looks clean is not knowable
// without a viewer, but the largest that fits the budget is, and a flat vector
// card at 90 is usually ~60 KB anyway.
let best = null
for (const quality of [92, 88, 84, 80, 76, 70, 64, 56, 48]) {
  // 4:4:4 is not a luxury here. This card is thin bright strokes on a dark field,
  // and JPEG's default 4:2:0 throws away half the chroma resolution in both axes —
  // which draws a visible seam straight through a letter (the "e" of the wordmark
  // arrives with a line down its middle). Keeping full chroma costs ~15 kB on a
  // 60 kB file that sits inside a 220 kB budget; a corrupted wordmark costs the card.
  const buffer = await canvas.clone().jpeg({ quality, mozjpeg: true, chromaSubsampling: '4:4:4' }).toBuffer()
  best = { quality, buffer }
  if (buffer.length <= MAX_BYTES) break
}

const meta = await sharp(best.buffer).metadata()
if (meta.width !== WIDTH || meta.height !== HEIGHT) {
  throw new Error(`card came out ${meta.width}×${meta.height}, not ${WIDTH}×${HEIGHT}`)
}
if (best.buffer.length > MAX_BYTES) {
  throw new Error(`card is ${(best.buffer.length / 1000).toFixed(0)} KB, over the ${MAX_BYTES / 1000} KB budget`)
}

// A card that is one flat colour means the SVG failed to draw (the usual cause
// is text that could not be outlined): catch it here, not in Search Console.
const stats = await sharp(best.buffer).stats()
const spread = stats.channels.reduce((sum, c) => sum + (c.max - c.min), 0)
if (spread < 40) {
  throw new Error('rasterised card is essentially blank (channel spread %s) — the SVG did not draw', spread)
}

await writeFile(OUT, best.buffer)
const kb = (best.buffer.length / 1000).toFixed(1)
console.log(
  `✓ public/og-cover.jpg — ${meta.width}×${meta.height}, ${kb} kB at quality ${best.quality} ` +
    `(budget ${MAX_BYTES / 1000} kB)`,
)
console.log('  the build advertises it automatically: scripts/prerender.mjs adds og:image,')
console.log('  twitter:image and the matching dimensions the moment the file exists.')
