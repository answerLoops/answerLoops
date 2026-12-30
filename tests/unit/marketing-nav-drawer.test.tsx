// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Nav, type NavState } from '@/components/marketing/chrome'
import { DOCS_HREF, PRICING_HREF, GET_STARTED_HREF } from '@/components/marketing/nav-shared'

const ALL_STATES: NavState[] = ['anonymous', 'no-plan', 'active']

async function openDrawer(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Open navigation' }))
  const panel = screen.getByRole('button', { name: 'Close menu' }).closest('div.fixed')
  expect(panel, 'the opened drawer panel').not.toBeNull()
  return { panel: panel as HTMLElement, drawer: within(panel as HTMLElement) }
}

describe('the mobile navigation drawer', () => {
  it('leaves the shared auth entry in the top bar', async () => {
    const user = userEvent.setup()
    render(<Nav state="anonymous" />)
    const { drawer } = await openDrawer(user)
    expect(drawer.queryByRole('link', { name: /^(get started|log in|start trial)$/i })).toBeNull()
    expect(screen.getByRole('link', { name: 'Get started' }).getAttribute('href')).toBe(GET_STARTED_HREF)
  })

  it('always carries the primary nav links, in every state', async () => {
    // These are the desktop nav's replacements. They are not state-dependent
    // and must never become so: a phone visitor with no plan still needs to
    // reach Pricing, and one with an active plan still needs Docs.
    const expected: [RegExp, string][] = [
      [/^product$/i, '/#features'],
      [/^time savings$/i, '/#time-savings'],
      [/^integrations$/i, '/docs/integrations'],
      [/^pricing$/i, PRICING_HREF],
      [/^docs$/i, DOCS_HREF],
      [/^about$/i, '/about'],
    ]

    for (const state of ALL_STATES) {
      const user = userEvent.setup()
      const { unmount } = render(<Nav state={state} />)
      const { drawer } = await openDrawer(user)

      for (const [name, href] of expected) {
        const link = drawer.getByRole('link', { name })
        expect(link.getAttribute('href'), `${String(name)} in the ${state} drawer`).toBe(href)
      }
      unmount()
    }
  })

  it('does not send a phone visitor out to the source repository', async () => {
    // The GitHub link was removed from the header because it competed with the
    // CTA at the point of decision. The drawer is a stricter case: it is the
    // only navigation on a phone, so an outbound link there is a larger share
    // of the available exits. The footer still links to the repo for anyone
    // actually looking for it.
    for (const state of ALL_STATES) {
      const user = userEvent.setup()
      const { unmount } = render(<Nav state={state} />)
      const { drawer } = await openDrawer(user)

      for (const link of drawer.getAllByRole('link')) {
        expect(link.getAttribute('href') ?? '', `${state} drawer`).not.toMatch(/github\.com/i)
      }
      unmount()
    }
  })
})

describe('each state renders its own CTA and nobody else’s', () => {
  const CTAS = {
    dashboard: /go to dashboard/i,
    choosePlan: /choose a plan/i,
    getStarted: /^get started$/i,
    signIn: /^log in$/i,
  } as const

  const EXPECTED: Record<NavState, (keyof typeof CTAS)[]> = {
    anonymous: ['getStarted'],
    'no-plan': ['choosePlan'],
    active: ['dashboard'],
  }

  for (const state of ALL_STATES) {
    it(`renders only the ${state} CTAs`, async () => {
      const user = userEvent.setup()
      render(<Nav state={state} />)
      await openDrawer(user)

      for (const [key, pattern] of Object.entries(CTAS) as [keyof typeof CTAS, RegExp][]) {
        const found = screen.queryAllByRole('link', { name: pattern })
        if (EXPECTED[state].includes(key)) {
          expect(found, `${state} should offer ${key} once`).toHaveLength(1)
        } else {
          expect(found, `${state} must not offer ${key}`).toHaveLength(0)
        }
      }
    })
  }

  it('never offers a signed-in visitor a way to start a second trial', async () => {
    // Worth stating on its own: "Start free trial" in front of somebody who is
    // already paying is not a cosmetic slip, it is an invitation to a second
    // subscription, and /login will bounce them somewhere confusing.
    const user = userEvent.setup()
    render(<Nav state="active" />)
    await openDrawer(user)

    for (const link of screen.getAllByRole('link')) {
      expect(link.getAttribute('href') ?? '', 'no auth links for an active subscriber').not.toMatch(
        /^\/login/,
      )
    }
  })
})

/**
 * The header is `sticky … backdrop-blur-xl`. A backdrop-filter establishes a CSS
 * containing block, which means a `position: fixed` descendant is sized and
 * positioned against the header's own box instead of the viewport. Rendered
 * inline, the drawer's `fixed inset-0` overlay would be clipped to a ~60px tall
 * header strip — the panel would be a sliver at the top of the screen and the
 * backdrop would cover nothing.
 *
 * Nothing about the drawer's markup hints at this dependency, so the portal is
 * exactly the kind of thing a well-meaning refactor removes.
 */
describe('the drawer escapes the header’s containing block', () => {
  it('renders the drawer into document.body, outside the header subtree', async () => {
    const user = userEvent.setup()
    const { container } = render(<Nav state="anonymous" />)
    const { panel } = await openDrawer(user)

    const header = container.querySelector('header')
    expect(header, 'the marketing header element').not.toBeNull()
    expect(
      header!.contains(panel),
      'the drawer must not be a descendant of the blurred header',
    ).toBe(false)
    expect(panel.parentElement, 'the drawer portals straight to document.body').toBe(document.body)
  })

  it('leaves nothing behind in the header when the drawer is closed', async () => {
    // The portal is conditional on `open`, so a closed drawer must contribute
    // no overlay at all — a leftover `fixed inset-0` node would swallow clicks
    // across the whole page even at zero opacity.
    const user = userEvent.setup()
    render(<Nav state="anonymous" />)
    const { panel } = await openDrawer(user)
    expect(document.body.contains(panel)).toBe(true)

    await user.click(screen.getByRole('button', { name: 'Close menu' }))
    expect(document.body.contains(panel)).toBe(false)
    expect(document.body.querySelector('div.fixed.inset-0')).toBeNull()
  })
})
