/** Entry point bundled by scripts/load-catalogue.mjs (build-time only). */
export { SEED_VIDEOS } from '../src/data/seed'

// The two functions that decide a category's URL, plus the vocabulary. verify.mjs
// imports these so it can compare the app's rule with the build's — a copy of a
// rule nobody runs against the original is a rule that drifts.
export { CATEGORIES, categorySlug, browsePath, videoMatchesCategory } from '../src/data/seed'

// The row list itself, for the same reason: `scripts/seo.mjs` holds its own copy of this
// rule (the build runs in plain node and cannot import TypeScript), and now that a clip can
// be in several rows, a disagreement between the two means a clip sits on a page the sitemap
// never names. verify.mjs runs both over the same record shapes.
export { knownCategories, videoCategories } from '../src/data/seed'

// The category index — the one list every surface that offers categories walks. verify.mjs runs it
// so "the site lists all of them" is a fact checked against the shipped code, not a claim in a
// comment: four surfaces used to keep their own hand-written subsets (fourteen, twelve, eight), and
// that is exactly how rows that hold clips ended up absent from the tab labelled "Categories".
export { CATEGORY_ROWS, categoryIndex } from '../src/data/seed'

// The caption rule, for the same reason: scripts/seo.mjs holds a copy of it (the
// build runs in plain node and cannot import TypeScript), and a copy that nobody
// runs against the original is a copy that drifts. verify.mjs pins the two.
export { captionIssues, captionReason, needsCaption } from '../src/lib/captions'
