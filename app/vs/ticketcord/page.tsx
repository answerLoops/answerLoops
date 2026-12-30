import { publicPageMetadata } from '@/lib/marketing/metadata'
import { COMPARISON_BUYER_CONTENT } from '@/lib/marketing/comparison-buyer-content'
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { ComparisonPage } from '@/components/marketing/comparison-page'
import { marketingSiteEnabled } from '@/lib/site'
import { OUR_PRICING_MODEL } from '@/lib/marketing/comparison-pricing'

// What TicketCord lists on ticketcord.com/pricing, its plans page and its
// feature docs, read December 30, 2026. Prices are in euros, billed monthly.
const TICKETCORD_BASIC_EUROS = '€3.50'
const TICKETCORD_PRO_EUROS = '€6.99'
const TICKETCORD_ENTERPRISE_EUROS = '€12.99'
const TICKETCORD_PRO_MONTHLY_TOKENS = '10 million'
const TICKETCORD_ENTERPRISE_MONTHLY_TOKENS = '30 million'
const TICKETCORD_PRO_SOURCES = 2
const TICKETCORD_ENTERPRISE_SOURCES = 15

export const dynamic = 'force-dynamic'
export const metadata: Metadata = publicPageMetadata({
  title: COMPARISON_BUYER_CONTENT['ticketcord'].title,
  description: COMPARISON_BUYER_CONTENT['ticketcord'].description,
  path: '/vs/ticketcord',
})
export default function Page() {
  // Not served by a self-hosted install: there is no hosted plan to sell there,
  // and the page would be advertising our pricing from somebody else's domain.
  if (!marketingSiteEnabled()) notFound()

  return (
    <ComparisonPage
      competitor="TicketCord"
      slug="ticketcord"
      source="https://ticketcord.com/pricing"
      reviewedOn="December 30, 2026"
      competitorSummary="TicketCord is a hosted Discord ticket bot with ModMail, ticket panels, and an AI assistant on its paid AI plans."
      intro={COMPARISON_BUYER_CONTENT['ticketcord'].directAnswer}
      rows={[
        {
          feature: 'Channels',
          us: 'Discord, Slack, Discourse, Circle, GitHub, Telegram, email, Google Chat, and AI Chat on your website.',
          them: 'Discord and ModMail. Pro and Enterprise also include email and website chat, which open tickets in Discord.',
        },
        {
          feature: 'Pricing model',
          us: OUR_PRICING_MODEL,
          them: `Free, Basic at ${TICKETCORD_BASIC_EUROS}, Pro at ${TICKETCORD_PRO_EUROS}, and Enterprise at ${TICKETCORD_ENTERPRISE_EUROS} a month, with lower yearly prices.`,
        },
        {
          feature: 'AI usage',
          us: 'Included in every plan, up to the plan’s AI reply allowance. You can bring your own AI provider.',
          them: `${TICKETCORD_PRO_MONTHLY_TOKENS} AI tokens per month on Pro and ${TICKETCORD_ENTERPRISE_MONTHLY_TOKENS} on Enterprise, shared across AI features. Free and Basic do not include Atlas ticket answers.`,
        },
        {
          feature: 'Answer workflow',
          us: 'An answer agent drafts from workspace knowledge, a review agent scores it, and automatic replies go out only when enabled for the channel and above its confidence threshold.',
          them: 'By default the AI assistant answers members without staff approval for each reply, and staff also get private AI drafts.',
        },
        {
          feature: 'Knowledge sources',
          us: 'Web pages and sites, file uploads, GitHub repositories, Notion, written answers, and resolved tickets.',
          them: `${TICKETCORD_PRO_SOURCES} sources per server on Pro and ${TICKETCORD_ENTERPRISE_SOURCES} on Enterprise. GitHub repository sources are available on Enterprise and during the trial.`,
        },
        {
          feature: 'Deployment',
          us: 'Managed plans, or run the AGPL-3.0 application on your own infrastructure.',
          them: 'Hosted service, with each bot running as your own Discord application.',
        },
      ]}
      bestFor={{
        us: 'Your community asks in Discord and other places, and you want AI on every plan with a confidence threshold deciding what is posted without review.',
        them: 'Your team works in Discord and you want an inexpensive ticket bot with panels, transcripts, and ModMail.',
      }}
      featuredAlternatives={['kapa-ai', 'pylon', 'chatbase', 'bettermode']}
    />
  )
}
