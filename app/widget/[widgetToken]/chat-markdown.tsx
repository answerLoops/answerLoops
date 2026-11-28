import ReactMarkdown, { type Components } from 'react-markdown'

/**
 * Renders the assistant's reply text in the chat bubble. Models write light
 * Markdown (bold, inline code, short lists, links) and the bubble used to show
 * the raw asterisks and backticks. Only that small set is rendered; everything
 * else collapses to plain text, so a reply can never put an image, a heading, a
 * table or HTML on a customer's page. Raw HTML is not interpreted (the
 * renderer's default), and a link must be http or https.
 */
const ALLOWED_ELEMENTS = ['p', 'strong', 'em', 'code', 'ul', 'ol', 'li', 'a', 'br']

function isSafeLink(value: string | undefined): value is string {
  if (!value) return false
  try {
    const protocol = new URL(value).protocol
    return protocol === 'http:' || protocol === 'https:'
  } catch {
    return false
  }
}

const components: Components = {
  // Even spacing between blocks and none at the very start or end of a reply,
  // so the bubble's own padding is the only space around the text.
  p: ({ children }) => <p className="my-2 first:mt-0 last:mb-0">{children}</p>,
  // Markers sit outside the text, so a wrapped item lines up under its own
  // first line rather than under the bullet or number. A paragraph inside an
  // item (a list with blank lines between items) adds no extra space.
  ul: ({ children }) => (
    <ul className="my-2 list-disc space-y-1 pl-5 marker:text-gray-500 first:mt-0 last:mb-0 [&_ol]:mt-1 [&_ul]:mt-1 [&_li>p]:my-0">
      {children}
    </ul>
  ),
  // `start` is kept so a list written to begin at 3 is numbered from 3, as written.
  ol: ({ children, start }) => (
    <ol
      start={start}
      className="my-2 list-decimal space-y-1 pl-5 marker:text-gray-500 first:mt-0 last:mb-0 [&_ol]:mt-1 [&_ul]:mt-1 [&_li>p]:my-0"
    >
      {children}
    </ol>
  ),
  strong: ({ children }) => <strong className="font-semibold">{children}</strong>,
  code: ({ children }) => <code className="box-decoration-clone rounded bg-gray-200 px-1 py-0.5 font-mono text-[0.92em]">{children}</code>,
  a: ({ href, children }) =>
    isSafeLink(href) ? (
      <a href={href} target="_blank" rel="noopener noreferrer" className="rounded-sm text-brand-link underline break-words focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-focus focus-visible:ring-offset-2">
        {children}
      </a>
    ) : (
      <>{children}</>
    ),
}

export function ChatMarkdown({ text }: { text: string }) {
  return (
    <ReactMarkdown allowedElements={ALLOWED_ELEMENTS} unwrapDisallowed components={components}>
      {text}
    </ReactMarkdown>
  )
}
