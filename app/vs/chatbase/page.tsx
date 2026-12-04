import { publicPageMetadata } from '@/lib/marketing/metadata'
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { ComparisonPage } from '@/components/marketing/comparison-page'
import { marketingSiteEnabled } from '@/lib/site'
import { PLANS } from '@/lib/billing/plans'
import { formatPrice } from '@/lib/marketing/pricing'

// What Chatbase lists on chatbase.co/pricing, read December 3, 2026.
// Monthly-equivalent prices: "annual" is billed yearly, "monthly" billed monthly.
const CHATBASE_HOBBY_ANNUAL_DOLLARS = 32
const CHATBASE_HOBBY_MONTHLY_DOLLARS = 40
const CHATBASE_BASIC_ANNUAL_DOLLARS = 120
const CHATBASE_BASIC_MONTHLY_DOLLARS = 150
const CHATBASE_BUSINESS_ANNUAL_DOLLARS = 400
const CHATBASE_BUSINESS_MONTHLY_DOLLARS = 500
const CHATBASE_HOBBY_CREDITS = 700
const CHATBASE_BASIC_CREDITS = 4000
const CHATBASE_BUSINESS_CREDITS = 15000
const CHATBASE_RECHARGE_DOLLARS_PER_1000_CREDITS = 40
const CHATBASE_EXTRA_AGENT_DOLLARS = 25

const { standard, pro } = PLANS

export const dynamic = 'force-dynamic'
export const metadata: Metadata = publicPageMetadata({
  title: 'Chatbase Alternatives: answerLoops vs Chatbase',
  description:
    'Looking for a Chatbase alternative? Compare answerLoops and Chatbase on community channels, message credits vs AI replies, and self-hosting (AGPL-3.0).',
  path: '/vs/chatbase',
})
export default function Page() {
  // Not served by a self-hosted install: there is no hosted plan to sell there,
  // and the page would be advertising our pricing from somebody else's domain.
  if (!marketingSiteEnabled()) notFound()

  return (
    <ComparisonPage
      competitor="Chatbase"
      slug="chatbase"
      source="https://www.chatbase.co/pricing"
      reviewedOn="December 3, 2026"
      competitorSummary="Chatbase offers AI agents for chat, email, and voice, with a helpdesk for AI and human conversations."
      intro="Chatbase now covers more than a website widget. Compare its customer-service channels and agent configuration with answerLoops’ community ticket workflow and self-hosting option."
      rows={[
        {
          feature: 'Channels',
          us: 'Discord, Slack, Discourse, Circle, GitHub, Telegram, email, Google Chat, and AI Chat on your website.',
          them: 'Chat, email, voice, Slack, and other connected messaging channels.',
        },
        {
          feature: 'Pricing model',
          us: `Flat monthly plan per workspace: ${formatPrice(standard.priceMonthly)} for an estimated ${(standard.deflectionsPerMonth ?? 0).toLocaleString('en-US')} AI replies, or ${formatPrice(pro.priceMonthly)} for ${(pro.deflectionsPerMonth ?? 0).toLocaleString('en-US')}. No per-seat charge.`,
          them: `Flat monthly plans: Hobby at $${CHATBASE_HOBBY_ANNUAL_DOLLARS} billed yearly ($${CHATBASE_HOBBY_MONTHLY_DOLLARS} billed monthly), Basic at $${CHATBASE_BASIC_ANNUAL_DOLLARS} ($${CHATBASE_BASIC_MONTHLY_DOLLARS}), and Business at $${CHATBASE_BUSINESS_ANNUAL_DOLLARS} ($${CHATBASE_BUSINESS_MONTHLY_DOLLARS}), with Enterprise quoted. Basic and up list unlimited members with no seat fees; extra AI agents are $${CHATBASE_EXTRA_AGENT_DOLLARS} each a month.`,
        },
        {
          feature: 'AI usage',
          us: 'Included in every hosted plan, up to the plan’s AI reply allowance. You can connect your own AI provider instead.',
          them: `Message credits: ${CHATBASE_HOBBY_CREDITS.toLocaleString('en-US')}, ${CHATBASE_BASIC_CREDITS.toLocaleString('en-US')}, or ${CHATBASE_BUSINESS_CREDITS.toLocaleString('en-US')} a month by plan. Each AI model request uses credits depending on the model you choose, and auto-recharge is $${CHATBASE_RECHARGE_DOLLARS_PER_1000_CREDITS} per 1,000 credits.`,
        },
        {
          feature: 'Answer workflow',
          us: 'An answer agent drafts from workspace knowledge, a review agent checks it, and automatic replies go out when enabled and above the configured threshold.',
          them: 'Configurable agent instructions, procedures, actions, and a shared AI/human helpdesk.',
        },
        {
          feature: 'Knowledge',
          us: 'Import files, URLs, GitHub content, and Notion pages; promote useful ticket resolutions.',
          them: 'Connected data sources supply agent context; a playground supports testing.',
        },
        {
          feature: 'Deployment',
          us: 'Managed plans, or run the AGPL-3.0 application on your own infrastructure.',
          them: 'Hosted service. Chatbase’s pricing page does not list a self-hosted option.',
        },
      ]}
      bestFor={{
        us: 'You want documentation-based answers across community channels, control over automatic replies, and the option to operate the AGPL-3.0 application yourself.',
        them: 'You need chat, email, and voice agents with configured procedures and customer actions.',
      }}
      featuredAlternatives={['intercom', 'olark', 'helpcrunch', 'kapa-ai']}
      faq={[
        {
          question: 'What is the best Chatbase alternative for community support?',
          answer:
            'If your customers ask questions in Discord, Discourse, Circle, Slack, GitHub, or Telegram, answerLoops answers them there from your documentation, has a second AI check each draft, and sends anything it can’t answer to a shared ticket queue. Chatbase is built around website chat, email, and voice agents with configured actions.',
        },
        {
          question: 'How do Chatbase message credits compare with answerLoops AI replies?',
          answer: `Chatbase charges message credits for each AI model request, and the number depends on the model you pick. answerLoops plans list an estimated number of AI replies instead: ${(standard.deflectionsPerMonth ?? 0).toLocaleString('en-US')} on Standard at ${formatPrice(standard.priceMonthly)} a month and ${(pro.deflectionsPerMonth ?? 0).toLocaleString('en-US')} on Pro at ${formatPrice(pro.priceMonthly)}, with AI usage included.`,
        },
        {
          question: 'Is answerLoops priced per seat?',
          answer: `No. answerLoops plans are a flat monthly price per workspace, starting at ${formatPrice(standard.priceMonthly)} a month, and the price depends on how many AI replies you need rather than how many people are on your team.`,
        },
        {
          question: 'Can I self-host a Chatbase alternative?',
          answer:
            'Yes. answerLoops is open source under AGPL-3.0, so you can run the full application on your own infrastructure with your own AI provider, or use a managed plan instead.',
        },
      ]}
    />
  )
}
