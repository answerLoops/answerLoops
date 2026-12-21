import { annualMonthlyPrice, ORDERED_PLANS, TRIAL_DAYS, type Plan, type PlanId } from '@/lib/billing/plans'
import { INCLUDED_AI_SUMMARY, TRIAL_PRICE_AFTER, STARTING_MONTHLY_PRICE } from '@/lib/marketing/plan-summary'

export function formatPrice(cents: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: cents % 100 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(cents / 100)
}
/**
 * Plans with no public price. Marketing shows "Custom pricing" and a Talk to us
 * button instead of a price and a trial button, and leaves them out of the
 * price data published for search engines and AI crawlers. Billing is not
 * affected: the plan keeps its Stripe prices in lib/billing/plans.ts.
 */
export const CUSTOM_PRICED_PLAN_IDS: readonly PlanId[] = ['enterprise']

export function isCustomPriced(id: PlanId): boolean {
  return CUSTOM_PRICED_PLAN_IDS.includes(id)
}

/** The bold line on a plan card: what the plan includes each month. */
export function replyAllowanceLabel(plan: Plan): string {
  return plan.deflectionsPerMonth === null
    ? 'Unlimited AI replies'
    : `${plan.deflectionsPerMonth.toLocaleString('en-US')} estimated AI replies/month`
}

/** What happens at that limit, shown under the allowance. */
export function replyLimitNote(plan: Plan, nextPlan?: Plan): string {
  if (plan.overageRatePer100Cents !== null) {
    return `Then ${formatPrice(plan.overageRatePer100Cents)} per additional 100 replies.`
  }
  if (plan.deflectionsPerMonth === null) return 'No overage charges.'
  if (!nextPlan) return 'Replies pause at the limit.'
  const included =
    nextPlan.deflectionsPerMonth === null
      ? 'unlimited'
      : nextPlan.deflectionsPerMonth.toLocaleString('en-US')
  return `Replies pause at the limit. ${nextPlan.name} includes ${included}.`
}

export const PLAN_COPY: Record<
  PlanId,
  { outcome: string; description: string; features: string[] }
> = {
  standard: {
    outcome: 'Spend less time on repeat questions.',
    description: 'For teams that want to keep up with community support and focus on their members.',
    features: [
      'Bring all your community channels into one inbox',
      'Track questions through to resolution',
      'Review and approve answers from your own guides',
      'Help visitors find answers with AI Chat',
      'Export tickets and connect your own tools',
      'Email support',
    ],
  },
  pro: {
    outcome: 'Improve support as your community grows.',
    description: 'For teams that want to spot recurring problems and make the next question easier to answer.',
    features: [
      'Everything in Standard',
      'Learn how satisfied members are with answers',
      'Route complex questions to your team',
      'Find and fill gaps in your knowledge base',
      'Test changes against past questions',
      'Make AI Chat your own with white-label branding',
      'Priority support',
    ],
  },
  enterprise: {
    outcome: 'Support your community on your terms.',
    description: 'For organizations that need more control over how community support operates at scale.',
    features: [
      'Everything in Pro',
      'Keep your support history with unlimited retention',
      'Track service commitments with SLA alerts',
      'Get help migrating your existing support workflow',
      'Connect local or custom AI models',
      'Raise the rate limits on your MCP server and REST Agent API',
      'Custom invoicing and dedicated contact',
    ],
  },
}
/**
 * The direct answer to "how much does answerLoops cost?", built from the plan
 * data so it can never disagree with the plan cards above it.
 */
function costAnswer(): string {
  const priced = ORDERED_PLANS.filter((plan) => !isCustomPriced(plan.id))
  const custom = ORDERED_PLANS.filter((plan) => isCustomPriced(plan.id))
  const monthly = listSentence(priced.map((plan) => `${plan.name} is ${formatPrice(plan.priceMonthly)} a month`))
  const annual = listSentence(priced.map((plan) => formatPrice(annualMonthlyPrice(plan))))
  const customSentence = custom.length
    ? ` ${listSentence(custom.map((plan) => plan.name))} ${custom.length === 1 ? 'has' : 'have'} custom pricing.`
    : ''
  return `${monthly}, or ${annual} a month billed annually.${customSentence} Every hosted plan starts with a free ${TRIAL_DAYS}-day trial, and the self-hosted edition is free under AGPL-3.0.`
}

function listSentence(items: string[]): string {
  if (items.length <= 1) return items.join('')
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`
}

export const PRICING_FAQ = [
  {
    q: 'How much does answerLoops cost?',
    a: costAnswer(),
  },
  {
    q: 'Which plan is right for my team?',
    a: 'Standard helps your team answer questions and track them in one place. Pro adds tools to identify knowledge gaps, measure member satisfaction, and route escalations. Enterprise is for organizations that need a tailored setup and dedicated support.',
  },
  {
    q: 'Can my team approve answers before they go out?',
    a: 'Yes, on every hosted plan. Community replies are drafted from your knowledge base, checked by a separate reviewing agent, and held for your team by default. Auto-reply is off by default.',
  },
  {
    q: 'What does the trial include?',
    a: `Every new hosted account gets one free ${TRIAL_DAYS}-day trial with every feature included. ${TRIAL_PRICE_AFTER} Monthly billing starts at ${STARTING_MONTHLY_PRICE}/mo. No card is required and there is no obligation. When it ends you choose a plan and add a card to continue; nothing is charged before then. AI usage is included during the trial, up to a limit, so you can try everything without a provider key.`,
  },
  {
    q: 'What counts toward my AI reply allowance?',
    a: 'An AI reply is an answer answerLoops posts on its own, with confidence above your threshold and no person stepping in. AI Chat answers and answers generated through MCP or the REST API count too when they meet the confidence requirement. Drafts held for your team to review do not count, including ones a team member later approves or edits. All drafts still use some of your included AI usage. Your allowance renews each calendar month, including on annual subscriptions.',
  },
  {
    q: 'What happens at the monthly limit?',
    a: 'Standard pauses automatic replies at 500; new questions remain available for your team. Pro includes 3,000 and keeps answering beyond that at $5 per additional block of 100, rounded up. Pro overage is billed on a separate invoice after each calendar month, and you can set a monthly overage budget with alerts and choose to stop answering when it is reached. Enterprise has no reply limit.',
  },
  {
    q: 'Are AI model costs included?',
    a: `${INCLUDED_AI_SUMMARY} Your provider then bills model usage directly, including the calls used for drafting, review, and knowledge search, and answerLoops does not add a markup. Supported provider accounts work on every plan; custom model endpoints require Enterprise or self-hosting.`,
  },
  {
    q: 'Can I change or cancel my plan?',
    a: 'Use Billing in your workspace to manage your subscription. Upgrades can apply immediately with a prorated charge. Downgrades and cancellations take effect at the end of the paid period. Cancel during the trial to avoid the first subscription charge.',
  },
  {
    q: 'What does self-hosting cost?',
    a: 'The software is available under AGPL-3.0 without a hosted subscription or AI reply limit. You cover infrastructure and model costs and operate the deployment. Contact us separately if you need migration assistance or a support agreement.',
  },
]
