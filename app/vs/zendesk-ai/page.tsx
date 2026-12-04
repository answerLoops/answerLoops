import { publicPageMetadata } from '@/lib/marketing/metadata'
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { ComparisonPage } from '@/components/marketing/comparison-page'
import { marketingSiteEnabled } from '@/lib/site'
import { PLANS } from '@/lib/billing/plans'
import { formatPrice } from '@/lib/marketing/pricing'

// What Zendesk lists on zendesk.com/pricing, read December 3, 2026. Kept in
// cents so the page formats them the same way as our own prices.
const ZENDESK_SUITE_TEAM_CENTS = 5500
const ZENDESK_SUITE_PROFESSIONAL_CENTS = 11500
const ZENDESK_SUITE_TEAM_INCLUDED_RESOLUTIONS = 5
const ZENDESK_SUITE_PROFESSIONAL_INCLUDED_RESOLUTIONS = 10
const ZENDESK_COMMITTED_RESOLUTION_CENTS = 150
const ZENDESK_PAYG_RESOLUTION_CENTS = 200
const ZENDESK_COPILOT_CENTS = 5000

const { standard, pro } = PLANS

export const dynamic = 'force-dynamic'
export const metadata: Metadata = publicPageMetadata({
  title: 'Zendesk AI Alternatives: answerLoops vs Zendesk AI',
  description:
    'Looking for a Zendesk AI alternative? Compare per-agent seats and per-resolution AI charges with a flat answerLoops plan, plus Zendesk vs Intercom Fin.',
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
      intro="Compare the scope of the support platform and the total operating cost. Zendesk combines agent seats, plan allowances, and optional add-ons; answerLoops combines a hosted AI reply allowance with separate model costs, or can be self-hosted."
      rows={[
        {
          feature: 'Platform',
          us: 'Community questions and a shared ticket queue, with an answer agent drafting from documentation and a review agent checking each draft.',
          them: 'A customer-service suite with ticketing, AI agents, and additional support-operations products.',
        },
        {
          feature: 'Pricing model',
          us: `Flat monthly plan per workspace: ${formatPrice(standard.priceMonthly)} for an estimated ${(standard.deflectionsPerMonth ?? 0).toLocaleString('en-US')} AI replies, or ${formatPrice(pro.priceMonthly)} for ${(pro.deflectionsPerMonth ?? 0).toLocaleString('en-US')}. No per-seat charge.`,
          them: `Per agent per month, billed annually: Suite Team at ${formatPrice(ZENDESK_SUITE_TEAM_CENTS)} and Suite Professional at ${formatPrice(ZENDESK_SUITE_PROFESSIONAL_CENTS)}, with higher prices billed monthly.`,
        },
        {
          feature: 'AI resolutions',
          us: 'AI replies are included up to the plan’s allowance. Drafts held for your team do not count against it.',
          them: `Suite Team includes ${ZENDESK_SUITE_TEAM_INCLUDED_RESOLUTIONS} automated resolutions per agent a month and Suite Professional ${ZENDESK_SUITE_PROFESSIONAL_INCLUDED_RESOLUTIONS}. Beyond that, Zendesk lists ${formatPrice(ZENDESK_COMMITTED_RESOLUTION_CENTS)} per committed resolution or ${formatPrice(ZENDESK_PAYG_RESOLUTION_CENTS)} pay-as-you-go.`,
        },
        {
          feature: 'AI help for your team',
          us: 'Drafts that aren’t sent automatically wait for your team to review before anything is posted.',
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
        us: 'You want documentation-based answers across community channels, control over automatic replies, and the option to operate the AGPL-3.0 application yourself.',
        them: 'You need the broader Zendesk suite and want to evaluate its AI agents alongside existing support operations.',
      }}
      featuredAlternatives={['intercom', 'olark', 'helpcrunch', 'chatbase']}
      faq={[
        {
          question: 'What is a cheaper alternative to Zendesk AI?',
          answer: `answerLoops starts at ${formatPrice(standard.priceMonthly)} a month for the whole workspace, with an estimated ${(standard.deflectionsPerMonth ?? 0).toLocaleString('en-US')} AI replies included. Zendesk charges per agent and per automated resolution beyond each plan’s allowance, so its cost grows with both team size and AI volume.`,
        },
        {
          question: 'How does Zendesk compare with Intercom Fin?',
          answer:
            'Both pair a helpdesk with an AI agent that is billed by outcome. Zendesk sells per-agent Suite plans with a small number of automated resolutions included. Fin can run inside Intercom or connect to another helpdesk, and is billed per outcome.',
        },
        {
          question: 'How does Zendesk compare with Olark?',
          answer:
            'Olark is website live chat with an AI agent that learns from your site and hands off to your team. Zendesk is a broader support suite with ticketing, AI agents, and add-ons for support operations. Olark centers on the chat on your website; Zendesk covers the wider support operation.',
        },
        {
          question: 'Can I replace Zendesk AI with answerLoops?',
          answer:
            'If your questions come through community channels such as Discord, Slack, Discourse, Circle, GitHub, or Telegram, or through AI Chat on your website, answerLoops can answer them from your documentation and route the rest to its own ticket queue. If you rely on the wider Zendesk suite to run a large support operation, answerLoops fits better alongside it than as a replacement.',
        },
      ]}
    />
  )
}
