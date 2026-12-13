import { useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Menu, Search, SlidersHorizontal } from 'lucide-react'
import BrandLogo from './BrandLogo'
import ThemeToggle from './ThemeToggle'
import TelegramHeaderCta from './TelegramHeaderCta'

interface HeaderProps {
  onToggleSidebar: () => void
}

/**
 * The header carries search, the theme toggle and the menu button — and no
 * notification bell. There is no account, no subscription graph and no server
 * state behind a bell here, so the template's hard-coded “3” badge and its three
 * invented “POV Central uploaded…” rows could never be cleared, never be true,
 * and never stop announcing that this page is a demo. A control that lies to
 * every visitor is worse than one fewer control, and “Mark all read” that marks
 * nothing is the same lie twice.
 */

export default function Header({ onToggleSidebar }: HeaderProps) {
  const [query, setQuery] = useState('')
  const navigate = useNavigate()

  function submitSearch(event: FormEvent) {
    event.preventDefault()
    const value = query.trim()
    navigate(value ? `/results?q=${encodeURIComponent(value)}` : '/')
  }

  return (
    <header className="fixed inset-x-0 top-0 z-50 flex h-16 items-center gap-2 border-b border-line bg-surface px-3 sm:px-5">
      <button
        type="button"
        onClick={onToggleSidebar}
        className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-ink transition hover:bg-raise lg:hidden"
        aria-label="Toggle menu"
      >
        <Menu size={22} strokeWidth={1.8} />
      </button>

      <div className="hidden w-[192px] shrink-0 lg:block">
        <BrandLogo />
      </div>
      <div className="lg:hidden">
        <BrandLogo compact />
      </div>

      <div className="ml-2 flex flex-1 items-center justify-center gap-2 sm:ml-4">
        <form onSubmit={submitSearch} className="hidden max-w-[620px] flex-1 items-center md:flex">
          <div className="flex h-10 w-full items-center rounded-full border border-line bg-surface pl-5 pr-1 transition focus-within:border-brand-500 focus-within:ring-4 focus-within:ring-brand-100">
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search videos, pornstars, categories..."
              aria-label="Search"
              className="h-full min-w-0 flex-1 bg-transparent pr-2 text-[15px] text-ink placeholder:text-faint"
            />
            <button
              type="submit"
              className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-muted transition hover:bg-raise hover:text-ink"
              aria-label="Search"
            >
              <Search size={19} strokeWidth={2} />
            </button>
          </div>
        </form>

        <button
          type="button"
          className="hidden h-10 w-10 shrink-0 place-items-center rounded-full text-ink transition hover:bg-raise md:grid"
          aria-label="Search filters"
          onClick={() => navigate('/results' + (query.trim() ? `?q=${encodeURIComponent(query.trim())}` : ''))}
        >
          <SlidersHorizontal size={20} strokeWidth={1.9} />
        </button>

        <Link
          to="/results"
          className="grid h-10 w-10 place-items-center rounded-full text-ink transition hover:bg-raise md:hidden"
          aria-label="Search"
        >
          <Search size={21} strokeWidth={1.9} />
        </Link>
      </div>

      <div className="ml-auto flex shrink-0 items-center gap-1 sm:gap-2">
        {/* Owner's channel link, on every page of the catalogue and in the one strip that is
            always on screen. The header is `fixed`, so this survives scrolling — which is the
            point: the button under a clip only exists while that clip is open. */}
        <TelegramHeaderCta />
        <ThemeToggle />

      </div>
    </header>
  )
}
