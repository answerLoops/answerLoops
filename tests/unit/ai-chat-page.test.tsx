// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'

/**
 * The AI Chat page: everything that used to be the Widget tab under Settings,
 * on its own page with a plain-language title.
 */

vi.mock('@/components/settings/widget', () => ({ WidgetSection: () => <div>chat-settings</div> }))

import AiChatPage from '@/app/(dashboard)/ai-chat/page'
import { isPlatformPath } from '@/lib/marketing/platform-paths'

describe('the AI Chat page', () => {
  it('is titled AI Chat, says what it is in plain words, and holds the chat settings', () => {
    render(<AiChatPage />)
    expect(screen.getByRole('heading', { name: 'AI Chat' })).toBeInTheDocument()
    expect(screen.getByText(/assistant you add to your website/i)).toBeInTheDocument()
    expect(screen.getByText('chat-settings')).toBeInTheDocument()
  })

  it('is a known dashboard page, so it is never answered with a 404', () => {
    expect(isPlatformPath('/ai-chat')).toBe(true)
  })
})
