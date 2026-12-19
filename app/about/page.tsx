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
import { GITHUB_SOURCE_URL, marketingSiteEnabled } from '@/lib/site'
export const dynamic = 'force-dynamic'
export const metadata: Metadata = publicPageMetadata({
  title: 'About answerLoops',
  description:
    'Why Nathan and Faith Tarbert built answerLoops to give community teams their time back while helping members get the answers they need.',
  path: '/about',
})
export default function AboutPage() {
  // Not served by a self-hosted install: there is no hosted plan to sell there,
  // and the page would be advertising our pricing from somebody else's domain.
  if (!marketingSiteEnabled()) notFound()

  return (
    <MarketingPage>
      <PageSchema
        name="About answerLoops"
        description="Why Nathan and Faith Tarbert built answerLoops to give community teams their time back while helping members get the answers they need."
        path="/about"
      />
      <PageHero
        eyebrow="About"
        title="More time for the people who make your community"
      >
        <p>
          We started answerLoops so members could get the help they need
          and community teams could spend more time growing their communities.
        </p>
      </PageHero>
      <section className="marketing-section">
        <div className="marketing-container marketing-reading marketing-story space-y-6">
          <h2>Nathan and Faith Tarbert</h2>
          <p>
            We are a husband-and-wife team. Nathan spent 21 years as a
            commercial truck driver; Faith worked in banking. In 2020, we went
            back to school and learned to program.
          </p>
          <p>
            As we moved into technology and started running online communities,
            support became part of our daily work. A question answered in
            Discord would appear again in a forum or an email. Finding the
            earlier explanation, checking it, and writing it again took time.
          </p>
          <p>
            We wanted a shared place for those questions and the documentation
            needed to answer them. answerLoops grew out of that work: receive a
            question, prepare a reply from existing knowledge, review it, and
            keep useful resolutions available for the next person. We wanted more
            time for building relationships, creating content, and helping members
            with the questions that really need us.
          </p>
          <h2>How we run answerLoops</h2>
          <p>
            We still run the company and use answerLoops in our own communities.
            The source is available under AGPL-3.0, and teams can use the hosted
            service or operate a deployment themselves.
          </p>
          <p>
            For product questions, deployment requirements, or feedback, contact
            us at{' '}
            <a
              className="marketing-text-link"
              href="mailto:hello@answerloops.com"
            >
              hello@answerloops.com
            </a>
            .
          </p>
          <div className="marketing-actions">
            <Link
              className="marketing-button marketing-button-secondary"
              href="/support-example"
            >
              See an example reply
            </Link>
            <Link
              className="marketing-text-link"
              href={GITHUB_SOURCE_URL}
            >
              View the source
            </Link>
          </div>
        </div>
      </section>
      <TrialCta />
    </MarketingPage>
  )
}
