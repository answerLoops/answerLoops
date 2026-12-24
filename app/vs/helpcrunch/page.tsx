import { publicPageMetadata } from '@/lib/marketing/metadata'
import { COMPARISON_BUYER_CONTENT } from '@/lib/marketing/comparison-buyer-content'
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { ComparisonPage } from '@/components/marketing/comparison-page'
import { marketingSiteEnabled } from '@/lib/site'
import { OUR_PRICING_MODEL } from '@/lib/marketing/comparison-pricing'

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


export const dynamic = 'force-dynamic'
export const metadata: Metadata = publicPageMetadata({
  title: COMPARISON_BUYER_CONTENT['helpcrunch'].title,
  description: COMPARISON_BUYER_CONTENT['helpcrunch'].description,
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
      intro={COMPARISON_BUYER_CONTENT['helpcrunch'].directAnswer}
      rows={[
        {
          feature: 'Where people ask',
          us: 'Discord, Slack, Discourse, Circle, GitHub, Telegram, email, Google Chat, and AI Chat on your website.',
          them: 'Live chat on your site and in mobile apps, email, and messengers. The pricing page counts Facebook Pages, Instagram accounts, Telegram bots, Viber bots, and WhatsApp numbers as messenger channels.',
        },
        {
          feature: 'Pricing model',
          us: OUR_PRICING_MODEL,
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
    />
  )
}
