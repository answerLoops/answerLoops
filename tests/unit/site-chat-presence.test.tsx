// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { SiteChatPresence } from '@/components/site-chat-presence'

const mark = () => document.documentElement.dataset.siteChat

afterEach(() => {
  cleanup()
  delete document.documentElement.dataset.siteChat
})

describe('SiteChatPresence', () => {
  it('leaves the chat showing while the visitor is on the docs', () => {
    render(<SiteChatPresence />)
    expect(mark()).toBeUndefined()
  })

  it('marks the page once the visitor leaves the docs', () => {
    render(<SiteChatPresence />).unmount()
    expect(mark()).toBe('away')
  })

  it('brings the chat back when the visitor returns', () => {
    render(<SiteChatPresence />).unmount()
    render(<SiteChatPresence />)
    expect(mark()).toBeUndefined()
  })
})
