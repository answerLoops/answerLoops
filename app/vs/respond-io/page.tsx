import { publicPageMetadata } from '@/lib/marketing/metadata'
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { ComparisonPage } from '@/components/marketing/comparison-page'
import { marketingSiteEnabled } from '@/lib/site'
import { PLANS, TRIAL_DAYS } from '@/lib/billing/plans'
import { formatPrice } from '@/lib/marketing/pricing'

// What respond.io lists on respond.io/pricing, read December 3, 2026. Monthly
// prices are for monthly billing; respond.io lists lower prices billed yearly.
const RESPOND_STARTER_CENTS = 9900
const RESPOND_GROWTH_CENTS = 19900
const RESPOND_ADVANCED_CENTS = 34900
const RESPOND_AI_CREDIT_OVERAGE_CENTS_PER_1000 = 1500
const RESPOND_TRIAL_DAYS = 7

// What Zendesk lists on zendesk.com/pricing, read December 3, 2026. Same
// figure as /vs/zendesk-ai; keep the two in step.
const ZENDESK_SUITE_TEAM_CENTS = 5500

const { standard, pro } = PLANS

export const dynamic = 'force-dynamic'
export const metadata: Metadata = publicPageMetadata({
  title: 'respond.io Alternatives: answerLoops vs respond.io',
  description:
    'Looking for a respond.io alternative? Compare business messaging priced per active contact with flat-priced AI answers for community channels, plus respond.io vs Zendesk.',
  path: '/vs/respond-io',
})
export default function Page() {
  // Not served by a self-hosted install: there is no hosted plan to sell there,
  // and the page would be advertising our pricing from somebody else's domain.
  if (!marketingSiteEnabled()) notFound()

  return (
    <ComparisonPage
      competitor="respond.io"
      slug="respond-io"
      source="https://respond.io/pricing"
      reviewedOn="December 3, 2026"
      competitorSummary="respond.io is a business messaging inbox for B2C sales and support teams, with AI agents across WhatsApp, social, email, and calls."
      intro="respond.io and answerLoops both answer customers with AI and hand the rest to people. Compare where your customers write to you, how each product is priced, and whether you want to operate the application yourself."
      rows={[
        {
          feature: 'Channels',
          us: 'Discord, Slack, Discourse, Circle, GitHub, Telegram, email, Google Chat, and AI Chat on your website.',
          them: 'WhatsApp, Instagram, Facebook Messenger, TikTok, Telegram, Viber, LINE, RCS, email, and calls.',
        },
        {
          feature: 'Pricing model',
          us: `Flat monthly plan per workspace: ${formatPrice(standard.priceMonthly)} for an estimated ${(standard.deflectionsPerMonth ?? 0).toLocaleString('en-US')} AI replies, or ${formatPrice(pro.priceMonthly)} for ${(pro.deflectionsPerMonth ?? 0).toLocaleString('en-US')}. No per-seat or per-contact charge.`,
          them: `Priced by monthly active contacts: Starter at ${formatPrice(RESPOND_STARTER_CENTS)}, Growth at ${formatPrice(RESPOND_GROWTH_CENTS)}, and Advanced at ${formatPrice(RESPOND_ADVANCED_CENTS)} a month billed monthly, with a set number of users and paid extra users. WhatsApp fees are separate.`,
        },
        {
          feature: 'AI usage',
          us: 'Included in every plan, up to the plan’s AI reply allowance. You can bring your own AI provider.',
          them: `AI credits are included in each plan, with extra credits at ${formatPrice(RESPOND_AI_CREDIT_OVERAGE_CENTS_PER_1000)} per 1,000. AI Agents start on Growth; Starter includes AI drafting help for the team.`,
        },
        {
          feature: 'Answer workflow',
          us: 'An answer agent drafts from workspace knowledge, a review agent checks it, and automatic replies go out when enabled and above the configured threshold.',
          them: 'AI Agents reply, qualify leads, and hand conversations to people, learning from your website, PDFs, Google Docs, and CSV tables.',
        },
        {
          feature: 'Built for',
          us: 'Teams answering product questions in community channels and from their documentation.',
          them: 'Mid-market B2C businesses handling high-volume sales and support conversations.',
        },
        {
          feature: 'Deployment',
          us: 'Managed plans, or run the AGPL-3.0 application on your own infrastructure.',
          them: 'Hosted service. respond.io’s pages do not list a self-hosted option.',
        },
      ]}
      bestFor={{
        us: 'Your customers ask in Discord, Slack, Discourse, Circle, GitHub, or on your website, and you want documentation-based answers at a flat price.',
        them: 'You sell and support consumers over WhatsApp, Instagram, Messenger, and TikTok and want one inbox with AI agents for sales and support.',
      }}
      featuredAlternatives={['zendesk-ai', 'chatbase', 'intercom', 'helpcrunch']}
      faq={[
        {
          question: 'How does respond.io compare with Zendesk?',
          answer: `respond.io is a messaging inbox priced by monthly active contacts, aimed at B2C teams that sell and support customers over WhatsApp and social channels. Zendesk is a broader support suite priced per agent, with Suite Team listed at ${formatPrice(ZENDESK_SUITE_TEAM_CENTS)} per agent a month billed annually, and charges for AI resolutions beyond each plan’s allowance.`,
        },
        {
          question: 'What is a respond.io alternative for community support?',
          answer:
            'If your customers ask in Discord, Slack, Discourse, Circle, GitHub, or Telegram, answerLoops answers them from your documentation and sends anything it can’t answer to a shared ticket queue. respond.io centers on consumer messaging apps such as WhatsApp, Instagram, and TikTok.',
        },
        {
          question: 'Does answerLoops charge per contact like respond.io?',
          answer: `No. answerLoops plans are a flat monthly price per workspace, starting at ${formatPrice(standard.priceMonthly)} a month, and the price depends on how many AI replies you need rather than how many people write to you or how many teammates you add.`,
        },
        {
          question: 'Can I try respond.io or answerLoops for free?',
          answer: `respond.io lists a ${RESPOND_TRIAL_DAYS}-day free trial of its Growth plan. answerLoops has a ${TRIAL_DAYS}-day free trial on its hosted plans, and the AGPL-3.0 application is free to run on your own infrastructure.`,
        },
      ]}
    />
  )
}
