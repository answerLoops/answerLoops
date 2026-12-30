import { publicPageMetadata } from '@/lib/marketing/metadata'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import type { Metadata } from 'next'
import { getBreadcrumbItems } from 'fumadocs-core/breadcrumb'
import { DocsPage, DocsBody, DocsDescription, DocsTitle } from 'fumadocs-ui/page'
import { docsSource } from '@/lib/docs/source'
import { getMDXComponents } from '@/mdx-components'
import { PageSchema } from '@/components/marketing/page-schema'
import { demoVideosByName } from '@/lib/marketing/media'
import { getPostsForDocsPage } from '@/lib/blog/crosslinks'
import { Callout } from 'fumadocs-ui/components/callout'
import { Card, Cards } from 'fumadocs-ui/components/card'

const FALLBACK_DESCRIPTION = 'Setup and product guides for answerLoops community support.'
const FAQ_HEADING_ID = 'common-questions'
const BLOG_HEADING_ID = 'from-the-blog'

/**
 * The trail above a page for its BreadcrumbList: Docs, then every enclosing
 * section that has a page of its own (Integrations has one; Product guide
 * does not, so it is skipped rather than given a URL that 404s). Section names
 * come from each folder's meta.json title, the same labels the sidebar shows.
 */
function sectionCrumbs(url: string): { name: string; path: string }[] {
  const sections = getBreadcrumbItems(url, docsSource.pageTree).flatMap((item) =>
    typeof item.name === 'string' && item.url && item.url !== url ? [{ name: item.name, path: item.url }] : [],
  )
  return [{ name: 'Docs', path: '/docs' }, ...sections]
}

export default async function DocPage({
  params,
}: {
  params: Promise<{ slug: string[] }>
}) {
  const { slug } = await params
  const page = docsSource.getPage(slug)
  if (!page) notFound()

  const MDXContent = page.data.body
  const description = page.data.description ?? FALLBACK_DESCRIPTION
  const faq = page.data.faq ?? []
  // Blog posts that name this page in their `docs` frontmatter. A post whose
  // first entry is this page is its walkthrough and gets a box at the top;
  // every one is listed under "From the blog" at the end.
  const posts = getPostsForDocsPage(page.url)
  const walkthroughs = page.url === '/docs/integrations' ? [] : posts.primary
  // The blog and FAQ sections are rendered here, not in the MDX, so add them
  // to the page's table of contents by hand.
  const toc = [
    ...page.data.toc,
    ...(posts.all.length > 0 ? [{ title: 'From the blog', url: `#${BLOG_HEADING_ID}`, depth: 2 }] : []),
    ...(faq.length > 0 ? [{ title: 'Common questions', url: `#${FAQ_HEADING_ID}`, depth: 2 }] : []),
  ]

  return (
    <DocsPage toc={toc} full={page.data.full}>
      <PageSchema
        name={page.data.title}
        headline={page.data.metaTitle}
        description={description}
        path={page.url}
        breadcrumbs={sectionCrumbs(page.url)}
        faq={faq}
        videos={demoVideosByName(page.data.videos)}
        article
      />
      <DocsTitle>{page.data.title}</DocsTitle>
      {/* The page column already spaces its children, so the summary's own
          default bottom margin would double the gap above the body. */}
      <DocsDescription className="mb-2">{page.data.description}</DocsDescription>
      <DocsBody>
        {walkthroughs.map((post) => (
          <Callout key={post.url} type="info" title="Read the walkthrough">
            <p>
              <Link href={post.url}>{post.title}</Link>
            </p>
            <p>{post.subtitle}</p>
          </Callout>
        ))}
        <MDXContent components={getMDXComponents()} />
        {posts.all.length > 0 && (
          <section aria-labelledby={BLOG_HEADING_ID}>
            <h2 id={BLOG_HEADING_ID}>From the blog</h2>
            <Cards>
              {posts.all.map((post) => (
                <Card key={post.url} href={post.url} title={post.title} description={post.subtitle} />
              ))}
            </Cards>
          </section>
        )}
        {faq.length > 0 && (
          <section aria-labelledby={FAQ_HEADING_ID}>
            <h2 id={FAQ_HEADING_ID}>Common questions</h2>
            {faq.map((item) => (
              <div key={item.question}>
                <h3>{item.question}</h3>
                <p>{item.answer}</p>
              </div>
            ))}
          </section>
        )}
      </DocsBody>
    </DocsPage>
  )
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string[] }>
}): Promise<Metadata> {
  const { slug } = await params
  const page = docsSource.getPage(slug)
  if (!page) notFound()

  return publicPageMetadata({
    title: page.data.metaTitle ?? page.data.title,
    description: page.data.description ?? FALLBACK_DESCRIPTION,
    path: page.url,
  })
}
