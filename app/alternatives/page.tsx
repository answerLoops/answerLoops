import { publicPageMetadata } from '@/lib/marketing/metadata'
import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import {
  MarketingPage,
  PageHero,
  TrialCta,
} from '@/components/marketing/layout'
import { PageSchema } from '@/components/marketing/page-schema'
import { marketingSiteEnabled } from '@/lib/site'
import { COMPARISONS } from '@/lib/marketing/comparisons'
import { getComparisonBuyerContent } from '@/lib/marketing/comparison-buyer-content'
export const dynamic = 'force-dynamic'
export const metadata: Metadata = publicPageMetadata({
  title: 'Compare Community Support Platforms | answerLoops',
  description:
    'Compare answerLoops with Intercom Fin, Zendesk AI, Pylon, Plain, Kapa.ai, Chatbase, Chatwoot, Inkeep, Ada, Forethought, respond.io, TicketCord, and other AI support tools.',
  path: '/alternatives',
})
export default function AlternativesPage() {
  // Not served by a self-hosted install: there is no hosted plan to sell there,
  // and the page would be advertising our pricing from somebody else's domain.
  if (!marketingSiteEnabled()) notFound()

  return (
    <MarketingPage>
      <PageSchema
        name="Compare answerLoops"
        description="Compare community support workflows, pricing, channels, and answer review."
        path="/alternatives"
        type="CollectionPage"
      />
      <PageHero
        eyebrow="Comparisons"
        title="Find the right support for your community"
      >
        <p>
          Find a support platform that gives your team time back. Compare pricing, connected channels, answer review, and how each product fits your support workflow.
        </p>
      </PageHero>
      <section className="marketing-section">
        <div className="marketing-container marketing-grid">
          {COMPARISONS.map((c) => (
            <article className="marketing-card" key={c.slug}>
              <h2 className="!text-xl">answerLoops vs {c.name}</h2>
              <p>{getComparisonBuyerContent(c.slug)?.description ?? c.summary}</p>
              <Link className="marketing-text-link" href={`/vs/${c.slug}`}>
                Compare {c.name}
              </Link>
            </article>
          ))}
        </div>
      </section>
      <TrialCta />
    </MarketingPage>
  )
}
