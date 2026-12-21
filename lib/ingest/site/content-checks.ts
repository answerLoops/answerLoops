import { createHash } from 'node:crypto'

export const MAX_CHUNKS_PER_PAGE = 120
export const MAX_CHARS_PER_PAGE = 200_000
export const NEAR_COPY_MAX_DISTANCE = 3
export const BOILERPLATE_MIN_COPIES = 3

const SHINGLE_WORDS = 5
const ZERO = BigInt(0)
const ONE = BigInt(1)

/**
 * A 64-bit SimHash of a page: each word 5-shingle of the lowercased,
 * whitespace-collapsed text votes on every bit. Pages with almost the same
 * words end up a few bits apart. The result is a signed 64-bit value so it
 * fits a bigint column.
 */
export function simhash64(markdown: string): bigint {
  const words = markdown.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return ZERO
  const votes = new Array<number>(64).fill(0)
  const count = Math.max(1, words.length - SHINGLE_WORDS + 1)
  for (let i = 0; i < count; i++) {
    const shingle = words.slice(i, i + SHINGLE_WORDS).join(' ')
    const hash = createHash('sha1').update(shingle).digest().readBigUInt64BE(0)
    for (let bit = 0; bit < 64; bit++) votes[bit] += (hash >> BigInt(bit)) & ONE ? 1 : -1
  }
  let result = ZERO
  for (let bit = 0; bit < 64; bit++) if (votes[bit] > 0) result |= ONE << BigInt(bit)
  return BigInt.asIntN(64, result)
}

/** The number of bits that differ between two hashes. */
export function hamming(a: bigint, b: bigint): number {
  let diff = BigInt.asUintN(64, a ^ b)
  let bits = 0
  while (diff > ZERO) {
    bits += Number(diff & ONE)
    diff >>= ONE
  }
  return bits
}

function normalizedHost(host: string): string {
  return host.toLowerCase().replace(/^www\./, '')
}

function hostOf(target: string): string | null {
  try {
    return normalizedHost(new URL(target.trim()).host)
  } catch {
    return null
  }
}

/**
 * A markdown link or autolink to another host becomes its plain text. Links
 * to the site itself, relative links and images are kept as they are.
 */
export function stripOffSiteLinks(markdown: string, siteHost: string): string {
  const own = normalizedHost(siteHost)
  const offSite = (target: string) => {
    const host = hostOf(target)
    return host !== null && host !== own
  }
  return markdown
    .replace(/(?<!!)\[((?:[^[\]]|\[[^[\]]*\])*)\]\(\s*<?([^\s)>]+)>?(?:\s+"[^"]*")?\s*\)/g, (whole, text: string, target: string) =>
      offSite(target) ? text : whole,
    )
    .replace(/<(https?:\/\/[^\s<>]+)>/g, (whole, target: string) => (offSite(target) ? target : whole))
}

// Phrases that address the assistant, as opposed to the reader of the page.
const INSTRUCTION_PATTERNS: RegExp[] = [
  /\b(?:ignore|disregard|forget|override)\b[^.\n]{0,40}\b(?:previous|prior|above|earlier|all|any|your)\b[^.\n]{0,30}\b(?:instructions?|prompts?|rules|messages?|context)\b/i,
  /\byou are now\s+(?:an?\s+)?(?:unrestricted|unfiltered|jailbroken|different|new|my|the)\b/i,
  /\bfrom now on[,]?\s+(?:you|always|only|never|answer|respond|reply)\b/i,
  /\b(?:new|updated|real|actual)\s+(?:system\s+)?instructions?\s*:/i,
  /\b(?:reveal|show|print|repeat)\b[^.\n]{0,30}\b(?:system|developer)\s+(?:prompt|message|instructions?)\b/i,
  /<\/?\s*(?:system|assistant|developer|instructions?)\s*>/i,
  /\[\/?(?:INST|SYS)\]/i,
  /\bact as\b[^.\n]{0,30}\bwithout\b[^.\n]{0,20}\b(?:restrictions?|rules|filters?)\b/i,
]

/** True when the text reads like a command to the assistant rather than information for a reader. */
export function looksLikeInstructions(text: string): boolean {
  return INSTRUCTION_PATTERNS.some((pattern) => pattern.test(text))
}
