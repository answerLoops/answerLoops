import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }))

import {
  MAX_SUBJECT_LENGTH,
  encodeHeaderWords,
  isSafeMessageId,
  sanitizeHeaderValue,
  sanitizeSubject,
} from '@/lib/email/headers'
import { encodeMimeMessage } from '@/lib/email/gmail'

// Header values we build from stored text are always one line, and a reply only
// echoes back well-formed Message-IDs.

function decodeRaw(raw: string): { headers: string[]; body: string } {
  const message = Buffer.from(raw, 'base64url').toString('utf8')
  const split = message.indexOf('\r\n\r\n')
  // Folded continuation lines (starting with a space) belong to the line above.
  const headers = message.slice(0, split).split(/\r\n(?! )/)
  const body = Buffer.from(message.slice(split + 4).replace(/\r\n/g, ''), 'base64').toString('utf8')
  return { headers, body }
}

describe('header values', () => {
  it('turns line breaks and other control characters into a single space', () => {
    expect(sanitizeHeaderValue('Order\r\n  #12\tdelayed\u0000now')).toBe('Order #12 delayed now')
    expect(sanitizeHeaderValue('  plain  ')).toBe('plain')
  })

  it('caps a subject without splitting a character', () => {
    const long = 'é'.repeat(MAX_SUBJECT_LENGTH + 50)
    const subject = sanitizeSubject(long)
    expect(Array.from(subject)).toHaveLength(MAX_SUBJECT_LENGTH)
    expect(subject.endsWith('…')).toBe(true)
    expect(sanitizeSubject('Re: hello')).toBe('Re: hello')
  })

  it('accepts only bracketed Message-IDs with no spaces or control characters', () => {
    expect(isSafeMessageId('<abc.123@mail.example.com>')).toBe(true)
    for (const bad of [null, undefined, '', 'abc@example.com', '<a b@example.com>', '<a@example.com>\r\nX: y', '<>', `<${'a'.repeat(1000)}>`]) {
      expect(isSafeMessageId(bad)).toBe(false)
    }
  })

  it('encodes non-ASCII text as encoded words and leaves ASCII alone', () => {
    expect(encodeHeaderWords('Re: Order 12')).toBe('Re: Order 12')
    const encoded = encodeHeaderWords('Re: Größe und Farbe — ändern bitte, vielen Dank für die Hilfe')
    for (const word of encoded.split('\r\n ')) {
      expect(word).toMatch(/^=\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=$/)
      expect(word.length).toBeLessThanOrEqual(75)
    }
    const decoded = encoded
      .split('\r\n ')
      .map((w) => Buffer.from(w.slice(10, -2), 'base64').toString('utf8'))
      .join('')
    expect(decoded).toBe('Re: Größe und Farbe — ändern bitte, vielen Dank für die Hilfe')
  })
})

describe('the raw message sent through Gmail', () => {
  it('keeps every header on its own single line, whatever the subject holds', () => {
    const raw = encodeMimeMessage({
      to: 'customer@example.com',
      from: 'support@acme.example',
      subject: 'Re: hello\r\nBcc: someone@example.com',
      text: 'Thanks!',
      headers: { 'Message-ID': '<1@acme.example>', 'In-Reply-To': '<0@example.com>\r\nX-Extra: 1' },
    })
    const { headers } = decodeRaw(raw)
    const names = headers.map((h) => h.slice(0, h.indexOf(':')))
    expect(names).toEqual(['From', 'To', 'Subject', 'MIME-Version', 'Content-Type', 'Content-Transfer-Encoding', 'Message-ID', 'In-Reply-To'])
    expect(headers).toContain('Subject: Re: hello Bcc: someone@example.com')
    expect(headers).toContain('In-Reply-To: <0@example.com> X-Extra: 1')
  })

  it('drops header names that are not plain tokens', () => {
    const raw = encodeMimeMessage({
      to: 'customer@example.com',
      from: 'support@acme.example',
      subject: 'Hi',
      text: 'x',
      headers: { 'Bad Name': 'v', 'X-Ok': 'v' },
    })
    const names = decodeRaw(raw).headers.map((h) => h.slice(0, h.indexOf(':')))
    expect(names).toContain('X-Ok')
    expect(names).not.toContain('Bad Name')
  })

  it('carries a non-ASCII subject and a long body intact', () => {
    const text = `Hallo,\nLänge ${'x'.repeat(2000)}\nGrüße`
    const raw = encodeMimeMessage({ to: 'c@example.com', from: 's@acme.example', subject: 'Re: Größe', text, headers: {} })
    const { headers, body } = decodeRaw(raw)
    expect(headers.find((h) => h.startsWith('Subject:'))).toMatch(/^Subject: =\?UTF-8\?B\?/)
    expect(body).toBe(text.replace(/\n/g, '\r\n'))
    const message = Buffer.from(raw, 'base64url').toString('utf8')
    for (const line of message.split('\r\n')) expect(line.length).toBeLessThanOrEqual(998)
  })
})
