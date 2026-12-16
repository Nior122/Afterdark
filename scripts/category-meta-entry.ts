/**
 * Entry point for scripts/load-catalogue.mjs's `loadCategoryMeta()` (build-time only).
 *
 * The look of a browse row — its icon and its gradient — is the one part of the category layer
 * still written by hand, one entry per row. That hand-written map is exactly where a category went
 * missing before: fourteen rows had a tile, thirteen did not, and the page rendered the fourteen. So
 * verify.mjs runs `categoryVisual()` over the real vocabulary instead of trusting the map to be
 * complete, and asserts a row it has never seen still comes back looking like something.
 */
export { categoryVisual } from '../src/lib/categoryMeta'
export { CATEGORIES, CATEGORY_ROWS } from '../src/data/seed'
