import { publicPageMetadata } from '@/lib/marketing/metadata'
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { ComparisonPage } from '@/components/marketing/comparison-page'
import { marketingSiteEnabled } from '@/lib/site'
import { OUR_PER_SEAT_ANSWER, OUR_PRICING_MODEL } from '@/lib/marketing/comparison-pricing'

// What Pylon lists on usepylon.com/pricing, read December 3, 2026.
const PYLON_PROFESSIONAL_SEAT_DOLLARS = 89
const PYLON_ADVANCED_SEAT_DOLLARS = 139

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
      heroTitle="Pylon alternatives for community support"
      intro="Pylon brings support and account context together for B2B teams. If your team spends hours answering repeat questions across community channels, answerLoops prepares replies from your guides, keeps your team in control, and tracks each question to resolution."
      rows={[
        {
          feature: 'Channels',
          us: 'Discord, Slack, Discourse, Circle, GitHub, Telegram, email, Google Chat, and AI Chat on your website.',
          them: 'Slack, Microsoft Teams, phone, email, WhatsApp, Telegram, and Discord.',
        },
        {
          feature: 'Pricing model',
          us: OUR_PRICING_MODEL,
          them: `Per seat on an annual contract: Professional at $${PYLON_PROFESSIONAL_SEAT_DOLLARS} and Advanced at $${PYLON_ADVANCED_SEAT_DOLLARS} per seat, with Enterprise quoted. Pylon lists a minimum seat count for new customers.`,
        },
        {
          feature: 'AI agents',
          us: 'Included in every plan, up to the plan’s AI reply allowance. You can bring your own AI provider.',
          them: 'Agentic features such as the Support Agent and Slack Agent are used through purchased credits, priced by Pylon’s sales team.',
        },
        {
          feature: 'Answer workflow',
          us: 'A drafting agent prepares a reply from your guides, a separate review agent checks it, and your team approves by default. Automatic community replies are off by default.',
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
        us: 'Your team supports members across community channels and wants to spend less time researching repeat questions, without giving up control of replies.',
        them: 'You want B2B support tied to CRM, product usage, account context, and several kinds of AI agents.',
      }}
      featuredAlternatives={['plain', 'zendesk-ai', 'intercom', 'kapa-ai']}
      faq={[
        {
          question: 'What is the best Pylon alternative for community support?',
          answer:
            'If your customers ask questions in Discord, Discourse, Circle, Slack, GitHub, or Telegram, answerLoops turns each question into a ticket, prepares a reply from your documentation, and holds it for your team to approve by default. Pylon is built around B2B account management, so it fits teams whose support lives in shared Slack channels with paying accounts.',
        },
        {
          question: 'How does Pylon compare with Plain?',
          answer:
            'Both are B2B support workspaces with AI agents. Pylon adds account and product intelligence, phone, and WhatsApp, and offers per-seat annual contract pricing. Plain offers a customer portal and publishes per-user monthly prices with an included AI credit allowance. Neither lists a self-hosted option.',
        },
        {
          question: 'Is answerLoops priced per seat like Pylon?',
          answer: `No. ${OUR_PER_SEAT_ANSWER}`,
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
