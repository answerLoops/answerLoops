// @vitest-environment happy-dom
import { describe, it, expect, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { WidgetTestPanel } from '@/components/settings/widget-test'
import { saveTranscript, loadTranscript, testStorageKey } from '@/lib/widget/transcript'

const W = 'a'.repeat(48)

afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe('WidgetTestPanel', () => {
  it('frames the chat in test mode and says it counts as usage', () => {
    render(<WidgetTestPanel token={W} hasKnowledge />)
    expect(screen.getByTitle('Test your chat').getAttribute('src')).toBe(`/widget/${W}?test=1`)
    expect(screen.getByText(/count\s+toward your monthly AI usage/)).toBeTruthy()
  })

  it('links to the Knowledge Base, with no chat, when nothing is published', () => {
    render(<WidgetTestPanel token={W} hasKnowledge={false} />)
    expect(screen.queryByTitle('Test your chat')).toBeNull()
    expect(screen.getByRole('link', { name: 'Add one in the Knowledge Base' }).getAttribute('href')).toBe('/kb')
  })

  it('restart reloads the frame and forgets the test conversation only', () => {
    const message = [{ id: '1', role: 'user' as const, content: 'hi' }]
    saveTranscript(testStorageKey(W), message)
    saveTranscript(W, message)
    render(<WidgetTestPanel token={W} hasKnowledge />)
    const before = screen.getByTitle('Test your chat')
    fireEvent.click(screen.getByRole('button', { name: 'Restart test chat' }))
    expect(screen.getByTitle('Test your chat')).not.toBe(before)
    expect(loadTranscript(testStorageKey(W))).toEqual([])
    expect(loadTranscript(W)).toHaveLength(1)
  })
})
