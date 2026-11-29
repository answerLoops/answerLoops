// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderToString } from 'react-dom/server'
import { SetupTour, TourStep, stepFromHash } from '@/components/docs/setup-tour'

/**
 * The docs setup tour (#482): the complete steps are always on the page (and
 * the only thing without JavaScript); "Guided setup" shows one step at a time
 * with Back and Next, says how far along the reader is, announces each change
 * to screen readers, moves focus to the step, and keeps the step in the
 * address so it can be linked to.
 */

function Tour() {
  return (
    <SetupTour id="widget-setup" label="Set up the chat widget">
      <TourStep title="Allow your domain">
        <p>Add your domain under Allowed domains.</p>
      </TourStep>
      <TourStep title="Copy the embed snippet">
        <p>Copy the snippet.</p>
      </TourStep>
      <TourStep title="Paste it into your site">
        <p>Paste it before the closing body tag.</p>
      </TourStep>
    </SetupTour>
  )
}

const steps = () => screen.getAllByTestId('setup-tour-step')
const shown = () => steps().filter((s) => !s.className.split(' ').includes('hidden'))
const button = (name: string) => screen.getByRole('button', { name })

beforeEach(() => {
  window.history.replaceState(null, '', '/docs/product/chat-widget')
})
afterEach(() => {
  window.history.replaceState(null, '', '/docs/product/chat-widget')
})

describe('without JavaScript', () => {
  it('renders every step in order, each with its own address, and no guided controls', () => {
    const html = renderToString(<Tour />)
    expect(html).toContain('Add your domain under Allowed domains.')
    expect(html).toContain('Copy the snippet.')
    expect(html).toContain('Paste it before the closing body tag.')
    expect(html.indexOf('Add your domain')).toBeLessThan(html.indexOf('Copy the snippet'))
    for (const n of [1, 2, 3]) expect(html).toContain(`id="widget-setup-step-${n}"`)
    expect(html).not.toContain('Guided setup')
    expect(html).not.toContain('Next')
    expect(html).toContain('class="fd-steps"')
  })
})

describe('the guided view', () => {
  it('starts as the full list, with a Guided setup button once the page is interactive', () => {
    render(<Tour />)
    expect(shown()).toHaveLength(3)
    expect(button('Guided setup')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Next' })).toBeNull()
  })

  it('shows one step at a time: Next and Back move between them, with the progress shown', async () => {
    render(<Tour />)
    const user = userEvent.setup()
    await user.click(button('Guided setup'))
    expect(shown()).toHaveLength(1)
    expect(shown()[0].textContent).toContain('Add your domain')
    expect(screen.getByTestId('setup-tour-progress').textContent).toBe('Step 1 of 3')

    await user.click(button('Next'))
    expect(shown()[0].textContent).toContain('Copy the snippet')
    expect(screen.getByTestId('setup-tour-progress').textContent).toBe('Step 2 of 3')

    await user.click(button('Back'))
    expect(shown()[0].textContent).toContain('Add your domain')
  })

  it('cannot go back from the first step, and offers Done instead of Next on the last', async () => {
    render(<Tour />)
    const user = userEvent.setup()
    await user.click(button('Guided setup'))
    expect((button('Back') as HTMLButtonElement).disabled).toBe(true)
    await user.click(button('Next'))
    await user.click(button('Next'))
    expect(screen.getByTestId('setup-tour-progress').textContent).toBe('Step 3 of 3')
    expect(screen.queryByRole('button', { name: 'Next' })).toBeNull()
    await user.click(button('Done'))
    expect(shown()).toHaveLength(3)
    expect(screen.queryByTestId('setup-tour-progress')).toBeNull()
  })

  it('numbers the visible step correctly, though the others are hidden', async () => {
    render(<Tour />)
    const user = userEvent.setup()
    await user.click(button('Guided setup'))
    await user.click(button('Next'))
    const list = steps()[0].parentElement!
    expect(list.style.counterReset).toBe('step 1')
    await user.click(button('Show all steps'))
    expect(list.style.counterReset).toBe('')
  })

  it('keeps every step printable in the guided view', async () => {
    render(<Tour />)
    await userEvent.setup().click(button('Guided setup'))
    for (const step of steps().filter((s) => s.className.includes('hidden'))) expect(step.className).toContain('print:block')
  })

  it('moves focus to each new step, which is read out with where the reader is', async () => {
    render(<Tour />)
    const user = userEvent.setup()
    await user.click(button('Guided setup'))
    expect(document.activeElement).toBe(shown()[0])
    expect(shown()[0].getAttribute('aria-label')).toBe('Step 1 of 3: Allow your domain')
    await user.click(button('Next'))
    expect(document.activeElement).toBe(shown()[0])
    expect(shown()[0].getAttribute('aria-label')).toBe('Step 2 of 3: Copy the embed snippet')
    expect(shown()[0].getAttribute('role')).toBe('group')
    expect(shown()[0].getAttribute('aria-current')).toBe('step')
    // A clear ring on the step that has focus, and the step clears the sticky header when scrolled to.
    expect(shown()[0].className).toContain('focus-visible:ring-2')
    expect(shown()[0].className).toContain('scroll-mt-24')
  })

  it('puts focus back on Guided setup after Done or Show all steps, so the reader keeps their place', async () => {
    render(<Tour />)
    const user = userEvent.setup()
    await user.click(button('Guided setup'))
    await user.click(button('Show all steps'))
    expect(button('Guided setup')).toHaveFocus()
    await user.click(button('Guided setup'))
    await user.click(button('Next'))
    await user.click(button('Next'))
    await user.click(button('Done'))
    expect(button('Guided setup')).toHaveFocus()
  })

  it('gives Show all steps the same comfortable tap size as the other buttons', async () => {
    render(<Tour />)
    await userEvent.setup().click(button('Guided setup'))
    expect(button('Show all steps').className).toContain('min-h-11')
    expect(button('Next').className).toContain('min-h-11')
  })

  it('works with the keyboard alone', async () => {
    render(<Tour />)
    const user = userEvent.setup()
    await user.tab()
    expect(button('Guided setup')).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(screen.getByTestId('setup-tour-progress').textContent).toBe('Step 1 of 3')
    button('Next').focus()
    await user.keyboard('{Enter}')
    expect(screen.getByTestId('setup-tour-progress').textContent).toBe('Step 2 of 3')
  })
})

describe('the step in the address', () => {
  it('keeps the current step in the address as the reader moves, and clears it on Show all steps', async () => {
    render(<Tour />)
    const user = userEvent.setup()
    await user.click(button('Guided setup'))
    expect(window.location.hash).toBe('#widget-setup-step-1')
    await user.click(button('Next'))
    expect(window.location.hash).toBe('#widget-setup-step-2')
    await user.click(button('Show all steps'))
    expect(window.location.hash).toBe('')
  })

  it('opens the guided view at the step a link points to, without taking focus on load', () => {
    window.history.replaceState(null, '', '/docs/product/chat-widget#widget-setup-step-3')
    render(<Tour />)
    expect(screen.getByTestId('setup-tour-progress').textContent).toBe('Step 3 of 3')
    expect(shown()[0].textContent).toContain('Paste it before')
    expect(shown()[0].getAttribute('aria-label')).toBe('Step 3 of 3: Paste it into your site')
    expect(document.activeElement).toBe(document.body)
  })

  it('follows a link to another step while the page is open', async () => {
    render(<Tour />)
    await act(async () => {
      window.location.hash = '#widget-setup-step-2'
      window.dispatchEvent(new HashChangeEvent('hashchange'))
    })
    expect(screen.getByTestId('setup-tour-progress').textContent).toBe('Step 2 of 3')
  })

  it('ignores an address that is not one of its steps', () => {
    expect(stepFromHash('#widget-setup-step-2', 'widget-setup', 3)).toBe(1)
    expect(stepFromHash('#widget-setup-step-4', 'widget-setup', 3)).toBeNull()
    expect(stepFromHash('#widget-setup-step-0', 'widget-setup', 3)).toBeNull()
    expect(stepFromHash('#slack-setup-step-1', 'widget-setup', 3)).toBeNull()
    expect(stepFromHash('#widget-setup', 'widget-setup', 3)).toBeNull()
    window.history.replaceState(null, '', '/docs/product/chat-widget#widget-setup-step-9')
    render(<Tour />)
    expect(within(screen.getByTestId('setup-tour')).queryByTestId('setup-tour-progress')).toBeNull()
  })
})
