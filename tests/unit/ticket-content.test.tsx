// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { TicketContent } from '@/components/tickets/ticket-content'
import { TicketThread } from '@/components/tickets/ticket-thread'

afterEach(cleanup)

describe('TicketContent', () => {
  it('renders GitHub Markdown formatting', () => {
    render(
      <TicketContent
        sourcePlatform="github"
        content={'## Release notes\n\n**Important update**\n\n- First item\n- Second item\n\n`npm test`'}
      />
    )

    expect(screen.getByRole('heading', { name: 'Release notes' })).toBeInTheDocument()
    expect(screen.getByText('Important update').tagName).toBe('STRONG')
    expect(screen.getByText('First item')).toBeInTheDocument()
    expect(screen.getByText('Second item')).toBeInTheDocument()
    expect(screen.getByText('npm test').tagName).toBe('CODE')
  })

  it('does not render raw HTML as executable elements', () => {
    const { container } = render(
      <TicketContent
        sourcePlatform="github"
        content={'<script>alert("unsafe")</script>\n<img src=x onerror=alert(1) />'}
      />
    )

    expect(container.querySelector('script')).toBeNull()
    expect(container.querySelector('img')).toBeNull()
    expect(container.textContent).toContain('<script>')
  })

  it('renders safe external links in a new tab with safe rel attributes', () => {
    render(
      <TicketContent
        sourcePlatform="github"
        content="[Open docs](https://example.com/docs)"
      />
    )

    expect(screen.getByRole('link', { name: 'Open docs' })).toHaveAttribute('href', 'https://example.com/docs')
    expect(screen.getByRole('link', { name: 'Open docs' })).toHaveAttribute('target', '_blank')
    expect(screen.getByRole('link', { name: 'Open docs' })).toHaveAttribute('rel', 'noopener noreferrer')
  })

  it('does not render unsafe link protocols as clickable links', () => {
    render(
      <TicketContent
        sourcePlatform="github"
        content="[Unsafe link](javascript:alert%281%29)"
      />
    )

    expect(screen.queryByRole('link', { name: 'Unsafe link' })).not.toBeInTheDocument()
    expect(screen.getByText('Unsafe link')).toBeInTheDocument()
  })

  it('renders GitHub-hosted images responsively', () => {
    render(
      <TicketContent
        sourcePlatform="github"
        content="![Architecture diagram](https://github.com/user-attachments/assets/architecture.png)"
      />
    )

    const image = screen.getByRole('img', { name: 'Architecture diagram' })
    expect(image).toHaveAttribute('src', 'https://github.com/user-attachments/assets/architecture.png')
    expect(image).toHaveClass('max-w-full', 'h-auto')
  })

  it('renders images on githubusercontent.com subdomains inline', () => {
    render(
      <TicketContent
        sourcePlatform="github"
        content="![Screenshot](https://private-user-images.githubusercontent.com/1/shot.png)"
      />
    )

    expect(screen.getByRole('img', { name: 'Screenshot' })).toHaveAttribute(
      'src',
      'https://private-user-images.githubusercontent.com/1/shot.png'
    )
  })

  it('shows images from other hosts as a label without loading them', () => {
    const { container } = render(
      <TicketContent
        sourcePlatform="github"
        content="![status](https://outside.example/beacon?ref=4821)"
      />
    )

    expect(container.querySelector('img')).toBeNull()
    const label = screen.getByTestId('blocked-image')
    expect(label).toHaveTextContent('Image from outside.example: status')
    expect(label).toHaveAttribute('title', 'https://outside.example/beacon?ref=4821')
    expect(label.tagName).toBe('SPAN')
  })

  it('does not nest a link inside a link when an outside image is wrapped in one', () => {
    const { container } = render(
      <TicketContent
        sourcePlatform="github"
        content="[![badge](https://badges.example/ci.svg)](https://example.com/ci)"
      />
    )

    expect(container.querySelector('img')).toBeNull()
    expect(container.querySelector('a a')).toBeNull()
    expect(screen.getByRole('link', { name: /badges\.example/ })).toHaveAttribute('href', 'https://example.com/ci')
  })

  it('does not load images from hosts that only look like GitHub', () => {
    const { container } = render(
      <TicketContent
        sourcePlatform="github"
        content={[
          '![a](https://github.com.outside.example/a.png)',
          '![b](https://githubusercontent.com.outside.example/b.png)',
          '![c](https://notgithub.com/c.png)',
          '![d](http://github.com/user-attachments/assets/d.png)',
        ].join('\n\n')}
      />
    )

    expect(container.querySelector('img')).toBeNull()
    expect(screen.getAllByTestId('blocked-image')).toHaveLength(4)
  })

  it('preserves attachment links in GitHub messages', () => {
    render(
      <TicketContent
        sourcePlatform="github"
        content={'See the screenshot.\n[Attachment: shot.png] — https://acme.slack.com/files/shot.png'}
      />
    )

    expect(screen.getByText('See the screenshot.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /shot\.png/ })).toHaveAttribute(
      'href',
      'https://acme.slack.com/files/shot.png'
    )
  })

  it.each(['telegram', 'email', 'google_chat', 'circle', 'mcp'] as const)(
    'keeps %s content unchanged as plain text',
    (sourcePlatform) => {
      const content = [
        '**This should remain literal Markdown**',
        '*single asterisks should remain literal*',
        'This is the next line.',
      ].join('\n')

      const { container } = render(
        <TicketContent
          sourcePlatform={sourcePlatform}
          content={content}
        />
      )

      expect(container.textContent).toBe(content)
      expect(container.querySelector('strong, em')).toBeNull()
    }
  )

  it('renders Slack links with and without labels, users and channel names', () => {
    render(
      <TicketContent
        sourcePlatform="slack"
        content="Read <https://example.com/docs|the guide> and <https://example.com/status>. Ask <@U123ABC> in <#C456DEF|support>."
      />
    )

    const labelled = screen.getByRole('link', { name: 'the guide' })
    expect(labelled).toHaveAttribute('href', 'https://example.com/docs')
    expect(labelled).toHaveAttribute('target', '_blank')
    expect(labelled).toHaveAttribute('rel', 'noopener noreferrer')
    expect(screen.getByRole('link', { name: 'https://example.com/status' })).toHaveAttribute(
      'href',
      'https://example.com/status'
    )
    expect(screen.getByText('@U123ABC')).toBeInTheDocument()
    expect(screen.getByText('#support')).toBeInTheDocument()
  })

  it('renders Slack email links and special group mentions', () => {
    render(
      <TicketContent
        sourcePlatform="slack"
        content="Contact <mailto:help@example.com|support> or notify <!group>."
      />
    )

    const email = screen.getByRole('link', { name: 'support' })
    expect(email).toHaveAttribute('href', 'mailto:help@example.com')
    expect(email).not.toHaveAttribute('target')
    expect(email).toHaveAttribute('rel', 'noopener noreferrer')
    expect(screen.getByText('@group')).toBeInTheDocument()
  })

  it('does not let inline Slack code span across lines', () => {
    const { container } = render(
      <TicketContent
        sourcePlatform="slack"
        content={"I ran `npm i\nthen saw an error in `package.json` again"}
      />
    )

    expect(container.querySelectorAll('code')).toHaveLength(1)
    expect(container.querySelector('code')).toHaveTextContent('package.json')
    expect(container.textContent).toBe("I ran `npm i\nthen saw an error in package.json again")
  })

  it('keeps an unmatched inline Slack backtick as plain text', () => {
    const { container } = render(
      <TicketContent sourcePlatform="slack" content={"First line `unfinished\nsecond line"} />
    )

    expect(container.querySelector('code')).toBeNull()
    expect(container.textContent).toBe("First line `unfinished\nsecond line")
  })

  it('does not apply Slack emphasis across line breaks', () => {
    const { container } = render(
      <TicketContent
        sourcePlatform="slack"
        content={"I tried _this first\n\nthen ran it and that_ failed\nI tried *bold first\nthen bold later* and ~strike first\nthen strike later~"}
      />
    )

    expect(container.querySelector('strong, em, del')).toBeNull()
    expect(container.textContent).toBe(
      "I tried _this first\n\nthen ran it and that_ failed\nI tried *bold first\nthen bold later* and ~strike first\nthen strike later~"
    )
  })

  it('renders labels from unknown Slack token types as plain text', () => {
    const { container } = render(
      <TicketContent
        sourcePlatform="slack"
        content="Event: <!date^1392734382^{date_short}|Feb 18, 2014> and <future_token|new token>."
      />
    )

    expect(container.textContent).toContain('Feb 18, 2014')
    expect(container.textContent).toContain('new token')
    expect(container.textContent).not.toContain('<!date')
  })

  it('renders fenced Slack code blocks without formatting their contents', () => {
    const { container } = render(
      <TicketContent
        sourcePlatform="slack"
        content={`Before
\x60\x60\x60
*not bold*
const value = 1
\x60\x60\x60
After`}
      />
    )

    const code = container.querySelector('pre code')
    expect(code).not.toBeNull()
    expect(code?.textContent).toContain('*not bold*')
    expect(code?.closest('pre')).not.toBeNull()
    expect(screen.queryByText('not bold')).not.toBeInTheDocument()
  })

  it('renders Slack bold, italic, strikethrough and inline code', () => {
    render(
      <TicketContent
        sourcePlatform="slack"
        content="*bold* _italic_ ~struck~ `const x = 1`"
      />
    )

    expect(screen.getByText('bold').tagName).toBe('STRONG')
    expect(screen.getByText('italic').tagName).toBe('EM')
    expect(screen.getByText('struck').tagName).toBe('DEL')
    expect(screen.getByText('const x = 1').tagName).toBe('CODE')
  })

  it('renders long messages with unmatched Slack markers without repeated scans', () => {
    const content = ('*a '.repeat(20_000) + '_b '.repeat(20_000) + '~c '.repeat(20_000)).trimEnd()
    const { container } = render(<TicketContent sourcePlatform="slack" content={content} />)

    expect(container.textContent).toBe(content)
    expect(container.querySelector('strong, em, del')).toBeNull()
  })

  it('renders long messages with repeated Slack angle brackets without repeated scans', () => {
    const content = '<'.repeat(20_000) + '>'
    const { container } = render(<TicketContent sourcePlatform="slack" content={content} />)

    expect(container.textContent).toBe(content)
    expect(container.querySelector('a')).toBeNull()
  })

  it('leaves unmatched Slack formatting markers as literal text', () => {
    const { container } = render(
      <TicketContent
        sourcePlatform="slack"
        content="A lone * stays visible, *this is unclosed, and snake_case is unchanged."
      />
    )

    expect(container.textContent).toContain(
      'A lone * stays visible, *this is unclosed, and snake_case is unchanged.'
    )
    expect(container.querySelector('strong, em, del')).toBeNull()
  })

  it('does not interpret raw HTML as elements in Slack messages', () => {
    const { container } = render(
      <TicketContent
        sourcePlatform="slack"
        content="<script>alert(1)</script> <b>not bold</b>"
      />
    )

    expect(container.querySelector('script, b')).toBeNull()
    expect(container.textContent).toContain('<script>alert(1)</script>')
    expect(container.textContent).toContain('<b>not bold</b>')
  })

  it('does not make unsafe Slack links clickable', () => {
    const { container } = render(
      <TicketContent
        sourcePlatform="slack"
        content="<javascript:alert(1)|unsafe link>"
      />
    )

    expect(screen.queryByRole('link', { name: 'unsafe link' })).not.toBeInTheDocument()
    expect(container.querySelector('a')).toBeNull()
    expect(container.textContent).toContain('unsafe link')
  })

  it('preserves Slack attachment links and wraps long content safely', () => {
    const { container } = render(
      <TicketContent
        sourcePlatform="slack"
        content={`Follow up
[Attachment: report.pdf] — https://acme.slack.com/files/report.pdf`}
      />
    )

    const link = screen.getByRole('link', { name: 'report.pdf' })
    expect(link).toHaveAttribute('href', 'https://acme.slack.com/files/report.pdf')
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    expect(container.querySelector('.whitespace-pre-wrap.break-words')).not.toBeNull()
  })

  it('decodes Slack text entities without parsing the decoded HTML', () => {
    const { container } = render(
      <TicketContent sourcePlatform="slack" content="&lt;b&gt;literal&lt;/b&gt; &amp; safe" />
    )

    expect(container.textContent).toContain('<b>literal</b> & safe')
    expect(container.querySelector('b')).toBeNull()
  })

  it('renders GitHub tables', () => {
    render(
      <TicketContent
        sourcePlatform="github"
        content={'| A | B |\n| - | - |\n| 1 | 2 |'}
      />
    )

    expect(screen.getByRole('table')).toBeInTheDocument()
  })

  it('renders GitHub task lists as checkboxes', () => {
    render(
      <TicketContent
        sourcePlatform="github"
        content={'- [x] done\n- [ ] todo'}
      />
    )

    expect(screen.getAllByRole('checkbox')).toHaveLength(2)
  })

  it('does not render images with unsafe protocols', () => {
    const { container } = render(
      <TicketContent
        sourcePlatform="github"
        content="![Unsafe image](javascript:alert%281%29)"
      />
    )

    expect(container.querySelector('img')).toBeNull()
  })

  describe.each(['discord', 'discourse'] as const)('%s Markdown rendering', (platform) => {
    it('renders headings, lists, emphasis, inline code, and fenced code blocks', () => {
      const { container } = render(
        <TicketContent
          sourcePlatform={platform}
          content={[
            '## Connection issue',
            '',
            '**Bold text** and *italic text*',
            '',
            '- First step',
            '- Second step',
            '',
            'Run `pnpm test` or:',
            '',
            '```ts',
            'const ok = true',
            '```',
          ].join('\n')}
        />
      )

      expect(screen.getByRole('heading', { name: 'Connection issue' })).toBeInTheDocument()
      expect(screen.getByText('Bold text').tagName).toBe('STRONG')
      expect(screen.getByText('italic text').tagName).toBe('EM')
      expect(screen.getByText('First step')).toBeInTheDocument()
      expect(screen.getByText('Second step')).toBeInTheDocument()
      expect(screen.getByText('pnpm test').tagName).toBe('CODE')
      const preCode = container.querySelector('pre code')
      expect(preCode).not.toBeNull()
      expect(preCode?.textContent).toContain('const ok = true')
    })

    it('renders safe external links in a new tab with safe rel attributes', () => {
      render(
        <TicketContent
          sourcePlatform={platform}
          content="[Read the guide](https://example.com/guide)"
        />
      )

      const link = screen.getByRole('link', { name: 'Read the guide' })
      expect(link).toHaveAttribute('href', 'https://example.com/guide')
      expect(link).toHaveAttribute('target', '_blank')
      expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    })

    it('does not render raw HTML as executable elements', () => {
      const { container } = render(
        <TicketContent
          sourcePlatform={platform}
          content={'<script>alert("unsafe")</script>\n<img src=x onerror=alert(1) />'}
        />
      )

      expect(container.querySelector('script')).toBeNull()
      expect(container.querySelector('img')).toBeNull()
      expect(container.textContent).toContain('<script>')
    })

    it('does not render unsafe link or image URLs as clickable links or images', () => {
      const { container } = render(
        <TicketContent
          sourcePlatform={platform}
          content={'[Unsafe link](javascript:alert%281%29)\n\n![Unsafe image](javascript:alert%281%29)'}
        />
      )

      expect(screen.queryByRole('link', { name: 'Unsafe link' })).not.toBeInTheDocument()
      expect(screen.getByText('Unsafe link')).toBeInTheDocument()
      expect(container.querySelector('img')).toBeNull()
    })

    it('preserves attachment links alongside formatted Markdown', () => {
      render(
        <TicketContent
          sourcePlatform={platform}
          content={'**See log**\n[Attachment: debug.log] — https://acme.slack.com/files/debug.log'}
        />
      )

      expect(screen.getByText('See log').tagName).toBe('STRONG')
      const link = screen.getByRole('link', { name: /debug\.log/ })
      expect(link).toHaveAttribute('href', 'https://acme.slack.com/files/debug.log')
      expect(link).toHaveAttribute('target', '_blank')
      expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    })

    it('does not apply GitHub email quote splitting', () => {
      render(
        <TicketContent
          sourcePlatform={platform}
          content={[
            'Here is my reply.',
            '',
            'On Mon, Nov 23, 2026 at 3:51 PM Someone <a@b.c> wrote:',
            '> quoted line',
          ].join('\n')}
        />
      )

      expect(screen.queryByTestId('quoted-email')).toBeNull()
      expect(screen.getByText('Here is my reply.')).toBeInTheDocument()
    })

    it('preserves single newlines as <br> without altering fenced code, lists, or paragraphs', () => {
      const { container } = render(
        <TicketContent
          sourcePlatform={platform}
          content={[
            'Hi team,',
            'I tried restarting.',
            'Still broken.',
            '',
            '- First item',
            '- Second item',
            '',
            '```ts',
            'const a = 1',
            'const b = 2',
            '```',
          ].join('\n')}
        />
      )

      const firstParagraph = container.querySelector('p')
      expect(firstParagraph?.querySelectorAll('br')).toHaveLength(2)
      expect(container.querySelectorAll('ul > li')).toHaveLength(2)
      const pre = container.querySelector('pre')
      expect(pre?.querySelectorAll('br')).toHaveLength(0)
      expect(pre?.textContent).toBe('const a = 1\nconst b = 2\n')
    })

    it('preserves single newlines in ticket replies', () => {
      const { container } = render(
        <TicketThread
          sourcePlatform={platform}
          replies={[
            {
              id: 1,
              ticket_id: 1,
              staff_name: 'Support',
              content: 'Line one\nLine two',
              discord_msg_id: null,
              author_role: 'staff',
              source_message_id: null,
              created_at: '2026-12-11T10:00:00.000Z',
            },
          ]}
        />
      )

      expect(container.querySelectorAll('p br')).toHaveLength(1)
    })

    it('applies list, heading, blockquote, and code styling classes', () => {
      const { container } = render(
        <TicketContent
          sourcePlatform={platform}
          content={[
            '# Title',
            '',
            '> Quoted note',
            '',
            '- Bullet',
            '',
            '1. Numbered',
            '',
            'Inline `x` and:',
            '',
            '```',
            'block()',
            '```',
          ].join('\n')}
        />
      )

      expect(container.querySelector('h1')).toHaveClass('text-lg', 'font-semibold')
      expect(container.querySelector('blockquote')).toHaveClass('border-l-2', 'pl-3')
      expect(container.querySelector('ul')).toHaveClass('list-disc', 'pl-5')
      expect(container.querySelector('ol')).toHaveClass('list-decimal', 'pl-5')
      expect(container.querySelector('p code')).toHaveClass('bg-gray-100', 'font-mono')
      expect(container.querySelector('pre')).toHaveClass('overflow-x-auto', 'bg-gray-100')
    })

    it('preserves the start attribute on ordered lists', () => {
      const { container } = render(
        <TicketContent
          sourcePlatform={platform}
          content={'3. Third step\n4. Fourth step'}
        />
      )

      const ol = container.querySelector('ol')
      expect(ol).toHaveAttribute('start', '3')
    })
  })

  it('preserves GitHub single-newline collapsing (no <br>)', () => {
    const { container } = render(
      <TicketContent
        sourcePlatform="github"
        content={'Hi team,\nI tried restarting.\nStill broken.'}
      />
    )

    expect(container.querySelectorAll('p br')).toHaveLength(0)
  })

  it('renders Discourse upload:// images as placeholders without the dimension suffix', () => {
    const { container } = render(
      <TicketContent
        sourcePlatform="discourse"
        content={[
          '![image|690x388](upload://example.png)',
          '',
          '![|690x388](upload://empty-alt.png)',
          '',
          '![](upload://no-alt.png)',
          '',
          '[Not a link](upload://example.png)',
        ].join('\n')}
      />
    )

    expect(container.querySelector('img')).toBeNull()
    expect(container.querySelector('a')).toBeNull()
    const labels = screen.getAllByTestId('blocked-image')
    expect(labels).toHaveLength(3)
    expect(labels[0]).toHaveTextContent('Image from Discourse: image')
    expect(labels[0]).not.toHaveTextContent('690x388')
    expect(labels[1]).toHaveTextContent('Image from Discourse')
    expect(labels[2]).toHaveTextContent('Image from Discourse')
  })

  it.each(['github', 'discord'] as const)(
    'does not render Discourse upload:// placeholders for %s messages',
    (platform) => {
      const { container } = render(
        <TicketContent
          sourcePlatform={platform}
          content="![image|690x388](upload://example.png)"
        />
      )

      expect(container.querySelector('img')).toBeNull()
      expect(screen.queryByTestId('blocked-image')).toBeNull()
      expect(container.textContent).toContain('image|690x388')
    }
  )

  it('renders Discourse plain-text fallback content cleanly', () => {
    render(
      <TicketContent
        sourcePlatform="discourse"
        content="Unable to sign in after updating the client."
      />
    )

    expect(screen.getByText('Unable to sign in after updating the client.')).toBeInTheDocument()
  })

  describe('attachment lines', () => {
    it('links an attachment with an https address in a new tab', () => {
      render(<TicketContent content={'[Attachment: report.pdf] — https://acme.slack.com/files/report.pdf'} />)
      const link = screen.getByRole('link', { name: /report\.pdf/ })
      expect(link).toHaveAttribute('href', 'https://acme.slack.com/files/report.pdf')
      expect(link).toHaveAttribute('target', '_blank')
      expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    })

    it.each([
      ['javascript', 'javascript:alert(1)'],
      ['data', 'data:text/html,<b>x</b>'],
      ['vbscript', 'vbscript:msgbox(1)'],
      ['relative', '/tickets/1'],
      ['file', 'file:///etc/hosts'],
    ])('shows a %s address as a plain file name, not a link', (_label, url) => {
      const { container } = render(<TicketContent content={`[Attachment: notes.txt] — ${url}`} />)
      expect(screen.queryByRole('link')).not.toBeInTheDocument()
      expect(container.querySelector('a')).toBeNull()
      expect(screen.getByTestId('attachment-without-link')).toHaveTextContent('notes.txt')
    })

    it('shows an attachment with no address as a plain file name', () => {
      const { container } = render(<TicketContent content="[Attachment: photo.png]" />)
      expect(container.querySelector('a')).toBeNull()
      expect(screen.getByTestId('attachment-without-link')).toHaveTextContent('photo.png')
    })

    it('links the safe attachments and not the unsafe ones in the same message', () => {
      render(
        <TicketContent
          content={'two files\n[Attachment: a.png] — https://acme.slack.com/files/a.png\n[Attachment: b.png] — javascript:alert(1)'}
        />
      )
      expect(screen.getAllByRole('link')).toHaveLength(1)
      expect(screen.getByRole('link', { name: /a\.png/ })).toHaveAttribute('href', 'https://acme.slack.com/files/a.png')
      expect(screen.getByTestId('attachment-without-link')).toHaveTextContent('b.png')
    })
  })
})
