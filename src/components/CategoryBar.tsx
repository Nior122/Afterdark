import { useEffect, useRef } from 'react'
import { Link } from 'react-router-dom'
import { ChevronRight } from 'lucide-react'
import { browsePath, CATEGORIES } from '../data/seed'

/**
 * The sticky row of category chips under the header.
 *
 * It walks `CATEGORIES` — every row the site knows, not a curated subset — because this strip is
 * the quickest way onto a category from anywhere in the catalogue, and a row that is missing here
 * is a row a visitor will never find. The chips are deliberately small: on a phone a 38px pill with
 * 16px of side padding showed four names out of twenty-seven and looked like the whole list, so the
 * strip has to hold as many as it can while staying a tap target a thumb can hit.
 */
export default function CategoryBar({ active = 'All' }: { active?: string }) {
  const scroller = useRef<HTMLDivElement>(null)

  // The bar carries every row, so the page you are on is usually scrolled off to the right. Bring
  // it into view when the page changes — otherwise /browse/toys/ opens with no chip highlighted and
  // the strip reads as "this category is not here", which is exactly what it used to look like.
  useEffect(() => {
    const el = scroller.current
    const chip = el?.querySelector<HTMLElement>('[data-active="true"]')
    if (!el || !chip) return
    // `scrollLeft`, not `scrollTo()`: this runs on every mount, including inside the jsdom harness
    // that renders the shipped app, where an element has no box to scroll and scrollTo is not
    // implemented at all. Assigning the offset is the same instant move, and it cannot throw.
    el.scrollLeft = Math.max(0, chip.offsetLeft - el.offsetLeft - (el.clientWidth - chip.clientWidth) / 2)
  }, [active])

  function scrollNext() {
    const el = scroller.current
    if (!el) return
    const atEnd = el.scrollLeft + el.clientWidth >= el.scrollWidth - 8
    const next = atEnd ? 0 : el.scrollLeft + el.clientWidth * 0.8
    if (typeof el.scrollTo === 'function') el.scrollTo({ left: next, behavior: 'smooth' })
    else el.scrollLeft = next
  }

  return (
    <div className="sticky top-16 z-20 -mx-4 bg-surface/95 px-4 pb-1.5 pt-1.5 backdrop-blur sm:-mx-5 sm:px-5 xl:-mx-6 xl:px-6">
      <div className="relative">
        <div
          ref={scroller}
          className="no-scrollbar flex items-center gap-1.5 overflow-x-auto pr-12 scroll-smooth"
        >
          {CATEGORIES.map((category) => {
            const isActive = category.toLowerCase() === active.toLowerCase()
            return (
              <Link
                key={category}
                to={browsePath(category)}
                data-active={isActive ? 'true' : 'false'}
                className={[
                  'flex h-[28px] shrink-0 items-center rounded-full px-2.5 text-[12.5px] font-medium transition',
                  isActive
                    ? 'bg-brand-600 text-white shadow-[0_3px_10px_-4px_rgba(190,18,60,0.6)]'
                    : 'bg-raise text-ink hover:bg-sunken',
                ].join(' ')}
                aria-current={isActive ? 'page' : undefined}
              >
                {category}
              </Link>
            )
          })}
        </div>

        <div className="pointer-events-none absolute right-0 top-0 flex h-full w-16 items-center justify-end bg-gradient-to-l from-white via-white/90 to-transparent">
          <button
            type="button"
            onClick={scrollNext}
            aria-label="Scroll categories"
            className="pointer-events-auto grid h-7 w-7 place-items-center rounded-full border border-line bg-surface text-ink shadow-sm transition hover:bg-raise"
          >
            <ChevronRight size={15} strokeWidth={2} />
          </button>
        </div>
      </div>
    </div>
  )
}
