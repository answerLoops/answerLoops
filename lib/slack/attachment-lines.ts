import { MAX_INGEST_CONTENT_CHARS } from '@/lib/ingest/limits'

// Slack file attachments are folded into ticket content as plain text lines
// (see app/api/slack/events/route.ts) since there's no dedicated attachment
// column/table — `[Attachment: name] — permalink`. This parses that format
// back out so the UI can render a real link instead of the raw bracket text.
const ATTACHMENT_LINE = /^\[Attachment: (.+?)\](?: — (\S+))?$/

// The file hosts the two writers of this format link to: Slack permalinks and
// Google Chat attachment and thumbnail addresses. A line linking anywhere else
// keeps its file name but gets no link.
const ATTACHMENT_HOSTS = ['slack.com', 'chat.google.com', 'googleusercontent.com']

export function isAttachmentHost(url: string): boolean {
  let host: string
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:') return false
    host = parsed.hostname.toLowerCase()
  } catch {
    return false
  }
  return ATTACHMENT_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))
}

export interface SlackMessageFile {
  name?: string
  permalink?: string
}

function sliceSafeChars(text: string, maxChars: number): string {
  if (maxChars <= 0 || text.length <= maxChars) return maxChars <= 0 ? '' : text
  let end = maxChars
  const code = text.charCodeAt(end - 1)
  if (code >= 0xd800 && code <= 0xdbff) end--
  return text.slice(0, end).trimEnd()
}

function capAttachmentLines(lines: string[], maxChars: number): string {
  const joined = lines.join('\n')
  if (joined.length <= maxChars) return joined
  const kept: string[] = []
  let len = 0
  for (const line of lines) {
    const add = (kept.length > 0 ? 1 : 0) + line.length
    if (len + add > maxChars) break
    kept.push(line)
    len += add
  }
  if (kept.length > 0) return kept.join('\n')
  return sliceSafeChars(lines[0], maxChars)
}

/**
 * Formats Slack message text and file attachments into ticket content
 * matching `ATTACHMENT_LINE` (`[Attachment: name] — permalink`). When attachments
 * are present, shortens message text if needed so the combined content fits
 * within MAX_INGEST_CONTENT_CHARS.
 */
export function formatSlackMessageContent(
  rawText: string | undefined,
  files: Array<SlackMessageFile | null | undefined> | undefined
): { content: string; fileCount: number } {
  const trimmedText = rawText?.trim() ?? ''
  const validFiles = Array.isArray(files)
    ? files.filter((f): f is SlackMessageFile => Boolean(f && typeof f === 'object'))
    : []
  if (validFiles.length === 0) {
    return { content: trimmedText, fileCount: 0 }
  }

  const fileLineList = validFiles.map((f) => {
    const name = typeof f.name === 'string' && f.name.trim() ? f.name.trim() : 'file'
    const permalink = typeof f.permalink === 'string' ? f.permalink.trim() : ''
    return `[Attachment: ${name}]${permalink ? ` — ${permalink}` : ''}`
  })
  const boundedFiles = capAttachmentLines(fileLineList, MAX_INGEST_CONTENT_CHARS)

  if (!trimmedText) {
    return { content: boundedFiles, fileCount: validFiles.length }
  }

  const combined = `${trimmedText}\n\n${boundedFiles}`
  if (combined.length <= MAX_INGEST_CONTENT_CHARS) {
    return { content: combined, fileCount: validFiles.length }
  }

  const textBudget = MAX_INGEST_CONTENT_CHARS - 2 - boundedFiles.length
  const shortenedText = sliceSafeChars(trimmedText, textBudget)
  return {
    content: shortenedText ? `${shortenedText}\n\n${boundedFiles}` : boundedFiles,
    fileCount: validFiles.length,
  }
}

interface ParsedContent {
  text: string
  attachments: { name: string; url: string | null }[]
}

export function parseAttachmentLines(content: string): ParsedContent {
  const lines = content.split('\n')
  const textLines: string[] = []
  const attachments: { name: string; url: string | null }[] = []

  for (const line of lines) {
    const match = ATTACHMENT_LINE.exec(line.trim())
    if (match) {
      attachments.push({ name: match[1], url: match[2] && isAttachmentHost(match[2]) ? match[2] : null })
    } else {
      textLines.push(line)
    }
  }

  return {
    text: textLines.join('\n').replace(/\n{3,}/g, '\n\n').trim(),
    attachments,
  }
}
