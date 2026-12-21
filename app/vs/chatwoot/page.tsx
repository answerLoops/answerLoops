import { publicPageMetadata } from '@/lib/marketing/metadata'
import { COMPARISON_BUYER_CONTENT } from '@/lib/marketing/comparison-buyer-content'
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { ComparisonPage } from '@/components/marketing/comparison-page'
import { marketingSiteEnabled } from '@/lib/site'
import { OUR_PRICING_MODEL } from '@/lib/marketing/comparison-pricing'

export const dynamic = 'force-dynamic'
const buyer = COMPARISON_BUYER_CONTENT.chatwoot
export const metadata: Metadata = publicPageMetadata({
  title: buyer.title,
  description: buyer.description,
  path: '/vs/chatwoot',
})

export default function Page() {
  if (!marketingSiteEnabled()) notFound()
  return (
    <ComparisonPage
      competitor="Chatwoot"
      slug="chatwoot"
      source="https://www.chatwoot.com/pricing"
      additionalSources={[
        { label: 'Self-hosted editions', href: 'https://www.chatwoot.com/pricing/self-hosted-plans' },
        { label: 'Open-source licensing', href: 'https://www.chatwoot.com/open-source' },
        { label: 'Captain AI documentation', href: 'https://www.chatwoot.com/hc/user-guide/articles/1738101283-captain-_-introduction' },
        { label: 'Channel documentation', href: 'https://www.chatwoot.com/features/channels' },
      ]}
      reviewedOn="December 20, 2026"
      competitorSummary="Chatwoot provides an open-source customer messaging inbox with website chat, email and other messaging channels. Its paid editions offer Captain AI."
      intro={buyer.directAnswer}
      bestFor={{
        us: 'Your team wants to spend less time preparing repeat community answers, approve drafts before posting, and follow questions through resolution.',
        them: 'Your team prioritizes a customer messaging inbox with live chat, email, WhatsApp and social conversations, or a free self-hosted MIT-licensed core.',
      }}
      rows={[
        { feature: 'Community channels', us: 'Discord, Slack, GitHub, Discourse, Circle, Telegram, email, Google Chat and website AI Chat.', them: 'Website chat, email, WhatsApp, SMS and social channels; Slack can be used to respond to inbox conversations.' },
        { feature: 'Answer workflow', us: 'A drafting agent uses your guides, a separate reviewing agent checks the reply, and your team approves by default. Automatic community replies are off by default.', them: 'Captain can answer customers, help agents draft replies, and hand conversations to people.' },
        { feature: 'Knowledge', us: 'Import guides, FAQs, web pages, files, GitHub content and Notion; save useful ticket resolutions to the knowledge base.', them: 'Captain learns from documents, FAQs and past conversations.' },
        { feature: 'Pricing model', us: OUR_PRICING_MODEL, them: 'Cloud pricing is per agent, with a free website-chat plan. Paid plans include Captain credits. Self-hosted paid editions are also priced per agent.' },
        { feature: 'Self-hosted AI', us: 'AGPL-3.0 application with drafting and review agents; provide your own AI provider and infrastructure.', them: 'The free MIT-licensed Community Edition excludes Captain AI. Captain is included with Premium Support and Enterprise licenses.' },
      ]}
      featuredAlternatives={['chatbase', 'inkeep', 'intercom', 'ticketcord']}
    />
  )
}
