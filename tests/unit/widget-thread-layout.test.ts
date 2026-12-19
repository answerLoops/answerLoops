import { describe, expect, it } from 'vitest'
import type { Message } from '@ag-ui/client'
import { GAP_CLASS, lastSpeaker, speakerOf, threadLayout } from '@/lib/widget/thread-layout'

/**
 * The widget conversation's spacing and avatar rule (lib/widget/thread-layout.ts):
 * a small gap within a speaker's turn, a larger one when the speaker changes,
 * and one avatar per run of assistant messages, beside its first reply text.
 */

const visitor = (id: string, content = 'q'): Message => ({ id, role: 'user', content }) as Message
const reply = (id: string, content = 'a'): Message => ({ id, role: 'assistant', content }) as Message
const cardOnly = (id: string): Message =>
  ({ id, role: 'assistant', content: '', toolCalls: [{ id: `${id}-c`, type: 'function', function: { name: 'show_steps', arguments: '{}' } }] }) as Message
const empty = (id: string): Message => ({ id, role: 'assistant', content: '' }) as Message
const tool = (id: string): Message => ({ id, role: 'tool', content: '{}', toolCallId: 'x' }) as Message

describe('speakerOf', () => {
  it('only counts messages the chat draws', () => {
    expect(speakerOf(visitor('u'))).toBe('visitor')
    expect(speakerOf(reply('a'))).toBe('assistant')
    expect(speakerOf(cardOnly('c'))).toBe('assistant')
    expect(speakerOf(empty('e'))).toBeNull()
    expect(speakerOf(tool('t'))).toBeNull()
    expect(speakerOf(reply('w', '   '))).toBeNull()
  })
})

describe('threadLayout', () => {
  it('puts no gap above the first message, a small one within a turn and a larger one when the speaker changes', () => {
    const layout = threadLayout([visitor('u1'), visitor('u2'), reply('a1'), reply('a2'), visitor('u3')])
    expect(['u1', 'u2', 'a1', 'a2', 'u3'].map((id) => layout.get(id)!.gap)).toEqual(['none', 'same', 'change', 'same', 'change'])
  })

  it('gives a run of assistant messages one avatar, beside the first reply text', () => {
    const layout = threadLayout([visitor('u1'), reply('a1'), cardOnly('c1'), reply('a2'), visitor('u2'), reply('a3')])
    expect(layout.get('a1')!.avatar).toBe(true)
    expect(layout.get('c1')!.avatar).toBe(false)
    expect(layout.get('a2')!.avatar).toBe(false)
    expect(layout.get('a3')!.avatar).toBe(true) // a new run after the visitor spoke
    expect(layout.get('u1')!.avatar).toBe(false)
  })

  it('puts the avatar on the first text even when the run starts with a card', () => {
    const layout = threadLayout([visitor('u1'), cardOnly('c1'), reply('a1'), reply('a2')])
    expect(layout.get('c1')!.avatar).toBe(false)
    expect(layout.get('a1')!.avatar).toBe(true)
    expect(layout.get('a2')!.avatar).toBe(false)
  })

  it('ignores tool results and empty messages: they neither break a run nor get a row', () => {
    const layout = threadLayout([visitor('u1'), reply('a1'), tool('t1'), empty('e1'), reply('a2')])
    expect(layout.has('t1')).toBe(false)
    expect(layout.has('e1')).toBe(false)
    expect(layout.get('a2')).toEqual({ gap: 'same', avatar: false })
  })

  it('starts a conversation that opens with a reply with no gap and an avatar', () => {
    expect(threadLayout([reply('a1')]).get('a1')).toEqual({ gap: 'none', avatar: true })
  })
})

describe('lastSpeaker and GAP_CLASS', () => {
  it('finds the last speaker the chat drew', () => {
    expect(lastSpeaker([visitor('u1'), reply('a1'), tool('t1'), empty('e1')])).toBe('assistant')
    expect(lastSpeaker([visitor('u1')])).toBe('visitor')
    expect(lastSpeaker([])).toBeNull()
  })

  it('maps each gap to a distinct, increasing margin', () => {
    expect(GAP_CLASS).toEqual({ none: 'mt-0', same: 'mt-1.5', change: 'mt-4' })
  })
})
