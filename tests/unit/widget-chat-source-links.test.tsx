// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Message } from '@ag-ui/client'

/**
 * Where the Sources row appears in the widget conversation (#668): under a
 * reply once it has finished arriving, only while the owner has source links
 * switched on (so switching them off hides them on saved replies too), and
 * never as a card. The agent is faked the same way as in
 * widget-chat-copy-reply.test.tsx.
 */

type Subscriber = {
  onEvent?: (p: { messages: Message[] }) => void
  onRunInitialized?: () => void
  onRunFinalized?: () => void
}

function makeFakeAgent(initialMessages: Message[] = []) {
  let messages = initialMessages
  let subscriber: Subscriber | undefined
  return {
    agent: {
      get messages() {
        return messages
      },
      addMessage: vi.fn((m: Message) => {
        messages = [...messages, m]
      }),
      setMessages: vi.fn((m: Message[]) => {
        messages = m
      }),
      runAgent: vi.fn(async () => {}),
      subscribe: vi.fn((s: Subscriber) => {
        subscriber = s
        return { unsubscribe: vi.fn() }
      }),
    },
    emit: {
      event: (msgs: Message[]) =>
        act(() => {
          messages = msgs
          subscriber?.onEvent?.({ messages: msgs })
        }),
      runInitialized: () => act(() => subscriber?.onRunInitialized?.()),
      runFinalized: () => act(() => subscriber?.onRunFinalized?.()),
    },
  }
}

const h = vi.hoisted(() => ({
  current: null as ReturnType<typeof makeFakeAgent> | null,
  renderToolCall: vi.fn((_: unknown): unknown => null),
}))

vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 200 })))
vi.mock('@copilotkit/react-core/v2', () => ({
  CopilotKitProvider: ({ children }: { children: React.ReactNode }) => children,
}))
vi.mock('@copilotkit/react-core/v2/headless', () => ({
  useAgent: () => ({ agent: h.current!.agent, isReady: true }),
  useRenderTool: () => {},
  useRenderToolCall: () => h.renderToolCall,
}))

const TOKEN = 'a'.repeat(48)
const LINKS = { links: [{ title: 'Reset your password', url: 'https://docs.acme.test/reset' }] }
const question: Message = { id: 'u1', role: 'user', content: 'how do I reset my password?' }
const reply = (content: string): Message => ({
  id: 'a1',
  role: 'assistant',
  content,
  toolCalls: [{ id: 'sources-1', type: 'function', function: { name: 'show_sources', arguments: '{}' } }],
})
const result: Message = { id: 't1', role: 'tool', toolCallId: 'sources-1', content: JSON.stringify({ ok: true, data: LINKS }) }

async function renderWidget(fake: ReturnType<typeof makeFakeAgent>, sourceLinksEnabled: boolean) {
  h.current = fake
  const { WidgetChat } = await import('@/app/widget/[widgetToken]/widget-chat')
  return render(
    <WidgetChat
      widgetToken={TOKEN}
      renderToken="test-render-token"
      orgName="Acme"
      showBranding
      isSelfPreview={false}
      leadCaptureMode="off"
      sourceLinksEnabled={sourceLinksEnabled}
    />
  )
}

async function ask(text = 'how do I reset my password?') {
  await userEvent.setup().type(screen.getByPlaceholderText('Ask a question…'), `${text}{Enter}`)
}

const sources = () => screen.queryByRole('navigation', { name: 'Sources' })

// Load these once while the file is collected. Cold-loading them can take
// several seconds on a busy machine, and inside the first test that load
// counts against the test's 5s timeout. Later imports in this file reuse the
// packages loaded here.
await import('@/app/widget/[widgetToken]/widget-chat')

beforeEach(() => {
  vi.clearAllMocks()
  vi.resetModules()
  localStorage.clear()
  Element.prototype.scrollIntoView = vi.fn()
  h.renderToolCall.mockImplementation(() => null)
})

describe('WidgetChat: the Sources row', () => {
  it('appears under the reply once it has finished arriving, with its links', async () => {
    const fake = makeFakeAgent()
    await renderWidget(fake, true)
    await ask()
    await fake.emit.runInitialized()
    await fake.emit.event([question, reply('Use the reset link')])
    expect(sources()).toBeNull()
    await fake.emit.event([question, reply('Use the reset link on the sign-in page.'), result])
    // The links have arrived, but the reply is not finished until the run is.
    expect(sources()).toBeNull()
    await fake.emit.runFinalized()
    const row = sources()!
    expect(within(row).getByRole('link', { name: /Reset your password/ }).getAttribute('href')).toBe('https://docs.acme.test/reset')
  })

  it('is never drawn as a card', async () => {
    const fake = makeFakeAgent()
    await renderWidget(fake, true)
    await ask()
    await fake.emit.runInitialized()
    await fake.emit.event([question, reply('Use the reset link on the sign-in page.'), result])
    await fake.emit.runFinalized()
    const names = h.renderToolCall.mock.calls.map((c) => (c[0] as { toolCall: { function: { name: string } } }).toolCall.function.name)
    expect(names).not.toContain('show_sources')
  })

  it('is hidden while the owner has source links switched off, even on a reply that carries them', async () => {
    const fake = makeFakeAgent()
    await renderWidget(fake, false)
    await ask()
    await fake.emit.runInitialized()
    await fake.emit.event([question, reply('Use the reset link on the sign-in page.'), result])
    await fake.emit.runFinalized()
    expect(screen.getByText('Use the reset link on the sign-in page.')).toBeInTheDocument()
    expect(sources()).toBeNull()
  })

  it('shows on a reply restored from an earlier visit while switched on, and not once switched off', async () => {
    const saved = JSON.stringify({ v: 1, savedAt: Date.now(), messages: [question, reply('Use the reset link on the sign-in page.'), result] })
    localStorage.setItem(`al_chat:${TOKEN}`, saved)
    const on = await renderWidget(makeFakeAgent([question, reply('Use the reset link on the sign-in page.'), result]), true)
    expect(await screen.findByRole('navigation', { name: 'Sources' })).toBeInTheDocument()
    on.unmount()

    vi.resetModules()
    localStorage.setItem(`al_chat:${TOKEN}`, saved)
    await renderWidget(makeFakeAgent([question, reply('Use the reset link on the sign-in page.'), result]), false)
    expect(await screen.findByText('Use the reset link on the sign-in page.')).toBeInTheDocument()
    expect(sources()).toBeNull()
  })

  it('stays under the earlier reply while the next question waits for its first words', async () => {
    const fake = makeFakeAgent()
    await renderWidget(fake, true)
    await ask()
    await fake.emit.runInitialized()
    const firstTurn = [question, reply('Use the reset link on the sign-in page.'), result]
    await fake.emit.event(firstTurn)
    await fake.emit.runFinalized()
    expect(sources()).not.toBeNull()

    await ask('and if I lost my email?')
    await fake.emit.runInitialized()
    await fake.emit.event([...firstTurn, { id: 'u2', role: 'user', content: 'and if I lost my email?' }])
    expect(sources()).not.toBeNull()
  })

  it('draws nothing for a result in the wrong shape', async () => {
    const fake = makeFakeAgent()
    await renderWidget(fake, true)
    await ask()
    await fake.emit.runInitialized()
    await fake.emit.event([question, reply('Answer.'), { ...result, content: JSON.stringify({ ok: true, data: { links: [] } }) }])
    await fake.emit.runFinalized()
    expect(screen.getByText('Answer.')).toBeInTheDocument()
    expect(sources()).toBeNull()
  })
})
