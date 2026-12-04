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
export const dynamic = 'force-dynamic'
export const metadata: Metadata = publicPageMetadata({
  title: 'Compare answerLoops',
  description:
    'Compare answerLoops with Intercom Fin, Khoros Aurora AI, Bettermode, Kapa.ai, Chatbase, HelpCrunch, Olark, Plain, Pylon, TicketCord, respond.io, Ada, Forethought, and Zendesk AI.',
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
        description="Product comparisons for teams evaluating AI support."
        path="/alternatives"
        type="CollectionPage"
      />
      <PageHero
        eyebrow="Comparisons"
        title="Find the right support for your community"
      >
        <p>
          See which options meet members where they ask and give your team
          a way to step in when they need more help.
        </p>
      </PageHero>
      <section className="marketing-section">
        <div className="marketing-container marketing-grid">
          {COMPARISONS.map((c) => (
            <article className="marketing-card" key={c.slug}>
              <h2 className="!text-xl">answerLoops vs {c.name}</h2>
              <p>{c.summary}</p>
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
