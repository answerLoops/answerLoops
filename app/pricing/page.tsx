import { publicPageMetadata } from '@/lib/marketing/metadata'
import type { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'
import Link from 'next/link'
import { ORDERED_PLANS } from '@/lib/billing/plans'
import { PricingToggle } from '@/components/marketing/pricing-toggle'
import { PricingComparisonTable } from '@/components/marketing/pricing-comparison-table'
import {
  MarketingPage,
  PageHero,
  TrialCta,
} from '@/components/marketing/layout'
import { PageSchema } from '@/components/marketing/page-schema'
import { resolveNavState } from '@/lib/marketing/nav-state'
import { isCustomPriced, PRICING_FAQ } from '@/lib/marketing/pricing'
import { INCLUDED_AI_POINTS, TRIAL_CTA_NOTE } from '@/lib/marketing/plan-summary'
import { ORGANIZATION_ID } from '@/lib/site-identity'
import { jsonLdHtml } from '@/lib/marketing/json-ld'
import { marketingSiteEnabled } from '@/lib/site'
import { ArrowRight, ShieldCheck } from 'lucide-react'
import './pricing-page.css'
export const dynamic = 'force-dynamic'
export const metadata: Metadata = publicPageMetadata({
  title: 'Community support software pricing | answerLoops',
  description:
    'Compare community support workspaces for managing questions, improving answers, and supporting members. See pricing, included features, and AI usage.',
  path: '/pricing',
})
function PricingStructuredData() {
  const softwareJsonLd = {
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    name: 'answerLoops',
    applicationCategory: 'BusinessApplication',
    operatingSystem: 'Web',
    url: 'https://answerloops.com/pricing',
    provider: { '@id': ORGANIZATION_ID },
    description:
      'Hosted community support workspaces with ticket tracking, knowledge-based drafting, and a 14-day trial.',
    offers: [
      {
        '@type': 'Offer',
        name: 'Self-hosted',
        price: '0',
        priceCurrency: 'USD',
        availability: 'https://schema.org/InStock',
        description: 'Open-source platform running on your own infrastructure.',
      },
      // Custom-priced plans have no public price, so they have no offer here:
      // structured data must match what the page shows.
      ...ORDERED_PLANS.filter((plan) => !isCustomPriced(plan.id)).map((plan) => ({
        '@type': 'Offer',
        name: plan.name,
        price: (plan.priceMonthly / 100).toString(),
        priceCurrency: 'USD',
        availability: 'https://schema.org/InStock',
        priceSpecification: {
          '@type': 'UnitPriceSpecification',
          price: (plan.priceMonthly / 100).toString(),
          priceCurrency: 'USD',
          billingDuration: 'P1M',
        },
        description:
          plan.deflectionsPerMonth === null
            ? 'Unlimited AI replies per month with a 14-day hosted trial.'
            : `${plan.deflectionsPerMonth.toLocaleString()} estimated AI replies per month with a 14-day hosted trial.`,
      })),
    ],
  }

  const faqJsonLd = {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: PRICING_FAQ.map((item) => ({
      '@type': 'Question',
      name: item.q,
      acceptedAnswer: {
        '@type': 'Answer',
        text: item.a,
      },
    })),
  }

  return (
    <>
      {/* softwareJsonLd/faqJsonLd are built from server-controlled strings (plan names, FAQ copy), never user input; jsonLdHtml escapes `<` so the payload can't break out of the script tag. */}
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: jsonLdHtml(softwareJsonLd) }}
      />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: jsonLdHtml(faqJsonLd) }}
      />
    </>
  )
}

export default async function PricingPage({
  searchParams,
}: {
  searchParams: Promise<{ resume?: string; checkout?: string }>
}) {
  // Not served by a self-hosted install: there is no hosted plan to sell there,
  // and the page would be advertising our pricing from somebody else's domain.
  if (!marketingSiteEnabled()) notFound()

  // Two ways to arrive here mid-flow, and landing on a plain pricing page with
  // no explanation in either case reads as the product losing your progress.
  const { resume, checkout } = await searchParams
  const navState = await resolveNavState()
  if (resume === '1' && navState === 'active') redirect('/dashboard')
  return (
    <MarketingPage navState={navState} chat>
      <PageSchema
        name="answerLoops pricing"
        description={metadata.description!}
        path="/pricing"
      />
      <PricingStructuredData />
      <PageHero
        title="Get your team’s time back"
        compact
      >
        <p>
          Give your team one place to manage community questions, prepare answers from your own guides, and track every question to resolution. Choose the workspace that fits the way your team works.
        </p>
        <Link href="/#time-savings" className="marketing-text-link pricing-savings-link">Estimate your time savings <ArrowRight size={16} aria-hidden="true" /></Link>
      </PageHero>
      <section
        id="plans"
        className="marketing-section pricing-section scroll-mt-24"
      >
        <div className="marketing-container">
          {checkout === 'failed' && (
            <div
              role="alert"
              className="mb-6 rounded-lg border border-red-200 bg-red-50 p-5"
            >
              <p className="font-medium">We couldn’t start checkout.</p>
              <p className="mt-1 text-sm">
                Nothing was charged. Try again below, or{' '}
                <a className="underline" href="mailto:hello@answerloops.com">
                  contact us
                </a>{' '}
                for help.
              </p>
            </div>
          )}
          {resume === '1' &&
            checkout !== 'failed' &&
            navState === 'no-plan' && (
              <div className="mb-6 rounded-lg border border-blue-200 bg-blue-50 p-5">
                <p className="font-medium">
                  You’re signed in — pick a plan to continue.
                </p>
                <p className="mt-1 text-sm">
                  Your free trial is over, or has already been used. Choose a
                  plan and add a card to carry on. Your workspace is kept as
                  you left it.
                </p>
              </div>
            )}
          <PricingToggle plans={ORDERED_PLANS} />
          <div className="pricing-trial-reassurance">
            <ShieldCheck size={20} strokeWidth={1.8} aria-hidden="true" />
            <p>{TRIAL_CTA_NOTE}</p>
          </div>
        </div>
      </section>
      <section
        id="comparison"
        className="marketing-section marketing-soft scroll-mt-24"
      >
        <div className="marketing-container">
          <h2>Compare what’s included</h2>
          <p className="marketing-lead">
            Every hosted plan gives you the essentials for community support. Upgrade when your team needs more insight, control, or flexibility.
          </p>
          <PricingComparisonTable />
          <p className="marketing-note">
            For SSO, audit logs, retention, DPA or BAA requirements, and service
            commitments,{' '}
            <a href="mailto:hello@answerloops.com" className="underline">
              contact our team
            </a>{' '}
            to define your enterprise agreement.
          </p>
        </div>
      </section>
      <section id="ai-usage" className="marketing-section scroll-mt-24">
        <div className="marketing-container">
          <div className="pricing-cost-note rounded-xl border p-6 sm:p-8">
            <h2>Plan your total cost</h2>
            <div className="pricing-usage-points">
              {INCLUDED_AI_POINTS.map((point) => (
                <p key={point} className="mt-3 text-slate-600">
                  {point}
                </p>
              ))}
            </div>
            <Link
              className="marketing-text-link mt-4"
              href="/docs/product/ai-config"
            >
              Learn how AI usage works
            </Link>
          </div>
        </div>
      </section>
      <section className="marketing-section">
        <div className="marketing-container">
          <h2>Questions about pricing</h2>
          <div className="marketing-faq home-faq-grid pricing-faq-grid">
            {PRICING_FAQ.map((item) => (
              <details key={item.q}>
                <summary>{item.q}</summary>
                <p>{item.a}</p>
              </details>
            ))}
          </div>
          <p className="marketing-note">
            Prefer to operate the software yourself?{' '}
            <Link href="/self-hosted-ai-support" className="underline">
              Read about self-hosting.
            </Link>
          </p>
        </div>
      </section>
      <TrialCta title="See how much time your team could get back" description="Start with the guides you already have. Connect a channel and review the first drafts before anything posts." />
    </MarketingPage>
  )
}
