/**
 * Small HTML-to-text helpers for inbound content (emails, forum webhooks).
 * They are scanners, not regular expressions, so the work is proportional
 * to the length of the input whatever it contains.
 */

/** Lower-cases ASCII letters only, so every index still lines up with the input. */
function asciiLower(value: string): string {
  return value.replace(/[A-Z]/g, (c) => c.toLowerCase())
}

/**
 * Removes every `<tag ...> ... </tag>` block (for example `style` or `script`),
 * matching the tag name in any letter case. Each opening `<tag` pairs with the
 * first closing `</tag>` after it. An opening with no closing after it, and
 * anything after that, is left as it is.
 */
export function removeElementBlocks(html: string, tag: string): string {
  const lower = asciiLower(html)
  const open = `<${tag.toLowerCase()}`
  const close = `</${tag.toLowerCase()}>`
  let out = ''
  let pos = 0
  for (;;) {
    const start = lower.indexOf(open, pos)
    if (start === -1) break
    const end = lower.indexOf(close, start + open.length)
    if (end === -1) break
    out += html.slice(pos, start)
    pos = end + close.length
  }
  return out + html.slice(pos)
}

/**
 * Replaces each `<...>` tag (a `<`, at least one character that is not `>`,
 * then `>`) with `replacement`. A `<` with no `>` after it is kept as text.
 */
export function replaceTags(html: string, replacement: string): string {
  let out = ''
  let pos = 0
  let from = 0
  for (;;) {
    const start = html.indexOf('<', from)
    if (start === -1) break
    const end = html.indexOf('>', start + 1)
    // No `>` after this `<` means none after any later `<` either.
    if (end === -1) break
    if (end === start + 1) {
      from = start + 1 // "<>" is not a tag
      continue
    }
    out += html.slice(pos, start) + replacement
    pos = end + 1
    from = pos
  }
  return out + html.slice(pos)
}
