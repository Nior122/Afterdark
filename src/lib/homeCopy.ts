import homeCopy from '../content/home.json'

/**
 * Read side of `src/content/home.json` for the app.
 *
 * The JSON is deliberately the only place this copy is written. `scripts/seo.mjs` and
 * `scripts/prerender.mjs` read the same file off disk so the prerendered HTML a crawler receives and
 * the JSX a browser renders cannot disagree — `scripts/verify.mjs` compares them, and a home page
 * whose visible text says one thing while its `<title>` says another is worse than no copy at all.
 */
export const HOME_TITLE = homeCopy.h1 as string
export const HOME_DESCRIPTION = homeCopy.description as string
export const HOME_LEAD = homeCopy.lead as string

export interface HomeCopyItem {
  h3: string
  p: string
  /** An address this site serves: /browse/<slug>/ or one of the routes in src/App.tsx. */
  href: string
  /** Link text, when the heading is not the words you want underlined. */
  anchor?: string
}

export interface HomeCopySection {
  h2: string
  lead: string
  items: HomeCopyItem[]
}

export const HOME_SECTIONS = homeCopy.sections as HomeCopySection[]
