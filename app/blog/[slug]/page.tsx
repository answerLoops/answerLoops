import { publicPageMetadata } from '@/lib/marketing/metadata'
import type { Metadata } from 'next'
import Link from 'next/link'
import Image, { type ImageProps } from 'next/image'
import { notFound } from 'next/navigation'
import { MarketingPage, PageHero, TrialCta } from '@/components/marketing/layout'
import { NewsletterForm } from '@/components/marketing/newsletter-form'
import { TALK_TO_US_HREF } from '@/components/marketing/nav-shared'
import { jsonLdHtml } from '@/lib/marketing/json-ld'
import { ORGANIZATION_ID, WEBSITE_ID } from '@/lib/site-identity'
import { BLOG_COVER_SIZE } from '@/lib/blog/cover-art'
import { getBlogPost, getRelatedPosts, formatPostDate } from '@/lib/blog/posts'
import { getDocsForPost } from '@/lib/blog/crosslinks'
import { getMDXComponents } from '@/mdx-components'
import { marketingSiteEnabled, MARKETING_URL } from '@/lib/site'
import { demoVideosByName, videoObjectJsonLd } from '@/lib/marketing/media'


// Markdown images compile to imports of the files under public/, so `src`
// arrives as a static image object. fumadocs-ui's default `img` only hands
// that to next/image inside the docs shell's framework provider, which the
// blog doesn't have; without this the src is stringified to "[object Object]".
// Wrapped so a wide table scrolls inside the article instead of the page.
function BlogTable(props: React.ComponentProps<'table'>) {
  return (
    <div className="marketing-post-table">
      <table {...props} />
    </div>
  )
}

function BlogImage({ src, alt = '', ...props }: React.ComponentProps<'img'>) {
  return (
    <Image
      src={src as ImageProps['src']}
      alt={alt}
      sizes="(max-width: 768px) 100vw, (max-width: 1200px) 70vw, 900px"
      {...(props as Omit<ImageProps, 'src' | 'alt'>)}
      className="rounded-lg"
    />
  )
}

// Same id the blog index declares for its Blog node, so each post's graph
// connects to the blog it belongs to.
const BLOG_ID = `${MARKETING_URL}/blog#blog`

export const dynamic = 'force-dynamic'

export async function generateStaticParams() {
  const { getBlogPosts } = await import('@/lib/blog/posts')
  return getBlogPosts().map((post) => ({ slug: post.slugs[0] }))
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>
}): Promise<Metadata> {
  const { slug } = await params
  const post = getBlogPost(slug)
  if (!post) return {}
  return publicPageMetadata({
    title: post.data.title,
    description: post.data.description,
    path: `/blog/${slug}`,
    canonicalUrl: post.data.canonicalUrl,
    article: {
      publishedTime: post.data.datePublished,
      modifiedTime: post.data.dateModified,
      authors: [post.data.author],
      section: post.data.category,
      tags: post.data.tags,
    },
  })
}

export default async function BlogPostPage({
  params,
}: {
  params: Promise<{ slug: string }>
}) {
  // Not served by a self-hosted install: there is no hosted plan to sell there,
  // and the page would be advertising our pricing from somebody else's domain.
  if (!marketingSiteEnabled()) notFound()

  const { slug } = await params
  const post = getBlogPost(slug)
  if (!post) notFound()

  const { title, subtitle, overview, description, author, datePublished, dateModified, category, coverImage, coverImageAlt, faq = [], video: videoName, tags = [] } = post.data
  const relatedPosts = getRelatedPosts(slug)
  const docsLinks = getDocsForPost(slug)
  const setupDoc = docsLinks[0]
  const url = `${MARKETING_URL}/blog/${slug}`
  // Structured data needs absolute URLs, and every cover is a site-relative
  // path (usually the post's generated opengraph-image), so resolve it here.
  const imageUrl = new URL(coverImage ?? `/blog/${slug}/opengraph-image`, MARKETING_URL).toString()
  const MDXContent = post.data.body
  const [video] = demoVideosByName(videoName ? [videoName] : [])

  const jsonLd = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'BlogPosting',
        '@id': `${url}#article`,
        headline: title,
        alternativeHeadline: subtitle,
        description,
        abstract: overview,
        image: {
          '@type': 'ImageObject',
          url: imageUrl,
          width: BLOG_COVER_SIZE.width,
          height: BLOG_COVER_SIZE.height,
          ...(coverImageAlt ? { caption: coverImageAlt } : {}),
        },
        datePublished,
        dateModified: dateModified ?? datePublished,
        url,
        inLanguage: 'en',
        articleSection: category,
        ...(tags.length > 0 ? { keywords: tags.join(', ') } : {}),
        author: { '@type': 'Person', name: author, url: `${MARKETING_URL}/about` },
        publisher: { '@id': ORGANIZATION_ID },
        isPartOf: [{ '@id': BLOG_ID }, { '@id': WEBSITE_ID }],
        mainEntityOfPage: { '@type': 'WebPage', '@id': url, breadcrumb: { '@id': `${url}#breadcrumb` } },
      },
      {
        '@type': 'BreadcrumbList',
        '@id': `${url}#breadcrumb`,
        itemListElement: [
          { name: 'answerLoops', item: MARKETING_URL },
          { name: 'Blog', item: `${MARKETING_URL}/blog` },
          { name: title, item: url },
        ].map((crumb, index) => ({ '@type': 'ListItem', position: index + 1, ...crumb })),
      },
      ...(video
        ? [
            videoObjectJsonLd(video, {
              id: `${url}#video`,
              fallbackName: title,
              fallbackDate: datePublished,
              isPartOf: `${url}#article`,
            }),
          ]
        : []),
      ...(faq.length > 0
        ? [
            {
              '@type': 'FAQPage',
              '@id': `${url}#faq`,
              isPartOf: { '@id': `${url}#article` },
              mainEntity: faq.map((item) => ({
                '@type': 'Question',
                name: item.question,
                acceptedAnswer: { '@type': 'Answer', text: item.answer },
              })),
            },
          ]
        : []),
    ],
  }

  return (
    <MarketingPage>
      <div className="marketing-post-page">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: jsonLdHtml(jsonLd) }}
      />
      <PageHero eyebrow={category} title={title}>
        <p className="marketing-post-subtitle">{subtitle}</p>
        <p className="marketing-meta">
          <Link href="/about">{author}</Link>{' '}
          · <time dateTime={datePublished}>{formatPostDate(datePublished)}</time>
          {dateModified && dateModified !== datePublished && (
            <>
              {' '}· Updated <time dateTime={dateModified}>{formatPostDate(dateModified)}</time>
            </>
          )}
        </p>
      </PageHero>
      {coverImage && (
        <div className="marketing-container marketing-post-cover">
          <Image
            src={coverImage}
            alt={coverImageAlt ?? title}
            width={1200}
            height={630}
            priority
          />
        </div>
      )}
      <section className="marketing-section">
        <div className="marketing-container marketing-reading">
          {/*
            The "Google overview" box: a short, direct-answer paragraph
            written to be liftable by featured snippets / AI Overviews,
            distinct from the reader-facing lede that follows it in the MDX
            body. Rendered as its own visually distinct block, not folded
            into the article prose.
          */}
          <p className="marketing-post-overview">{overview}</p>
          {/* The docs page that walks through setting this up, above the
              article so a reader who wants to do it now doesn't have to
              scroll for the link. */}
          {setupDoc && (
            <aside className="marketing-post-setup" aria-label="Set it up in the docs">
              <span className="marketing-post-setup-label">Set it up</span>
              <Link href={setupDoc.url}>{setupDoc.title} in the docs →</Link>
              {setupDoc.description && <p>{setupDoc.description}</p>}
            </aside>
          )}
          <article className="space-y-6">
            <MDXContent components={getMDXComponents({ img: BlogImage, table: BlogTable })} />
          </article>
          {docsLinks.length > 0 && (
            <section className="marketing-post-docs" aria-labelledby="post-docs-title">
              <h2 id="post-docs-title">In the docs</h2>
              <ul>
                {docsLinks.map((doc) => (
                  <li key={doc.url}>
                    <Link href={doc.url}>{doc.title}</Link>
                    {doc.description && <p>{doc.description}</p>}
                  </li>
                ))}
              </ul>
            </section>
          )}
          {faq.length > 0 && (
            <section className="marketing-post-faq" aria-labelledby="post-faq-title">
              <h2 id="post-faq-title">Common questions</h2>
              {faq.map((item) => (
                <div key={item.question}>
                  <h3>{item.question}</h3>
                  <p>{item.answer}</p>
                </div>
              ))}
            </section>
          )}
        </div>
      </section>
      {relatedPosts.length > 0 && (
        <section className="marketing-section">
          <div className="marketing-container marketing-related-posts">
            <h2>Related articles</h2>
            <ul>
              {relatedPosts.map((related) => (
                <li key={related.slugs[0]}>
                  <Link href={`/blog/${related.slugs[0]}`}>{related.data.title}</Link>
                  <p>{related.data.subtitle}</p>
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}
      <section className="marketing-section">
        <div className="marketing-container marketing-newsletter">
          <div>
            <h2>Get new posts by email</h2>
            <p>
              Integration guides and notes on building answerLoops, sent
              when there&apos;s something worth reading. No spam, unsubscribe
              anytime.
            </p>
          </div>
          <NewsletterForm />
        </div>
        <div className="marketing-container marketing-post-call">
          <p>
            If you have any questions, meet with us. We&apos;d be glad to
            answer them.
          </p>
          <a className="marketing-button" href={TALK_TO_US_HREF}>
            Book a call
          </a>
        </div>
      </section>
      </div>
      <TrialCta />
    </MarketingPage>
  )
}
