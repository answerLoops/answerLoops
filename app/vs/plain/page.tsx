import { publicPageMetadata } from '@/lib/marketing/metadata'
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { ComparisonPage } from '@/components/marketing/comparison-page'
import { marketingSiteEnabled } from '@/lib/site'
import { OUR_PER_SEAT_ANSWER, OUR_PRICING_MODEL } from '@/lib/marketing/comparison-pricing'

// What Plain lists on plain.com/pricing, read December 3, 2026.
const PLAIN_FOUNDATION_ANNUAL_DOLLARS = 45
const PLAIN_FOUNDATION_MONTHLY_DOLLARS = 55
const PLAIN_HORIZON_ANNUAL_DOLLARS = 99
const PLAIN_HORIZON_MONTHLY_DOLLARS = 139
const PLAIN_FOUNDATION_CREDITS = 1000
const PLAIN_HORIZON_CREDITS = 2500
const PLAIN_CREDITS_PER_RESOLUTION = 100

export const dynamic = 'force-dynamic'
export const metadata: Metadata = publicPageMetadata({
  title: 'Plain Alternatives: answerLoops vs Plain',
  description:
    'Looking for a Plain alternative? Compare answerLoops and Plain on channels, per-user vs workspace pricing, AI credits, and self-hosting, plus Plain vs Pylon.',
  path: '/vs/plain',
})
export default function Page() {
  // Not served by a self-hosted install: there is no hosted plan to sell there,
  // and the page would be advertising our pricing from somebody else's domain.
  if (!marketingSiteEnabled()) notFound()

  return (
    <ComparisonPage
      competitor="Plain"
      slug="plain"
      source="https://www.plain.com/pricing"
      reviewedOn="December 3, 2026"
      competitorSummary="Plain offers a B2B support workspace, AI assistants and agents, workflows, and APIs."
      heroTitle="Plain Alternative for Community Support"
      intro="Plain and answerLoops both help teams manage conversations and use AI. If your priority is getting time back across community channels, answerLoops brings questions into one ticket queue, drafts from your guides, and lets your team approve replies by default."
      rows={[
        {
          feature: 'Channels',
          us: 'Discord, Slack, Discourse, Circle, GitHub, Telegram, email, Google Chat, and AI Chat on your website.',
          them: 'Slack, Microsoft Teams, Discord, email, chat, and a customer portal.',
        },
        {
          feature: 'Pricing model',
          us: OUR_PRICING_MODEL,
          them: `Per user per month: Foundation at $${PLAIN_FOUNDATION_ANNUAL_DOLLARS} billed annually ($${PLAIN_FOUNDATION_MONTHLY_DOLLARS} monthly) and Horizon at $${PLAIN_HORIZON_ANNUAL_DOLLARS} billed annually ($${PLAIN_HORIZON_MONTHLY_DOLLARS} monthly), with Frontier quoted.`,
        },
        {
          feature: 'AI usage',
          us: 'AI replies are included up to the plan’s allowance. Drafts held for your team do not count against it.',
          them: `AI runs on credits: ${PLAIN_FOUNDATION_CREDITS.toLocaleString('en-US')} a month on Foundation and ${PLAIN_HORIZON_CREDITS.toLocaleString('en-US')} on Horizon. Plain lists its Customer Agent at ${PLAIN_CREDITS_PER_RESOLUTION} credits per resolution, with more credits available to buy.`,
        },
        {
          feature: 'Answer workflow',
          us: 'A drafting agent prepares a reply from your guides, a separate review agent checks it, and your team approves by default. Automatic community replies are off by default.',
          them: 'AI assistants and multiple agents work alongside people, with configurable workflows.',
        },
        {
          feature: 'Knowledge',
          us: 'Shared knowledge from imported sources and promoted resolutions.',
          them: 'Connected knowledge and a knowledge base built from support conversations.',
        },
        {
          feature: 'Deployment',
          us: 'Managed plans, or run the AGPL-3.0 application on your own infrastructure.',
          them: 'Hosted service. Plain’s pricing page does not list a self-hosted option.',
        },
      ]}
      bestFor={{
        us: 'You manage a community across several channels and want to turn your existing guides into reviewed replies while tracking questions to resolution.',
        them: 'You want a B2B support workspace with multiple AI agents, workflow automation, and an extensible API.',
      }}
      featuredAlternatives={['pylon', 'intercom', 'zendesk-ai', 'kapa-ai']}
      faq={[
        {
          question: 'What is the best Plain alternative for community support?',
          answer:
            'If your users ask questions in Discord, Discourse, Circle, Slack, GitHub, or Telegram, answerLoops turns each question into a ticket, prepares a reply from your documentation, and holds it for your team to approve by default. Plain is a B2B support workspace, so it fits teams handling account-based support through Slack, email, and a customer portal.',
        },
        {
          question: 'How does Plain compare with Pylon?',
          answer:
            'Both are B2B support workspaces with AI agents. Plain publishes per-user monthly prices with an included AI credit allowance and offers a customer portal. Pylon adds account and product intelligence, phone, and WhatsApp, and offers per-seat annual contract pricing. Neither lists a self-hosted option.',
        },
        {
          question: 'Is answerLoops priced per user like Plain?',
          answer: `No. ${OUR_PER_SEAT_ANSWER}`,
        },
        {
          question: 'Can I self-host a Plain alternative?',
          answer:
            'Yes. answerLoops is open source under AGPL-3.0, so you can run the full application on your own infrastructure with your own AI provider, or use a managed plan instead.',
        },
      ]}
    />
  )
}
