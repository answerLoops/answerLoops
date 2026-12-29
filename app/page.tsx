import type { Metadata } from 'next'
import Link from 'next/link'
import {
  START_HREF,
  PRICING_HREF,
  TALK_TO_US_HREF,
} from '@/components/marketing/nav-shared'
import { redirect } from 'next/navigation'
import { IntegrationIcon } from '@/components/marketing/integration-icon'
import { SUPPORTED_CHANNELS_LABEL } from '@/components/marketing/supported-channels'
import { MARKETED_CHANNELS } from '@/lib/marketing/channels'
import { AgentKnowledgeFlow } from '@/components/marketing/agent-knowledge-flow'
import { CommunityDiagnostic } from '@/components/marketing/community-diagnostic'
import { communityDiagnosticEnabled, diagnosticLeadEnabled } from '@/lib/marketing/diagnostic/config'
import { TimeSavingsCalculator } from '@/components/marketing/time-savings-calculator'
import { VerifiedAnswerMock, VerifiedAnswerSteps } from '@/components/marketing/verified-answer-mock'
import { WebsiteChatMock, WebsiteChatBenefits } from '@/components/marketing/website-chat-diagram'
import { FeatureShowcase } from '@/components/marketing/feature-showcase'
import { MarketingPage, TrialCta } from '@/components/marketing/layout'
import { PageSchema } from '@/components/marketing/page-schema'
import { jsonLdHtml } from '@/lib/marketing/json-ld'
import { ORDERED_PLANS, TRIAL_DAYS } from '@/lib/billing/plans'
import { isCustomPriced } from '@/lib/marketing/pricing'
import { INCLUDED_AI_POINTS, TRIAL_CTA_NOTE, TRIAL_PRICE_AFTER } from '@/lib/marketing/plan-summary'
import { appOrigin, marketingSiteEnabled } from '@/lib/site'
import {
  HOME_INTRO,
  ORGANIZATION_ID,
  PRODUCT_DESCRIPTION,
  PRODUCT_HEADLINE,
  SOFTWARE_ID,
} from '@/lib/site-identity'
import { ArrowRight, MessageCircle, Terminal, Users, GraduationCap, Headphones, Palette, MessagesSquare, HeartHandshake, BookOpen, MessageSquarePlus, Lightbulb, ShieldCheck, Megaphone, TrendingUp, Handshake, Share2 } from 'lucide-react'

export const dynamic = 'force-dynamic'
// Names the product and what it does, so the title, description and schema
// describe one subject. The H1 and the visible tagline carry the positioning.
const PAGE_TITLE = 'answerLoops: AI answers for your community, from your own docs'
const PAGE_DESCRIPTION = PRODUCT_DESCRIPTION
// The headline's two sentences: the second is drawn in the wordmark's teal.
const [PRODUCT_HEADLINE_BEFORE, PRODUCT_HEADLINE_AFTER] = PRODUCT_HEADLINE.split('. ').map((part, i) => (i === 0 ? `${part}.` : part))
export const metadata: Metadata = {
  title: PAGE_TITLE,
  description: PAGE_DESCRIPTION,
  alternates: { canonical: '/' },
  openGraph: {
    type: 'website',
    siteName: 'answerLoops',
    title: PAGE_TITLE,
    description: PAGE_DESCRIPTION,
  },
  twitter: {
    card: 'summary_large_image',
    title: PAGE_TITLE,
    description: PAGE_DESCRIPTION,
  },
}
interface FaqItem {
  q: string
  /** A single-paragraph answer, or `paragraphs` for one that reads better split. */
  a?: string
  paragraphs?: readonly string[]
}

function answerParagraphs(item: FaqItem): readonly string[] {
  return item.paragraphs ?? [item.a ?? '']
}

const FAQ_ITEMS: FaqItem[] = [
  {
    q: 'How much time could my team get back?',
    a: 'It depends on how many questions you receive, how many your guides cover, and how long it takes to review a draft instead of writing an answer from scratch. Use the calculator above to estimate your own savings.',
  },
  {
    q: 'How is answerLoops different from a chatbot?',
    a: 'answerLoops prepares replies from your own knowledge in the places your community already asks questions. A second AI agent checks each draft against its sources, so your team can review the answer instead of starting from scratch.',
  },
  {
    q: 'Will AI reply to my community without me approving it?',
    a: 'No, automatic community replies are off by default. Your team can approve, edit, or dismiss drafts. You can choose to enable automatic replies for individual channels when you are ready.',
  },
  {
    q: 'What if my guides don’t cover a question?',
    a: 'Drafts that don’t meet the review requirements stay in your team’s queue. Your team can step in and save a useful resolution as knowledge for future questions.',
  },
  {
    q: 'Do I need to write new documentation to get started?',
    a: 'No. Start with the guides, FAQs, help pages, and files you already have. You can also connect GitHub repositories and Notion workspaces, then build on that knowledge over time.',
  },
  {
    q: 'Do I need an AI provider account?',
    // A direct answer first, then one short paragraph per point.
    paragraphs: [`No. ${INCLUDED_AI_POINTS[0]}`, ...INCLUDED_AI_POINTS.slice(1)],
  },
  {
    q: 'Is answerLoops just for developer communities?',
    a: 'Not at all. It is built for anyone managing a community, including membership businesses, online courses, creators, open-source projects, and customer communities.',
  },
  {
    q: 'Can members find answers before they ask my team?',
    a: 'Yes. Add the embed snippet for AI Chat to your website, help center, or documentation, and set its allowed domains on the AI Chat page in your dashboard. Visitors get answers from your published knowledge-base articles, without creating an account or waiting for your team.',
  },
  {
    q: 'Can I try answerLoops without setting up AI or hosting?',
    a: `Yes. Start a hosted ${TRIAL_DAYS}-day trial without a credit card or a separate AI account. AI usage is included up to your plan’s limit, so you can try it with real community questions. ${TRIAL_PRICE_AFTER}`,
  },
]
export default function LandingPage() {
  // A self-hosted install has already chosen not to buy a hosted plan, so the
  // landing page is at best noise and at worst a checkout funnel pointing at
  // our Stripe account. Root goes where a self-hoster actually wants it: the
  // product. Unauthenticated requests carry on to /login from there.
  if (!marketingSiteEnabled()) redirect('/dashboard')

  const schema = {
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    '@id': SOFTWARE_ID,
    name: 'answerLoops',
    url: 'https://answerloops.com',
    image: 'https://answerloops.com/logo.png',
    description: PAGE_DESCRIPTION,
    applicationCategory: 'BusinessApplication',
    operatingSystem: 'Web',
    provider: { '@id': ORGANIZATION_ID },
    // Custom-priced plans have no public price, so they have no offer here.
    offers: ORDERED_PLANS.filter((p) => !isCustomPriced(p.id)).map((p) => ({
      '@type': 'Offer',
      name: p.name,
      price: (p.priceMonthly / 100).toString(),
      priceCurrency: 'USD',
      availability: 'https://schema.org/InStock',
      url: 'https://answerloops.com/pricing',
      priceSpecification: {
        '@type': 'UnitPriceSpecification',
        price: (p.priceMonthly / 100).toString(),
        priceCurrency: 'USD',
        billingDuration: 'P1M',
      },
      description:
        'Monthly subscription with a 14-day trial. AI usage is included up to a limit; connect your own provider to remove it.',
    })),
  }
  const showDiagnostic = communityDiagnosticEnabled()
  return (
    <MarketingPage chat>
      <PageSchema
        name={PRODUCT_HEADLINE}
        description={metadata.description!}
        path="/"
        mainEntityId={SOFTWARE_ID}
        faq={FAQ_ITEMS.map((item) => ({ question: item.q, answer: answerParagraphs(item).join(' ') }))}
      />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: jsonLdHtml(schema) }}
      />
      {/* Hero and channel row together fill the first screen on desktop, so
          the channel logos sit at the fold. */}
      <div className="home-first-screen">
        <section className="marketing-home-hero outcome-hero">
          {/* The interactive diagnostic stays beside the outcome headline. */}
          <div className="marketing-container outcome-hero-grid">
            <div className="outcome-hero-copy">
              <h1>{PRODUCT_HEADLINE_BEFORE}{' '}<br /><em>{PRODUCT_HEADLINE_AFTER}</em></h1>
              <p className="marketing-intro">{HOME_INTRO}</p>
              <div className="marketing-actions">
                <a href={showDiagnostic ? "#community-diagnostic" : "#time-savings"} className="marketing-button marketing-button-hero">{showDiagnostic ? "Get your response report" : "Calculate your time savings"} <ArrowRight size={18} aria-hidden="true" /></a>
                <Link href={START_HREF} className="marketing-button marketing-button-secondary">Start your free trial</Link>
              </div>
              <p className="outcome-hero-trust"><ShieldCheck size={18} aria-hidden="true" /> Automatic community replies are off by default.</p>
              <p className="marketing-note">{TRIAL_CTA_NOTE}</p>
            </div>
            {showDiagnostic ? <CommunityDiagnostic startHref="/login" forumConnectHref={`${appOrigin() ?? ''}/integrations?tab=discourse`} leadEnabled={diagnosticLeadEnabled()} /> : <TimeSavingsCalculator />}
          </div>
        </section>
        {/* Right under the hero: every channel it works in, each linking to its
            setup guide. */}
        <section className="home-channels" aria-labelledby="home-channels-title">
          <div className="marketing-container">
            <h2 id="home-channels-title" className="home-channels-title">
              {SUPPORTED_CHANNELS_LABEL}
            </h2>
            <ul id="integrations" className="marketing-channel-list scroll-mt-20">
              {MARKETED_CHANNELS.map(({ name, href, color }) => (
                <li key={href}>
                  <Link href={href}>
                    <IntegrationIcon name={name} color={color} />
                    <span>{name}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        </section>
      </div>
      {showDiagnostic && <section className="marketing-section marketing-soft diagnostic-savings-section"><div className="marketing-container"><TimeSavingsCalculator /></div></section>}
      <section className="marketing-section outcomes-section" aria-labelledby="outcomes-title">
        <div className="marketing-container">
          <div className="outcomes-heading">
            <h2 id="outcomes-title">What would you do with that time?</h2>
            <p>Spend less time answering repeat questions and more time supporting your members and growing your business.</p>
          </div>
          <div className="outcomes-grid">
            {[
              {
                title: 'Build a stronger community',
                tone: 'community',
                items: [
                  { icon: HeartHandshake, title: 'Build relationships', body: 'Welcome new members and get to know the people you serve.' },
                  { icon: BookOpen, title: 'Educate your members', body: 'Create useful guides, tutorials, and workshops.' },
                  { icon: MessageSquarePlus, title: 'Tackle complex questions', body: 'Give members the personal attention they need.' },
                  { icon: Lightbulb, title: 'Listen and improve', body: 'Gather feedback, plan events, and improve the member experience.' },
                ],
              },
              {
                title: 'Move your business forward',
                tone: 'growth',
                items: [
                  { icon: Share2, title: 'Grow your social presence', body: 'Create content, join conversations, and reach new audiences.' },
                  { icon: Megaphone, title: 'Focus on marketing', body: 'Launch campaigns, tell your story, and attract new members.' },
                  { icon: TrendingUp, title: 'Find revenue opportunities', body: 'Develop new offers, nurture leads, and grow your sales pipeline.' },
                  { icon: Handshake, title: 'Build partnerships', body: 'Connect with collaborators and open up new opportunities.' },
                ],
              },
            ].map(({ title, tone, items }) => (
              <article className={`outcome-panel outcome-panel-${tone}`} key={title}>
                <h3>{title}</h3>
                <div className="outcome-panel-items">
                  {items.map(({ icon: Icon, title: itemTitle, body }) => (
                    <div className="outcome-card" key={itemTitle}>
                      <span className="outcome-card-icon"><Icon size={22} strokeWidth={1.8} aria-hidden="true" /></span>
                      <div>
                        <h4>{itemTitle}</h4>
                        <p>{body}</p>
                      </div>
                    </div>
                  ))}
                </div>
              </article>
            ))}
          </div>
        </div>
      </section>
      <section id="how-it-works" className="marketing-section marketing-soft scroll-mt-20">
        <div className="marketing-container chat-section chat-section-flip">
          <div className="chat-section-copy">
            <h2>AI does the preparation. Your team makes the decisions.</h2>
            <p className="chat-section-lead">
              Your guides do the heavy lifting. A drafting agent prepares the reply, a separate reviewing agent checks it against the sources, and your team approves what gets posted by default.
            </p>
            <VerifiedAnswerSteps />
            <Link className="marketing-text-link" href="/support-workflow">
              See the reply settings
            </Link>
          </div>
          <VerifiedAnswerMock />
        </div>
      </section>
      <section id="website-chat" className="marketing-section scroll-mt-20">
        <div className="marketing-container chat-section">
          <div className="chat-section-copy">
            <p className="marketing-eyebrow flex items-center gap-3">
              <MessageCircle
                size={24}
                strokeWidth={1.75}
                className="shrink-0 text-[var(--marketing-link)]"
                aria-hidden="true"
              />
              AI Chat
            </p>
            <h2>Give members answers without adding to your workload</h2>
            <p className="chat-section-lead">
              Turn your website or help center into a place members can get unstuck on their own. They ask a question and get an answer from your published guides right away, without signing in.
            </p>
            <WebsiteChatBenefits />
            <Link href="/docs/product/ai-chat" className="marketing-text-link">
              See how to add AI Chat
            </Link>
          </div>
          <WebsiteChatMock />
        </div>
      </section>
      <section id="features" className="marketing-section product-tour-section scroll-mt-20" aria-labelledby="product-tour-title">
        <div className="marketing-container">
          <div className="product-tour-heading">
            <h2 id="product-tour-title">Make the next question easier to answer</h2>
            <p>Track questions through resolution, review replies, improve your guides, and measure your progress in one workspace.</p>
          </div>
          <FeatureShowcase />
        </div>
      </section>
      <section className="mid-cta" aria-labelledby="mid-cta-title">
        <div className="marketing-container mid-cta-inner">
          <div>
            <h2 id="mid-cta-title">See what your own guides can do</h2>
            <p>Connect a channel, add your docs, and review the first drafts before anything is sent.</p>
          </div>
          <Link href={START_HREF} className="marketing-button marketing-button-hero">
            Start your free trial
            <ArrowRight size={18} strokeWidth={2.25} aria-hidden="true" />
          </Link>
        </div>
      </section>
      <section id="who-its-for" className="marketing-section audience-section scroll-mt-20">
        <div className="marketing-container">
          <div className="audience-heading">
            <h2>Built for the teams behind communities</h2>
            <p>
              Help new members get started and give people a place to turn
              when they need support.
            </p>
          </div>
          <div className="audience-grid">
            {[
              {
                icon: Users,
                title: 'Community managers',
                body: 'Answer recurring questions about getting started, community rules, and events in the spaces your members already use.',
              },
              {
                icon: GraduationCap,
                title: 'Course and membership teams',
                body: 'Point members to the right lesson, course instructions, or membership information from the materials you already publish.',
              },
              {
                icon: Headphones,
                title: 'Customer support teams',
                body: 'Bring questions from email, chat, and your website into one queue so your team can see what still needs a reply.',
              },
              {
                icon: Terminal,
                title: 'DevRel and open-source teams',
                body: 'Use your quickstarts and troubleshooting guides to answer setup questions in GitHub, Discord, and on your docs site.',
              },
              {
                icon: Palette,
                title: 'Creators and creative communities',
                body: 'Give members answers about submissions, workshop instructions, and participation from the guides you maintain.',
              },
              {
                icon: MessagesSquare,
                title: 'Forum and group moderators',
                body: 'Turn useful resolutions into knowledge you can reuse when the same question comes up in another thread.',
              },
            ].map(({ icon: Icon, title, body }) => (
              <article className="audience-card" key={title}>
                <span className="audience-icon">
                  <Icon size={18} strokeWidth={1.75} aria-hidden="true" />
                </span>
                <div>
                  <h3>{title}</h3>
                  <p>{body}</p>
                </div>
              </article>
            ))}
          </div>
        </div>
      </section>
      <AgentKnowledgeFlow />
      <section className="marketing-section sales-strip-section">
        <div className="marketing-container sales-strip">
          <div>
            <h2>Need a custom setup?</h2>
            <p>
              Local or custom models, migration from another support tool, or
              onboarding help for a larger team.
            </p>
          </div>
          <div className="sales-strip-actions">
            <a href={TALK_TO_US_HREF} className="marketing-button">
              Talk to us
            </a>
            <Link
              href={PRICING_HREF}
              className="marketing-button marketing-button-secondary"
            >
              Compare plans
            </Link>
          </div>
        </div>
      </section>
      <section id="faq" className="marketing-section marketing-soft home-faq-section" aria-labelledby="home-faq-title">
        <div className="marketing-container">
          <h2 id="home-faq-title">Frequently asked questions</h2>
          <div className="marketing-faq home-faq-grid">
            {FAQ_ITEMS.map((item) => (
              <details key={item.q}>
                <summary>{item.q}</summary>
                {answerParagraphs(item).map((paragraph) => (
                  <p key={paragraph}>{paragraph}</p>
                ))}
              </details>
            ))}
          </div>
        </div>
      </section>
      <TrialCta title="Get your team’s time back" description="Connect a community channel, add your guides, and review the first drafts before anything is sent." showTrialNote={false} />
    </MarketingPage>
  )
}
