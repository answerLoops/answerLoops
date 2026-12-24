import { publicPageMetadata } from '@/lib/marketing/metadata'
import { COMPARISON_BUYER_CONTENT } from '@/lib/marketing/comparison-buyer-content'
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { ComparisonPage } from '@/components/marketing/comparison-page'
import { marketingSiteEnabled } from '@/lib/site'
import { formatPrice } from '@/lib/marketing/pricing'
import { OUR_PRICING_MODEL } from '@/lib/marketing/comparison-pricing'

// What Zendesk lists on zendesk.com/pricing, read December 3, 2026. Kept in
// cents so the page formats them the same way as our own prices.
const ZENDESK_SUITE_TEAM_CENTS = 5500
const ZENDESK_SUITE_PROFESSIONAL_CENTS = 11500
const ZENDESK_SUITE_TEAM_INCLUDED_RESOLUTIONS = 5
const ZENDESK_SUITE_PROFESSIONAL_INCLUDED_RESOLUTIONS = 10
const ZENDESK_COMMITTED_RESOLUTION_CENTS = 150
const ZENDESK_PAYG_RESOLUTION_CENTS = 200
const ZENDESK_COPILOT_CENTS = 5000


export const dynamic = 'force-dynamic'
export const metadata: Metadata = publicPageMetadata({
  title: COMPARISON_BUYER_CONTENT['zendesk-ai'].title,
  description: COMPARISON_BUYER_CONTENT['zendesk-ai'].description,
  path: '/vs/zendesk-ai',
})
export default function Page() {
  // Not served by a self-hosted install: there is no hosted plan to sell there,
  // and the page would be advertising our pricing from somebody else's domain.
  if (!marketingSiteEnabled()) notFound()

  return (
    <ComparisonPage
      competitor="Zendesk AI"
      slug="zendesk-ai"
      source="https://www.zendesk.com/pricing/"
      reviewedOn="December 3, 2026"
      competitorSummary="Zendesk offers a support suite with ticketing, AI agents, and additional products for support operations."
      intro={COMPARISON_BUYER_CONTENT['zendesk-ai'].directAnswer}
      rows={[
        {
          feature: 'Platform',
          us: 'Community questions and a shared ticket queue, with an answer agent drafting from documentation and a review agent checking each draft.',
          them: 'A customer-service suite with ticketing, AI agents, and additional support-operations products.',
        },
        {
          feature: 'Pricing model',
          us: OUR_PRICING_MODEL,
          them: `Per agent per month, billed annually: Suite Team at ${formatPrice(ZENDESK_SUITE_TEAM_CENTS)} and Suite Professional at ${formatPrice(ZENDESK_SUITE_PROFESSIONAL_CENTS)}, with higher prices billed monthly.`,
        },
        {
          feature: 'AI resolutions',
          us: 'AI replies are included up to the plan’s allowance. Drafts held for your team do not count against it.',
          them: `Suite Team includes ${ZENDESK_SUITE_TEAM_INCLUDED_RESOLUTIONS} automated resolutions per agent a month and Suite Professional ${ZENDESK_SUITE_PROFESSIONAL_INCLUDED_RESOLUTIONS}. Beyond that, Zendesk lists ${formatPrice(ZENDESK_COMMITTED_RESOLUTION_CENTS)} per committed resolution or ${formatPrice(ZENDESK_PAYG_RESOLUTION_CENTS)} pay-as-you-go.`,
        },
        {
          feature: 'AI help for your team',
          us: 'Community drafts are checked by a separate agent and wait for team approval by default. Automatic replies are off by default.',
          them: `Copilot is an add-on, listed at ${formatPrice(ZENDESK_COPILOT_CENTS)} per agent a month billed annually.`,
        },
        {
          feature: 'Integrations',
          us: 'Community channel integrations, MCP, and a REST API.',
          them: 'Marketplace integrations and APIs for custom workflows.',
        },
        {
          feature: 'Deployment',
          us: 'Managed plans, or run the AGPL-3.0 application on your own infrastructure.',
          them: 'Hosted service.',
        },
      ]}
      bestFor={{
        us: 'You need a focused community support workspace with workspace-based plans, reviewed drafts from your guides, and a shared queue for follow-up.',
        them: 'You need the broader Zendesk suite and want to evaluate its AI agents alongside existing support operations.',
      }}
      featuredAlternatives={['intercom', 'olark', 'helpcrunch', 'chatbase']}
    />
  )
}
