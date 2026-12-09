/** Entry point bundled by scripts/load-catalogue.mjs (build-time only). */
export { SEED_VIDEOS } from '../src/data/seed'

// The two functions that decide a category's URL, plus the vocabulary. verify.mjs
// imports these so it can compare the app's rule with the build's — a copy of a
// rule nobody runs against the original is a rule that drifts.
export { CATEGORIES, categorySlug, browsePath, videoMatchesCategory } from '../src/data/seed'
