// @vitest-environment happy-dom
import { createElement } from 'react'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { FeatureShowcase } from '@/components/marketing/feature-showcase'
import { getShot } from '@/components/docs/shots'

// Assert the actual registry assets rather than a mocked screenshot list.
vi.mock('next/image', () => ({
  default: ({ src, alt }: { src: string; alt: string }) => createElement('img', { src, alt }),
}))

afterEach(cleanup)

const VIEWS = [
  { shot: 'ticket-detail', tab: 'Review drafts', heading: 'Start with a draft, not a blank page', href: '/docs/product/tickets' },
  { shot: 'tickets-list', tab: 'Track every question', heading: 'Every question becomes a ticket', href: '/docs/product/tickets' },
  { shot: 'dashboard', tab: 'Prioritize questions', heading: 'Know which questions need your attention', href: '/docs/product/dashboard' },
  { shot: 'knowledge-gaps', tab: 'Improve your guides', heading: 'Find the gaps in your existing knowledge', href: '/docs/product/knowledge-gaps' },
  { shot: 'analytics', tab: 'Track progress', heading: 'See how your support is improving', href: '/docs/product/analytics' },
] as const

function tab(name: string) {
  return screen.getByRole('tab', { name })
}

function selectView(view: (typeof VIEWS)[number]) {
  fireEvent.click(tab(view.tab))
  return screen.getByRole('tabpanel', { name: view.tab })
}

describe('FeatureShowcase product tour', () => {
  it('starts with a complete example answer and only one visible screenshot', () => {
    render(<FeatureShowcase />)
    expect(screen.getAllByRole('tab').map((element) => element.textContent)).toEqual(VIEWS.map(({ tab }) => tab))
    expect(tab(VIEWS[0].tab)).toHaveAttribute('aria-selected', 'true')
    const panel = screen.getByRole('tabpanel')
    expect(within(panel).getByRole('heading', { level: 3 })).toHaveTextContent(VIEWS[0].heading)
    expect(screen.getAllByRole('img')).toHaveLength(1)
    expect(screen.getByRole('img')).toHaveAttribute('src', getShot(VIEWS[0].shot).src)
    expect(within(panel).getByText('auto-reply enabled for this example', { exact: false })).toBeVisible()
    expect(within(panel).getByText('By default, your team approves', { exact: false })).toBeVisible()
  })

  it('switches explanations and real screenshots together without leaving the previous panel visible', () => {
    render(<FeatureShowcase />)
    for (const view of VIEWS) {
      const panel = selectView(view)
      const expected = getShot(view.shot)
      expect(tab(view.tab)).toHaveAttribute('aria-selected', 'true')
      expect(tab(view.tab)).toHaveAttribute('aria-controls', panel.id)
      expect(screen.getAllByRole('tabpanel')).toHaveLength(1)
      expect(screen.getAllByRole('img')).toHaveLength(1)
      expect(within(panel).getByRole('heading')).toHaveTextContent(view.heading)
      expect(within(panel).getByRole('img')).toHaveAttribute('alt', expected.alt)
      expect(within(panel).getByRole('img')).toHaveAttribute('src', expected.src)
    }
  })

  it('describes the ticket lifecycle and keeps the screenshot matched to the inbox', () => {
    render(<FeatureShowcase />)
    const panel = selectView(VIEWS[1])
    expect(within(panel).getByText('first contact to resolution', { exact: false })).toBeVisible()
    expect(within(panel).getByText('which platform each question came from', { exact: false })).toBeVisible()
    expect(within(panel).getByRole('img')).toHaveAttribute('src', getShot('tickets-list').src)
  })

  it('retains plan qualifications and distinguishes estimated savings', () => {
    render(<FeatureShowcase />)
    expect(within(selectView(VIEWS[3])).getByText('Available on Pro and Enterprise.', { exact: false })).toBeVisible()
    expect(within(selectView(VIEWS[4])).getByText('estimated time savings', { exact: false })).toBeVisible()
  })

  it('supports keyboard navigation, wraps between views, and keeps focus on the selected tab', () => {
    render(<FeatureShowcase />)
    tab(VIEWS[0].tab).focus()
    fireEvent.keyDown(tab(VIEWS[0].tab), { key: 'ArrowLeft' })
    expect(tab(VIEWS[4].tab)).toHaveFocus()
    expect(tab(VIEWS[4].tab)).toHaveAttribute('aria-selected', 'true')
    expect(tab(VIEWS[0].tab)).toHaveAttribute('tabindex', '-1')
    fireEvent.keyDown(tab(VIEWS[4].tab), { key: 'ArrowRight' })
    expect(tab(VIEWS[0].tab)).toHaveFocus()
    fireEvent.keyDown(tab(VIEWS[0].tab), { key: 'End' })
    expect(tab(VIEWS[4].tab)).toHaveFocus()
    fireEvent.keyDown(tab(VIEWS[4].tab), { key: 'Home' })
    expect(screen.getByRole('tabpanel')).toHaveAccessibleName(VIEWS[0].tab)
    expect(tab(VIEWS[0].tab)).toHaveFocus()
  })

  it('links each view to its full-size original screenshot and corresponding documentation', () => {
    render(<FeatureShowcase />)
    const docsRoot = path.resolve(__dirname, '../../content/docs')
    for (const view of VIEWS) {
      const panel = selectView(view)
      const imageLink = within(panel).getByRole('link', { name: /View full-size screenshot/ })
      expect(imageLink).toHaveAttribute('href', getShot(view.shot).src)
      expect(imageLink).toHaveAttribute('target', '_blank')
      const docsLink = within(panel).getAllByRole('link').find((link) => link.getAttribute('href') === view.href)
      expect(docsLink).toBeTruthy()
      const slug = view.href.replace(/^\/docs\//, '')
      expect(existsSync(path.join(docsRoot, `${slug}.mdx`)) || existsSync(path.join(docsRoot, slug, 'index.mdx'))).toBe(true)
    }
  })
})
