import { CATEGORIES } from '../data/seed'

const CATEGORY_OPTIONS = CATEGORIES.filter((category) => category !== 'All')

/**
 * Which browse pages one clip is on, as chips.
 *
 * A clip lives on several rows at once, which a `<select>` cannot show — so the assigned
 * categories are chips you can take away, and one dropdown offers only the ones not yet
 * assigned. The FIRST chip is the main row: it heads the page title and picks the uploader
 * whose channel card the site shows. Tap another chip to make it the main row, which is
 * cheaper than explaining a second control for the same thing.
 *
 * Removing the last chip is not offered anywhere in the product — a clip filed in no
 * category is a clip nobody can find — and the Worker rejects an empty list too, so the
 * UI never has to unwind one.
 *
 * Shared by the owner dashboard (`/admin`) and the add-from-link dialog, because the two
 * surfaces editing the same field must not disagree about what the first chip means.
 */
export default function CategorySelect({
  value,
  onChange,
  disabled,
  className = '',
}: {
  value: string[]
  onChange: (value: string[]) => void
  disabled?: boolean
  /** Where the row it sits in wants the chips to live (the dashboard right-aligns them). */
  className?: string
}) {
  const held = value.length ? value : [CATEGORY_OPTIONS[0]]
  const open = CATEGORY_OPTIONS.filter((each) => !held.some((got) => got.toLowerCase() === each.toLowerCase()))
  return (
    <div className={'flex min-w-0 flex-wrap items-center gap-1 ' + className} data-categories={held.join('|')}
      data-main={held[0] || ''}>
      {held.map((category, index) => (
        <span
          key={category}
          className={
            'inline-flex h-7 items-center gap-1 rounded-full border px-2 text-[11.5px] font-semibold transition-colors ' +
            (index === 0
              ? 'border-brand-500 bg-brand-50 text-brand-700'
              : 'border-line bg-surface text-muted')
          }
        >
          <button
            type="button"
            disabled={disabled}
            title={
              index === 0
                ? 'Main row: this is the category that heads the page and picks the uploader. Tap another one to make it the main row.'
                : `Also filed under ${category}. Tap to make it the main row.`
            }
            aria-label={index === 0 ? `${category}, main category` : `Make ${category} the main category`}
            // The main chip has nothing to do: it is already the main row, and firing a save to
            // write back the list unchanged would make the dashboard say "Saved." about nothing.
            onClick={() => onChange(index === 0 ? held : [category, ...held.filter((each) => each !== category)])}
            className="disabled:opacity-50"
          >
            {category}
          </button>
          {held.length > 1 && (
            <button
              type="button"
              disabled={disabled}
              title={`Remove ${category}`}
              aria-label={`Remove ${category}`}
              onClick={() => onChange(held.filter((each) => each !== category))}
              className="text-[13px] leading-none opacity-60 hover:opacity-100 disabled:opacity-50"
            >
              ×
            </button>
          )}
        </span>
      ))}
      {open.length > 0 && (
        <select
          value=""
          disabled={disabled}
          aria-label="Add this clip to another category"
          onChange={(event) => {
            const category = event.target.value
            if (category) onChange([...held, category])
          }}
          className="h-7 rounded-md border border-dashed border-line bg-surface px-1.5 text-[11.5px] text-muted disabled:opacity-50"
        >
          <option value="">+ category</option>
          {open.map((each) => (
            <option key={each} value={each}>
              {each}
            </option>
          ))}
        </select>
      )}
    </div>
  )
}
