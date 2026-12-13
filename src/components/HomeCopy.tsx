import { Link } from 'react-router-dom'
import { HOME_LEAD, HOME_SECTIONS, HOME_TITLE, type HomeCopyItem } from '../lib/homeCopy'

/**
 * The home page's content block, printed from `src/content/home.json`.
 *
 * It sits below the rails on purpose. The top of this page is a grid of clips and that is what makes
 * people stay, so it is not going underneath a wall of prose; the copy goes where a content site puts
 * it — after the videos, before the footer — where it can be read, crawled, and linked into from the
 * category rows without getting in anyone's way.
 *
 * `scripts/prerender.mjs` injects the same JSON through `homeCopyHtml()` into `dist/index.html`, so a
 * crawler that never runs JavaScript sees this page rather than an empty shell. The class strings come
 * from `STATIC.homeCopy` in `scripts/seo.mjs` and are repeated as literals below because a .mjs module
 * cannot be imported into the bundle — `scripts/verify.mjs` compares what the build emits with what
 * this component renders, and fails the build when the two drift apart.
 */
const C = {
  article: 'mx-auto mt-14 max-w-[72ch] border-t border-line pt-10',
  h1: 'text-[26px] font-extrabold tracking-[-0.035em] text-ink',
  lead: 'mt-2 text-[14px] leading-[1.75] text-muted',
  section: 'mt-9',
  h2: 'text-[19px] font-bold tracking-[-0.02em] text-ink',
  h3: 'mt-5 text-[15px] font-bold text-ink',
  p: 'mt-1.5 text-[13.5px] leading-[1.75] text-body',
  link: 'mt-1.5 inline-block text-[13px] font-semibold text-brand-600 transition hover:text-brand-700',
}

function Item({ item }: { item: HomeCopyItem }) {
  return (
    <li>
      <h3 className={C.h3}>{item.h3}</h3>
      <p className={C.p}>{item.p}</p>
      <Link className={C.link} to={item.href}>
        {item.anchor || item.h3}
      </Link>
    </li>
  )
}

export default function HomeCopy() {
  return (
    <article className={C.article}>
      <h1 className={C.h1}>{HOME_TITLE}</h1>
      <p className={C.lead}>{HOME_LEAD}</p>
      {HOME_SECTIONS.map((section) => (
        <section key={section.h2} className={C.section}>
          <h2 className={C.h2}>{section.h2}</h2>
          <p className={C.p}>{section.lead}</p>
          <ul>{section.items.map((item) => <Item key={item.h3 + item.href} item={item} />)}</ul>
        </section>
      ))}
    </article>
  )
}
