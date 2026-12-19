import { jsonLdHtml } from '@/lib/marketing/json-ld'
import { ORGANIZATION_ID, WEBSITE_ID } from '@/lib/site-identity'
import { videoObjectJsonLd, type DemoVideoSource } from '@/lib/marketing/media'

interface Breadcrumb {
  name: string
  path: string
}

export interface PageSchemaProps {
  name: string
  /** A longer title for the TechArticle headline, when `name` is a short navigation label. Defaults to `name`. */
  headline?: string
  description: string
  path: string
  breadcrumbs?: Breadcrumb[]
  type?: 'WebPage' | 'CollectionPage'
  /** Rendered as FAQPage schema when a page already shows this content as visible Q&A — never invent questions the page doesn't ask. */
  faq?: Array<{ question: string; answer: string }>
  /** Adds a TechArticle node (linked via mainEntityOfPage) for long-form technical/product docs content. */
  article?: boolean
  /** The `@id` of the node this page is mainly about, such as the product on the home page. */
  mainEntityId?: string
  /** Films the page shows, each emitted as a VideoObject linked from the page node. */
  videos?: DemoVideoSource[]
}

export function PageSchema({ name, headline, description, path, breadcrumbs = [], type = 'WebPage', faq = [], article = false, mainEntityId, videos = [] }: PageSchemaProps) {
  const url = `https://answerloops.com${path}`
  const items = [{ name: 'answerLoops', path: '/' }, ...breadcrumbs, { name, path }]
    .filter((item, index, all) => all.findIndex((candidate) => candidate.path === item.path) === index)
  // A trail needs at least two steps. The home page is the root of every trail,
  // so it has none of its own.
  const hasBreadcrumb = items.length > 1
  const videoIds = videos.map((_, index) => `${url}#video-${index + 1}`)

  const jsonLd = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': type,
        '@id': `${url}#webpage`,
        name,
        description,
        url,
        isPartOf: { '@id': WEBSITE_ID },
        about: { '@id': ORGANIZATION_ID },
        ...(hasBreadcrumb ? { breadcrumb: { '@id': `${url}#breadcrumb` } } : {}),
        ...(mainEntityId ? { mainEntity: { '@id': mainEntityId } } : {}),
        ...(faq.length > 0 ? { hasPart: { '@id': `${url}#faq` } } : {}),
        ...(videos.length > 0 ? { video: videoIds.map((id) => ({ '@id': id })) } : {}),
      },
      ...videos.map((video, index) =>
        videoObjectJsonLd(video, { id: videoIds[index], fallbackName: name, isPartOf: `${url}#webpage` }),
      ),
      ...(hasBreadcrumb
        ? [
            {
              '@type': 'BreadcrumbList',
              '@id': `${url}#breadcrumb`,
              itemListElement: items.map((item, index) => ({
                '@type': 'ListItem',
                position: index + 1,
                name: item.name,
                item: `https://answerloops.com${item.path}`,
              })),
            },
          ]
        : []),
      ...(faq.length > 0
        ? [
            {
              '@type': 'FAQPage',
              '@id': `${url}#faq`,
              isPartOf: { '@id': `${url}#webpage` },
              mainEntity: faq.map((item) => ({
                '@type': 'Question',
                name: item.question,
                acceptedAnswer: { '@type': 'Answer', text: item.answer },
              })),
            },
          ]
        : []),
      ...(article
        ? [
            {
              '@type': 'TechArticle',
              '@id': `${url}#article`,
              headline: headline ?? name,
              description,
              url,
              isPartOf: { '@id': WEBSITE_ID },
              author: { '@id': ORGANIZATION_ID },
              publisher: { '@id': ORGANIZATION_ID },
              mainEntityOfPage: { '@id': `${url}#webpage` },
            },
          ]
        : []),
    ],
  }

  // jsonLd is built entirely from server-controlled strings (page name/description/paths),
  // never user input, and jsonLdHtml escapes `<` so the payload can't break out of the script tag.
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdHtml(jsonLd) }} />
}
