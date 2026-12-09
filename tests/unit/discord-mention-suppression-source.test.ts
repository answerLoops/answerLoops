import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Source-level guard: every Discord send that carries assistant-written text
 * declares its allowed mention types. Reads the files as text, so no Discord
 * connection is involved.
 */

const root = join(__dirname, '..', '..')
const read = (rel: string) => readFileSync(join(root, rel), 'utf8')

/** Returns the full argument text of each `editReply(` call, balancing parentheses. */
function editReplyCalls(src: string): string[] {
  const calls: string[] = []
  const re = /editReply\s*\(/g
  let m: RegExpExecArray | null
  while ((m = re.exec(src))) {
    let depth = 1
    let i = re.lastIndex
    while (i < src.length && depth > 0) {
      if (src[i] === '(') depth++
      else if (src[i] === ')') depth--
      i++
    }
    calls.push(src.slice(re.lastIndex, i - 1))
  }
  return calls
}

describe('Discord mention handling in source', () => {
  it('slash replies that carry model output declare allowedMentions', () => {
    const src = read('bot/slash.ts')
    const calls = editReplyCalls(src)
    expect(calls.length).toBeGreaterThan(0)

    // Object-form calls carry the model's text; string-form calls are fixed messages.
    const objectCalls = calls.filter((c) => c.trim().startsWith('{'))
    expect(objectCalls.length).toBeGreaterThanOrEqual(2)
    for (const call of objectCalls) {
      expect(call).toMatch(/allowedMentions\s*:/)
    }

    // The shared value used by those calls allows no mention types.
    const decl = src.match(/NO_MENTIONS[^=]*=\s*\{([^}]*)\}/)
    expect(decl).not.toBeNull()
    expect(decl![1]).toMatch(/parse\s*:\s*\[\s*\]/)
  })

  it('channel sends include allowed_mentions in the request body', () => {
    const src = read('lib/discord/send.ts')
    expect(src).toMatch(/allowed_mentions\s*:\s*\{\s*parse\s*:\s*\[\s*\]/)
    // The object carrying it is the one serialised as the request body.
    expect(src).toMatch(/body\s*:\s*JSON\.stringify\(\s*message\s*\)/)
  })
})
