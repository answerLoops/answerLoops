import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'

/**
 * Renders the assistant's reply text in the chat bubble. Models write light
 * Markdown (bold, inline code, short lists, links) and the bubble used to show
 * the raw asterisks and backticks. Only a small set is rendered; everything
 * else collapses to plain text, so a reply can never put an image, a heading or
 * HTML on a customer's page. Raw HTML is not interpreted (the renderer's
 * default), and a link must be http or https.
 *
 * The assistant is told to use its table and diagram cards instead of writing
 * them as text, but a model can still write a Markdown table or a fenced code
 * block. Without table support a table showed as one run of pipes, and a code
 * block ran together as inline code. Tables (GitHub-style, the only kind
 * models write) are drawn as a compact table that scrolls sideways inside the
 * bubble when it is too wide, and a fenced block keeps its lines in a box of
 * its own.
 */
const ALLOWED_ELEMENTS = [
  'p',
  'strong',
  'em',
  'code',
  'pre',
  'ul',
  'ol',
  'li',
  'a',
  'br',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
]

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
  // A fenced block: its own box with the lines kept as written. A long line
  // scrolls inside the box, which can be focused so the keyboard can scroll it.
  pre: ({ children }) => (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- the box scrolls sideways, and Safari needs a tab stop for keyboard scrolling.
    <pre tabIndex={0} className="my-2 overflow-x-auto rounded-lg bg-gray-200 px-2.5 py-2 font-mono text-[0.92em] leading-relaxed whitespace-pre first:mt-0 last:mb-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-focus [&>code]:rounded-none [&>code]:bg-transparent [&>code]:p-0">
      {children}
    </pre>
  ),
  // A compact table. Cells wrap first; when the table is still wider than the
  // bubble, it scrolls sideways in its own box rather than widening the chat.
  table: ({ children }) => (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- the box scrolls sideways, and Safari needs a tab stop for keyboard scrolling.
    <div tabIndex={0} className="my-2 max-w-full overflow-x-auto rounded-lg border border-gray-200 bg-white first:mt-0 last:mb-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-focus" data-testid="reply-table">
      <table className="w-full border-collapse text-left">{children}</table>
    </div>
  ),
  th: ({ children }) => (
    <th scope="col" className="border-b border-gray-200 bg-gray-50 px-2 py-1.5 align-bottom font-semibold text-gray-900 break-words">
      {children}
    </th>
  ),
  td: ({ children }) => <td className="border-t border-gray-100 px-2 py-1.5 align-top break-words">{children}</td>,
  a: ({ href, children }) =>
    isSafeLink(href) ? (
      <a href={href} target="_blank" rel="noopener noreferrer" className="rounded-sm text-brand-link underline break-words focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-focus focus-visible:ring-offset-2">
        {children}
      </a>
    ) : (
      <>{children}</>
    ),
}

const REMARK_PLUGINS = [remarkGfm]

export function ChatMarkdown({ text }: { text: string }) {
  return (
    <ReactMarkdown remarkPlugins={REMARK_PLUGINS} allowedElements={ALLOWED_ELEMENTS} unwrapDisallowed components={components}>
      {text}
    </ReactMarkdown>
  )
}
