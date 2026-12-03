// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { TicketContent } from '@/components/tickets/ticket-content'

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

  it('keeps non-GitHub messages as plain text', () => {
    render(
      <TicketContent
        sourcePlatform="slack"
        content="**This should remain literal Markdown**"
      />
    )

    expect(screen.getByText('**This should remain literal Markdown**')).toBeInTheDocument()
    expect(screen.queryByText('This should remain literal Markdown')).not.toBeInTheDocument()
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
