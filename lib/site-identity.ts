import { GITHUB_URL } from '@/lib/site'

export const ORGANIZATION_ID = 'https://answerloops.com/#organization'
export const WEBSITE_ID = 'https://answerloops.com/#website'
/** The product itself. Every page that describes answerLoops as software reuses this node id. */
export const SOFTWARE_ID = 'https://answerloops.com/#software'

export const PRODUCT_HEADLINE = 'Make Your Community More Valuable to Members'
/**
 * The home page H1. It names the product, so the heading, the title and the
 * structured data all describe the same subject. PRODUCT_HEADLINE stays the
 * slogan for places that already show the name beside it.
 */
export const HOME_HEADING = 'answerLoops makes your community more valuable to members'
export const PRODUCT_TAGLINE = 'Turn your existing knowledge into trusted answers that keep members engaged.'
/**
 * What answerLoops is, in one place: the home page description and the
 * product's schema description. Kept under 170 characters so search results
 * show it whole.
 */
export const PRODUCT_DESCRIPTION =
  'answerLoops answers questions in your community and on your website from your own knowledge base, and checks every draft against its sources.'

/**
 * The canonical public identity graph shared by every crawlable route.
 *
 * Keep this limited to relationships that answerLoops can verify and control:
 * the canonical site, repository, documentation, logo, and support contact.
 * Additional social profiles belong here only once they are official and
 * maintained by the project.
 *
 * It describes only site-wide entities. Each page describes itself through
 * PageSchema, so the docs are reached here through the support contact's URL
 * rather than a second, separately named node for the docs page.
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
  ],
} as const
