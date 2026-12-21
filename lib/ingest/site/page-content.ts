export const MAX_STORED_MARKDOWN_CHARS = 300_000
export const MAX_SCRAPED_MARKDOWN_CHARS = 2_000_000
const MAX_TITLE_CHARS = 300

/** Remove characters the database cannot store and cut the text to the stored length. */
export function cleanStoredMarkdown(markdown: string): string {
  return markdown.replaceAll('\u0000', '').slice(0, MAX_STORED_MARKDOWN_CHARS)
}

// Control characters, including line breaks, and the characters that change text direction.
function isUnsafeTitleChar(code: number): boolean {
  return code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0x200e || code === 0x200f ||
    (code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069)
}

/** A page title that is safe to show: no control or direction-changing characters, at most 300 characters. */
export function cleanTitle(title: string | undefined): string | null {
  if (!title) return null
  const cleaned = [...title].filter((char) => !isUnsafeTitleChar(char.codePointAt(0)!)).join('').trim().slice(0, MAX_TITLE_CHARS)
  return cleaned === '' ? null : cleaned
}

/** True when letters and digits make up at least a fifth of the non-space characters. */
export function isMostlyText(markdown: string): boolean {
  let meaningful = 0
  let total = 0
  for (const char of markdown) {
    if (/\s/.test(char)) continue
    total++
    if (/[\p{L}\p{N}]/u.test(char)) meaningful++
  }
  return total > 0 && meaningful / total >= 0.2
}
