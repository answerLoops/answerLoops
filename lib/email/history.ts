import { htmlToText } from './inbound'
import { stripQuotedReplies } from './quoted-replies'

interface EmailBody {
  /** The message as text, from its text part or converted from its HTML. */
  text: string
  /** The HTML that `text` was converted from, when there was no text part. */
  html?: string
  subject: string
  /** Message-IDs from In-Reply-To and References. */
  threadIds: string[]
}

/**
 * What the sender wrote, without the older messages below it. Only a reply has
 * any: a forward is kept whole, because there the quoted message is the point.
 */
export function removeHistory(email: EmailBody): string {
  const kind = emailKind(email)
  if (kind === 'forward') return email.text.trim()
  if (kind === 'new') return stripQuotedReplies(email.text)
  // A reply can be nothing but a quote. Better all of it than none.
  const text = (email.html && htmlToText(removeQuotedHtml(email.html))) || email.text
  return stripQuotedReplies(stripOutlookHistory(text, email.subject))
}

// Mail clients translate these. "VS" is a forward in Danish and a reply in
// Finnish. It counts as a forward, which keeps text instead of cutting it.
const FORWARD = 'fwd?|wg|tr|rv|i|enc|pd|vb|vl|vs|videresend|doorst|redir\\.?|i\u0307?lt|πρθ|转发|轉寄|전달'
const REPLY = 're|aw|sv|antw|odp|res|rif|r|ref|ynt|ha|απ|回复|答复|回覆|답장|회신'
const FORWARD_RE = new RegExp(`^(?:${FORWARD})\\s?[:：]`, 'iu')
const REPLY_RE = new RegExp(`^(?:${REPLY})(?:\\[\\d+\\])?\\s?[:：]`, 'iu')
const PREFIX_RE = new RegExp(`^(?:${FORWARD}|${REPLY})(?:\\[\\d+\\])?\\s?[:：]\\s*`, 'iu')
// Gmail writes its line in English whatever the language.
const FORWARDED_RE = /^(?:-{5,}\s*Forwarded message\s*-{5,}|Begin forwarded message:)/im

/** Outlook lays out a reply and a forward the same way, so the subject decides. */
function emailKind({ text, subject, threadIds }: EmailBody): 'reply' | 'forward' | 'new' {
  const start = subject.trim().toLowerCase()
  if (FORWARD_RE.test(start)) return 'forward'
  if (REPLY_RE.test(start)) return 'reply'
  if (FORWARDED_RE.test(text)) return 'forward'
  return threadIds.length > 0 ? 'reply' : 'new'
}

/** The subject without "Re:" and "Fwd:", to compare two of them. */
function baseSubject(subject: string): string {
  let base = subject.replace(/\s+/g, ' ').trim().toLowerCase()
  for (let i = 0; i < 20 && PREFIX_RE.test(base); i++) base = base.replace(PREFIX_RE, '')
  return base
}

// "From:", "*Von:*", "Envoyé :", "发件人：". The value may be on the next line.
const LABEL_RE = /^\*?\p{L}[\p{L}\p{M} ]{0,24}[:：]\*?/u
const FROM_RE =
  /^\*?(?:from|von|de|da|od|van|fra|från|lähettäjä|feladó|kimden|gönderen|expeditor|de la|от|від|από|差出人|发件人|寄件者|보낸 사람)\s?[:：]/iu
const TIME_RE = /\d[:.h]\d\d/
// The line Outlook draws, or "-----Original Message-----" in any language.
const SEPARATOR_RE = /^(?:_{5,}|-{2,}[^-].{2,60}-{2,})$/
/** How far the sender can be above the subject when the recipient list wraps. */
const HEADER_LINES = 24
const SUBJECT_LINES = 4

/**
 * Cuts the text at the first Outlook header: a sender, a time and this email's
 * own subject, one below the other. Comparing the subject works in any language
 * and leaves alone the headers of another email that the sender pasted.
 */
function stripOutlookHistory(text: string, subject: string): string {
  const own = baseSubject(subject)
  if (!own) return text
  const raw = text.split('\n')
  const lines = raw.map((line) => line.slice(0, 1000).trim())

  const hasOwnSubject = (at: number): boolean => {
    const label = LABEL_RE.exec(lines[at])
    if (!label) return false
    let value = lines[at].slice(label[0].length)
    for (let next = at + 1; ; next++) {
      const soFar = baseSubject(value)
      if (soFar === own) return true
      if (!own.startsWith(soFar) || next > at + SUBJECT_LINES || !lines[next]) return false
      value += ` ${lines[next]}`
    }
  }
  const isAddressLine = (line: string) => FROM_RE.test(line) || (LABEL_RE.test(line) && line.includes('@'))

  for (let subjectAt = 0; subjectAt < lines.length; subjectAt++) {
    if (!hasOwnSubject(subjectAt)) continue
    let start = -1
    let hasTime = false
    for (let i = subjectAt - 1; i >= Math.max(0, subjectAt - HEADER_LINES); i--) {
      if (hasTime && isAddressLine(lines[i])) start = i
      else if (start !== -1 && lines[i]) break
      hasTime ||= TIME_RE.test(lines[i])
    }
    if (start === -1) continue
    let above = start - 1
    while (above >= 0 && !lines[above]) above--
    if (above >= 0 && SEPARATOR_RE.test(lines[above])) start = above
    const kept = raw.slice(0, start).join('\n')
    return kept.trim() ? kept : text
  }
  return text
}

const TAG_RE = /<(\/?)(blockquote|div)\b([^>]*)>/gi
// Quoted text sits inside one element in Gmail, Apple Mail, Proton and Yahoo.
const QUOTE_ELEMENT_RE = /\b(?:class\s*=\s*["'][^"']*\b(?:gmail_quote|protonmail_quote|yahoo_quoted)\b|type\s*=\s*["']?cite\b)/i

/**
 * Removes quoted history from an HTML reply, before its tags are stripped and
 * the only thing that marks it as a quote is lost. Outlook doesn't mark it, so
 * its history is left to `stripOutlookHistory`.
 */
function removeQuotedHtml(html: string): string {
  let out = ''
  let pos = 0
  let depth = 0
  let quoteTag = ''
  for (const tag of html.matchAll(TAG_RE)) {
    const [whole, slash, rawName, attrs] = tag
    const name = rawName.toLowerCase()
    if (depth === 0) {
      // Gmail wraps forwards in a gmail_quote div as well, and there the quoted
      // text is the message. Its replies also have a blockquote, so wait for it.
      const isQuote = !slash && QUOTE_ELEMENT_RE.test(attrs) && !(name === 'div' && /gmail_quote/i.test(attrs))
      if (!isQuote) continue
      out += html.slice(pos, tag.index)
      quoteTag = name
      depth = 1
    } else if (name === quoteTag) {
      depth += slash ? -1 : 1
      if (depth === 0) pos = tag.index + whole.length
    }
  }
  // An element that never closes runs to the end of the message.
  return depth > 0 ? out : out + html.slice(pos)
}
