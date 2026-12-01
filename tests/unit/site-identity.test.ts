import { describe, expect, it } from 'vitest'
import { GITHUB_URL } from '@/lib/site'
import { ORGANIZATION_ID, siteIdentityJsonLd } from '@/lib/site-identity'

describe('public site identity graph', () => {
  it('connects the organization, repository, website, and documentation', () => {
    const graph = siteIdentityJsonLd['@graph']
    const organization = graph.find((entry) => entry['@type'] === 'Organization')
    const website = graph.find((entry) => entry['@type'] === 'WebSite')

    expect(organization).toMatchObject({
      '@id': ORGANIZATION_ID,
      name: 'answerLoops',
      url: 'https://answerloops.com',
      sameAs: [GITHUB_URL],
      contactPoint: { url: 'https://answerloops.com/docs' },
    })
    expect(website).toMatchObject({
      publisher: { '@id': ORGANIZATION_ID },
    })
  })

  it('describes only site-wide entities, leaving each page to describe itself', () => {
    // This graph is on every page. A page node here would name a page other than
    // the one being read, and /docs already describes itself through PageSchema.
    const types = siteIdentityJsonLd['@graph'].map((entry) => entry['@type'])
    expect(types).toEqual(['Organization', 'WebSite'])
  })
})
