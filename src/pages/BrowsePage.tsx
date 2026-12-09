import { useParams, Link } from 'react-router-dom'
import { Compass, Plus } from 'lucide-react'
import CategoryBar from '../components/CategoryBar'
import VideoGrid from '../components/VideoGrid'
import EmptyState from '../components/EmptyState'
import PageHeading from '../components/PageHeading'
import { CATEGORIES, categorySlug, videoMatchesCategory } from '../data/seed'
import { usePageTitle } from '../lib/hooks'
import { useStore } from '../lib/store'

export default function BrowsePage() {
  const { category = '' } = useParams()
  const { allVideos } = useStore()
  // The address bar carries a slug now (`/browse/big-tits/`), which is what the
  // prerendered page and the sitemap use. Older links — and anything pasted from
  // the pre-slug era (`/browse/Big%20Tits`) — still resolve, so nothing shared
  // before this change breaks.
  const wanted = category.trim().toLowerCase()
  const match =
    CATEGORIES.find((item) => categorySlug(item) === wanted)
    ?? CATEGORIES.find((item) => item.toLowerCase() === wanted)
  const title = match ?? category
  usePageTitle(title)

  const videos = allVideos.filter((video) => videoMatchesCategory(video, title))

  return (
    <>
      <CategoryBar active={title} />

      {/*
        A visible trail, because `collectionJsonLd` (scripts/seo.mjs) publishes a
        BreadcrumbList for this page. Markup describing a trail nobody can see is
        exactly the kind of structured-data drift a manual reviewer notices — so the
        page shows the two crumb steps the data names.
      */}
      <nav aria-label="Breadcrumb" className="px-1 pb-1 text-[12.5px] text-muted">
        <Link to="/" className="transition hover:text-ink">
          Home
        </Link>
        <span aria-hidden="true" className="px-1.5">
          ›
        </span>
        <span aria-current="page" className="text-ink">
          {title}
        </span>
      </nav>

      <PageHeading
        title={title}
        subtitle={`${videos.length} adult ${videos.length === 1 ? 'video' : 'videos'} in ${title}`}
      />

      {videos.length > 0 ? (
        <VideoGrid videos={videos} />
      ) : (
        <EmptyState
          icon={<Compass size={24} />}
          title={`Nothing in ${title} yet`}
          description="Add a video to this category and it will show up here right away."
          action={
            <Link
              to="/"
              className="flex h-10 items-center gap-2 rounded-full bg-gradient-to-r from-brand-500 to-brand-700 px-4 text-[13.5px] font-semibold text-white"
            >
              <Plus size={17} /> Back to home
            </Link>
          }
        />
      )}
    </>
  )
}
