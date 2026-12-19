// "." in a JavaScript regular expression stops at these; the display name
// never spans one.
const LINE_TERMINATOR = /[\n\r\u2028\u2029]/
const WHITESPACE = /\s/

/**
 * Splits a From value into a display name and an address:
 * "Jane Smith <jane@example.com>" → { name: "Jane Smith", email: "jane@example.com" }.
 *
 * The value must end in `<address>`, where the address is at least one
 * character with no `>` in it. When several `<` could start the address, the
 * first one wins. A value that is only `<address>` uses the address as the
 * name too. A name in double quotes (`"Smith, Jane" <jane@example.com>`) loses
 * the quotes. Anything that does not fit is used whole as both the name and
 * the address. The name is trimmed; the address is trimmed and lower-cased.
 *
 * Work is proportional to the length of the value.
 */
export function parseSender(from: string): { name: string; email: string } {
  const bare = bareAddress(from)
  if (bare) return { name: bare, email: bare.toLowerCase() }
  const split = splitAddress(from)
  if (split) {
    const email = split.email.trim().toLowerCase()
    return { name: unquote(split.name.trim()) || email, email }
  }
  return { name: from.trim(), email: from.trim().toLowerCase() }
}

/** The address from a value that is only `<address>` (spaces around it allowed), or null. */
function bareAddress(from: string): string | null {
  const trimmed = from.trim()
  if (trimmed.length < 3 || trimmed[0] !== '<' || trimmed[trimmed.length - 1] !== '>') return null
  const inner = trimmed.slice(1, -1).trim()
  if (!inner || inner.includes('<') || inner.includes('>')) return null
  return inner
}

/** Drops one pair of double quotes around a display name. */
function unquote(name: string): string {
  return name.length >= 2 && name.startsWith('"') && name.endsWith('"') ? name.slice(1, -1).trim() : name
}

function splitAddress(from: string): { name: string; email: string } | null {
  const last = from.length - 1
  if (last < 0 || from[last] !== '>') return null

  // The address cannot contain ">", so it opens after the previous ">".
  const previousClose = from.lastIndexOf('>', last - 1)
  let open = from.indexOf('<', previousClose + 1)
  // At least one character must come before "<".
  if (open === 0) open = from.indexOf('<', 1)
  // The address needs at least one character between "<" and ">".
  if (open === -1 || open > last - 2) return null

  // The name ends where the whitespace run before "<" starts, but always keeps
  // at least one character.
  let nameEnd = open
  while (nameEnd > 1 && WHITESPACE.test(from[nameEnd - 1])) nameEnd--
  const name = from.slice(0, nameEnd)
  if (LINE_TERMINATOR.test(name)) return null

  return { name, email: from.slice(open + 1, last) }
}
