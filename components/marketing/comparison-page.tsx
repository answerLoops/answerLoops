import { PRICING_HREF, START_HREF } from '@/components/marketing/nav-shared'
/* oxlint-disable jsx-a11y/no-noninteractive-tabindex -- Horizontal scroll regions need keyboard focus so arrow keys can reveal every column. */
import Link from 'next/link'
import { MarketingPage, PageHero, TrialCta } from './layout'
import { PageSchema } from './page-schema'
import { STARTING_ANNUAL_MONTHLY_PRICE, STARTING_MONTHLY_PRICE } from '@/lib/marketing/plan-summary'
import { TRIAL_DAYS } from '@/lib/billing/plans'
import { getComparisonBuyerContent, type ComparisonBuyerQuestion } from '@/lib/marketing/comparison-buyer-content'
import { getShot } from '@/components/docs/shots'
import Image from 'next/image'
import { ArrowRight, ArrowUpRight, BookOpen, CheckCircle2, Code2, ShieldCheck } from 'lucide-react'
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
  additionalSources?: { label: string; href: string }[]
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
  additionalSources = [],
  reviewedOn = 'September 11, 2026',
  faq = [],
  featuredAlternatives = [],
}: ComparisonPageProps) {
  const slug = providedSlug ?? competitor.toLowerCase()
  const alternatives = alternativesTo(slug, featuredAlternatives)
  const buyer = getComparisonBuyerContent(slug)
  const title = buyer?.title.replace(/\s*\|\s*answerLoops$/i, '') ?? heroTitle ?? `answerLoops vs ${competitor}`
  const directAnswer = buyer?.directAnswer ?? intro
  const commonQuestions: ComparisonBuyerQuestion[] = [
    { question: 'What if the AI gets an answer wrong?', answer: 'A separate reviewing agent checks each draft against the source articles. Your team can edit, approve or dismiss it. Automatic community replies are off by default; a confidence score is not a guarantee of accuracy.', proof: { label: 'See how answer review works', href: '/support-example' } },
    { question: 'How much does answerLoops cost for my whole team?', answer: `Hosted Standard starts at ${STARTING_ANNUAL_MONTHLY_PRICE}/month billed annually or ${STARTING_MONTHLY_PRICE}/month billed monthly, per workspace rather than per seat. AI usage and reply allowances vary by plan. The ${TRIAL_DAYS}-day trial requires no card.`, proof: { label: 'See current plans and usage details', href: PRICING_HREF } },
    { question: 'Can I evaluate answerLoops without posting in my community?', answer: 'Yes. Review the interactive sample without an account, or start a trial and connect a channel with automatic replies off. Simulation on Pro and Enterprise can replay recent tickets without creating tickets or sending replies; it uses AI usage.', proof: { label: 'Read about simulation', href: '/docs/product/simulation' } },
  ]
  const visibleFaq: ComparisonBuyerQuestion[] = [
    { question: `When should I choose answerLoops over ${competitor}?`, answer: bestFor.us },
    { question: `When might ${competitor} be a better fit?`, answer: bestFor.them },
    ...(buyer ? [...buyer.questions, ...commonQuestions.filter((item, index) => {
      const evidence = buyer.questions.map((q) => q.proof?.href)
      return index === 0 ? !evidence.includes('/docs/product/automatic-replies')
        : index === 1 ? !evidence.includes('/docs/product/billing') && !evidence.includes('/pricing')
        : !evidence.includes('/docs/product/simulation') && !evidence.includes('/docs/quickstart-cloud')
    })] : faq),
  ]
  const shot = getShot('tickets-list')
  return (
    <MarketingPage>
      <PageSchema
        name={title}
        description={directAnswer}
        path={`/vs/${slug}`}
        breadcrumbs={[{ name: 'Comparisons', path: '/alternatives' }]}
        faq={visibleFaq.map(({ question, answer }) => ({ question, answer }))}
      />
      <PageHero
        eyebrow={`answerLoops vs ${competitor}`}
        compact
        title={title}
        aside={
          <div className="comparison-fit" aria-label="What you can verify before switching">
            <article className="comparison-fit-primary">
              <h2>Try it with your own community</h2>
              <p>Connect a supported channel and your guides. Review drafts before posting, and track member questions in one inbox.</p>
              <Link className="marketing-text-link" href="/docs/quickstart-cloud">See the setup walkthrough <ArrowUpRight size={15} aria-hidden="true" /></Link>
            </article>
            <article>
              <h2>See the answer before you sign up</h2>
              <p>Explore a sample question, its source and the review decision.</p>
              <Link className="marketing-text-link" href="/support-example">Try an interactive example <ArrowRight size={15} aria-hidden="true" /></Link>
            </article>
          </div>
        }
      >
        <p>{directAnswer}</p>
        <div className="marketing-actions comparison-hero-actions">
          <Link className="marketing-button marketing-button-hero" href={START_HREF}>Start your free trial <ArrowRight size={18} aria-hidden="true" /></Link>
          <Link className="marketing-button marketing-button-secondary" href="#comparison-details">Compare side by side</Link>
        </div>
        <p className="marketing-note">Free for {TRIAL_DAYS} days. No card required. Then from {STARTING_ANNUAL_MONTHLY_PRICE}/mo billed annually ({STARTING_MONTHLY_PRICE}/mo billed monthly).</p>
      </PageHero>
      {buyer && (
        <section className="marketing-section comparison-reasons" aria-labelledby="comparison-reasons-title">
          <div className="marketing-container">
            <div className="comparison-outcomes-heading">
              <h2 id="comparison-reasons-title">Why choose answerLoops over {competitor}?</h2>
              <p>{bestFor.us}</p>
            </div>
            <div className="comparison-outcome-grid">
              {buyer.reasons.map(({title: reason, body, proof}) => (
                <article key={reason}>
                  <CheckCircle2 size={25} aria-hidden="true" />
                  <h3>{reason}</h3><p>{body}</p>
                  <Link className="marketing-text-link" href={proof.href}>{proof.label} <ArrowRight size={15} aria-hidden="true" /></Link>
                </article>
              ))}
            </div>
          </div>
        </section>
      )}
      <section className="marketing-section marketing-soft comparison-proof" aria-labelledby="comparison-proof-title">
        <div className="marketing-container comparison-proof-grid">
          <div>
            <h2 id="comparison-proof-title">See what your team gets, not just what AI promises.</h2>
            <p>Questions from connected channels become tickets. Your team sees the original source, status and review state, then tracks questions through resolution.</p>
            <div className="comparison-proof-actions">
              <Link className="marketing-button marketing-button-hero" href="/support-example">Try a reviewed answer <ArrowRight size={18} aria-hidden="true" /></Link>
              <Link className="marketing-text-link" href="/support-workflow">Explore the ticket workflow <ArrowRight size={15} aria-hidden="true" /></Link>
              <Link className="marketing-text-link" href="/#time-savings">Estimate your team's time savings <ArrowRight size={15} aria-hidden="true" /></Link>
            </div>
          </div>
          <figure className="comparison-proof-figure">
            <Image src={shot.src} alt={shot.alt} width={shot.width} height={shot.height} unoptimized />
            <figcaption><span>Product screenshot · Example workspace</span><a href={shot.src} className="marketing-text-link" target="_blank" rel="noopener noreferrer" aria-label="View full size ticket screenshot (opens in a new tab)">View full size <ArrowUpRight size={15} aria-hidden="true" /></a></figcaption>
          </figure>
        </div>
      </section>
      <section className="marketing-section comparison-trust" aria-labelledby="comparison-trust-title">
        <div className="marketing-container">
          <h2 id="comparison-trust-title">Evaluate the product before you commit.</h2>
          <div className="comparison-outcome-grid">
            <article><BookOpen aria-hidden="true" /><h3>See it in action</h3><p>Follow the recorded cloud setup and explore the product documentation.</p><Link className="marketing-text-link" href="/docs/quickstart-cloud">Setup walkthrough <ArrowRight size={15} aria-hidden="true" /></Link></article>
            <article><Code2 aria-hidden="true" /><h3>Inspect what we build</h3><p>Review public releases, architecture and the open-source repository.</p><Link className="marketing-text-link" href="/changelog">Release history <ArrowRight size={15} aria-hidden="true" /></Link><Link className="marketing-text-link" href="/architecture">Architecture</Link><a className="marketing-text-link" href="https://github.com/answerLoops/answerLoops">Source code</a></article>
            <article><ShieldCheck aria-hidden="true" /><h3>Understand your options</h3><p>Review our privacy policy, team permissions, security reporting policy and self-hosting requirements.</p><Link className="marketing-text-link" href="/privacy">Privacy policy</Link><Link className="marketing-text-link" href="/docs/product/team">Team permissions</Link><a className="marketing-text-link" href="https://github.com/answerLoops/answerLoops/blob/main/SECURITY.md">Security policy</a><Link className="marketing-text-link" href="/self-hosting-proof">Self-hosting requirements</Link></article>
          </div>
        </div>
      </section>
      <section className="marketing-section comparison-details" id="comparison-details" aria-labelledby="comparison-details-title">
        <div className="marketing-container">
          <h2 id="comparison-details-title">answerLoops vs {competitor}: side by side</h2>
          <p className="max-w-3xl">{competitorSummary}</p>
          <p className="marketing-meta">
            {reviewedOn ? `Reviewed ${reviewedOn} against ` : 'Based on '}
            <a className="marketing-text-link" href={source}>
              {competitor}’s published product information
            </a>
            {additionalSources.map(({label, href}) => <span key={href}>{' · '}<a className="marketing-text-link" href={href}>{label}</a></span>)}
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
      <section className="marketing-section comparison-questions" aria-labelledby="comparison-faq">
        <div className="marketing-container">
          <h2 id="comparison-faq">Questions to ask before switching from {competitor}</h2>
          <div className="comparison-faq-grid mt-6">
            {visibleFaq.map((item) => (
              <article className="marketing-card" key={item.question}>
                <h3 className="!text-lg">{item.question}</h3>
                <p>{item.answer}</p>
                {item.proof && <Link className="marketing-text-link" href={item.proof.href}>{item.proof.label} <ArrowRight size={15} aria-hidden="true" /></Link>}
              </article>
            ))}
          </div>
        </div>
      </section>
      <TrialCta showTrialNote={false} />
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
                <p>{getComparisonBuyerContent(c.slug)?.description ?? c.summary}</p>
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
