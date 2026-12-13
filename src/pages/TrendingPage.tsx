import { Flame } from 'lucide-react'
import { SITE_NAME } from '../lib/site'
import PageHeading from '../components/PageHeading'
import VideoGrid from '../components/VideoGrid'
import { usePageTitle } from '../lib/hooks'
import { useStore } from '../lib/store'
import { recencyKey, viewsRank } from '../lib/video'

export default function TrendingPage() {
  const { allVideos } = useStore()
  usePageTitle('Trending')

  // Same rule as ExplorePage: order by measured views when there are any, otherwise by
  // recency. The heading says which of the two the page is actually showing.
  const trending = [...allVideos].sort(
    (a, b) => viewsRank(b.views) - viewsRank(a.views) || recencyKey(b) - recencyKey(a),
  )
  const anyCounts = allVideos.some((video) => viewsRank(video.views) > 0)

  return (
    <>
      <PageHeading
        title="Trending"
        subtitle={
          anyCounts
            ? 'The adult videos with the most measured views right now.'
            : `The newest adult videos on ${SITE_NAME} — view counting is off, so nothing here is ranked by an invented number.`
        }
        action={
          <span className="flex h-9 items-center gap-2 rounded-full bg-brand-100 px-3.5 text-[12.5px] font-semibold text-brand-700">
            <Flame size={16} /> Updated hourly
          </span>
        }
      />
      <VideoGrid videos={trending} />
    </>
  )
}
