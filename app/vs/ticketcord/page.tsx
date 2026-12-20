import { publicPageMetadata } from '@/lib/marketing/metadata'
import { COMPARISON_BUYER_CONTENT } from '@/lib/marketing/comparison-buyer-content'
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { ComparisonPage } from '@/components/marketing/comparison-page'
import { marketingSiteEnabled } from '@/lib/site'
import { OUR_PRICING_MODEL } from '@/lib/marketing/comparison-pricing'

// What TicketCord lists on ticketcord.com/pricing and its AI help pages, read
// December 3, 2026. Prices are in euros, billed monthly.
const TICKETCORD_BASIC_EUROS = '€3.50'
const TICKETCORD_PRO_EUROS = '€6.99'
const TICKETCORD_ENTERPRISE_EUROS = '€12.99'
const TICKETCORD_PRO_MONTHLY_ANSWERS = 710
const TICKETCORD_ENTERPRISE_MONTHLY_ANSWERS = 2100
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
      reviewedOn="December 3, 2026"
      competitorSummary="TicketCord is a hosted Discord ticket bot with ModMail, ticket panels, and an AI assistant on its paid AI plans."
      intro={COMPARISON_BUYER_CONTENT['ticketcord'].directAnswer}
      rows={[
        {
          feature: 'Channels',
          us: 'Discord, Slack, Discourse, Circle, GitHub, Telegram, email, Google Chat, and AI Chat on your website.',
          them: 'Discord tickets and ModMail, with a web dashboard for staff.',
        },
        {
          feature: 'Pricing model',
          us: OUR_PRICING_MODEL,
          them: `Free, Basic at ${TICKETCORD_BASIC_EUROS}, Pro at ${TICKETCORD_PRO_EUROS}, and Enterprise at ${TICKETCORD_ENTERPRISE_EUROS} a month, with lower yearly prices.`,
        },
        {
          feature: 'AI usage',
          us: 'Included in every plan, up to the plan’s AI reply allowance. You can bring your own AI provider.',
          them: `Pro and Enterprise only, as a monthly token allowance that TicketCord estimates at about ${TICKETCORD_PRO_MONTHLY_ANSWERS} and ${TICKETCORD_ENTERPRISE_MONTHLY_ANSWERS.toLocaleString('en-US')} knowledge-base answers. Free and Basic have no AI.`,
        },
        {
          feature: 'Answer workflow',
          us: 'An answer agent drafts from workspace knowledge, a review agent scores it, and automatic replies go out only when enabled for the channel and above its confidence threshold.',
          them: 'The AI assistant answers members directly without staff approval for each reply, and staff also get private AI drafts.',
        },
        {
          feature: 'Knowledge sources',
          us: 'Web pages and sites, file uploads, GitHub repositories, Notion, written answers, and resolved tickets.',
          them: `Web pages, Discord channels, GitHub repositories, files, and written answers: ${TICKETCORD_PRO_SOURCES} sources on Pro and ${TICKETCORD_ENTERPRISE_SOURCES} on Enterprise.`,
        },
        {
          feature: 'Deployment',
          us: 'Managed plans, or run the AGPL-3.0 application on your own infrastructure.',
          them: 'Hosted service, with each bot running as your own Discord application.',
        },
      ]}
      bestFor={{
        us: 'Your community asks in Discord and other places, and you want AI on every plan with a confidence threshold deciding what is posted without review.',
        them: 'Your support lives only in Discord and you want an inexpensive ticket bot with panels, transcripts, and ModMail.',
      }}
      featuredAlternatives={['kapa-ai', 'pylon', 'chatbase', 'bettermode']}
    />
  )
}
