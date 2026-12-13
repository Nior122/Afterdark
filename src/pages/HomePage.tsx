import { Link } from 'react-router-dom'
import { ChevronRight } from 'lucide-react'
import CategoryBar from '../components/CategoryBar'
import HomeCopy from '../components/HomeCopy'
import Section from '../components/Section'
import ShortsGrid from '../components/ShortsGrid'
import VideoGrid from '../components/VideoGrid'
import { browsePath, CATEGORIES, videoMatchesCategory } from '../data/seed'
import { isShortVideo } from '../lib/video'
import { useStore } from '../lib/store'
import { usePageTitle } from '../lib/hooks'

export default function HomePage() {
  const { ads, allVideos, userVideos } = useStore()
  usePageTitle('')

  const recommendedAds = ads.slice(0, 4)
  const trendingAds = ads.slice(4, 8)
  const latest = allVideos
  // Clips under a minute get their own Shorts wall; everything longer — and
  // anything without a trustworthy duration — stays in the regular
  // chronological list right below it.
  const shorts = latest.filter((video) => isShortVideo(video))
  const longForm = latest.filter((video) => !isShortVideo(video))

  const popularCategories = CATEGORIES.filter((category) => category !== 'All')
    .map((category) => ({
      category,
      count: allVideos.filter((video) => videoMatchesCategory(video, category)).length,
    }))
    .slice(0, 12)

  return (
    <>
      <CategoryBar active="All" />

      {userVideos.length > 0 && (
        <Section title="Your videos" viewAllTo="/library">
          <VideoGrid videos={userVideos.slice(0, 4)} />
        </Section>
      )}

      {recommendedAds.length > 0 && (
        <Section title="Recommended for you" viewAllTo="/explore">
          <VideoGrid videos={recommendedAds} />
        </Section>
      )}

      {trendingAds.length > 0 && (
        <Section title="Trending now" viewAllTo="/trending">
          <VideoGrid videos={trendingAds} />
        </Section>
      )}

      {shorts.length > 0 && (
        <Section title="Shorts" viewAllTo="/shorts">
          <ShortsGrid videos={shorts} />
        </Section>
      )}

      {longForm.length > 0 && (
        <Section title="Latest videos">
          <VideoGrid videos={longForm} chronological />
        </Section>
      )}

      <Section title="Popular categories" viewAllTo="/explore">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 feed:grid-cols-4">
          {popularCategories.map(({ category, count }) => (
            <Link
              key={category}
              to={browsePath(category)}
              className="group flex items-center justify-between gap-3 rounded-xl border border-line bg-panel px-4 py-3.5 transition hover:border-brand-200 hover:bg-brand-50"
            >
              <span className="min-w-0">
                <span className="block truncate text-[14px] font-semibold text-ink">{category}</span>
                <span className="block text-[12px] text-muted">
                  {count} {count === 1 ? 'video' : 'videos'}
                </span>
              </span>
              <ChevronRight
                size={17}
                className="shrink-0 text-muted transition group-hover:translate-x-0.5 group-hover:text-brand-700"
              />
            </Link>
          ))}
        </div>
      </Section>

      {/*
        The content block: the site's H1 and the paragraphs that say what this is, which is what a
        search engine has to rank the home page on. Below the rails, so it never sits between a viewer
        and the first thumbnail. Rendered from src/content/home.json — the same file scripts/prerender
        injects into dist/index.html, so the crawler and the browser read the same page.
      */}
      <HomeCopy />
    </>
  )
}
