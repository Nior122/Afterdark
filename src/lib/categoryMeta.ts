import {
  BadgeCheck,
  BadgeDollarSign,
  Camera,
  Crown,
  CupSoda,
  Droplets,
  Eye,
  Flower2,
  Flame,
  Gamepad2,
  Gem,
  Globe,
  Hand,
  Heart,
  House,
  Layers,
  Mic,
  MonitorPlay,
  Moon,
  Rainbow,
  Ruler,
  Sparkles,
  Star,
  Tag,
  Users,
  UsersRound,
  Video,
  Zap,
  type LucideIcon,
} from 'lucide-react'
import { CATEGORY_ROWS } from '../data/seed'

/** How a browse row looks: an icon and the two gradient stops its tile wears. */
export interface CategoryVisual {
  icon: LucideIcon
  /** Both stops are written out in full — Tailwind only emits classes it can read as literals. */
  tone: string
}

/**
 * One look per browse row, and the rows are the whole vocabulary.
 *
 * The gradients and icons used to live inside the Explore page next to a hand-picked list of
 * fourteen names, so the thirteen rows that were not in that list had no tile at all — not an
 * omitted decoration, a missing category page. The map is keyed by name, and `categoryVisual()`
 * answers for any row the catalogue holds even one this file has never heard of, so adding a
 * category to `CATEGORIES` cannot make it invisible anywhere on the site.
 */
const CURATED: Record<string, CategoryVisual> = {
  POV: { icon: Eye, tone: 'from-rose-600 to-red-800' },
  Amateur: { icon: Camera, tone: 'from-pink-500 to-rose-700' },
  MILF: { icon: Crown, tone: 'from-fuchsia-600 to-purple-800' },
  Blowjob: { icon: Heart, tone: 'from-red-500 to-rose-700' },
  'Big Tits': { icon: Sparkles, tone: 'from-orange-500 to-rose-600' },
  'Big Ass': { icon: Flame, tone: 'from-amber-500 to-red-700' },
  Latina: { icon: Globe, tone: 'from-emerald-600 to-teal-800' },
  Brunette: { icon: Star, tone: 'from-zinc-700 to-zinc-950' },
  Pornstar: { icon: BadgeCheck, tone: 'from-violet-600 to-indigo-800' },
  Hardcore: { icon: Zap, tone: 'from-slate-800 to-black' },
  Anal: { icon: Layers, tone: 'from-purple-700 to-fuchsia-950' },
  Homemade: { icon: House, tone: 'from-cyan-600 to-blue-800' },
  Mature: { icon: Flower2, tone: 'from-amber-600 to-orange-900' },
  'Big Dick': { icon: Ruler, tone: 'from-red-700 to-rose-950' },
  Cumshot: { icon: Droplets, tone: 'from-sky-500 to-blue-800' },
  Creampie: { icon: CupSoda, tone: 'from-yellow-500 to-amber-800' },
  Threesome: { icon: Users, tone: 'from-indigo-500 to-violet-800' },
  Lesbian: { icon: Rainbow, tone: 'from-pink-600 to-purple-900' },
  Ebony: { icon: Moon, tone: 'from-neutral-700 to-neutral-950' },
  Interracial: { icon: UsersRound, tone: 'from-teal-600 to-emerald-900' },
  Hotwife: { icon: Gem, tone: 'from-rose-500 to-pink-900' },
  Webcam: { icon: Video, tone: 'from-blue-600 to-slate-900' },
  ASMR: { icon: Mic, tone: 'from-lime-600 to-green-900' },
  Toys: { icon: Gamepad2, tone: 'from-fuchsia-500 to-pink-800' },
  '4K Ultra HD': { icon: MonitorPlay, tone: 'from-neutral-800 to-stone-950' },
  Masturbation: { icon: Hand, tone: 'from-rose-500 to-pink-800' },
  OnlyFans: { icon: BadgeDollarSign, tone: 'from-sky-600 to-indigo-900' },
}

/** A row nobody picked a look for still gets one, deterministically by its place in the bar. */
const FALLBACK_TONES = [
  'from-zinc-700 to-zinc-950',
  'from-rose-600 to-red-800',
  'from-indigo-500 to-violet-800',
  'from-emerald-600 to-teal-800',
]

export function categoryVisual(category: string): CategoryVisual {
  const curated = CURATED[category]
  if (curated) return curated
  const place = Math.max(0, CATEGORY_ROWS.indexOf(category))
  return { icon: Tag, tone: FALLBACK_TONES[place % FALLBACK_TONES.length] }
}
