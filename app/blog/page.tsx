import { publicPageMetadata } from '@/lib/marketing/metadata'
import type { Metadata } from 'next'
import Link from 'next/link'
import Image from 'next/image'
import { notFound } from 'next/navigation'
import { MarketingPage } from '@/components/marketing/layout'
import { PageSchema } from '@/components/marketing/page-schema'
import { NewsletterForm } from '@/components/marketing/newsletter-form'
import { getBlogPosts, formatPostDate } from '@/lib/blog/posts'
import { marketingSiteEnabled, MARKETING_URL } from '@/lib/site'
import { jsonLdHtml } from '@/lib/marketing/json-ld'
import { ORGANIZATION_ID } from '@/lib/site-identity'

const NAME = 'answerLoops blog'
const DESCRIPTION =
  'Practical guides for answering community questions, plus notes on how answerLoops works.'
const BLOG_ID = 'https://answerloops.com/blog#blog'

// Card images fill one column of the post grid: full width on phones, half
// from 768px and a third from 1024px. The featured cover takes half its row
// from 768px. See the breakpoints in marketing-theme.css.
const CARD_IMAGE_SIZES = '(min-width: 1024px) 33vw, (min-width: 768px) 50vw, 100vw'
const FEATURED_IMAGE_SIZES = '(min-width: 768px) 50vw, 100vw'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = publicPageMetadata({
  title: NAME,
  description: DESCRIPTION,
  path: '/blog',
})

export default function BlogIndexPage() {
  // Not served by a self-hosted install: there is no hosted plan to sell there,
  // and the page would be advertising our pricing from somebody else's domain.
  if (!marketingSiteEnabled()) notFound()

  const posts = getBlogPosts()
  const [featuredPost, ...restPosts] = posts

  // The blog and the posts it lists, each as shown on its card. Every post
  // page describes itself in full under the same id.
  const blogJsonLd = {
    '@context': 'https://schema.org',
    '@type': 'Blog',
    '@id': BLOG_ID,
    name: NAME,
    description: DESCRIPTION,
    url: 'https://answerloops.com/blog',
    publisher: { '@id': ORGANIZATION_ID },
    blogPost: posts.map((post) => ({
      '@type': 'BlogPosting',
      '@id': `${MARKETING_URL}${post.url}#article`,
      headline: post.data.title,
      description: post.data.description,
      url: `${MARKETING_URL}${post.url}`,
      datePublished: post.data.datePublished,
      author: { '@type': 'Person', name: post.data.author },
    })),
  }

  return (
    <MarketingPage>
      <PageSchema
        name={NAME}
        description={DESCRIPTION}
        path="/blog"
        type="CollectionPage"
        mainEntityId={BLOG_ID}
      />
      {/* blogJsonLd is built from the blog's own post front matter, never user input; jsonLdHtml escapes `<` so the payload can't break out of the script tag. */}
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdHtml(blogJsonLd) }} />
      <section className="marketing-section marketing-post-top">
        {/* The header already makes it plain this is the blog, so the title is
            kept for search engines and screen readers rather than shown. */}
        <h1 className="sr-only">The {NAME}: better support for growing communities</h1>
        {featuredPost && (
          <div className="marketing-container">
            <article className="marketing-post-featured">
              <div className="marketing-post-featured-body">
                <p className="marketing-meta">
                  <span className="block">{featuredPost.data.author}</span>
                  <time className="block" dateTime={featuredPost.data.datePublished}>
                    {formatPostDate(featuredPost.data.datePublished)}
                  </time>
                </p>
                <h2>
                  <Link className="hover:text-blue-700" href={featuredPost.url}>
                    {featuredPost.data.title}
                  </Link>
                </h2>
                <p>{featuredPost.data.description}</p>
                <Link className="marketing-text-link" href={featuredPost.url}>
                  Read the article
                </Link>
              </div>
              <Link
                href={featuredPost.url}
                className="marketing-post-featured-cover"
                tabIndex={-1}
                aria-hidden="true"
              >
                <Image
                  src={featuredPost.data.coverImage ?? `${featuredPost.url}/opengraph-image`}
                  alt=""
                  width={1200}
                  height={630}
                  sizes={FEATURED_IMAGE_SIZES}
                  priority
                />
              </Link>
            </article>
          </div>
        )}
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
      </section>
      <section className="marketing-section marketing-soft">
        <div className="marketing-container marketing-post-list">
          {restPosts.map((post) => (
            <article className="marketing-post-card" key={post.url}>
              <Link
                href={post.url}
                className="marketing-post-card-cover"
                tabIndex={-1}
                aria-hidden="true"
              >
                <Image
                  src={post.data.coverImage ?? `${post.url}/opengraph-image`}
                  alt=""
                  width={1200}
                  height={630}
                  sizes={CARD_IMAGE_SIZES}
                />
              </Link>
              <div className="marketing-post-card-body">
                <p className="marketing-meta">
                  <span className="block">{post.data.author}</span>
                  <time className="block" dateTime={post.data.datePublished}>
                    {formatPostDate(post.data.datePublished)}
                  </time>
                </p>
                <h2>
                  <Link className="hover:text-blue-700" href={post.url}>
                    {post.data.title}
                  </Link>
                </h2>
                <p>{post.data.description}</p>
                <Link className="marketing-text-link" href={post.url}>
                  Read the article
                </Link>
              </div>
            </article>
          ))}
        </div>
      </section>
    </MarketingPage>
  )
}
