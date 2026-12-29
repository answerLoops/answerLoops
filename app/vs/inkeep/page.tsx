import { publicPageMetadata } from '@/lib/marketing/metadata'
import { COMPARISON_BUYER_CONTENT } from '@/lib/marketing/comparison-buyer-content'
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { ComparisonPage } from '@/components/marketing/comparison-page'
import { marketingSiteEnabled } from '@/lib/site'
import { OUR_PRICING_MODEL } from '@/lib/marketing/comparison-pricing'

export const dynamic = 'force-dynamic'
const buyer = COMPARISON_BUYER_CONTENT.inkeep
export const metadata: Metadata = publicPageMetadata({
  title: buyer.title,
  description: buyer.description,
  path: '/vs/inkeep',
})

export default function Page() {
  if (!marketingSiteEnabled()) notFound()
  return (
    <ComparisonPage
      competitor="Inkeep"
      slug="inkeep"
      source="https://docs.inkeep.com/cloud/faqs/pricing"
      additionalSources={[
        { label: 'Customer-facing AI documentation', href: 'https://docs.inkeep.com/cloud/overview/ai-for-customers' },
        { label: 'Support team documentation', href: 'https://docs.inkeep.com/cloud/overview/ai-for-support-teams' },
        { label: 'GitHub assistant', href: 'https://rag-docs.inkeep.com/cloud/integrations/github' },
      ]}
      reviewedOn="December 20, 2026"
      competitorSummary="Inkeep offers documentation-based customer AI, support copilots, and an open-source toolkit for building agents, with managed enterprise offerings."
      intro={buyer.directAnswer}
      bestFor={{
        us: 'Your priority is giving a community support team time back with a ready-to-use ticket workflow, reviewed drafts, and human approval by default.',
        them: 'You want to build custom AI agents or evaluate documentation search, customer-facing AI and copilots alongside your support tools.',
      }}
      rows={[
        { feature: 'Community workflow', us: 'Received questions from connected communities are tickets with a source, status, draft and follow-up history.', them: 'Customer-facing AI widgets and assistants for support teams, including Slack and GitHub integrations.' },
        { feature: 'Answer review', us: 'A drafting agent prepares the answer and a separate reviewing agent checks it against sources. Human approval is the default for community replies.', them: 'Support copilot provides drafts, sources and summaries; Slack assistant has loop-in and auto-reply modes.' },
        { feature: 'Knowledge', us: 'Import guides, FAQs, websites, GitHub content, files and Notion. Save useful ticket resolutions and review knowledge gaps.', them: 'Connect technical docs, websites, GitHub, help centers, community threads and other knowledge sources.' },
        { feature: 'Pricing model', us: OUR_PRICING_MODEL, them: 'Inkeep lists a free open-source agent toolkit and a managed Enterprise offering by inquiry. Confirm support product pricing and plan availability directly.' },
        { feature: 'Deployment', us: 'Managed plans or an AGPL-3.0 self-hosted application, with your own model provider.', them: 'The open-source agent toolkit can be deployed using Docker or Vercel; managed enterprise lists hosting and unified AI search.' },
      ]}
      featuredAlternatives={['kapa-ai', 'chatbase', 'pylon', 'chatwoot']}
    />
  )
}
