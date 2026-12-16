import { Link } from 'react-router-dom'
import { SITE_NAME } from '../lib/site'
import { Compass } from 'lucide-react'
import PageHeading from '../components/PageHeading'
import Section from '../components/Section'
import VideoGrid from '../components/VideoGrid'
import { browsePath, categoryIndex } from '../data/seed'
import { categoryVisual } from '../lib/categoryMeta'
import { usePageTitle } from '../lib/hooks'
import { useStore } from '../lib/store'
import { recencyKey, viewsRank } from '../lib/video'

export default function ExplorePage() {
  const { allVideos } = useStore()
  usePageTitle('Explore')

  // The whole vocabulary, every time. This page used to render a hand-written list of fourteen
  // categories while the site had twenty-seven, so thirteen rows — Anal, Webcam, Toys, Threesome,
  // Ebony, ASMR, Mature, Big Dick, Cumshot, Hotwife, Lesbian, Interracial, Creampie — were on the
  // feed, in the bot and often in the sitemap while the tab labelled "Categories" never mentioned
  // them. `categoryIndex()` walks `CATEGORIES`, so a row exists here as soon as it exists anywhere.
  const categories = categoryIndex(allVideos)

  // Real counts only. When the Worker is not counting views every rank is 0, so the
  // list falls back to newest-first AND the heading changes to match what it shows —
  // "Most viewed" over invented numbers was the whole problem.
  const ranked = [...allVideos].sort(
    (a, b) => viewsRank(b.views) - viewsRank(a.views) || recencyKey(b) - recencyKey(a),
  )
  const anyCounts = allVideos.some((video) => viewsRank(video.views) > 0)
  const mostViewed = ranked.slice(0, 8)

  return (
    <>
      <PageHeading
        title="Explore"
        subtitle={`Browse all ${categories.length} ${SITE_NAME} categories — 18+ only.`}
      />

      {/*
        Small boxes on purpose: the tiles used to be 104px tall in two columns, which meant the
        first screen held four categories and the rest needed scrolling to believe they existed.
        Three columns on a phone and up to five on a desktop, 72px each, puts the entire index on
        two or three screens.
      */}
      <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 sm:gap-2.5 lg:grid-cols-5">
        {categories.map(({ category, count }) => {
          const { icon: Icon, tone } = categoryVisual(category)
          return (
            <Link
              key={category}
              to={browsePath(category)}
              className={`group relative flex h-[72px] items-end overflow-hidden rounded-lg bg-gradient-to-br ${tone} p-2.5 text-white shadow-sm transition hover:shadow-md`}
            >
              <Icon
                size={40}
                strokeWidth={1.2}
                className="absolute -right-1.5 -top-1.5 text-white/20 transition group-hover:scale-110"
              />
              <span className="relative min-w-0">
                <span className="block truncate text-[13px] font-bold tracking-[-0.01em]">
                  {category}
                </span>
                <span className="block text-[10.5px] font-medium text-white/75">
                  {count === 0 ? 'no clips yet' : `${count} ${count === 1 ? 'video' : 'videos'}`}
                </span>
              </span>
            </Link>
          )
        })}
        <Link
          to="/trending"
          className="group relative flex h-[72px] items-end overflow-hidden rounded-lg bg-gradient-to-br from-zinc-800 to-black p-2.5 text-white shadow-sm transition hover:shadow-md"
        >
          <Compass size={40} strokeWidth={1.2} className="absolute -right-1.5 -top-1.5 text-white/20 transition group-hover:scale-110" />
          <span className="relative text-[13px] font-bold tracking-[-0.01em]">Trending</span>
        </Link>
      </div>

      <Section title={anyCounts ? 'Most viewed' : 'Recently added'} viewAllTo="/trending">
        <VideoGrid videos={mostViewed} />
      </Section>

      <Section title="Fresh uploads" viewAllTo="/trending">
        <VideoGrid videos={allVideos.slice(0, 4)} />
      </Section>
    </>
  )
}
