// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import type { Message } from '@ag-ui/client'
import { ChatMarkdown } from '@/app/widget/[widgetToken]/chat-markdown'

/**
 * The polished message bubbles: paragraphs and lists inside a reply are evenly
 * spaced with none at the start or end and wrap under their own text, the
 * words are unchanged, links use the readable brand text color, and in the real
 * WidgetChat consecutive replies share one avatar, rows are spaced by speaker,
 * and bubbles are capped to a comfortable line length.
 */

function md(text: string) {
  return render(<ChatMarkdown text={text} />).container
}

describe('ChatMarkdown spacing', () => {
  it('spaces paragraphs evenly with no space above the first or below the last', () => {
    const c = md('First.\n\nSecond.\n\nThird.')
    const ps = c.querySelectorAll('p')
    expect(ps).toHaveLength(3)
    for (const p of ps) expect(p.className.split(' ')).toEqual(expect.arrayContaining(['my-2', 'first:mt-0', 'last:mb-0']))
  })

  it('lays out bullet and numbered lists with markers outside the text, so wrapped items line up under their first line', () => {
    const c = md('- one\n- two\n\n1. first\n2. second')
    for (const list of [c.querySelector('ul')!, c.querySelector('ol')!]) {
      const cls = list.className.split(/\s+/)
      expect(cls).toEqual(expect.arrayContaining(['pl-5', 'space-y-1', 'first:mt-0', 'last:mb-0']))
      expect(cls).not.toContain('list-inside')
    }
  })

  it('adds no extra space inside items of a loose list or above a nested list', () => {
    const c = md('- one\n\n- two\n  - nested')
    const ul = c.querySelector('ul')!
    expect(ul.className).toContain('[&_li>p]:my-0')
    expect(ul.className).toContain('[&_ul]:mt-1')
  })

  it('keeps the words exactly as written', () => {
    const text = 'Use **Settings**, then:\n\n1. Choose `Export`\n2. Download\n\nSee [the guide](https://docs.example.com).'
    expect(md(text).textContent!.replace(/\s+/g, ' ').trim()).toBe('Use Settings, then: Choose Export Download See the guide.')
  })

  it('colors links with the readable brand text color, never the raw brand color', () => {
    const a = md('See [docs](https://docs.example.com).').querySelector('a')!
    expect(a.className).toContain('text-brand-link')
    expect(a.className).not.toMatch(/text-brand-\d/)
  })
})

// --- In the real chat -------------------------------------------------------

type Subscriber = { onEvent?: (p: { messages: Message[] }) => void }

const h = vi.hoisted(() => ({
  messages: [] as Message[],
  subscriber: undefined as { onEvent?: (p: { messages: Message[] }) => void } | undefined,
}))

vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 200 })))
vi.mock('@copilotkit/react-core/v2', () => ({
  CopilotKitProvider: ({ children }: { children: React.ReactNode }) => children,
}))
vi.mock('@copilotkit/react-core/v2/headless', () => ({
  useAgent: () => ({
    agent: {
      get messages() {
        return h.messages
      },
      addMessage: vi.fn(),
      setMessages: vi.fn(),
      runAgent: vi.fn(async () => {}),
      subscribe: (s: Subscriber) => {
        h.subscriber = s
        return { unsubscribe: () => {} }
      },
    },
    isReady: true,
  }),
  useRenderTool: () => {},
  useRenderToolCall: () => (arg: { toolCall: { id: string } }) => <div data-testid={`card-${arg.toolCall.id}`}>card</div>,
}))

async function showThread(messages: Message[]) {
  vi.resetModules()
  localStorage.clear()
  Element.prototype.scrollIntoView = vi.fn()
  h.messages = []
  const { WidgetChat } = await import('@/app/widget/[widgetToken]/widget-chat')
  render(<WidgetChat widgetToken={'a'.repeat(48)} renderToken="t" orgName="Acme" showBranding isSelfPreview={false} leadCaptureMode="off" />)
  act(() => {
    h.messages = messages
    h.subscriber?.onEvent?.({ messages })
  })
}

const avatars = () => screen.queryAllByTestId('reply-avatar')
const rowOf = (text: string) => screen.getByText(text).closest('.flex')!.parentElement!.closest('[class*="mt-"]')!

beforeEach(() => {
  h.subscriber = undefined
})

describe('WidgetChat bubbles', () => {
  it('shows one avatar for consecutive replies, and a new one after the visitor speaks', async () => {
    await showThread([
      { id: 'u1', role: 'user', content: 'Question one' },
      { id: 'a1', role: 'assistant', content: 'Reply one' },
      { id: 'a2', role: 'assistant', content: 'Reply two' },
      { id: 'u2', role: 'user', content: 'Question two' },
      { id: 'a3', role: 'assistant', content: 'Reply three' },
    ] as Message[])
    expect(avatars()).toHaveLength(2)
    // The second reply in a run keeps the avatar's space, so it lines up under the first.
    const second = screen.getByText('Reply two').closest('.flex')!
    expect(second.querySelector('[aria-hidden="true"].w-6')).not.toBeNull()
  })

  it('keeps the avatar at the top of the reply, beside its first line', async () => {
    await showThread([
      { id: 'u1', role: 'user', content: 'Question one' },
      { id: 'a1', role: 'assistant', content: 'Reply one' },
    ] as Message[])
    expect(avatars()[0].className).toContain('self-start')
  })

  it('spaces rows closer within a turn and further apart when the speaker changes', async () => {
    await showThread([
      { id: 'u1', role: 'user', content: 'Question one' },
      { id: 'a1', role: 'assistant', content: 'Reply one' },
      { id: 'a2', role: 'assistant', content: 'Reply two' },
    ] as Message[])
    expect(screen.getByText('Question one').closest('.justify-end')!.className).toContain('mt-0')
    expect(rowOf('Reply one').className).toContain('mt-4')
    expect(rowOf('Reply two').className).toContain('mt-1.5')
  })

  it('caps both bubbles to a comfortable line length while letting them use the full row on a phone', async () => {
    await showThread([
      { id: 'u1', role: 'user', content: 'Question one' },
      { id: 'a1', role: 'assistant', content: 'Reply one' },
    ] as Message[])
    const visitorBubble = screen.getByText('Question one')
    const replyBubble = screen.getByText('Reply one').closest('.rounded-2xl')!
    expect(visitorBubble.className).toContain('max-w-[min(80%,28rem)]')
    expect(replyBubble.className).toContain('max-w-[min(calc(100%-2rem),28rem)]')
    // Long words and addresses wrap instead of widening the panel.
    expect(visitorBubble.className).toContain('break-words')
    expect(replyBubble.className).toContain('break-words')
  })

  it('keeps the visitor bubble in the brand color with readable text, and the reply bubble neutral', async () => {
    await showThread([
      { id: 'u1', role: 'user', content: 'Question one' },
      { id: 'a1', role: 'assistant', content: 'Reply one' },
    ] as Message[])
    expect(screen.getByText('Question one').className).toEqual(expect.stringContaining('bg-brand-600'))
    expect(screen.getByText('Question one').className).toEqual(expect.stringContaining('text-on-brand'))
    expect(screen.getByText('Reply one').closest('.rounded-2xl')!.className).toContain('bg-gray-100')
  })
})
