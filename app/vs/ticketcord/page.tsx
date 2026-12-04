import { publicPageMetadata } from '@/lib/marketing/metadata'
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { ComparisonPage } from '@/components/marketing/comparison-page'
import { marketingSiteEnabled } from '@/lib/site'
import { PLANS } from '@/lib/billing/plans'
import { formatPrice } from '@/lib/marketing/pricing'

// What TicketCord lists on ticketcord.com/pricing and its AI help pages, read
// December 3, 2026. Prices are in euros, billed monthly.
const TICKETCORD_BASIC_EUROS = '€3.50'
const TICKETCORD_PRO_EUROS = '€6.99'
const TICKETCORD_ENTERPRISE_EUROS = '€12.99'
const TICKETCORD_PRO_MONTHLY_ANSWERS = 710
const TICKETCORD_ENTERPRISE_MONTHLY_ANSWERS = 2100
const TICKETCORD_PRO_SOURCES = 2
const TICKETCORD_ENTERPRISE_SOURCES = 15

const { standard, pro } = PLANS

export const dynamic = 'force-dynamic'
export const metadata: Metadata = publicPageMetadata({
  title: 'TicketCord Alternatives: answerLoops vs TicketCord',
  description:
    'Looking for a TicketCord alternative? Compare Discord AI answers, which plans include AI drafts, knowledge sources, confidence thresholds, and escalation to your team.',
  path: '/vs/ticketcord',
})
export default function Page() {
  // Not served by a self-hosted install: there is no hosted plan to sell there,
  // and the page would be advertising our pricing from somebody else's domain.
  if (!marketingSiteEnabled()) notFound()

  return (
    <ComparisonPage
      competitor="TicketCord"
      slug="ticketcord"
      source="https://ticketcord.com/pricing"
      reviewedOn="December 3, 2026"
      competitorSummary="TicketCord is a hosted Discord ticket bot with ModMail, ticket panels, and an AI assistant on its paid AI plans."
      intro="TicketCord and answerLoops both answer support questions in Discord from your own content. Compare where else your community asks, which plans include AI, and how much control you keep over what gets posted automatically."
      rows={[
        {
          feature: 'Channels',
          us: 'Discord, Slack, Discourse, Circle, GitHub, Telegram, email, Google Chat, and AI Chat on your website.',
          them: 'Discord tickets and ModMail, with a web dashboard for staff.',
        },
        {
          feature: 'Pricing model',
          us: `Flat monthly plan per workspace: ${formatPrice(standard.priceMonthly)} for an estimated ${(standard.deflectionsPerMonth ?? 0).toLocaleString('en-US')} AI replies, or ${formatPrice(pro.priceMonthly)} for ${(pro.deflectionsPerMonth ?? 0).toLocaleString('en-US')}.`,
          them: `Free, Basic at ${TICKETCORD_BASIC_EUROS}, Pro at ${TICKETCORD_PRO_EUROS}, and Enterprise at ${TICKETCORD_ENTERPRISE_EUROS} a month, with lower yearly prices.`,
        },
        {
          feature: 'AI usage',
          us: 'Included in every plan, up to the plan’s AI reply allowance. You can bring your own AI provider.',
          them: `Pro and Enterprise only, as a monthly token allowance that TicketCord estimates at about ${TICKETCORD_PRO_MONTHLY_ANSWERS} and ${TICKETCORD_ENTERPRISE_MONTHLY_ANSWERS.toLocaleString('en-US')} knowledge-base answers. Free and Basic have no AI.`,
        },
        {
          feature: 'Answer workflow',
          us: 'An answer agent drafts from workspace knowledge, a review agent scores it, and automatic replies go out only when enabled for the channel and above its confidence threshold.',
          them: 'The AI assistant answers members directly without staff approval for each reply, and staff also get private AI drafts.',
        },
        {
          feature: 'Knowledge sources',
          us: 'Web pages and sites, file uploads, GitHub repositories, Notion, written answers, and resolved tickets.',
          them: `Web pages, Discord channels, GitHub repositories, files, and written answers: ${TICKETCORD_PRO_SOURCES} sources on Pro and ${TICKETCORD_ENTERPRISE_SOURCES} on Enterprise.`,
        },
        {
          feature: 'Deployment',
          us: 'Managed plans, or run the AGPL-3.0 application on your own infrastructure.',
          them: 'Hosted service, with each bot running as your own Discord application.',
        },
      ]}
      bestFor={{
        us: 'Your community asks in Discord and other places, and you want AI on every plan with a confidence threshold deciding what is posted without review.',
        them: 'Your support lives only in Discord and you want an inexpensive ticket bot with panels, transcripts, and ModMail.',
      }}
      featuredAlternatives={['kapa-ai', 'pylon', 'chatbase', 'bettermode']}
      faq={[
        {
          question: 'Can TicketCord Free or Basic use AI reply drafts?',
          answer:
            'Not according to TicketCord’s pricing page. Free has no AI, and Basic is described as everything in Pro without AI. AI answers and private AI drafts for staff come with Pro and Enterprise. answerLoops includes AI drafting and review on every plan.',
        },
        {
          question: 'Does TicketCord send AI answers automatically?',
          answer:
            'On Pro and Enterprise, yes: TicketCord says its AI posts answers to members directly, with no staff approval needed for each reply. In answerLoops, automatic replies are off by default for each newly connected channel. Until you turn them on, every draft waits in the ticket queue for your team.',
        },
        {
          question: 'Can TicketCord answer from a knowledge base?',
          answer: `Yes. TicketCord can answer from web pages, Discord channels, GitHub repositories, uploaded files, and answers you write, with ${TICKETCORD_PRO_SOURCES} sources on Pro and ${TICKETCORD_ENTERPRISE_SOURCES} on Enterprise. answerLoops imports whole sites as well as pages, syncs GitHub and Notion, and can add a resolved ticket to the knowledge base.`,
        },
        {
          question: 'Does TicketCord use a confidence threshold before escalating to staff?',
          answer:
            'TicketCord’s help pages say there is no threshold to set. When its AI cannot answer, it says so and offers a button to reach staff, and it hands the ticket over straight away when a member asks for a person. In answerLoops, a review agent scores each draft from 0 to 1 against a threshold you set per channel (0.8 by default). Anything below it goes to your ticket queue, and when automatic replies are on, members get a short note that your team will follow up, mentioning the escalation contact you chose.',
        },
      ]}
    />
  )
}
