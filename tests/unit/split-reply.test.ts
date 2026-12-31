import assert from 'node:assert/strict'
import { describe, it } from 'vitest'
import { REACTION_FOOTER, splitReply } from '@/lib/channels/split-reply'

for (const [channel, limit] of [['slack', 2990], ['telegram', 4000]] as const) {
  describe(`splitReply for ${channel}`, () => {
    const split = (text: string) => splitReply(text, channel)

    it('sends no blank messages and leaves a short reply alone', () => {
      assert.deepEqual(split(''), [])
      assert.deepEqual(split(' \n\t'), [])
      assert.deepEqual(split('  hello\n  world'), ['  hello\n  world'])
    })

    it('splits a 4,100-character line at the channel budget', () => {
      const chunks = split('x'.repeat(4100))
      assert.deepEqual(chunks.map(chunk => chunk.length), channel === 'slack' ? [2990, 1110] : [4000, 100])
    })

    it('round-trips exact limits, overflows and repeated hard cuts', () => {
      for (const size of [limit - 1, limit, limit + 1, 2 * limit, 10 * limit + 1]) {
        const input = 'a'.repeat(size)
        const chunks = split(input)
        assert.equal(chunks.join(''), input)
        assert.equal(chunks.length, Math.ceil(size / limit))
        assert.ok(chunks.every(part => part.length > 0 && part.length <= limit))
      }
    })

    it('prefers a line break and preserves indentation and CRLF', () => {
      const first = 'heading\r\n'
      const next = '    ' + 'x'.repeat(limit - 4)
      assert.deepEqual(split(first + next), [first, next])
      const prefix = 'x'.repeat(limit - 1)
      assert.deepEqual(split(prefix + '\r\nend'), [prefix, '\r\nend'])
    })

    it('makes progress with a leading newline and skips blank chunks', () => {
      const input = '\n' + 'x'.repeat(limit)
      assert.deepEqual(split(input), [input.slice(0, limit), 'x'])
      assert.deepEqual(split('\n'.repeat(limit) + 'next'), ['next'])
    })

    it('keeps the whole grapheme at every interior cut, including after a hard wrap', () => {
      for (const glyph of ['😄', '👩‍💻', '👍🏽', '🇪🇸', 'e\u0301', '👨‍👩‍👧‍👦']) {
        for (let offset = 1; offset < glyph.length; offset++) {
          const first = 'a'.repeat(limit)
          const prefix = 'b'.repeat(limit - offset)
          assert.deepEqual(split(first + prefix + glyph + ' tail'), [first, prefix, glyph + ' tail'])
        }
      }
    })

    it('still respects the limit if one grapheme is larger than a message', () => {
      const input = 'e' + '\u0301'.repeat(2 * limit) + '🎉'
      const chunks = split(input)
      assert.equal(chunks.join(''), input)
      assert.ok(chunks.every(part => part.length <= limit && part.isWellFormed()))
    })

    it('only reserves space on the last message and never invents a footer', () => {
      const first = 'x'.repeat(limit)
      const body = 'y'.repeat(limit - REACTION_FOOTER.length)
      const last = body + REACTION_FOOTER
      assert.deepEqual(split(last), [last])
      assert.deepEqual(split(first + last), [first, last])
      assert.deepEqual(split(first + 'ordinary text'), [first, 'ordinary text'])
      assert.deepEqual(split(body + 'z' + REACTION_FOOTER), [body, 'z' + REACTION_FOOTER])
    })

    it('moves a short fenced block intact when the next line would split it', () => {
      const intro = 'i'.repeat(limit - 12) + '\n'
      const block = '```ts\nconst n = 1\n```'
      assert.deepEqual(split(intro + block + '\nend'), [intro, block + '\nend'])
    })

    it('counts repeated fences and the footer on a multi-message code block', () => {
      const code = 'x'.repeat(2 * limit) + '👩‍💻'
      for (const opening of ['```\n', '```js\n']) {
        const closing = '\n```'
        const chunks = split(opening + code + closing + REACTION_FOOTER)
        assert.equal(chunks.length, 3)
        const restored = chunks.map((part, i) => {
          assert.ok(part.length <= limit)
          const suffix = i === chunks.length - 1 ? closing + REACTION_FOOTER : closing
          assert.ok(part.startsWith(opening) && part.endsWith(suffix))
          return part.slice(opening.length, -suffix.length)
        })
        assert.equal(restored.join(''), code)
      }
    })

    it('does not emit an empty fence at an exact multiple of the code budget', () => {
      const opening = '```ts\r\n'
      const closing = '\r\n```'
      const line = 'x'.repeat(limit - opening.length - closing.length)
      const block = opening + line + closing
      assert.deepEqual(split(opening + line + line + closing), [block, block])
    })

    it('does not repeat an oversized first line as a fence language', () => {
      const input = '```' + 'q'.repeat(limit + 1) + '\nend\n```'
      const chunks = split(input)
      assert.ok(chunks.every(part => part.startsWith('```') && part.endsWith('```') && part.length <= limit))
      assert.equal(chunks.join('').match(/q/g)?.length, limit + 1)
    })
  })
}

describe('Slack wire text', () => {
  it('budgets the expanded ampersand and keeps the prompt with the end of the answer', () => {
    const prefix = 'x'.repeat(2990 - REACTION_FOOTER.length - 1)
    const input = prefix + '&' + REACTION_FOOTER
    assert.equal(input.length, 2990)
    assert.deepEqual(splitReply(input, 'slack'), [prefix, '&amp;' + REACTION_FOOTER])
    const exact = prefix.slice(4) + '&' + REACTION_FOOTER
    assert.deepEqual(splitReply(exact, 'slack'), [prefix.slice(4) + '&amp;' + REACTION_FOOTER])
  })

  it('escapes once, leaves Telegram alone and preserves Slack mentions and links', () => {
    const refs = '<@U123> <!subteam^S456> <#C789|help> <https://example.com|docs>'
    const input = 'a < b & c > d &amp; &lt; &gt; ' + refs
    assert.deepEqual(splitReply(input, 'slack'), ['a &lt; b &amp; c &gt; d &amp; &lt; &gt; ' + refs])
    assert.deepEqual(splitReply(input, 'telegram'), [input])
  })

  it('does not bisect an entity, escalation mention or a link with a query string', () => {
    for (const [raw, encoded] of [
      ['&', '&amp;'], ['<', '&lt;'], ['&gt;', '&gt;'], ['<@U123>', '<@U123>'],
      ['<!subteam^S456>', '<!subteam^S456>'],
      ['<https://example.com?a=1&b=2|docs>', '<https://example.com?a=1&amp;b=2|docs>'],
    ]) {
      for (let i = 1; i < encoded.length; i++) {
        const prefix = 'x'.repeat(2990 - i)
        assert.deepEqual(splitReply(prefix + raw + ' tail', 'slack'), [prefix, encoded + ' tail'])
      }
    }
  })
})
