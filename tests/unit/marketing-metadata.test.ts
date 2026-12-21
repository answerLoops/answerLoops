import { describe, expect, it, vi } from 'vitest'

// app/blog/page imports the Fumadocs blog source to list posts; that drags
// .mdx through vite and fails to parse under vitest. This test only checks
// the page's static `metadata` export, not the post list.
vi.mock('@/lib/blog/posts', () => ({
  getBlogPosts: () => [],
}))

import { metadata as about } from '@/app/about/page'
import { metadata as blog } from '@/app/blog/page'
import { metadata as alternatives } from '@/app/alternatives/page'
import { metadata as pylon } from '@/app/vs/pylon/page'
import { metadata as plain } from '@/app/vs/plain/page'
import { metadata as zendesk } from '@/app/vs/zendesk-ai/page'

describe('public route metadata', () => {
  it.each([
    ['/about', 'About answerLoops', about],
    ['/blog', 'answerLoops blog', blog],
    ['/alternatives', 'Compare Community Support Platforms | answerLoops', alternatives],
    ['/vs/pylon', 'Pylon Alternative for Community Support | answerLoops', pylon],
    ['/vs/plain', 'Plain Alternative for Community Support | answerLoops', plain],
    ['/vs/zendesk-ai', 'Zendesk AI Alternative for Community Teams | answerLoops', zendesk],
  ])('%s has its own search and social identity', (path, title, metadata) => {
    expect(metadata.title).toBe(title)
    expect(metadata.description).toBeTruthy()
    expect(metadata.alternates?.canonical).toBe(path)
    expect(metadata.openGraph).toMatchObject({
      type: 'website',
      title,
      description: metadata.description,
      url: path,
    })
    expect(metadata.twitter).toMatchObject({
      title,
      description: metadata.description,
      card: 'summary_large_image',
    })
    expect(metadata.robots).toBeUndefined()
  })
})
