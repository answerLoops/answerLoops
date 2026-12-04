import { publicPageMetadata } from '@/lib/marketing/metadata'
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { ComparisonPage } from '@/components/marketing/comparison-page'
import { marketingSiteEnabled } from '@/lib/site'
import { PLANS } from '@/lib/billing/plans'
import { formatPrice } from '@/lib/marketing/pricing'

// What Olark lists on olark.com/pricing, read December 3, 2026.
const OLARK_AI_AGENT_ANNUAL_DOLLARS = 400
const OLARK_SEAT_DOLLARS = 29

const { standard, pro } = PLANS

export const dynamic = 'force-dynamic'
export const metadata: Metadata = publicPageMetadata({
  title: 'Olark Alternatives: answerLoops vs Olark',
  description:
    'Looking for an Olark alternative? Compare answerLoops and Olark on where customers ask, flat vs per-agent pricing, AI handoff, and self-hosting.',
  path: '/vs/olark',
})
export default function Page() {
  // Not served by a self-hosted install: there is no hosted plan to sell there,
  // and the page would be advertising our pricing from somebody else's domain.
  if (!marketingSiteEnabled()) notFound()

  return (
    <ComparisonPage
      competitor="Olark"
      slug="olark"
      source="https://www.olark.com/pricing"
      reviewedOn="December 3, 2026"
      competitorSummary="Olark is a live chat product for websites. Its AI Website Agent, powered by Olark’s Aiden AI engine, learns from your live site and hands the conversation to a person when it can’t help."
      intro="Olark puts a chat box on your website, with an AI agent in front of your human team. answerLoops answers questions where your community already talks, then checks each draft before it goes out. Which one fits depends on where your customers ask for help."
      rows={[
        {
          feature: 'Where people ask',
          us: 'Discord, Slack, Discourse, Circle, GitHub, Telegram, email, Google Chat, and AI Chat on your website.',
          them: 'A chat box on your website. Olark’s features page also lists email follow-up, and WhatsApp and SMS under its Classic product.',
        },
        {
          feature: 'What the AI learns from',
          us: 'Your workspace knowledge. A separate review agent checks each draft before it is sent.',
          them: 'Your live website, plus documents you upload and indexed page snapshots. Olark says the live site wins for questions about the site.',
        },
        {
          feature: 'Handing off to a person',
          us: 'Answers below your confidence threshold are held for your team, and automatic replies stay off until you turn them on.',
          them: 'The conversation moves to a human agent inside the same chat thread.',
        },
        {
          feature: 'Pricing model',
          us: `Flat monthly plan per workspace: ${formatPrice(standard.priceMonthly)} for an estimated ${(standard.deflectionsPerMonth ?? 0).toLocaleString('en-US')} AI replies, or ${formatPrice(pro.priceMonthly)} for ${(pro.deflectionsPerMonth ?? 0).toLocaleString('en-US')}. No per-seat charge.`,
          them: `The AI Website Agent is $${OLARK_AI_AGENT_ANNUAL_DOLLARS} a month billed annually, with one human seat included and more at $${OLARK_SEAT_DOLLARS} per agent per month. Live chat without AI is $${OLARK_SEAT_DOLLARS} per agent per month, and custom packages are quoted.`,
        },
        {
          feature: 'AI usage',
          us: 'Included in every hosted plan, up to the plan’s AI reply allowance. You can connect your own AI provider instead.',
          them: 'Olark lists unlimited AI conversations with no token limits or overages on the AI Website Agent plan. Live chat alone includes no AI.',
        },
        {
          feature: 'Deployment',
          us: 'You can use hosted plans or run the AGPL-3.0 application on your own servers. External model and channel services still process relevant content.',
          them: 'Hosted service. Olark’s pricing page does not list a self-hosted option.',
        },
      ]}
      bestFor={{
        us: "Your customers ask for help in Discord, Slack, a forum, or GitHub rather than on a website, and you want a review step and a say in when answers go out on their own.",
        them: "Most of your conversations start on your website, you want live chat with your own agents next to an AI agent, and you’d rather have one price that includes the model.",
      }}
      featuredAlternatives={['helpcrunch', 'intercom', 'chatbase', 'zendesk-ai']}
      faq={[
        {
          question: 'What is the best Olark alternative for community support?',
          answer:
            'If your customers ask for help in Discord, Slack, Discourse, Circle, GitHub, or Telegram rather than a website chat box, answerLoops answers them there from your documentation, has a second AI check each draft, and sends anything it can’t answer to a shared ticket queue.',
        },
        {
          question: 'Is answerLoops priced per agent like Olark?',
          answer: `No. Olark charges $${OLARK_SEAT_DOLLARS} per human agent a month beyond the seat its AI plan includes. answerLoops plans are a flat monthly price per workspace, starting at ${formatPrice(standard.priceMonthly)} a month, and the price depends on how many AI replies you need rather than how many people are on your team.`,
        },
        {
          question: 'How does Olark’s AI agent pricing compare?',
          answer: `Olark lists its AI Website Agent at $${OLARK_AI_AGENT_ANNUAL_DOLLARS} a month billed annually with unlimited AI conversations. answerLoops starts at ${formatPrice(standard.priceMonthly)} a month for an estimated ${(standard.deflectionsPerMonth ?? 0).toLocaleString('en-US')} AI replies, or ${formatPrice(pro.priceMonthly)} for ${(pro.deflectionsPerMonth ?? 0).toLocaleString('en-US')}.`,
        },
        {
          question: 'Can I self-host a Olark alternative?',
          answer:
            'Yes. answerLoops is open source under AGPL-3.0, so you can run the full application on your own infrastructure with your own AI provider, or use a managed plan instead.',
        },
      ]}
    />
  )
}
