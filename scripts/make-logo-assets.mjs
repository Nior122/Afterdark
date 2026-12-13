#!/usr/bin/env node
/**
 * Cut the brand assets out of the master logo.
 *
 *   node scripts/make-logo-assets.mjs      (dev only; needs `npm install --no-save sharp`)
 *
 * `scripts/brand/amateurbae-logo.png` is the owner's artwork, unmodified: the silhouette, the
 * "AmateurBae.com" wordmark, and a transparent background. The site needs four things from it, and
 * each one is derived here rather than hand-saved, because the numbers below are the whole design:
 *
 *   public/logo.png            the full banner, for the header and the age gate
 *   public/logo-mark.png       the figure alone, for a header that is too narrow for a banner
 *   public/favicon-32.png      the figure on a black tile, for the browser tab
 *   public/apple-touch-icon.png  the same, 180px, for an iPhone home screen
 *
 * Why a black tile is baked into the icons but not into the PNGs: the artwork is white and magenta
 * on transparency, so it needs a dark field to read at all (the site follows the visitor's OS theme
 * and a light-mode header is white). In the app the plate is CSS — it can then match the header's
 * height and corner radius — but a tab icon and a home-screen icon are rendered by software that
 * never runs our CSS, on a background we do not control. Those two get the field baked in.
 *
 * The figure crop (FIGURE_SHARE) is measured, not guessed: the "A" of the wordmark begins at about
 * 17% of the trimmed width, and a mark cut any wider carries a sliver of a white letter that reads
 * as an artefact at 32px. Cut narrower and her chin goes.
 *
 * Every output is capped in bytes, not just quality: this is a site whose audience opens it on
 * mobile data, and the logo is on every page load. The caps are asserted by scripts/verify.mjs, so
 * a future regeneration that doubles the file weight fails the build instead of quietly spending
 * the visitors' data.
 */
import { existsSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..')
const MASTER = join(ROOT, 'scripts', 'brand', 'amateurbae-logo.png')
const OUT = join(ROOT, 'public')

const BANNER_WIDTH = 900
const MARK_SIZE = 320
const FIGURE_SHARE = 0.166
const BUDGETS = {
  'logo.png': 30_000,
  'logo-mark.png': 20_000,
  'favicon-32.png': 5_000,
  'apple-touch-icon.png': 15_000,
}
/**
 * No dithering, deliberately. This artwork is flat colour with a handful of gradients, and the
 * default error diffusion paints a field of noise into every soft edge: 62.7 kB for the banner
 * dithered, 16.3 kB without, and the difference is invisible at the sizes the site renders it.
 * A quarter of the weight on a file that ships on every page is the whole point of cutting it here
 * rather than exporting by hand, and the byte budgets below are what keep it that way.
 */
const PNG = { palette: true, quality: 85, colors: 128, effort: 9, dither: 0 }

let sharp
try {
  sharp = (await import('sharp')).default
} catch {
  console.error(
    'sharp is not installed, so the brand assets cannot be regenerated.\n' +
      '  npm install --no-save sharp   # then re-run: node scripts/make-logo-assets.mjs\n' +
      'The committed public/*.png files are unchanged, so builds keep working.',
  )
  process.exit(1)
}
if (!existsSync(MASTER)) {
  console.error(`master artwork missing: ${MASTER}`)
  process.exit(1)
}

const trimmed = await sharp(MASTER).trim().toBuffer()
const { width: TRIM_W, height: TRIM_H } = await sharp(trimmed).metadata()

const png = (buffer, name) => {
  const budget = BUDGETS[name]
  if (buffer.length > budget) {
    throw new Error(`${name} came out ${(buffer.length / 1000).toFixed(1)} kB, over its ${(budget / 1000).toFixed(0)} kB budget`)
  }
  return writeFile(join(OUT, name), buffer).then(() => {
    console.log(`✓ public/${name} — ${(buffer.length / 1000).toFixed(1)} kB`)
  })
}

// 1 · the banner: the artwork as drawn, capped at a width no renderer on the site needs twice over.
const banner = await sharp(trimmed)
  .resize({ width: BANNER_WIDTH })
  .png(PNG)
  .toBuffer()
await png(banner, 'logo.png')

// 2 · the figure, cropped once and then reused. The crop is written to its own buffer deliberately:
//     chaining extract → extend → resize in one sharp pipeline returns the wrong geometry here — the
//     same numbers produce a 669×669 canvas step by step and 632×600 when chained, and a mark that is
//     not square arrives letterboxed in a 36px plate and reads as a mistake. Buffering costs one
//     encode and removes the class of bug, which is the better trade for an asset nobody regenerates
//     on a schedule.
const figureWidth = Math.round(TRIM_W * FIGURE_SHARE)
const figure = await sharp(trimmed)
  .extract({ left: 0, top: 0, width: figureWidth, height: TRIM_H })
  .png()
  .toBuffer()
const { width: FIG_W, height: FIG_H } = await sharp(figure).metadata()
// A transparent square canvas with the figure centred on it — not `.extend()`. Extend reads the
// padding against the page geometry the crop carries with it, and the canvas comes out the wrong
// width (357 + 156 + 156 arrives as 632). Compositing onto a canvas that is already the size asked
// for cannot be off by arithmetic, and the same call shape is what builds the icon tiles below.
const canvas = await sharp({
  create: { width: MARK_SIZE, height: MARK_SIZE, channels: 4, background: { alpha: 0, r: 0, g: 0, b: 0 } },
}).png().toBuffer()
const fitted = await sharp(figure)
  .resize({ width: MARK_SIZE, height: MARK_SIZE, fit: 'inside' })
  .png()
  .toBuffer()
const mark = await sharp(canvas).composite([{ input: fitted, gravity: 'centre' }]).png(PNG).toBuffer()
const markMeta = await sharp(mark).metadata()
if (markMeta.width !== MARK_SIZE || markMeta.height !== MARK_SIZE) {
  throw new Error(`logo-mark.png came out ${markMeta.width}×${markMeta.height}, not ${MARK_SIZE}×${MARK_SIZE}`)
}
await png(mark, 'logo-mark.png')

const tile = async (name, size) => {
  const plate = await sharp(
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}">` +
        `<rect width="${size}" height="${size}" rx="${Math.round(size * 0.22)}" fill="#000000"/></svg>`,
    ),
  ).png().toBuffer()
  const inset = await sharp(figure)
    .resize({ width: Math.round(size * 0.86), height: Math.round(size * 0.86), fit: 'inside' })
    .png()
    .toBuffer()
  const out = await sharp(plate).composite([{ input: inset, gravity: 'centre' }])
    .png(PNG)
    .toBuffer()
  await png(out, name)
}
await tile('favicon-32.png', 32)
await tile('apple-touch-icon.png', 180)

console.log(`  from ${TRIM_W}×${TRIM_H}, figure crop ${figureWidth}×${TRIM_H} (${(FIGURE_SHARE * 100).toFixed(1)}% of the width)`)
