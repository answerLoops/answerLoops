/**
 * Helpers for the values we put into email headers (subjects, names, and the
 * Message-IDs that thread a reply). Every header value we build from stored
 * or customer-supplied text goes through one of these first.
 */

// Line breaks, other control characters and DEL. A header value is one line.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]+/g

/** The longest subject we send. Long enough for any real subject line. */
export const MAX_SUBJECT_LENGTH = 200

/** One line of plain text, safe to place in a header: control characters become a space. */
export function sanitizeHeaderValue(value: string): string {
  return value.replace(CONTROL_CHARS, ' ').replace(/\s+/g, ' ').trim()
}

/** A subject line: one line, trimmed, and capped at MAX_SUBJECT_LENGTH characters. */
export function sanitizeSubject(value: string): string {
  const clean = sanitizeHeaderValue(value)
  if (clean.length <= MAX_SUBJECT_LENGTH) return clean
  return `${Array.from(clean).slice(0, MAX_SUBJECT_LENGTH - 1).join('').trimEnd()}…`
}

// A Message-ID as it appears in a header: angle brackets around one token with
// no spaces, brackets or control characters, and a sane length.
// eslint-disable-next-line no-control-regex
const MESSAGE_ID_RE = /^<[^<>\s\u0000-\u001f\u007f]{1,995}>$/

/** True when a value is a well-formed `<…>` Message-ID that is safe to echo into a header. */
export function isSafeMessageId(value: string | null | undefined): value is string {
  return typeof value === 'string' && MESSAGE_ID_RE.test(value)
}

/**
 * Encode a header value for a raw message we build ourselves (the Gmail path).
 * Plain ASCII is sent as it is. Anything else becomes RFC 2047 encoded words,
 * split on character boundaries so no word is longer than the standard allows.
 */
export function encodeHeaderWords(value: string): string {
  const clean = sanitizeHeaderValue(value)
  if (/^[\x20-\x7e]*$/.test(clean)) return clean
  const words: string[] = []
  let chunk = ''
  for (const char of Array.from(clean)) {
    // 45 bytes of input is 60 base64 characters, which keeps each encoded
    // word under the 75-character limit with its =?UTF-8?B?…?= wrapper.
    if (Buffer.byteLength(chunk + char, 'utf8') > 45) {
      words.push(chunk)
      chunk = ''
    }
    chunk += char
  }
  if (chunk) words.push(chunk)
  return words.map((w) => `=?UTF-8?B?${Buffer.from(w, 'utf8').toString('base64')}?=`).join('\r\n ')
}
