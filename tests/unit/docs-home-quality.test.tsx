// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import type { ReactNode } from 'react'

// The docs page shell needs the full docs layout around it; the page's own
// content is what these tests are about.
vi.mock('fumadocs-ui/page', () => ({
  DocsPage: ({ children }: { children: ReactNode }) => <main>{children}</main>,
  DocsBody: ({ children }: { children: ReactNode }) => <article>{children}</article>,
}))
import DocsHomePage, { metadata } from '@/app/docs/page'
import { GitHubIcon } from '@/components/docs/github-icon'
import { LoopIllustration } from '@/components/docs/loop-illustration'

afterEach(cleanup)

function sentences(text: string): string[] {
  return text.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean)
}

describe('docs home page', () => {
  it('names the docs in the title, the H1 and the schema', () => {
    const { container } = render(<DocsHomePage />)
    const h1 = container.querySelector('h1')?.textContent ?? ''
    const schema = JSON.parse(container.querySelector('script[type="application/ld+json"]')?.textContent ?? '{}')
    const page = schema['@graph'].find((node: { '@type': string }) => node['@type'] === 'CollectionPage')

    expect(metadata.title).toBe('answerLoops docs')
    expect(h1).toBe('answerLoops docs: set up answers for your community and website')
    expect(h1).toContain(String(metadata.title))
    expect(page.name).toBe(metadata.title)
  })

  it('opens with a short answer to what answerLoops does', () => {
    const { container } = render(<DocsHomePage />)
    const intro = container.querySelector('h1 + p')?.textContent?.replace(/\s+/g, ' ').trim() ?? ''

    expect(intro).toMatch(/^answerLoops answers questions from your members and website visitors using one knowledge base\./)
    for (const sentence of sentences(intro)) {
      expect(sentence.split(/\s+/).length, sentence).toBeLessThanOrEqual(20)
    }
  })
})

describe('docs GitHub link', () => {
  it('draws its icon as decoration, leaving the link label to name it', () => {
    const { container } = render(<GitHubIcon />)
    const svg = container.querySelector('svg')
    expect(svg?.getAttribute('aria-hidden')).toBe('true')
    expect(svg?.getAttribute('role')).toBeNull()
  })

  it('is added through the layout links, not the githubUrl option that draws an unlabelled image', () => {
    const layout = readFileSync('app/docs/layout.tsx', 'utf8')
    expect(layout).not.toMatch(/githubUrl=/)
    expect(layout).toMatch(/type: 'icon',\s*text: 'GitHub',\s*label: 'GitHub',\s*icon: <GitHubIcon \/>/)
  })
})

describe('loop illustration on phones', () => {
  it('keeps its step text at a readable size', () => {
    const { container } = render(<LoopIllustration />)
    const list = container.querySelector('ol')
    expect(list).not.toBeNull()
    expect(list!.querySelectorAll('.text-xs')).toHaveLength(0)
    expect(list!.parentElement!.querySelectorAll(':scope > p.text-xs')).toHaveLength(0)
  })
})
