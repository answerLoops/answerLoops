/**
 * The shared layout for every email answerLoops sends on its own behalf
 * (notifications, invitations, account mail). An email is written once as a
 * list of blocks, and renderEmail turns that into both an HTML part and a
 * plain-text part, so the two always say the same thing.
 *
 * Every string in a block is plain text: it is escaped for the HTML part and
 * used as-is in the text part. Nothing here accepts raw HTML.
 */

/** A run of text inside a paragraph: plain, bold, or a link. */
export type Inline = string | { text: string; href: string } | { strong: string }

export type Tone = 'neutral' | 'danger'
export type BadgeTone = 'critical' | 'high' | 'medium' | 'low' | 'neutral'

export type EmailBlock =
  | { type: 'heading'; text: string; tone?: Tone }
  | { type: 'paragraph'; content: Inline | Inline[] }
  | { type: 'badge'; text: string; tone?: BadgeTone }
  | { type: 'fields'; rows: { label: string; value: string }[] }
  | { type: 'list'; items: (Inline | Inline[])[] }
  | { type: 'item'; title: string; detail: string }
  | { type: 'quote'; text: string }
  | { type: 'button'; label: string; href: string }
  | { type: 'url'; href: string }
  | { type: 'smallprint'; content: Inline | Inline[] }

/**
 * 'system' adds the answerLoops wordmark above the content. 'personal' is a
 * plain note with no branding, for mail written in a person's voice.
 */
export type EmailVariant = 'system' | 'personal'

export interface RenderedEmail {
  html: string
  text: string
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/**
 * Only web and mail links become clickable. Anything else (javascript:,
 * data:, a relative path) is shown as its text with no link.
 */
export function isSafeHref(href: string): boolean {
  try {
    const url = new URL(href)
    return url.protocol === 'https:' || url.protocol === 'http:' || url.protocol === 'mailto:'
  } catch {
    return false
  }
}

const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif"
const TEXT = 'color:#374151;font-size:14px;line-height:1.6'
const MUTED = 'color:#6b7280;font-size:14px;line-height:1.6'
const SMALL = 'color:#9ca3af;font-size:12px;line-height:1.5'
const LINK = 'color:#2563eb'
const HEADING_COLOR: Record<Tone, string> = { neutral: '#111827', danger: '#991b1b' }
const BADGE_STYLE: Record<BadgeTone, string> = {
  critical: 'background:#fee2e2;color:#991b1b',
  high: 'background:#ffedd5;color:#9a3412',
  medium: 'background:#fef9c3;color:#854d0e',
  low: 'background:#f0fdf4;color:#166534',
  neutral: 'background:#f3f4f6;color:#374151',
}

const asList = (content: Inline | Inline[]): Inline[] => (Array.isArray(content) ? content : [content])

function inlineHtml(content: Inline | Inline[]): string {
  return asList(content)
    .map((part) => {
      if (typeof part === 'string') return escapeHtml(part)
      if ('strong' in part) return `<strong>${escapeHtml(part.strong)}</strong>`
      if (!isSafeHref(part.href)) return escapeHtml(part.text)
      return `<a href="${escapeHtml(part.href)}" style="${LINK}">${escapeHtml(part.text)}</a>`
    })
    .join('')
}

function inlineText(content: Inline | Inline[]): string {
  return asList(content)
    .map((part) => {
      if (typeof part === 'string') return part
      if ('strong' in part) return part.strong
      if (!isSafeHref(part.href)) return part.text
      const target = part.href.startsWith('mailto:') ? part.href.slice('mailto:'.length) : part.href
      return part.text === target ? target : `${part.text} (${target})`
    })
    .join('')
}

function blockHtml(block: EmailBlock): string {
  switch (block.type) {
    case 'heading':
      return `<h1 style="font-size:20px;font-weight:600;line-height:1.3;color:${HEADING_COLOR[block.tone ?? 'neutral']};margin:0 0 12px">${escapeHtml(block.text)}</h1>`
    case 'paragraph':
      return `<p style="${TEXT};margin:0 0 16px">${inlineHtml(block.content)}</p>`
    case 'badge':
      return `<p style="margin:0 0 8px"><span style="${BADGE_STYLE[block.tone ?? 'neutral']};font-size:11px;font-weight:600;padding:2px 8px;border-radius:4px;text-transform:uppercase">${escapeHtml(block.text)}</span></p>`
    case 'fields':
      return `<p style="${MUTED};margin:0 0 16px">${block.rows
        .map((row) => `<strong>${escapeHtml(row.label)}:</strong> ${escapeHtml(row.value)}`)
        .join('<br>')}</p>`
    case 'list':
      return `<ul style="${TEXT};margin:0 0 16px;padding-left:20px">${block.items
        .map((item) => `<li>${inlineHtml(item)}</li>`)
        .join('')}</ul>`
    case 'item':
      return `<div style="border:1px solid #e5e7eb;border-radius:8px;padding:12px 14px;margin:0 0 10px"><p style="margin:0;font-size:15px;font-weight:600;color:#111827">${escapeHtml(block.title)}</p><p style="${MUTED};margin:6px 0 0">${escapeHtml(block.detail)}</p></div>`
    case 'quote':
      return `<blockquote style="margin:0 0 16px;padding:12px 16px;border-left:3px solid #c7d2fe;background:#f9fafb;color:#374151;font-size:14px;white-space:pre-wrap">${escapeHtml(block.text)}</blockquote>`
    case 'button':
      if (!isSafeHref(block.href)) return `<p style="${TEXT};margin:0 0 16px">${escapeHtml(block.label)}</p>`
      return `<p style="margin:8px 0 24px"><a href="${escapeHtml(block.href)}" style="display:inline-block;background:#111827;color:#ffffff;font-size:14px;font-weight:500;padding:10px 20px;border-radius:8px;text-decoration:none">${escapeHtml(block.label)}</a></p>`
    case 'url':
      return `<p style="${SMALL};margin:0 0 16px;word-break:break-all">${escapeHtml(block.href)}</p>`
    case 'smallprint':
      return `<p style="${SMALL};margin:24px 0 0">${inlineHtml(block.content)}</p>`
  }
}

function blockText(block: EmailBlock): string {
  switch (block.type) {
    case 'heading':
      return block.text
    case 'paragraph':
    case 'smallprint':
      return inlineText(block.content)
    case 'badge':
      return `[${block.text.toUpperCase()}]`
    case 'fields':
      return block.rows.map((row) => `${row.label}: ${row.value}`).join('\n')
    case 'list':
      return block.items.map((item) => `- ${inlineText(item)}`).join('\n')
    case 'item':
      return `- ${block.title}\n  ${block.detail}`
    case 'quote':
      return block.text
        .split('\n')
        .map((line) => `> ${line}`)
        .join('\n')
    case 'button':
      return isSafeHref(block.href) ? `${block.label}: ${block.href}` : block.label
    case 'url':
      return block.href
  }
}

/** Renders the blocks as an HTML part and a matching plain-text part. */
export function renderEmail(blocks: EmailBlock[], variant: EmailVariant = 'system'): RenderedEmail {
  const body = blocks.map(blockHtml).join('\n')
  const wordmark =
    variant === 'system'
      ? `<p style="font-size:16px;font-weight:700;color:#111827;letter-spacing:-0.01em;margin:0 0 24px">answerLoops</p>\n`
      : ''
  const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"></head>
<body style="margin:0;padding:0;background:#ffffff">
<div style="font-family:${FONT};max-width:480px;margin:0 auto;padding:32px 24px">
${wordmark}${body}
</div>
</body>
</html>`

  // A URL block right after a button repeats the button's own link, which the
  // text part already prints, so it is left out there.
  const textParts: string[] = []
  blocks.forEach((block, i) => {
    const previous = blocks[i - 1]
    if (block.type === 'url' && previous?.type === 'button' && previous.href === block.href) return
    textParts.push(blockText(block))
  })
  return { html, text: `${textParts.join('\n\n')}\n` }
}
