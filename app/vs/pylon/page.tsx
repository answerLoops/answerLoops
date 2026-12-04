import { publicPageMetadata } from '@/lib/marketing/metadata'
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { ComparisonPage } from '@/components/marketing/comparison-page'
import { marketingSiteEnabled } from '@/lib/site'
import { PLANS } from '@/lib/billing/plans'
import { formatPrice } from '@/lib/marketing/pricing'

// What Pylon lists on usepylon.com/pricing, read December 3, 2026.
const PYLON_PROFESSIONAL_SEAT_DOLLARS = 89
const PYLON_ADVANCED_SEAT_DOLLARS = 139

const { standard, pro } = PLANS

export const dynamic = 'force-dynamic'
export const metadata: Metadata = publicPageMetadata({
  title: 'Pylon Alternatives and Competitors: answerLoops vs Pylon',
  description:
    'Looking for a Pylon alternative? Compare answerLoops and Pylon on channels, pricing, AI review, and self-hosting (AGPL-3.0), plus how Pylon compares with Plain.',
  path: '/vs/pylon',
})
export default function Page() {
  // Not served by a self-hosted install: there is no hosted plan to sell there,
  // and the page would be advertising our pricing from somebody else's domain.
  if (!marketingSiteEnabled()) notFound()

  return (
    <ComparisonPage
      competitor="Pylon"
      slug="pylon"
      source="https://www.usepylon.com/pricing"
      reviewedOn="December 3, 2026"
      competitorSummary="Pylon combines B2B support with customer context, AI agents, and account and product intelligence."
      intro="Pylon supports Discord, Telegram, and MCP as well as Slack and Teams. Compare the customer context and operational controls your team needs with answerLoops’ documentation-based workflow and self-hosting option."
      rows={[
        {
          feature: 'Channels',
          us: 'Discord, Slack, Discourse, Circle, GitHub, Telegram, email, Google Chat, and AI Chat on your website.',
          them: 'Slack, Microsoft Teams, phone, email, WhatsApp, Telegram, and Discord.',
        },
        {
          feature: 'Pricing model',
          us: `Flat monthly plan per workspace: ${formatPrice(standard.priceMonthly)} for an estimated ${(standard.deflectionsPerMonth ?? 0).toLocaleString('en-US')} AI replies, or ${formatPrice(pro.priceMonthly)} for ${(pro.deflectionsPerMonth ?? 0).toLocaleString('en-US')}. No per-seat charge.`,
          them: `Per seat on an annual contract: Professional at $${PYLON_PROFESSIONAL_SEAT_DOLLARS} and Advanced at $${PYLON_ADVANCED_SEAT_DOLLARS} per seat, with Enterprise quoted. Pylon lists a minimum seat count for new customers.`,
        },
        {
          feature: 'AI agents',
          us: 'Included in every plan, up to the plan’s AI reply allowance. You can bring your own AI provider.',
          them: 'Agentic features such as the Support Agent and Slack Agent are used through purchased credits, priced by Pylon’s sales team.',
        },
        {
          feature: 'Answer workflow',
          us: 'An answer agent drafts from workspace knowledge, a review agent checks it, and automatic replies go out when enabled and above the configured threshold.',
          them: 'Support agents resolve requests across channels, with people handling questions that need judgment.',
        },
        {
          feature: 'Agent access',
          us: 'MCP and REST tools for searching knowledge, generating answers, and creating tickets.',
          them: 'MCP makes customer context available to agents and the team.',
        },
        {
          feature: 'Deployment',
          us: 'Managed plans, or run the AGPL-3.0 application on your own infrastructure.',
          them: 'Hosted service. Pylon’s pricing page lists EU data residency and SOC 2 Type II and does not list a self-hosted option.',
        },
      ]}
      bestFor={{
        us: 'You want documentation-based answers across community channels, control over automatic replies, and the option to operate the AGPL-3.0 application yourself.',
        them: 'You want B2B support tied to CRM, product usage, account context, and several kinds of AI agents.',
      }}
      featuredAlternatives={['plain', 'zendesk-ai', 'intercom', 'kapa-ai']}
      faq={[
        {
          question: 'What is the best Pylon alternative for community support?',
          answer:
            'If your customers ask questions in Discord, Discourse, Circle, Slack, GitHub, or Telegram, answerLoops answers them from your documentation and sends anything it can’t answer to a shared ticket queue. Pylon is built around B2B account management, so it fits teams whose support lives in shared Slack channels with paying accounts.',
        },
        {
          question: 'How does Pylon compare with Plain?',
          answer:
            'Both are B2B support workspaces with AI agents. Pylon adds account and product intelligence, phone, and WhatsApp, and is sold per seat on an annual contract. Plain offers a customer portal and publishes per-user monthly prices with an included AI credit allowance. Neither lists a self-hosted option.',
        },
        {
          question: 'Is answerLoops priced per seat like Pylon?',
          answer: `No. answerLoops plans are a flat monthly price per workspace, starting at ${formatPrice(standard.priceMonthly)} a month, and the price depends on how many AI replies you need rather than how many people are on your team.`,
        },
        {
          question: 'Can I self-host a Pylon alternative?',
          answer:
            'Yes. answerLoops is open source under AGPL-3.0, so you can run the full application on your own infrastructure with your own AI provider, or use a managed plan instead.',
        },
      ]}
    />
  )
}
