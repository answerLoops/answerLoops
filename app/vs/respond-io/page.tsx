import { publicPageMetadata } from '@/lib/marketing/metadata'
import { COMPARISON_BUYER_CONTENT } from '@/lib/marketing/comparison-buyer-content'
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { ComparisonPage } from '@/components/marketing/comparison-page'
import { marketingSiteEnabled } from '@/lib/site'
import { formatPrice } from '@/lib/marketing/pricing'
import { OUR_PRICING_MODEL } from '@/lib/marketing/comparison-pricing'

// What respond.io lists on respond.io/pricing, read December 3, 2026. Monthly
// prices are for monthly billing; respond.io lists lower prices billed yearly.
const RESPOND_STARTER_CENTS = 9900
const RESPOND_GROWTH_CENTS = 19900
const RESPOND_ADVANCED_CENTS = 34900
const RESPOND_AI_CREDIT_OVERAGE_CENTS_PER_1000 = 1500

export const dynamic = 'force-dynamic'
export const metadata: Metadata = publicPageMetadata({
  title: COMPARISON_BUYER_CONTENT['respond-io'].title,
  description: COMPARISON_BUYER_CONTENT['respond-io'].description,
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
      intro={COMPARISON_BUYER_CONTENT['respond-io'].directAnswer}
      rows={[
        {
          feature: 'Channels',
          us: 'Discord, Slack, Discourse, Circle, GitHub, Telegram, email, Google Chat, and AI Chat on your website.',
          them: 'WhatsApp, Instagram, Facebook Messenger, TikTok, Telegram, Viber, LINE, RCS, email, and calls.',
        },
        {
          feature: 'Pricing model',
          us: OUR_PRICING_MODEL,
          them: `Priced by monthly active contacts: Starter at ${formatPrice(RESPOND_STARTER_CENTS)}, Growth at ${formatPrice(RESPOND_GROWTH_CENTS)}, and Advanced at ${formatPrice(RESPOND_ADVANCED_CENTS)} a month billed monthly, with a set number of users and paid extra users. WhatsApp fees are separate.`,
        },
        {
          feature: 'AI usage',
          us: 'Included in every plan, up to the plan’s AI reply allowance. You can bring your own AI provider.',
          them: `AI credits are included in each plan, with extra credits at ${formatPrice(RESPOND_AI_CREDIT_OVERAGE_CENTS_PER_1000)} per 1,000. AI Agents start on Growth; Starter includes AI drafting help for the team.`,
        },
        {
          feature: 'Answer workflow',
          us: 'A drafting agent prepares a reply from your guides, a separate review agent checks it, and your team approves by default. Automatic community replies are off by default.',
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
        us: 'Your customers ask in Discord, Slack, Discourse, Circle, GitHub, or on your website, and you want documentation-based answers at a monthly workspace price.',
        them: 'You sell and support consumers over WhatsApp, Instagram, Messenger, and TikTok and want one inbox with AI agents for sales and support.',
      }}
      featuredAlternatives={['zendesk-ai', 'chatbase', 'intercom', 'helpcrunch']}
    />
  )
}
