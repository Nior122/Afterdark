/**
 * Build-time catalogue loader.
 *
 * The catalogue lives in TypeScript (`src/data/seed.ts`), so the prerender step
 * bundles just that module with esbuild and reads the exported array. Nothing
 * is written to disk; the JSON is returned to the caller.
 */
import { mkdir, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

export async function loadCatalogue() {
  const outfile = join(root, 'node_modules/.tmp/catalogue.cjs')
  const entry = join(root, 'scripts/catalogue-entry.ts')

  await mkdir(dirname(outfile), { recursive: true })
  await build({
    entryPoints: [entry],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile,
    logLevel: 'warning',
    define: {
      'import.meta.env': JSON.stringify({ BASE_URL: '/', VITE_TELEGRAM_FEED_URL: undefined }),
    },
  })

  const module = await import(`${outfile}?v=${Date.now()}`)
  await rm(outfile, { force: true })
  return module.SEED_VIDEOS
}

/**
 * The row lookups — icon and gradient per category — bundled the same way, so the
 * completeness of that hand-written map is a thing a check runs rather than a thing
 * a check hopes.
 */
export async function loadCategoryMeta() {
  const outfile = join(root, 'node_modules/.tmp/category-meta.cjs')
  await mkdir(dirname(outfile), { recursive: true })
  await build({
    entryPoints: [join(root, 'scripts/category-meta-entry.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile,
    logLevel: 'warning',
    define: { 'import.meta.env': JSON.stringify({ BASE_URL: '/', VITE_TELEGRAM_FEED_URL: undefined }) },
  })
  const module = await import(`${outfile}?v=${Date.now()}`)
  await rm(outfile, { force: true })
  return module
}

/**
 * The same bundle, but the whole module: the URL/`categorySlug`/`browsePath`
 * helpers, so a check can run the app's real code instead of a description of it.
 */
export async function loadCatalogueModule() {
  const outfile = join(root, 'node_modules/.tmp/catalogue-api.cjs')
  await mkdir(dirname(outfile), { recursive: true })
  await build({
    entryPoints: [join(root, 'scripts/catalogue-entry.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile,
    logLevel: 'warning',
    define: { 'import.meta.env': JSON.stringify({ BASE_URL: '/', VITE_TELEGRAM_FEED_URL: undefined }) },
  })
  const module = await import(`${outfile}?v=${Date.now()}`)
  await rm(outfile, { force: true })
  return module
}
