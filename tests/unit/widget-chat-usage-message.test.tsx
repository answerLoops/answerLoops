// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Message } from '@ag-ui/client'

/** The chat tells the embed script a question was asked, never what it was. */

interface Subscriber {
  onRunFailed: (e: { error: Error }) => void
}
const h = vi.hoisted(() => ({ messages: [] as unknown[], subscriber: null as unknown, runs: 0 }))

vi.mock('@copilotkit/react-core/v2', () => ({
  CopilotKitProvider: ({ children }: { children: React.ReactNode }) => children,
}))
vi.mock('@copilotkit/react-core/v2/headless', () => ({
  useAgent: () => ({
    agent: {
      get messages() {
        return h.messages
      },
      addMessage: (m: Message) => void (h.messages = [...h.messages, m]),
      setMessages: (m: Message[]) => void (h.messages = m),
      runAgent: async () => void h.runs++,
      subscribe: (s: unknown) => {
        h.subscriber = s
        return { unsubscribe: () => {} }
      },
    },
    isReady: true,
  }),
  useRenderTool: () => {},
  useRenderToolCall: () => () => null,
}))

const { WidgetChat } = await import('@/app/widget/[widgetToken]/widget-chat')

const STARTER = 'How does it work?'
const realParent = window.parent
const postMessage = vi.fn()

function open() {
  render(
    <WidgetChat
      widgetToken={'a'.repeat(48)}
      renderToken="render-tok"
      orgName="Acme"
      showBranding
      isSelfPreview={false}
      leadCaptureMode="off"
      starterQuestions={[STARTER]}
    />
  )
}

const questions = () => postMessage.mock.calls.filter(([data]) => data.type === 'answerloops:question')

beforeEach(() => {
  cleanup()
  h.messages = []
  h.subscriber = null
  h.runs = 0
  localStorage.clear()
  sessionStorage.clear()
  postMessage.mockClear()
  Element.prototype.scrollIntoView = vi.fn()
  Object.defineProperty(window, 'parent', { configurable: true, value: { postMessage } })
})

afterEach(() => {
  Object.defineProperty(window, 'parent', { configurable: true, value: realParent })
})

describe('question message to the embed script', () => {
  it('marks a tapped starter question', async () => {
    open()
    await userEvent.setup().click(screen.getByRole('button', { name: STARTER }))
    expect(questions()).toEqual([[{ type: 'answerloops:question', starter: true }, '*']])
  })

  it('marks a typed question, without its text', async () => {
    open()
    await userEvent.setup().type(screen.getByPlaceholderText('Ask a question…'), 'my private question{Enter}')
    expect(questions()).toEqual([[{ type: 'answerloops:question', starter: false }, '*']])
  })

  it('says nothing when the chat is opened in its own tab', async () => {
    Object.defineProperty(window, 'parent', { configurable: true, value: window })
    // The parent is this window now, so that is where a message would land.
    const ownPost = vi.spyOn(window, 'postMessage').mockImplementation(() => {})
    open()
    await userEvent.setup().click(screen.getByRole('button', { name: STARTER }))
    expect(h.runs).toBe(1)
    expect(ownPost.mock.calls.filter(([data]) => data?.type === 'answerloops:question')).toEqual([])
    ownPost.mockRestore()
  })

  it('says nothing for a blank question', async () => {
    open()
    await userEvent.setup().type(screen.getByPlaceholderText('Ask a question…'), '   {Enter}')
    expect(questions()).toEqual([])
  })

  it('does not report a retry of a failed reply as another question', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    open()
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: STARTER }))
    act(() => (h.subscriber as Subscriber).onRunFailed({ error: new Error('HTTP 500') }))
    await user.click(screen.getByRole('button', { name: 'Retry' }))
    expect(h.runs).toBe(2)
    expect(questions()).toHaveLength(1)
  })

  it('does not report the question again when it is resent after the chat reloads', async () => {
    const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => {})
    open()
    await userEvent.setup().click(screen.getByRole('button', { name: STARTER }))
    act(() => (h.subscriber as Subscriber).onRunFailed({ error: new Error('HTTP 403') }))
    expect(reload).toHaveBeenCalledOnce()

    cleanup()
    h.messages = []
    open()
    await waitFor(() => expect(h.runs).toBe(2))
    expect(questions()).toHaveLength(1)
    reload.mockRestore()
  })
})
