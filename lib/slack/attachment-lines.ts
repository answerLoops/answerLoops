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

/**
 * Formats Slack message text and file attachments into ticket content
 * matching `ATTACHMENT_LINE` (`[Attachment: name] — permalink`).
 */
export function formatSlackMessageContent(
  rawText: string | undefined,
  files: Array<SlackMessageFile | null | undefined> | undefined
): { content: string; fileCount: number } {
  const trimmedText = rawText?.trim() ?? ''
  const validFiles = Array.isArray(files)
    ? files.filter((f): f is SlackMessageFile => Boolean(f && typeof f === 'object'))
    : []
  const fileLines = validFiles
    .map((f) => {
      const name = typeof f.name === 'string' && f.name.trim() ? f.name.trim() : 'file'
      const permalink = typeof f.permalink === 'string' ? f.permalink.trim() : ''
      return `[Attachment: ${name}]${permalink ? ` — ${permalink}` : ''}`
    })
    .join('\n')
  return {
    content: [trimmedText, fileLines].filter(Boolean).join('\n\n'),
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
