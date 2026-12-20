/**
 * Every product with an answerLoops comparison page at /vs/<slug>.
 *
 * One list rather than a copy per page: /alternatives renders it as the index,
 * and each comparison page renders the rest of it as "<competitor>
 * alternatives", so a new comparison shows up in both places once it is added
 * here. The summaries describe each product from its own published material;
 * keep them neutral and in step with the summary on that product's page.
 */
export interface ComparisonEntry {
  slug: string
  name: string
  summary: string
}

export const COMPARISONS: readonly ComparisonEntry[] = [
  {
    slug: 'intercom',
    name: 'Intercom Fin',
    summary:
      'Intercom combines a helpdesk with Fin, its AI customer agent. Fin also connects to other helpdesks.',
  },
  {
    slug: 'khoros-aurora-ai',
    name: 'Khoros Aurora AI',
    summary:
      'Aurora AI layers grounded answers, moderation, and workflow automation onto the Khoros enterprise community platform.',
  },
  {
    slug: 'bettermode',
    name: 'Bettermode',
    summary:
      'Bettermode is a hosted community platform with AI search available on its Growth plan and up.',
  },
  {
    slug: 'kapa-ai',
    name: 'Kapa.ai',
    summary:
      'Kapa.ai is a hosted AI support agent for technical products, answering on websites, support forms, Zendesk, Slack, and Discord.',
  },
  {
    slug: 'chatbase',
    name: 'Chatbase',
    summary:
      'Chatbase offers AI agents for chat, email, and voice, with a helpdesk for AI and human conversations.',
  },
  {
    slug: 'chatwoot',
    name: 'Chatwoot',
    summary: 'Chatwoot is an open-source customer messaging platform with a shared inbox and paid Captain AI capabilities.',
  },
  {
    slug: 'inkeep',
    name: 'Inkeep',
    summary: 'Inkeep offers documentation-based AI assistance, support copilots and an open-source agent toolkit.',
  },
  {
    slug: 'helpcrunch',
    name: 'HelpCrunch',
    summary:
      'HelpCrunch bundles live chat, a shared inbox, chatbots, AI agents, a help center, and email tools in one customer messaging product.',
  },
  {
    slug: 'olark',
    name: 'Olark',
    summary:
      'Olark is website live chat with an AI agent that learns from your site and hands off to your human team.',
  },
  {
    slug: 'plain',
    name: 'Plain',
    summary:
      'Plain offers a B2B support workspace, AI assistants and agents, workflows, and APIs.',
  },
  {
    slug: 'pylon',
    name: 'Pylon',
    summary:
      'Pylon combines B2B support with customer context, AI agents, and account and product intelligence.',
  },
  {
    slug: 'ticketcord',
    name: 'TicketCord',
    summary:
      'TicketCord is a hosted Discord ticket bot with ModMail, ticket panels, and an AI assistant on its paid AI plans.',
  },
  {
    slug: 'respond-io',
    name: 'respond.io',
    summary:
      'respond.io is a business messaging inbox for B2C sales and support teams, with AI agents across WhatsApp, social, email, and calls.',
  },
  {
    slug: 'ada',
    name: 'Ada',
    summary:
      'Ada is an AI customer service agent for enterprise teams, working across voice, email, and messaging alongside an existing helpdesk.',
  },
  {
    slug: 'forethought',
    name: 'Forethought',
    summary:
      'Forethought, now part of Zendesk, offers AI agents that resolve, triage, and draft replies for enterprise support teams on top of their helpdesk.',
  },
  {
    slug: 'zendesk-ai',
    name: 'Zendesk AI',
    summary:
      'Zendesk offers a support suite with ticketing, AI agents, and additional products for support operations.',
  },
]

/**
 * The comparisons to list as alternatives on one product's page: every other
 * product, with the ones named in `featured` first and in that order. Unknown
 * slugs in `featured` are ignored rather than thrown on, so a renamed page
 * drops out of the list instead of taking the comparison page down with it.
 */
export function alternativesTo(
  slug: string,
  featured: readonly string[] = [],
): ComparisonEntry[] {
  const others = COMPARISONS.filter((c) => c.slug !== slug)
  const first = featured
    .map((f) => others.find((c) => c.slug === f))
    .filter((c): c is ComparisonEntry => c !== undefined)
  return [...first, ...others.filter((c) => !first.includes(c))]
}
