import { GITHUB_URL } from '@/lib/site'

export const ORGANIZATION_ID = 'https://answerloops.com/#organization'
export const WEBSITE_ID = 'https://answerloops.com/#website'
/** The product itself. Every page that describes answerLoops as software reuses this node id. */
export const SOFTWARE_ID = 'https://answerloops.com/#software'

export const PRODUCT_HEADLINE = 'Make Your Community More Valuable to Members'
export const PRODUCT_TAGLINE = 'Turn your existing knowledge into trusted answers that keep members engaged.'
/** What answerLoops is, in one place: the home page description and the product's schema description. */
export const PRODUCT_DESCRIPTION =
  'answerLoops answers questions in your community channels and on your website from your own knowledge base. Every draft is checked against its sources, and you choose which channels reply automatically.'

/**
 * The canonical public identity graph shared by every crawlable route.
 *
 * Keep this limited to relationships that answerLoops can verify and control:
 * the canonical site, repository, documentation, logo, and support contact.
 * Additional social profiles belong here only once they are official and
 * maintained by the project.
 */
export const siteIdentityJsonLd = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'Organization',
      '@id': ORGANIZATION_ID,
      name: 'answerLoops',
      url: 'https://answerloops.com',
      logo: {
        '@type': 'ImageObject',
        url: 'https://answerloops.com/logo.png',
      },
      description:
        'Open-source software that helps teams keep community members engaged and give website visitors answers using one knowledge base.',
      sameAs: [GITHUB_URL],
      contactPoint: {
        '@type': 'ContactPoint',
        contactType: 'customer support',
        email: 'support@answerloops.com',
        url: 'https://answerloops.com/docs',
      },
    },
    {
      '@type': 'WebSite',
      '@id': WEBSITE_ID,
      name: 'answerLoops',
      url: 'https://answerloops.com',
      publisher: { '@id': ORGANIZATION_ID },
    },
    {
      '@type': 'WebPage',
      '@id': 'https://answerloops.com/docs',
      name: 'answerLoops Documentation',
      url: 'https://answerloops.com/docs',
      isPartOf: { '@id': WEBSITE_ID },
      about: { '@id': ORGANIZATION_ID },
    },
  ],
} as const
