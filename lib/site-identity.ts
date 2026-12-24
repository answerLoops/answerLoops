import { GITHUB_URL } from '@/lib/site'

export const ORGANIZATION_ID = 'https://answerloops.com/#organization'
export const WEBSITE_ID = 'https://answerloops.com/#website'
/** The product itself. Every page that describes answerLoops as software reuses this node id. */
export const SOFTWARE_ID = 'https://answerloops.com/#software'

export const PRODUCT_HEADLINE = 'Give your community the answers they need. Get your time back.'
export const PRODUCT_TAGLINE = 'answerLoops drafts replies from your existing guides, FAQs, and documentation. A second AI agent checks the answers, and your team stays in control of what gets posted.'
/**
 * The line under the home page H1. The tagline already names the product first,
 * so the hero says what answerLoops is right under the headline.
 */
export const HOME_INTRO = PRODUCT_TAGLINE
/**
 * Other ways people type the name. Searches for "answerloop" (singular) and
 * "answer loops" (two words) otherwise compete with unrelated pages, so the
 * Organization and WebSite nodes both declare them as alternate names.
 */
export const BRAND_ALTERNATE_NAMES = ['answerLoop', 'Answer Loops'] as const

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
      alternateName: BRAND_ALTERNATE_NAMES,
      url: 'https://answerloops.com',
      logo: {
        '@type': 'ImageObject',
        url: 'https://answerloops.com/logo.png',
      },
      description:
        'answerLoops gives community teams their time back by drafting replies from their own knowledge, checking answers with a separate AI agent, and keeping community replies under their control by default.',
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
      alternateName: BRAND_ALTERNATE_NAMES,
      url: 'https://answerloops.com',
      publisher: { '@id': ORGANIZATION_ID },
    },
  ],
} as const
