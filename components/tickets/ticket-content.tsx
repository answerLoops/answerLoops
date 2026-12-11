import Image from 'next/image'
import type { ComponentProps, ReactNode } from 'react'
import ReactMarkdown, { defaultUrlTransform, type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { parseAttachmentLines } from '@/lib/slack/attachment-lines'
import { splitEmailQuote } from '@/lib/tickets/email-quote'
import { isTrustedImageUrl } from '@/lib/tickets/image-hosts'
import { isSafeExternalUrl } from '@/lib/url/safe-external'
import type { SourcePlatform } from '@/types'

const BLOCKED_IMAGE_CLASS =
  'inline-block rounded border border-gray-200 bg-gray-50 px-1.5 py-0.5 text-xs text-gray-600 break-all'
const DISCOURSE_UPLOAD_URL = /^upload:\/\/\S+$/i
const DISCOURSE_IMAGE_SIZE = /\|\d+x\d+(?:,\s*\d+%)?$/

function stripDiscourseImageSize(alt = '') {
  return alt.replace(DISCOURSE_IMAGE_SIZE, '').trim()
}

function discourseUrlTransform(url: string, key: string) {
  if (key === 'src' && DISCOURSE_UPLOAD_URL.test(url)) return url
  return defaultUrlTransform(url)
}

function renderMarkdownImg(
  src: string | Blob | undefined,
  alt: string | undefined,
  allowDiscourseUploads: boolean
) {
  if (typeof src !== 'string') return <>{alt}</>
  if (isTrustedImageUrl(src)) {
    return (
      <Image
        src={src}
        alt={alt ?? ''}
        width={1200}
        height={800}
        unoptimized
        className="block max-w-full h-auto rounded"
      />
    )
  }
  if (isSafeExternalUrl(src)) {
    // A span, not a link: Markdown often wraps images in links (badges), and
    // a link inside a link is invalid HTML. The full address is in the title.
    return (
      <span title={src} data-testid="blocked-image" className={BLOCKED_IMAGE_CLASS}>
        {`Image from ${new URL(src).hostname}${alt ? `: ${alt}` : ''}`}
      </span>
    )
  }
  if (allowDiscourseUploads && DISCOURSE_UPLOAD_URL.test(src)) {
    const label = stripDiscourseImageSize(alt)
    return (
      <span data-testid="blocked-image" className={BLOCKED_IMAGE_CLASS}>
        {label ? `Image from Discourse: ${label}` : 'Image from Discourse'}
      </span>
    )
  }
  return <>{alt}</>
}

interface MdastNode {
  type: string
  value?: string
  children?: MdastNode[]
}

function transformLineBreaks(node: MdastNode) {
  if (!node.children) return
  const nextChildren: MdastNode[] = []
  for (const child of node.children) {
    if (child.type === 'text' && typeof child.value === 'string' && /[\r\n]/.test(child.value)) {
      const parts = child.value.split(/\r\n|\r|\n/)
      parts.forEach((part, index) => {
        if (index > 0) nextChildren.push({ type: 'break' })
        if (part.length > 0) nextChildren.push({ type: 'text', value: part })
      })
    } else {
      transformLineBreaks(child)
      nextChildren.push(child)
    }
  }
  node.children = nextChildren
}

// Discord and Discourse treat single newlines as hard line breaks, whereas
// CommonMark collapses them into spaces.
function remarkSingleLineBreaks() {
  return (tree: MdastNode) => {
    transformLineBreaks(tree)
  }
}

// Keep Markdown renderers outside TicketContent to avoid recreating
// component definitions on every render.
const markdownComponents: Components = {
  h1: ({ children }) => <h1 className="mt-3 mb-1.5 text-lg font-semibold text-gray-900">{children}</h1>,
  h2: ({ children }) => <h2 className="mt-3 mb-1.5 text-base font-semibold text-gray-900">{children}</h2>,
  h3: ({ children }) => <h3 className="mt-2.5 mb-1 text-sm font-semibold text-gray-900">{children}</h3>,
  h4: ({ children }) => <h4 className="mt-2 mb-1 text-sm font-medium text-gray-900">{children}</h4>,
  h5: ({ children }) => <h5 className="mt-2 mb-1 text-xs font-semibold text-gray-900">{children}</h5>,
  h6: ({ children }) => <h6 className="mt-2 mb-1 text-xs font-medium text-gray-700">{children}</h6>,
  p: ({ children }) => <p className="my-2 leading-relaxed">{children}</p>,
  ul: ({ children }) => <ul className="my-2 list-disc pl-5 space-y-1">{children}</ul>,
  ol: ({ start, children }) => (
    <ol start={start} className="my-2 list-decimal pl-5 space-y-1">
      {children}
    </ol>
  ),
  li: ({ children }) => <li className="leading-relaxed [&>p]:my-0 [&>ul]:my-1 [&>ol]:my-1">{children}</li>,
  blockquote: ({ children }) => (
    <blockquote className="my-2 border-l-2 border-gray-300 pl-3 text-gray-600">{children}</blockquote>
  ),
  code: ({ children }) => (
    <code className="break-all rounded bg-gray-100 px-1 py-0.5 font-mono text-xs text-gray-800">
      {children}
    </code>
  ),

  a: ({ href, children }) =>
    isSafeExternalUrl(href) ? (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className="text-blue-600 underline break-all hover:text-blue-800"
      >
        {children}
      </a>
    ) : (
      <>{children}</>
    ),

  // Only GitHub-hosted images load inline. Other images are shown as a label,
  // so opening a ticket never makes the browser fetch an outside address.
  img: ({ src, alt }) => renderMarkdownImg(src, alt, false),

  pre: ({ children }) => (
    <pre className="my-2 max-w-full overflow-x-auto rounded bg-gray-100 p-2 font-mono text-xs text-gray-800 [&>code]:rounded-none [&>code]:bg-transparent [&>code]:p-0 [&>code]:break-normal">
      {children}
    </pre>
  ),
}

const discourseMarkdownComponents: Components = {
  ...markdownComponents,
  img: ({ src, alt }) => renderMarkdownImg(src, alt, true),
}

type MarkdownPlatform = 'github' | 'discord' | 'discourse'
type ReactMarkdownProps = ComponentProps<typeof ReactMarkdown>

const MARKDOWN_MODES: Record<
  MarkdownPlatform,
  {
    remarkPlugins: ReactMarkdownProps['remarkPlugins']
    urlTransform?: ReactMarkdownProps['urlTransform']
    components: Components
  }
> = {
  github: {
    remarkPlugins: [remarkGfm],
    components: markdownComponents,
  },
  discord: {
    remarkPlugins: [remarkGfm, remarkSingleLineBreaks],
    components: markdownComponents,
  },
  discourse: {
    remarkPlugins: [remarkGfm, remarkSingleLineBreaks],
    urlTransform: discourseUrlTransform,
    components: discourseMarkdownComponents,
  },
}

function Markdown({ text, platform = 'github' }: { text: string; platform?: MarkdownPlatform }) {
  const { remarkPlugins, urlTransform, components } = MARKDOWN_MODES[platform]
  return (
    <div className="text-sm text-gray-800 break-words [&>*:first-child]:mt-0 [&>*:last-child]:mb-0">
      <ReactMarkdown remarkPlugins={remarkPlugins} urlTransform={urlTransform} components={components}>
        {text}
      </ReactMarkdown>
    </div>
  )
}

// A comment sent by replying to a GitHub notification email arrives with the
// quoted notification and GitHub's footer attached. Show the reply, and keep the
// rest one click away.
function GithubMarkdown({ text }: { text: string }) {
  const { reply, quoted } = splitEmailQuote(text)
  return (
    <>
      <Markdown text={reply} />
      {quoted && (
        <details className="mt-3 text-xs text-gray-500" data-testid="quoted-email">
          <summary className="w-fit cursor-pointer select-none font-medium text-gray-500 hover:text-gray-700">
            Show quoted email
          </summary>
          <div className="mt-2 border-l-2 border-gray-200 pl-3 text-gray-500">
            <Markdown text={quoted} />
          </div>
        </details>
      )}
    </>
  )
}

function decodeSlackEntities(value: string) {
  return value.replace(/&(amp|lt|gt);/g, (entity) => {
    if (entity === '&amp;') return '&'
    if (entity === '&lt;') return '<'
    return '>'
  })
}

function isSafeSlackLink(value: string) {
  if (isSafeExternalUrl(value)) return true
  try {
    return new URL(value).protocol === 'mailto:'
  } catch {
    return false
  }
}

function renderSlackToken(token: string, key: string): ReactNode | null {
  const separator = token.indexOf('|')
  const target = decodeSlackEntities(separator === -1 ? token : token.slice(0, separator))
  const label = separator === -1 ? undefined : decodeSlackEntities(token.slice(separator + 1))

  if (isSafeSlackLink(target)) {
    return (
      <a
        key={key}
        href={target}
        target={target.toLowerCase().startsWith('mailto:') ? undefined : '_blank'}
        rel="noopener noreferrer"
        className="text-blue-600 underline break-all hover:text-blue-800"
      >
        {label || target}
      </a>
    )
  }

  const user = target.match(/^@([UW][A-Z0-9]+)$/i)
  if (user) {
    const name = label ? (label.startsWith('@') ? label : `@${label}`) : `@${user[1]}`
    return <span key={key} className="font-medium text-blue-600 break-words">{name}</span>
  }

  const channel = target.match(/^#([A-Z0-9]+)$/i)
  if (channel) {
    const name = label ? (label.startsWith('#') ? label : `#${label}`) : `#${channel[1]}`
    return <span key={key} className="font-medium text-blue-600 break-words">{name}</span>
  }

  const specialMention = target.match(/^!(here|channel|group|everyone)$/i)
  if (specialMention) {
    return <span key={key} className="font-medium text-blue-600">@{specialMention[1].toLowerCase()}</span>
  }

  const userGroup = target.match(/^!subteam\^([A-Z0-9]+)$/i)
  if (userGroup) {
    const name = label ? (label.startsWith('@') ? label : `@${label}`) : `@${userGroup[1]}`
    return <span key={key} className="font-medium text-blue-600 break-words">{name}</span>
  }

  return label === undefined ? null : label
}

function isSlackWhitespace(value: string | undefined) {
  return value !== undefined && value.trim().length === 0
}

function hasSlackBoundaryBefore(text: string, index: number) {
  const previous = text[index - 1]
  return index === 0 || isSlackWhitespace(previous) || (previous !== undefined && "([{".includes(previous))
}

function hasSlackBoundaryAfter(text: string, index: number) {
  const next = text[index + 1]
  return index === text.length - 1 || isSlackWhitespace(next) || (next !== undefined && ")]},.!?;:".includes(next))
}

function isEscaped(text: string, index: number) {
  const backslash = String.fromCharCode(92)
  let slashes = 0
  for (let cursor = index - 1; cursor >= 0 && text[cursor] === backslash; cursor -= 1) {
    slashes += 1
  }
  return slashes % 2 === 1
}

function findSlackClosingMarker(
  text: string,
  marker: string,
  start: number,
  unmatchedSearches: Set<string>
) {
  const newline = text.indexOf('\n', start)
  const lineEnd = newline === -1 ? text.length : newline
  const cacheKey = marker + ':' + lineEnd
  if (unmatchedSearches.has(cacheKey)) return -1

  let cursor = text.indexOf(marker, start)
  while (cursor !== -1 && cursor < lineEnd) {
    if (
      !isEscaped(text, cursor) &&
      text[cursor - 1] !== marker &&
      text[cursor + marker.length] !== marker &&
      !isSlackWhitespace(text[cursor - 1]) &&
      hasSlackBoundaryAfter(text, cursor + marker.length - 1)
    ) {
      return cursor
    }
    cursor = text.indexOf(marker, cursor + marker.length)
  }

  // No later marker on this line can close an opener, so don't rescan the
  // same suffix for every unmatched marker in a long message.
  unmatchedSearches.add(cacheKey)
  return -1
}

function renderSlackMrkdwn(text: string): ReactNode[] {
  const nodes: ReactNode[] = []
  const unmatchedSearches = new Set<string>()
  const backtick = String.fromCharCode(96)
  let cursor = 0
  let textStart = 0
  let nextSlackTokenEnd = -2

  const flushText = (end: number) => {
    if (end > textStart) nodes.push(decodeSlackEntities(text.slice(textStart, end)))
  }

  while (cursor < text.length) {
    if (text[cursor] === backtick) {
      const block = text.startsWith(backtick.repeat(3), cursor)
      const delimiter = block ? backtick.repeat(3) : backtick
      const end = text.indexOf(delimiter, cursor + delimiter.length)
      const newline = block ? -1 : text.indexOf('\n', cursor + delimiter.length)
      const closesOnSameLine = block || newline === -1 || (end !== -1 && end < newline)
      if (end > cursor + delimiter.length && closesOnSameLine) {
        flushText(cursor)
        let content = text.slice(cursor + delimiter.length, end)
        const newline = String.fromCharCode(10)
        if (block && content.startsWith(newline)) content = content.slice(1)
        if (block && content.endsWith(newline)) content = content.slice(0, -1)
        nodes.push(
          block ? (
            <pre key={'slack-code-' + cursor} className="my-1 max-w-full overflow-x-auto whitespace-pre-wrap break-words rounded bg-gray-100 p-2 text-xs">
              <code>{decodeSlackEntities(content)}</code>
            </pre>
          ) : (
            <code key={'slack-code-' + cursor} className="break-all rounded bg-gray-100 px-1 font-mono text-xs">
              {decodeSlackEntities(content)}
            </code>
          )
        )
        cursor = end + delimiter.length
        textStart = cursor
        continue
      }
      if (block) {
        cursor += delimiter.length
        continue
      }
    }

    if (text[cursor] === '<') {
      if (nextSlackTokenEnd === -2 || (nextSlackTokenEnd !== -1 && nextSlackTokenEnd <= cursor)) {
        nextSlackTokenEnd = text.indexOf('>', cursor + 1)
      }
      const end = nextSlackTokenEnd
      if (end !== -1) {
        const nestedStart = text.indexOf('<', cursor + 1)
        if (nestedStart === -1 || nestedStart > end) {
          const token = renderSlackToken(text.slice(cursor + 1, end), 'slack-token-' + cursor)
          if (token !== null) {
            flushText(cursor)
            nodes.push(token)
            cursor = end + 1
            textStart = cursor
            continue
          }
        }
      }
    }

    const marker = text[cursor]
    if (
      (marker === '*' || marker === '_' || marker === '~') &&
      !isEscaped(text, cursor) &&
      text[cursor + 1] !== marker &&
      text[cursor - 1] !== marker &&
      hasSlackBoundaryBefore(text, cursor) &&
      !isSlackWhitespace(text[cursor + 1])
    ) {
      const end = findSlackClosingMarker(text, marker, cursor + 1, unmatchedSearches)
      if (end !== -1) {
        flushText(cursor)
        const children = renderSlackMrkdwn(text.slice(cursor + 1, end))
        if (marker === '*') {
          nodes.push(<strong key={'slack-bold-' + cursor}>{children}</strong>)
        } else if (marker === '_') {
          nodes.push(<em key={'slack-italic-' + cursor}>{children}</em>)
        } else {
          nodes.push(<del key={'slack-strike-' + cursor}>{children}</del>)
        }
        cursor = end + 1
        textStart = cursor
        continue
      }
    }

    cursor += 1
  }

  flushText(text.length)
  return nodes
}

function SlackMrkdwn({ text }: { text: string }) {
  return (
    <div className="text-sm text-gray-800 whitespace-pre-wrap break-words">
      {renderSlackMrkdwn(text)}
    </div>
  )
}

// Renders ticket/reply content, turning any [Attachment: name] — url
// lines into clickable links. GitHub, Discord, and Discourse messages
// additionally support safe Markdown; Slack uses its own mrkdwn formatter.
export function TicketContent({
  content,
  className,
  sourcePlatform,
}: {
  content: string
  className?: string
  sourcePlatform?: SourcePlatform
}) {
  const { text, attachments } = parseAttachmentLines(content)

  return (
    <div className={className}>
      {text &&
        (sourcePlatform === 'github' ? (
          <GithubMarkdown text={text} />
        ) : sourcePlatform === 'discord' || sourcePlatform === 'discourse' ? (
          <Markdown text={text} platform={sourcePlatform} />
        ) : sourcePlatform === 'slack' ? (
          <SlackMrkdwn text={text} />
        ) : (
          <p className="text-sm text-gray-800 whitespace-pre-wrap">{text}</p>
        ))}

      {attachments.length > 0 && (
        <div className={text ? 'mt-2 flex flex-col gap-1' : 'flex flex-col gap-1'}>
          {attachments.map((a, i) =>
            isSafeExternalUrl(a.url) ? (
              <a
                key={i}
                href={a.url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex w-fit max-w-full items-center gap-1.5 rounded border border-gray-200 bg-gray-50 px-2 py-1 text-xs font-medium text-blue-600 hover:bg-gray-100 hover:text-blue-800"
              >
                <span aria-hidden="true">📎</span>
                <span className="min-w-0 break-all">{a.name}</span>
              </a>
            ) : (
              // No usable address: show the file name without making it look clickable.
              <span
                key={i}
                data-testid="attachment-without-link"
                className="inline-flex w-fit max-w-full items-center gap-1.5 rounded border border-gray-200 bg-gray-50 px-2 py-1 text-xs font-medium text-gray-600"
              >
                <span aria-hidden="true">📎</span>
                <span className="min-w-0 break-all">{a.name}</span>
              </span>
            )
          )}
        </div>
      )}
    </div>
  )
}
