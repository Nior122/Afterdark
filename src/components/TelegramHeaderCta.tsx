import { Send } from 'lucide-react'
import { SITE_NAME } from '../lib/site'
import { TELEGRAM_CTA_URL } from './TelegramCta'

/**
 * The Telegram button in the top-right of the header.
 *
 * It sits beside the theme toggle in the fixed header, so it is present on every page of the
 * catalogue — home, categories, search, channels, watch — without a visitor having to scroll to
 * the bottom of a clip to find the way to the channel. Same destination as the button under the
 * videos: both read `TELEGRAM_CTA_URL`, so the link cannot drift into two different channels.
 *
 * Deliberately *not* `data-cta`: that attribute marks the under-video button, and the invariants
 * around it ("catalogue cards never carry the CTA — only opened videos do", the anchor-free
 * standalone /v/ page) are about that one button. This is chrome, and `data-header-cta` says so.
 *
 * Shape: a 40px circle holding the plane below `sm`, a labelled pill from `sm` up. The header row
 * is the busiest strip on the page — menu, wordmark, search — and at 360px a labelled pill here
 * would push the wordmark out of the viewport. The colour is the job the size can't do: Telegram
 * blue against a neutral header reads as "the way out" even with no words next to it.
 */
export default function TelegramHeaderCta() {
  return (
    <a
      href={TELEGRAM_CTA_URL}
      target="_blank"
      rel="noopener noreferrer"
      data-header-cta="telegram"
      aria-label={`Join the ${SITE_NAME} Telegram channel`}
      title={`Join the ${SITE_NAME} Telegram channel`}
      className="tg-header-cta flex h-10 w-10 shrink-0 items-center justify-center gap-2 rounded-full bg-[#229ed9] text-[13px] font-extrabold tracking-wide text-white ring-1 ring-inset ring-white/15 transition hover:bg-[#28a9e6] active:scale-[0.98] sm:w-auto sm:px-3.5"
    >
      {/* Same stand-in for the Telegram mark as the under-video button — lucide dropped brand
          glyphs, and the filled plane is what the rest of the site already looks like. */}
      <Send size={17} fill="currentColor" className="-rotate-6" aria-hidden="true" />
      <span className="hidden sm:inline">Telegram</span>
    </a>
  )
}
