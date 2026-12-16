import { publicPageMetadata } from '@/lib/marketing/metadata'
import { notFound } from 'next/navigation'
import type { Metadata } from 'next'
import { getBreadcrumbItems } from 'fumadocs-core/breadcrumb'
import { DocsPage, DocsBody, DocsDescription, DocsTitle } from 'fumadocs-ui/page'
import { docsSource } from '@/lib/docs/source'
import { getMDXComponents } from '@/mdx-components'
import { PageSchema } from '@/components/marketing/page-schema'
import { demoVideosByName } from '@/lib/marketing/media'

const FALLBACK_DESCRIPTION = 'Setup and product guides for answerLoops community support.'
const FAQ_HEADING_ID = 'common-questions'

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
  // The FAQ section is rendered here, not in the MDX, so add it to the page's
  // table of contents by hand.
  const toc =
    faq.length > 0
      ? [...page.data.toc, { title: 'Common questions', url: `#${FAQ_HEADING_ID}`, depth: 2 }]
      : page.data.toc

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
        <MDXContent components={getMDXComponents()} />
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
