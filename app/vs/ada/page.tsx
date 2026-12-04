import { publicPageMetadata } from '@/lib/marketing/metadata'
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { ComparisonPage } from '@/components/marketing/comparison-page'
import { marketingSiteEnabled } from '@/lib/site'
import { PLANS } from '@/lib/billing/plans'
import { formatPrice } from '@/lib/marketing/pricing'

// What Ada says on ada.cx/platform and ada.cx/pricing, read December 3, 2026.
// Ada publishes no prices: its pricing page books a demo.
const ADA_LANGUAGES = 60

// What Zendesk lists on zendesk.com/pricing, read December 3, 2026. Same
// figures as /vs/zendesk-ai; keep them in step.
const ZENDESK_SUITE_TEAM_CENTS = 5500
const ZENDESK_PAYG_RESOLUTION_CENTS = 200

const { standard, pro } = PLANS

export const dynamic = 'force-dynamic'
export const metadata: Metadata = publicPageMetadata({
  title: 'Ada Alternatives: answerLoops vs Ada',
  description:
    'Looking for an Ada alternative? Compare an enterprise AI customer service agent sold by demo with published, flat-priced AI answers for community channels, plus Ada vs Zendesk.',
  path: '/vs/ada',
})
export default function Page() {
  // Not served by a self-hosted install: there is no hosted plan to sell there,
  // and the page would be advertising our pricing from somebody else's domain.
  if (!marketingSiteEnabled()) notFound()

  return (
    <ComparisonPage
      competitor="Ada"
      slug="ada"
      source="https://www.ada.cx/platform/"
      reviewedOn="December 3, 2026"
      competitorSummary="Ada is an AI customer service agent for enterprise teams, working across voice, email, and messaging alongside an existing helpdesk."
      intro="Ada and answerLoops both answer customer questions with AI and route the rest to people. Compare the channels your customers use, how pricing is published, and whether you want to operate the application yourself."
      rows={[
        {
          feature: 'Channels',
          us: 'Discord, Slack, Discourse, Circle, GitHub, Telegram, email, Google Chat, and AI Chat on your website.',
          them: 'Voice, email, web chat, in-app messaging, WhatsApp, SMS, Messenger, Instagram, and custom channels.',
        },
        {
          feature: 'Pricing model',
          us: `Published flat monthly plans per workspace: ${formatPrice(standard.priceMonthly)} for an estimated ${(standard.deflectionsPerMonth ?? 0).toLocaleString('en-US')} AI replies, or ${formatPrice(pro.priceMonthly)} for ${(pro.deflectionsPerMonth ?? 0).toLocaleString('en-US')}.`,
          them: 'No published prices. Ada describes conversation-based pricing, with resolution-based pricing for some enterprises, and quotes after a demo.',
        },
        {
          feature: 'AI usage',
          us: 'Included in every plan, up to the plan’s AI reply allowance. You can bring your own AI provider.',
          them: `An AI agent resolves conversations on its own and serves customers in up to ${ADA_LANGUAGES} languages.`,
        },
        {
          feature: 'Answer workflow',
          us: 'An answer agent drafts from workspace knowledge, a review agent checks it, and automatic replies go out when enabled and above the configured threshold.',
          them: 'The AI agent answers customers and routes them to human agents, including escalating sensitive or high-value requests.',
        },
        {
          feature: 'Helpdesk',
          us: 'Its own shared ticket queue for questions the AI does not answer, plus MCP and REST tools.',
          them: 'Connects to helpdesks and CRMs including Zendesk, Salesforce, Freshdesk, Gorgias, Kustomer, and ServiceNow.',
        },
        {
          feature: 'Deployment',
          us: 'Managed plans, or run the AGPL-3.0 application on your own infrastructure.',
          them: 'Hosted service. Ada’s pages do not list a self-hosted option.',
        },
      ]}
      bestFor={{
        us: 'Your customers ask in community channels or on your website, and you want published pricing, control over automatic replies, and the option to self-host.',
        them: 'You run a large, regulated customer service operation across voice, email, and messaging, and want an AI agent connected to your existing helpdesk.',
      }}
      featuredAlternatives={['zendesk-ai', 'intercom', 'respond-io', 'forethought']}
      faq={[
        {
          question: 'How does Ada compare with Zendesk?',
          answer: `Ada is an AI agent that connects to a helpdesk, including Zendesk, rather than a helpdesk itself, and it quotes prices after a demo. Zendesk is a support suite with its own AI agents, priced per agent (Suite Team is listed at ${formatPrice(ZENDESK_SUITE_TEAM_CENTS)} a month billed annually) plus ${formatPrice(ZENDESK_PAYG_RESOLUTION_CENTS)} per pay-as-you-go automated resolution beyond the plan’s allowance.`,
        },
        {
          question: 'Does Ada publish its pricing?',
          answer:
            'No. Ada’s pricing page asks you to book a demo. Its platform page describes conversation-based pricing, and resolution-based pricing for some enterprises. answerLoops publishes its plan prices and AI reply allowances on its pricing page.',
        },
        {
          question: 'What is an Ada alternative for community support?',
          answer:
            'If your customers ask in Discord, Slack, Discourse, Circle, GitHub, or Telegram, answerLoops answers them from your documentation and sends anything it can’t answer to a shared ticket queue. Ada focuses on voice, email, and consumer messaging channels for enterprise customer service.',
        },
        {
          question: 'Can I self-host an Ada alternative?',
          answer:
            'Yes. answerLoops is open source under AGPL-3.0, so you can run the full application on your own infrastructure with your own AI provider, or use a managed plan instead.',
        },
      ]}
    />
  )
}
