// Includes the blank line the agent inserts before the feedback prompt.
export const REACTION_FOOTER = '\n\n*React 👍 / 👎 if this helped. A team member will follow up if not.*'

// Keep the senders' existing headroom on both channels.
const limits = { slack: 2990, telegram: 4000 }
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

// Escape literal control characters once. Leave the delimiters on Slack
// mentions (including escalation groups), channel references and links.
function escapeSlack(text: string): string {
  const special = /<(?:[@#][A-Z0-9]+|!subteam\^S[A-Z0-9]+|!(?:here|channel|everyone)|!date\^[^<>|\r\n]+|(?:https?:\/\/|mailto:|tel:|slack:\/\/)[^\s<>|]+)(?:\|[^<>\r\n]*)?>|[<>]/g
  return text.replace(/&(?!amp;|lt;|gt;)/g, '&amp;').replace(special, token => {
    if (token === '<') return '&lt;'
    if (token === '>') return '&gt;'
    return token
  })
}

// After escaping, a literal '<' can only open a Slack reference. Keep
// both references and encoded characters intact across a hard wrap.
function slackBoundary(window: string): number {
  const open = window.lastIndexOf('<')
  if (open > window.lastIndexOf('>')) return open
  const amp = window.lastIndexOf('&')
  return amp > window.lastIndexOf(';') ? amp : window.length
}

function splitText(text: string, limit: number, slack: boolean, reserve: number): string[] {
  if (text.length + reserve <= limit) return [text]

  const chunks: string[] = []
  const segments = graphemes.segment(text)
  const blocks = /```[\s\S]*?```/g
  let block = blocks.exec(text)
  let start = 0

  while (text.length - start + reserve > limit) {
    // Only the last message pays for the footer. If the body would fit
    // by itself, leave some of it with the prompt in the next message.
    const room = text.length - start > limit ? limit : limit - reserve
    const window = text.slice(start, start + room)
    const newline = window.lastIndexOf('\n')
    let cut = room
    if (newline > 0 && window.slice(0, newline).trim()) cut = newline + 1
    else if (slack) cut = slackBoundary(window)
    let end = segments.containing(start + cut)?.index ?? (start + cut)

    // A single cluster or reference can itself exceed the budget.
    // In that case make progress, still keeping surrogate pairs intact.
    if (end <= start) {
      if (text.length - start <= limit) break
      const hard = start + room
      end = segments.containing(hard)?.index ?? hard
      if (end <= start) end = /[\uD800-\uDBFF]/.test(text[hard - 1]) ? hard - 1 : hard
    }

    // Move a whole fenced block to the next message when possible.
    // For longer blocks, count both fences on every continuation.
    while (block && block.index + block[0].length <= end) block = blocks.exec(text)
    if (block && block.index < end) {
      const after = block.index + block[0].length
      if (after <= start + room) {
        end = after
      } else if (block.index > start) {
        end = block.index
      } else {
        // Only repeat a short language tag, never an arbitrary first line.
        const opening = /^```[\w.+#-]{0,32}\r?\n/.exec(block[0])?.[0] ?? '```'
        const code = block[0].slice(opening.length, -3).replace(/\r?\n$/, '')
        const closing = block[0].endsWith('\r\n```') ? '\r\n```' : '\n```'
        const width = limit - opening.length - closing.length
        const tail = after === text.length ? reserve : 0
        for (const part of splitText(code, width, slack, tail)) {
          chunks.push(opening + part + (part.endsWith('\n') ? '```' : closing))
        }
        start = after
        continue
      }
    }

    chunks.push(text.slice(start, end))
    start = end
  }

  if (start < text.length) chunks.push(text.slice(start))
  return chunks
}

export function splitReply(content: string, channel: keyof typeof limits): string[] {
  const footer = content.endsWith(REACTION_FOOTER) ? REACTION_FOOTER : ''
  const body = content.slice(0, content.length - footer.length)
  const text = channel === 'slack' ? escapeSlack(body) : body
  const limit = limits[channel]
  const chunks = splitText(text, limit, channel === 'slack', footer.length)
  if (footer) {
    const last = chunks.length - 1
    if (last >= 0 && chunks[last].length + footer.length <= limit) chunks[last] += footer
    else chunks.push(footer)
  }
  return chunks.filter(chunk => chunk.trim().length > 0)
}
