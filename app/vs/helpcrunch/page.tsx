import { publicPageMetadata } from '@/lib/marketing/metadata'
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { ComparisonPage } from '@/components/marketing/comparison-page'
import { marketingSiteEnabled } from '@/lib/site'
import { PLANS } from '@/lib/billing/plans'
import { formatPrice } from '@/lib/marketing/pricing'

// What HelpCrunch lists on helpcrunch.com/pricing.html, read December 3, 2026.
// Basic and Pro are shown for one team member; "annual" is billed yearly.
const HELPCRUNCH_BASIC_MONTHLY_DOLLARS = 15
const HELPCRUNCH_BASIC_ANNUAL_DOLLARS = 12
const HELPCRUNCH_PRO_MONTHLY_DOLLARS = 25
const HELPCRUNCH_PRO_ANNUAL_DOLLARS = 20
const HELPCRUNCH_UNLIMITED_MONTHLY_DOLLARS = 620
const HELPCRUNCH_UNLIMITED_ANNUAL_DOLLARS = 495
const HELPCRUNCH_PRO_AI_CONVERSATIONS = 50
const HELPCRUNCH_UNLIMITED_AI_CONVERSATIONS = 100

const { standard, pro } = PLANS

export const dynamic = 'force-dynamic'
export const metadata: Metadata = publicPageMetadata({
  title: 'HelpCrunch Alternatives: answerLoops vs HelpCrunch',
  description:
    'Looking for a HelpCrunch alternative? Compare answerLoops and HelpCrunch on channels, per-member vs flat pricing, AI conversation limits, and self-hosting.',
  path: '/vs/helpcrunch',
})
export default function Page() {
  // Not served by a self-hosted install: there is no hosted plan to sell there,
  // and the page would be advertising our pricing from somebody else's domain.
  if (!marketingSiteEnabled()) notFound()

  return (
    <ComparisonPage
      competitor="HelpCrunch"
      slug="helpcrunch"
      source="https://helpcrunch.com/pricing.html"
      reviewedOn="December 3, 2026"
      competitorSummary="HelpCrunch bundles live chat, a shared inbox, chatbots, AI agents, a help center and email tools in one customer messaging product."
      intro="HelpCrunch is an all-in-one customer messaging tool. answerLoops is narrower: it drafts support answers from your documentation, checks them, and posts them in the channels your community already uses. Here is how they line up."
      rows={[
        {
          feature: 'Where people ask',
          us: 'Discord, Slack, Discourse, Circle, GitHub, Telegram, email, Google Chat, and AI Chat on your website.',
          them: 'Live chat on your site and in mobile apps, email, and messengers. The pricing page counts Facebook Pages, Instagram accounts, Telegram bots, Viber bots, and WhatsApp numbers as messenger channels.',
        },
        {
          feature: 'Pricing model',
          us: `Flat monthly plan per workspace: ${formatPrice(standard.priceMonthly)} for an estimated ${(standard.deflectionsPerMonth ?? 0).toLocaleString('en-US')} AI replies, or ${formatPrice(pro.priceMonthly)} for ${(pro.deflectionsPerMonth ?? 0).toLocaleString('en-US')}. No per-seat charge.`,
          them: `Priced by team members and email volume: Basic at $${HELPCRUNCH_BASIC_MONTHLY_DOLLARS} a month and Pro at $${HELPCRUNCH_PRO_MONTHLY_DOLLARS} for one team member ($${HELPCRUNCH_BASIC_ANNUAL_DOLLARS} and $${HELPCRUNCH_PRO_ANNUAL_DOLLARS} billed yearly). Unlimited, with unlimited team members, is $${HELPCRUNCH_UNLIMITED_MONTHLY_DOLLARS} a month ($${HELPCRUNCH_UNLIMITED_ANNUAL_DOLLARS} billed yearly).`,
        },
        {
          feature: 'AI usage',
          us: 'Included in every hosted plan, up to the plan’s AI reply allowance. You can connect your own AI provider instead.',
          them: `AI agents start on Pro, which includes ${HELPCRUNCH_PRO_AI_CONVERSATIONS} AI conversations a month; Unlimited includes ${HELPCRUNCH_UNLIMITED_AI_CONVERSATIONS}. More conversations are bought as extensions. Basic has no AI agents, only a small number of AI Editor requests.`,
        },
        {
          feature: 'What the AI does',
          us: 'Drafts answers from your workspace knowledge. A separate review agent scores each draft before it is sent.',
          them: 'AI agents trained on your content, such as custom answers and knowledge base articles, answer common questions across channels. An AI editor helps your team write replies and help articles.',
        },
        {
          feature: 'Control over automatic replies',
          us: 'Automatic replies are off by default. Below your confidence threshold, a person is pulled in.',
          them: 'Not described on the pricing page.',
        },
        {
          feature: 'Deployment',
          us: 'Managed plans, or run the AGPL-3.0 application on your own infrastructure.',
          them: 'Hosted service. HelpCrunch’s pricing page does not list a self-hosted option.',
        },
      ]}
      bestFor={{
        us: "Your community lives in Discord, Slack, Discourse, or GitHub, and you want drafted answers checked against your documentation before anything is posted.",
        them: "You want one tool for website chat, email, messengers, a help center and email campaigns, and your own agents handle most of the conversations.",
      }}
      featuredAlternatives={['olark', 'intercom', 'chatbase', 'zendesk-ai']}
      faq={[
        {
          question: 'What is the best HelpCrunch alternative for community support?',
          answer:
            'If your customers ask questions in Discord, Discourse, Circle, Slack, GitHub, or Telegram, answerLoops answers them there from your documentation, has a second AI check each draft, and sends anything it can’t answer to a shared ticket queue. HelpCrunch fits teams whose conversations start in website chat, email, and messaging apps.',
        },
        {
          question: 'Is answerLoops priced per seat like HelpCrunch?',
          answer: `No. HelpCrunch’s Basic and Pro plans are priced by the number of team members. answerLoops plans are a flat monthly price per workspace, starting at ${formatPrice(standard.priceMonthly)} a month, and the price depends on how many AI replies you need.`,
        },
        {
          question: 'How many AI answers are included?',
          answer: `HelpCrunch lists ${HELPCRUNCH_PRO_AI_CONVERSATIONS} AI conversations a month on Pro and ${HELPCRUNCH_UNLIMITED_AI_CONVERSATIONS} on Unlimited, with extensions for more. answerLoops lists an estimated ${(standard.deflectionsPerMonth ?? 0).toLocaleString('en-US')} AI replies a month on Standard and ${(pro.deflectionsPerMonth ?? 0).toLocaleString('en-US')} on Pro. The units differ: HelpCrunch counts conversations an AI agent handles, and answerLoops counts AI replies.`,
        },
        {
          question: 'Can I self-host a HelpCrunch alternative?',
          answer:
            'Yes. answerLoops is open source under AGPL-3.0, so you can run the full application on your own infrastructure with your own AI provider, or use a managed plan instead.',
        },
      ]}
    />
  )
}
