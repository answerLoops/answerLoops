import { PRICING_HREF, START_HREF } from '@/components/marketing/nav-shared'
/* oxlint-disable jsx-a11y/no-noninteractive-tabindex -- Horizontal scroll regions need keyboard focus so arrow keys can reveal every column. */
import Link from 'next/link'
import { MarketingPage, PageHero, TrialCta } from './layout'
import { PageSchema } from './page-schema'
import { TRIAL_CTA_NOTE } from '@/lib/marketing/plan-summary'
import { ArrowRight, Clock, ShieldCheck, Ticket } from 'lucide-react'
import './comparison-page.css'
import { alternativesTo } from '@/lib/marketing/comparisons'
interface ComparisonRow {
  feature: string
  us: string
  them: string
}
interface FaqItem {
  question: string
  answer: string
}
interface ComparisonPageProps {
  competitor: string
  heroTitle?: string
  competitorSummary: string
  intro: string
  rows: ComparisonRow[]
  bestFor: { us: string; them: string }
  slug?: string
  source: string
  /**
   * Date line shown under the summary. Defaults to the date the original
   * comparisons were reviewed; pass `null` to leave the date out.
   */
  reviewedOn?: string | null
  /**
   * Questions answered on the page, under the comparison. They are rendered
   * visibly and also published as FAQPage schema, so only ask what the page
   * actually answers.
   */
  faq?: FaqItem[]
  /**
   * Comparison slugs to list first under "<competitor> alternatives", in this
   * order. Every other comparison follows.
   */
  featuredAlternatives?: string[]
}
export function ComparisonPage({
  competitor,
  heroTitle,
  competitorSummary,
  intro,
  rows,
  bestFor,
  slug: providedSlug,
  source,
  reviewedOn = 'September 11, 2026',
  faq = [],
  featuredAlternatives = [],
}: ComparisonPageProps) {
  const slug = providedSlug ?? competitor.toLowerCase()
  const alternatives = alternativesTo(slug, featuredAlternatives)
  return (
    <MarketingPage>
      <PageSchema
        name={heroTitle ?? `answerLoops vs ${competitor}`}
        description={intro}
        path={`/vs/${slug}`}
        breadcrumbs={[{ name: 'Comparisons', path: '/alternatives' }]}
        faq={[
          { question: `When should I choose answerLoops over ${competitor}?`, answer: bestFor.us },
          { question: `When should I choose ${competitor} over answerLoops?`, answer: bestFor.them },
          ...faq,
        ]}
      />
      <PageHero
        eyebrow="Product comparison"
        compact
        title={heroTitle ?? `answerLoops vs ${competitor}`}
        aside={
          <div className="comparison-fit" aria-label="Which product fits your team?">
            <article className="comparison-fit-primary">
              <h2>Choose answerLoops if…</h2>
              <p>{bestFor.us}</p>
            </article>
            <article>
              <h2>Choose {competitor} if…</h2>
              <p>{bestFor.them}</p>
            </article>
          </div>
        }
      >
        <p>{intro}</p>
        <div className="marketing-actions comparison-hero-actions">
          <Link className="marketing-button marketing-button-hero" href={START_HREF}>Start your free trial <ArrowRight size={18} aria-hidden="true" /></Link>
          <Link className="marketing-button marketing-button-secondary" href="#comparison-details">Compare side by side</Link>
        </div>
        <p className="marketing-note">{TRIAL_CTA_NOTE}</p>
      </PageHero>
      <section className="marketing-section comparison-details" id="comparison-details" aria-labelledby="comparison-details-title">
        <div className="marketing-container">
          <h2 id="comparison-details-title">answerLoops vs {competitor}: side by side</h2>
          <p className="max-w-3xl">{competitorSummary}</p>
          <p className="marketing-meta">
            {reviewedOn ? `Reviewed ${reviewedOn} against ` : 'Based on '}
            <a className="marketing-text-link" href={source}>
              {competitor}’s published product information
            </a>
            . This comparison covers selected capabilities; check plan
            availability with each provider.
          </p>
          <p className="marketing-meta md:hidden">
            Scroll the table horizontally to compare both products.
          </p>
          <div
            className="marketing-table-wrap"
            role="region"
            aria-label={`${competitor} comparison`}
            tabIndex={0}
          >
            <table className="marketing-table">
              <caption className="sr-only">
                answerLoops and {competitor}: selected capabilities
              </caption>
              <thead>
                <tr>
                  <th scope="col">Consideration</th>
                  <th scope="col">answerLoops</th>
                  <th scope="col">{competitor}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.feature}>
                    <th scope="row">{row.feature}</th>
                    <td>{row.us}</td>
                    <td>{row.them}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-8">
            For answerLoops, compare the{' '}
            <Link className="marketing-text-link" href={PRICING_HREF}>
              hosted plans and pricing
            </Link>
            , or review the{' '}
            <Link className="marketing-text-link" href="/self-hosting-proof">
              self-hosting requirements
            </Link>
            . To see why a second AI checks every draft before it is posted,
            read{' '}
            <Link className="marketing-text-link" href="/blog/dual-agent-review">
              why we added a review agent
            </Link>
            .
          </p>
        </div>
      </section>
      <section className="marketing-section marketing-soft comparison-outcomes" aria-labelledby="comparison-outcomes-title">
        <div className="marketing-container">
          <div className="comparison-outcomes-heading">
            <h2 id="comparison-outcomes-title">More time to grow your community.</h2>
            <p>See how answerLoops helps your team spend less time researching and writing repeat answers without taking control away from your people.</p>
          </div>
          <div className="comparison-outcome-grid">
            <article><Clock aria-hidden="true" /><h3>Give your team time back</h3><p>Estimate the time and value your team could reclaim.</p><Link className="marketing-text-link" href="/#time-savings">Calculate your time savings <ArrowRight size={15} aria-hidden="true" /></Link></article>
            <article><ShieldCheck aria-hidden="true" /><h3>Stay in control of replies</h3><p>One agent prepares an answer from your guides. Another checks it. Your team approves by default.</p><Link className="marketing-text-link" href="/support-example">See an example answer <ArrowRight size={15} aria-hidden="true" /></Link></article>
            <article><Ticket aria-hidden="true" /><h3>Track every question</h3><p>Questions from connected channels become tickets you can track through resolution.</p><Link className="marketing-text-link" href="/support-workflow">Explore the workflow <ArrowRight size={15} aria-hidden="true" /></Link></article>
          </div>
        </div>
      </section>
      <TrialCta />
      {faq.length > 0 ? (
        <section className="marketing-section" aria-labelledby="comparison-faq">
          <div className="marketing-container">
            <h2 id="comparison-faq">
              answerLoops and {competitor}: common questions
            </h2>
            <div className="comparison-faq-grid mt-6">
              {faq.map((item) => (
                <article className="marketing-card" key={item.question}>
                  <h3 className="!text-lg">{item.question}</h3>
                  <p>{item.answer}</p>
                </article>
              ))}
            </div>
          </div>
        </section>
      ) : null}
      <section
        className="marketing-section"
        aria-labelledby="comparison-alternatives"
      >
        <div className="marketing-container">
          <h2 id="comparison-alternatives">{competitor} alternatives</h2>
          <p className="max-w-3xl">
            Explore other support platforms and how they compare with answerLoops.
          </p>
          <div className="marketing-grid mt-6">
            {alternatives.slice(0, 4).map((c) => (
              <article className="marketing-card" key={c.slug}>
                <h3 className="!text-lg">{c.name}</h3>
                <p>{c.summary}</p>
                <Link
                  className="marketing-text-link"
                  href={`/vs/${c.slug}`}
                >
                  answerLoops vs {c.name}
                </Link>
              </article>
            ))}
          </div>
          <ul className="comparison-related-links" aria-label="More comparisons">
            {alternatives.slice(4).map((c) => <li key={c.slug}><Link className="marketing-text-link" href={`/vs/${c.slug}`}>answerLoops vs {c.name}</Link></li>)}
          </ul>
          <p className="mt-8">
            <Link className="marketing-text-link" href="/alternatives">
              See every comparison
            </Link>
          </p>
        </div>
      </section>
    </MarketingPage>
  )
}
