import { renderVsCover, VS_COVER_SIZE } from '@/lib/marketing/vs-cover'

export const dynamic = 'force-dynamic'
export const alt = 'answerLoops vs Inkeep'
export const size = VS_COVER_SIZE
export const contentType = 'image/png'

export default function Image() {
  return renderVsCover('Inkeep', ['Community support', 'AI review', 'Hosting'])
}
