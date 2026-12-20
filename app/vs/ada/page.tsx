import { publicPageMetadata } from '@/lib/marketing/metadata'
import { COMPARISON_BUYER_CONTENT } from '@/lib/marketing/comparison-buyer-content'
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { ComparisonPage } from '@/components/marketing/comparison-page'
import { marketingSiteEnabled } from '@/lib/site'
import { OUR_PRICING_MODEL } from '@/lib/marketing/comparison-pricing'

// What Ada says on ada.cx/platform and ada.cx/pricing, read December 3, 2026.
// Ada publishes no prices: its pricing page books a demo.
const ADA_LANGUAGES = 60

export const dynamic = 'force-dynamic'
export const metadata: Metadata = publicPageMetadata({
  title: COMPARISON_BUYER_CONTENT['ada'].title,
  description: COMPARISON_BUYER_CONTENT['ada'].description,
  path: '/vs/ada',
})
export default function Page() {
  // Not served by a self-hosted install: there is no hosted plan to sell there,
  // and the page would be advertising our pricing from somebody else's domain.
  if (!marketingSiteEnabled()) notFound()

  return (
    <ComparisonPage
      competitor="Ada"
      slug="ada"
      source="https://www.ada.cx/platform/"
      reviewedOn="December 3, 2026"
      competitorSummary="Ada is an AI customer service agent for enterprise teams, working across voice, email, and messaging alongside an existing helpdesk."
      intro={COMPARISON_BUYER_CONTENT['ada'].directAnswer}
      rows={[
        {
          feature: 'Channels',
          us: 'Discord, Slack, Discourse, Circle, GitHub, Telegram, email, Google Chat, and AI Chat on your website.',
          them: 'Voice, email, web chat, in-app messaging, WhatsApp, SMS, Messenger, Instagram, and custom channels.',
        },
        {
          feature: 'Pricing model',
          us: OUR_PRICING_MODEL,
          them: 'No published prices. Ada describes conversation-based pricing, with resolution-based pricing for some enterprises, and quotes after a demo.',
        },
        {
          feature: 'AI usage',
          us: 'Included in every plan, up to the plan’s AI reply allowance. You can bring your own AI provider.',
          them: `An AI agent resolves conversations on its own and serves customers in up to ${ADA_LANGUAGES} languages.`,
        },
        {
          feature: 'Answer workflow',
          us: 'A drafting agent prepares a reply from your guides, a separate review agent checks it, and your team approves by default. Automatic community replies are off by default.',
          them: 'The AI agent answers customers and routes them to human agents, including escalating sensitive or high-value requests.',
        },
        {
          feature: 'Helpdesk',
          us: 'Its own shared ticket queue for questions the AI does not answer, plus MCP and REST tools.',
          them: 'Connects to helpdesks and CRMs including Zendesk, Salesforce, Freshdesk, Gorgias, Kustomer, and ServiceNow.',
        },
        {
          feature: 'Deployment',
          us: 'Managed plans, or run the AGPL-3.0 application on your own infrastructure.',
          them: 'Hosted service. Ada’s pages do not list a self-hosted option.',
        },
      ]}
      bestFor={{
        us: 'Your customers ask in community channels or on your website, and you want published pricing, control over automatic replies, and the option to self-host.',
        them: 'You run a large, regulated customer service operation across voice, email, and messaging, and want an AI agent connected to your existing helpdesk.',
      }}
      featuredAlternatives={['zendesk-ai', 'intercom', 'respond-io', 'forethought']}
    />
  )
}
