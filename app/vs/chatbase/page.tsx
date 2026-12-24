import { publicPageMetadata } from '@/lib/marketing/metadata'
import { COMPARISON_BUYER_CONTENT } from '@/lib/marketing/comparison-buyer-content'
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { ComparisonPage } from '@/components/marketing/comparison-page'
import { marketingSiteEnabled } from '@/lib/site'
import { OUR_PRICING_MODEL } from '@/lib/marketing/comparison-pricing'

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


export const dynamic = 'force-dynamic'
export const metadata: Metadata = publicPageMetadata({
  title: COMPARISON_BUYER_CONTENT['chatbase'].title,
  description: COMPARISON_BUYER_CONTENT['chatbase'].description,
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
      intro={COMPARISON_BUYER_CONTENT['chatbase'].directAnswer}
      rows={[
        {
          feature: 'Channels',
          us: 'Discord, Slack, Discourse, Circle, GitHub, Telegram, email, Google Chat, and AI Chat on your website.',
          them: 'Chat, email, voice, Slack, and other connected messaging channels.',
        },
        {
          feature: 'Pricing model',
          us: OUR_PRICING_MODEL,
          them: `Monthly plans: Hobby at $${CHATBASE_HOBBY_ANNUAL_DOLLARS} billed yearly ($${CHATBASE_HOBBY_MONTHLY_DOLLARS} billed monthly), Basic at $${CHATBASE_BASIC_ANNUAL_DOLLARS} ($${CHATBASE_BASIC_MONTHLY_DOLLARS}), and Business at $${CHATBASE_BUSINESS_ANNUAL_DOLLARS} ($${CHATBASE_BUSINESS_MONTHLY_DOLLARS}), with Enterprise quoted. Basic and up list unlimited members with no seat fees; extra AI agents are $${CHATBASE_EXTRA_AGENT_DOLLARS} each a month.`,
        },
        {
          feature: 'AI usage',
          us: 'Included in every hosted plan, up to the plan’s AI reply allowance. You can connect your own AI provider instead.',
          them: `Message credits: ${CHATBASE_HOBBY_CREDITS.toLocaleString('en-US')}, ${CHATBASE_BASIC_CREDITS.toLocaleString('en-US')}, or ${CHATBASE_BUSINESS_CREDITS.toLocaleString('en-US')} a month by plan. Each AI model request uses credits depending on the model you choose, and auto-recharge is $${CHATBASE_RECHARGE_DOLLARS_PER_1000_CREDITS} per 1,000 credits.`,
        },
        {
          feature: 'Answer workflow',
          us: 'A drafting agent prepares a reply from your guides, a separate review agent checks it, and your team approves by default. Automatic community replies are off by default.',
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
        us: 'You want to spend less time preparing repeat answers, track community questions through resolution, and retain control of what gets posted.',
        them: 'You need chat, email, and voice agents with configured procedures and customer actions.',
      }}
      featuredAlternatives={['chatwoot', 'inkeep', 'intercom', 'kapa-ai']}
    />
  )
}
