import { PRICING_HREF } from '@/components/marketing/nav-shared'
/* oxlint-disable jsx-a11y/no-noninteractive-tabindex -- Horizontal scroll regions need keyboard focus so arrow keys can reveal every column. */
import Link from 'next/link'
import { MarketingPage, PageHero, TrialCta } from './layout'
import { PageSchema } from './page-schema'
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
        name={`answerLoops vs ${competitor}`}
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
        title={`answerLoops vs ${competitor}`}
      >
        <p>{intro}</p>
      </PageHero>
      <section className="marketing-section">
        <div className="marketing-container">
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
          <div className="marketing-grid mt-10">
            <article className="marketing-card">
              <h2 className="!text-xl">Consider answerLoops when</h2>
              <p>{bestFor.us}</p>
            </article>
            <article className="marketing-card">
              <h2 className="!text-xl">Consider {competitor} when</h2>
              <p>{bestFor.them}</p>
            </article>
          </div>
          <p className="mt-8">
            For answerLoops, compare the{' '}
            <Link className="marketing-text-link" href={PRICING_HREF}>
              hosted plan limits and model costs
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
      {faq.length > 0 ? (
        <section className="marketing-section" aria-labelledby="comparison-faq">
          <div className="marketing-container">
            <h2 id="comparison-faq">
              answerLoops and {competitor}: common questions
            </h2>
            <div className="mt-6 max-w-3xl space-y-6">
              {faq.map((item) => (
                <div key={item.question}>
                  <h3 className="!text-lg">{item.question}</h3>
                  <p>{item.answer}</p>
                </div>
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
            answerLoops is one alternative to {competitor}. These are the other
            products we compare against, each with its own side-by-side page.
          </p>
          <div className="marketing-grid mt-6">
            {alternatives.map((c) => (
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
          <p className="mt-8">
            <Link className="marketing-text-link" href="/alternatives">
              See every comparison
            </Link>
          </p>
        </div>
      </section>
      <TrialCta />
    </MarketingPage>
  )
}
