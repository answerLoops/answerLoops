// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Message } from '@ag-ui/client'
import {
  loadDraft,
  loadTranscript,
  saveDraft,
  saveTranscript,
  takePending,
  testStorageKey,
} from '@/lib/widget/transcript'

/**
 * WidgetChat's testMode (the AI Chat page's test panel): what it saves is kept
 * apart from a visitor's on the same origin, and it reports no questions to the
 * embedding page. The runtime is faked as in widget-chat-persistence.test.tsx.
 */

vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 200 })))

const TOKEN = 'a'.repeat(48)
const TEST_KEY = testStorageKey(TOKEN)
const STARTER = 'How does it work?'

type Subscriber = {
  onEvent?: (p: { messages: Message[] }) => void
  onRunInitialized?: () => void
  onRunFinalized?: () => void
  onRunFailed?: (p: { error: Error }) => void
}

const h = vi.hoisted(() => ({
  messages: [] as Message[],
  subscriber: undefined as unknown,
  runAgent: null as unknown as import('vitest').Mock<(...args: unknown[]) => Promise<void>>,
}))

vi.mock('@copilotkit/react-core/v2', () => ({
  CopilotKitProvider: ({ children }: { children: React.ReactNode }) => children,
}))
vi.mock('@copilotkit/react-core/v2/headless', () => {
  const agent = {
    get messages() {
      return h.messages
    },
    addMessage: (m: Message) => void (h.messages = [...h.messages, m]),
    setMessages: (m: Message[]) => void (h.messages = m),
    runAgent: (...args: unknown[]) => h.runAgent(...args),
    subscribe: (s: unknown) => {
      h.subscriber = s
      return { unsubscribe: () => {} }
    },
  }
  return {
    useAgent: () => ({ agent, isReady: true }),
    useRenderTool: () => {},
    useRenderToolCall: () => () => null,
  }
})

const { WidgetChat } = await import('@/app/widget/[widgetToken]/widget-chat')

const subscriber = () => h.subscriber as Subscriber
const realParent = window.parent
const postMessage = vi.fn()
const questions = () => postMessage.mock.calls.filter(([data]) => data?.type === 'answerloops:question')

function open(props: Record<string, unknown> = {}) {
  return render(
    <WidgetChat
      widgetToken={TOKEN}
      renderToken="t"
      orgName="Acme"
      showBranding
      isSelfPreview
      leadCaptureMode="off"
      starterQuestions={[STARTER]}
      {...props}
    />
  )
}

const box = () => screen.getByPlaceholderText('Ask a question…') as HTMLTextAreaElement
const visitorThread: Message[] = [{ id: 'v1', role: 'user', content: 'visitor question' }]
const testThread: Message[] = [{ id: 't1', role: 'user', content: 'owner test question' }]

let reload: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  h.messages = []
  h.subscriber = undefined
  h.runAgent = vi.fn(async () => {})
  postMessage.mockClear()
  reload = vi.spyOn(window.location, 'reload').mockImplementation(() => {})
  Object.defineProperty(window, 'parent', { configurable: true, value: { postMessage } })
})

afterEach(() => {
  cleanup()
  reload.mockRestore()
  Object.defineProperty(window, 'parent', { configurable: true, value: realParent })
})

describe('testMode: saved conversation and draft', () => {
  it.each([
    [true, 'owner test question', 'visitor question'],
    [false, 'visitor question', 'owner test question'],
  ])('with testMode=%s restores only its own conversation', (testMode, shown, hidden) => {
    saveTranscript(TOKEN, visitorThread)
    saveTranscript(TEST_KEY, testThread)
    open({ testMode })
    expect(screen.getByText(shown)).toBeTruthy()
    expect(screen.queryByText(hidden)).toBeNull()
  })

  it('saves a finished turn under the test key and leaves the visitor conversation alone', async () => {
    saveTranscript(TOKEN, visitorThread)
    open({ testMode: true })
    await userEvent.setup().type(box(), 'hello there{Enter}')
    act(() => subscriber().onRunInitialized?.())
    act(() => subscriber().onEvent?.({ messages: [...h.messages, { id: 'a9', role: 'assistant', content: 'Hi!' }] }))
    act(() => subscriber().onRunFinalized?.())

    expect(loadTranscript(TEST_KEY).map((m) => m.content)).toEqual(['hello there', 'Hi!'])
    expect(loadTranscript(TOKEN)).toEqual(visitorThread)
  })

  it('still sends the real widget token with the run, not the storage name', async () => {
    open({ testMode: true })
    await userEvent.setup().type(box(), 'hello{Enter}')
    expect(h.runAgent).toHaveBeenCalledWith({
      forwardedProps: expect.objectContaining({ widgetToken: TOKEN }),
    })
  })

  it('keeps an unsent question under the test key only, and clears it once sent', async () => {
    saveDraft(TOKEN, 'visitor draft')
    open({ testMode: true })
    expect(box().value).toBe('')
    const user = userEvent.setup()

    await user.type(box(), 'half typed')
    expect(loadDraft(TEST_KEY)).toBe('half typed')
    expect(loadDraft(TOKEN)).toBe('visitor draft')

    await user.type(box(), '{Enter}')
    expect(loadDraft(TEST_KEY)).toBe('')
    expect(loadDraft(TOKEN)).toBe('visitor draft')
  })

  it('restores the test draft in test mode', () => {
    saveDraft(TOKEN, 'visitor draft')
    saveDraft(TEST_KEY, 'test draft')
    open({ testMode: true })
    expect(box().value).toBe('test draft')
  })

  it('"New chat" forgets the test conversation only', async () => {
    saveTranscript(TOKEN, visitorThread)
    saveTranscript(TEST_KEY, testThread)
    open({ testMode: true })
    await userEvent.setup().click(screen.getByRole('button', { name: 'New chat' }))
    expect(loadTranscript(TEST_KEY)).toEqual([])
    expect(loadTranscript(TOKEN)).toEqual(visitorThread)
  })

  it('holds the question and conversation for a resend under the test key after a refused call', async () => {
    saveTranscript(TOKEN, visitorThread)
    saveTranscript(TEST_KEY, testThread)
    open({ testMode: true })
    await userEvent.setup().type(box(), 'what does it cost?{Enter}')
    act(() => subscriber().onRunInitialized?.())
    act(() => subscriber().onRunFailed?.({ error: new Error('HTTP 403: Forbidden') }))

    expect(reload).toHaveBeenCalledOnce()
    expect(loadTranscript(TEST_KEY)).toEqual(testThread)
    expect(loadTranscript(TOKEN)).toEqual(visitorThread)
    expect(takePending(TOKEN)).toBeNull()
    expect(takePending(TEST_KEY)).toBe('what does it cost?')
  })
})

describe('testMode: the question message to the embedding page', () => {
  it('posts nothing for a starter question or a typed one', async () => {
    const user = userEvent.setup()
    open({ testMode: true })
    await user.click(screen.getByRole('button', { name: STARTER }))
    expect(h.runAgent).toHaveBeenCalledOnce()
    expect(questions()).toEqual([])

    cleanup()
    h.messages = []
    localStorage.clear()
    open({ testMode: true })
    await user.type(box(), 'typed question{Enter}')
    expect(h.runAgent).toHaveBeenCalledTimes(2)
    expect(questions()).toEqual([])
  })

  it.each([false, undefined])('is still posted when testMode is %s', async (testMode) => {
    open({ testMode })
    await userEvent.setup().click(screen.getByRole('button', { name: STARTER }))
    expect(questions()).toEqual([[{ type: 'answerloops:question', starter: true }, '*']])
  })
})
