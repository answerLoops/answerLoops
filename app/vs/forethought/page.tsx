import { publicPageMetadata } from '@/lib/marketing/metadata'
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { ComparisonPage } from '@/components/marketing/comparison-page'
import { marketingSiteEnabled } from '@/lib/site'
import { PLANS } from '@/lib/billing/plans'
import { formatPrice } from '@/lib/marketing/pricing'

// What Forethought says on forethought.ai/pricing and its platform pages, read
// December 3, 2026. Every plan is "Get a Quote"; no prices are published.

const { standard, pro } = PLANS

export const dynamic = 'force-dynamic'
export const metadata: Metadata = publicPageMetadata({
  title: 'Forethought Alternatives: answerLoops vs Forethought',
  description:
    'Looking for a Forethought alternative? Compare quoted, outcome-based AI agents for enterprise support with flat-priced AI answers for community channels, plus Forethought and Zendesk.',
  path: '/vs/forethought',
})
export default function Page() {
  // Not served by a self-hosted install: there is no hosted plan to sell there,
  // and the page would be advertising our pricing from somebody else's domain.
  if (!marketingSiteEnabled()) notFound()

  return (
    <ComparisonPage
      competitor="Forethought"
      slug="forethought"
      source="https://forethought.ai/pricing"
      reviewedOn="December 3, 2026"
      competitorSummary="Forethought, now part of Zendesk, offers AI agents that resolve, triage, and draft replies for enterprise support teams on top of their helpdesk."
      intro="Forethought and answerLoops both answer support questions with AI and leave the rest to your team. Compare the channels you support, how pricing is published, and whether you want to operate the application yourself."
      rows={[
        {
          feature: 'Channels',
          us: 'Discord, Slack, Discourse, Circle, GitHub, Telegram, email, Google Chat, and AI Chat on your website.',
          them: 'Chat, mobile, email, voice, SMS, Slack, and an API.',
        },
        {
          feature: 'Pricing model',
          us: `Published flat monthly plans per workspace: ${formatPrice(standard.priceMonthly)} for an estimated ${(standard.deflectionsPerMonth ?? 0).toLocaleString('en-US')} AI replies, or ${formatPrice(pro.priceMonthly)} for ${(pro.deflectionsPerMonth ?? 0).toLocaleString('en-US')}.`,
          them: 'Team, Professional, and Enterprise plans, each quoted on request. Forethought describes a platform fee combined with outcome-based pricing.',
        },
        {
          feature: 'AI usage',
          us: 'Included in every plan, up to the plan’s AI reply allowance. You can bring your own AI provider.',
          them: 'Separate AI agents to resolve requests, classify and route tickets, suggest replies to agents, score agent quality, and find knowledge gaps. Some are add-ons.',
        },
        {
          feature: 'Answer workflow',
          us: 'An answer agent drafts from workspace knowledge, a review agent checks it, and automatic replies go out when enabled and above the configured threshold.',
          them: 'The Solve agent resolves requests from knowledge articles and workflows, and transfers to human agents with context.',
        },
        {
          feature: 'Helpdesk',
          us: 'Its own shared ticket queue for questions the AI does not answer, plus MCP and REST tools.',
          them: 'Works with your helpdesk, with integrations for Zendesk, Salesforce, Intercom, Freshworks, ServiceNow, and others.',
        },
        {
          feature: 'Deployment',
          us: 'Managed plans, or run the AGPL-3.0 application on your own infrastructure.',
          them: 'Hosted service. Forethought’s pages do not list a self-hosted option, and it offers a proof of value instead of a free trial.',
        },
      ]}
      bestFor={{
        us: 'Your customers ask in community channels or on your website, and you want published pricing, control over automatic replies, and the option to self-host.',
        them: 'You run an enterprise support team on an established helpdesk and want AI agents for resolution, triage, agent assistance, and QA.',
      }}
      featuredAlternatives={['zendesk-ai', 'ada', 'intercom', 'pylon']}
      faq={[
        {
          question: 'How does Forethought relate to Zendesk?',
          answer:
            'Forethought’s website says it is now part of Zendesk. Its agents also work with other helpdesks, including Salesforce, Intercom, Freshworks, and ServiceNow. Zendesk’s own suite is priced per agent and includes its own AI agents, with charges for automated resolutions beyond each plan’s allowance.',
        },
        {
          question: 'Does Forethought publish its pricing?',
          answer:
            'No. Every Forethought plan is quoted on request, and it describes a platform fee combined with outcome-based pricing. answerLoops publishes its plan prices and AI reply allowances on its pricing page.',
        },
        {
          question: 'What is a Forethought alternative for community support?',
          answer:
            'If your customers ask in Discord, Slack, Discourse, Circle, GitHub, or Telegram, answerLoops answers them from your documentation and sends anything it can’t answer to a shared ticket queue. Forethought is built to sit on top of an enterprise helpdesk across chat, email, and voice.',
        },
        {
          question: 'Can I self-host a Forethought alternative?',
          answer:
            'Yes. answerLoops is open source under AGPL-3.0, so you can run the full application on your own infrastructure with your own AI provider, or use a managed plan instead.',
        },
      ]}
    />
  )
}
