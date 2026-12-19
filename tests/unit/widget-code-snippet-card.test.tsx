// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { CodeSnippetCard } from '@/app/widget/[widgetToken]/genui-cards'
import { COPY_CONFIRM_MS } from '@/app/widget/[widgetToken]/copy-reply'
import { CODE_SNIPPET_MAX_CHARS, GENUI_TOOL_NAMES, codeSnippetSchema, parseGenuiResult } from '@/lib/widget/genui'
import { buildGenuiTools } from '@/lib/widget/genui-tools'
import { buildWidgetInstructions } from '@/lib/widget/instructions'

/**
 * The code snippet card (#658): its shape (a title, an optional one-word
 * language label, and up to 2,000 characters of code), the server check that
 * every line of the code is in the knowledge base, the card (code shown as
 * text, scrolling inside its own box, a Copy button that copies the exact code,
 * reads "Copied", resets, works with the keyboard and is announced), and the
 * assistant guidance.
 */

const EMBED = '<script src="https://cdn.acme.test/widget.js"\n  data-token="<your-widget-token>"></script>'
const data = { title: 'Embed the widget', language: 'html', code: EMBED }

describe('codeSnippetSchema', () => {
  it('takes a title, code and an optional one-word language label', () => {
    expect(codeSnippetSchema.safeParse(data).success).toBe(true)
    expect(codeSnippetSchema.safeParse({ title: 'Install', code: 'npm install acme' }).success).toBe(true)
    expect(codeSnippetSchema.safeParse({ ...data, language: 'c++' }).success).toBe(true)
  })

  it('refuses empty or blank code, code over the limit, a blank title, or a language label that is not one word', () => {
    expect(codeSnippetSchema.safeParse({ ...data, code: '' }).success).toBe(false)
    expect(codeSnippetSchema.safeParse({ ...data, code: ' \n\t ' }).success).toBe(false)
    expect(codeSnippetSchema.safeParse({ ...data, code: 'x'.repeat(CODE_SNIPPET_MAX_CHARS) }).success).toBe(true)
    expect(codeSnippetSchema.safeParse({ ...data, code: 'x'.repeat(CODE_SNIPPET_MAX_CHARS + 1) }).success).toBe(false)
    expect(codeSnippetSchema.safeParse({ ...data, title: ' ' }).success).toBe(false)
    expect(codeSnippetSchema.safeParse({ ...data, language: 'shell script' }).success).toBe(false)
    expect(codeSnippetSchema.safeParse({ ...data, language: '<b>' }).success).toBe(false)
  })

  it('draws nothing from a result that is refused or the wrong shape', () => {
    expect(parseGenuiResult(JSON.stringify({ ok: true, data }), codeSnippetSchema)).toEqual(data)
    expect(parseGenuiResult(JSON.stringify({ ok: false }), codeSnippetSchema)).toBeNull()
    expect(parseGenuiResult(JSON.stringify({ ok: true, data: { title: 't', code: '' } }), codeSnippetSchema)).toBeNull()
  })
})

describe('show_code_snippet', () => {
  const KB = [
    'To embed the widget, paste this before the closing body tag:',
    '<script src="https://cdn.acme.test/widget.js" data-token="<your-widget-token>"></script>',
    'To install the CLI, run npm install -g acme-cli and then acme login.',
    'Then set ACME_TOKEN=<your-token> in your shell.',
  ].join('\n')
  type Exec = (input: unknown) => Promise<unknown>
  const run = (input: unknown, kb = KB) =>
    (buildGenuiTools(kb) as unknown as Record<string, { execute: Exec }>)[GENUI_TOOL_NAMES.codeSnippet].execute(input)

  it('draws code whose every line is in the knowledge base, however it is indented or wrapped', async () => {
    expect(await run(data)).toEqual({ ok: true, data })
    expect(await run({ title: 'Install the CLI', language: 'bash', code: 'npm install -g acme-cli\nacme login' })).toMatchObject({ ok: true })
    expect(await run({ title: 'Install the CLI', code: '    npm   install -g acme-cli\n\n' })).toMatchObject({ ok: true })
  })

  it('refuses code with any line the knowledge base does not contain, even when the other lines are there', async () => {
    expect(await run({ title: 'Install the CLI', code: 'npm install -g acme-cli\nacme login --force' })).toEqual({ ok: false })
    expect(await run({ title: 'Install the CLI', code: 'npm install -g acme-cli\nrm -rf ~/.acme' })).toEqual({ ok: false })
    expect(await run({ title: 'Install', code: 'yarn add acme-cli' })).toEqual({ ok: false })
  })

  it('compares code exactly, so a change of case or a symbol is a different line', async () => {
    expect(await run({ title: 'Install', code: 'NPM INSTALL -G ACME-CLI' })).toEqual({ ok: false })
    expect(await run({ title: 'Install', code: 'npm install -g acme-cli;' })).toEqual({ ok: false })
    expect(await run({ title: 'Token', code: 'set ACME_TOKEN=<your-token>' })).toMatchObject({ ok: true })
    expect(await run({ title: 'Token', code: 'set acme_token=<your-token>' })).toEqual({ ok: false })
  })

  it('refuses a title or label with a link in it, or a title with a figure that is not in the knowledge base', async () => {
    expect(await run({ ...data, title: 'See https://acme.test/docs' })).toEqual({ ok: false })
    expect(await run({ ...data, title: 'Embed in 2 minutes' })).toEqual({ ok: false })
  })

  it('tells the assistant to copy code word for word and never write its own', () => {
    const description = (buildGenuiTools(KB) as unknown as Record<string, { description: string }>)[GENUI_TOOL_NAMES.codeSnippet].description
    expect(description).toMatch(/taken word for word from the knowledge base context/)
    expect(description).toMatch(/never write, change or combine code of your own/)
    expect(description).toMatch(/every line must appear in the knowledge base or the card is discarded/)
    expect(description).toMatch(/at most one component per reply/)
  })

  it('is described in the assistant guidance beside the other cards', () => {
    const text = buildWidgetInstructions({ orgName: 'Acme', answerScope: 'general', contextBlock: '', guidance: null })
    expect(text).toContain('show_code_snippet for a command, embed snippet or configuration copied word for word from the knowledge base')
  })
})

describe('CodeSnippetCard', () => {
  let writeText: ReturnType<typeof vi.fn>

  beforeEach(() => {
    writeText = vi.fn().mockResolvedValue(undefined)
  })
  /** userEvent.setup() installs its own clipboard, so the mock goes in after it. */
  function setupUser(options?: Parameters<typeof userEvent.setup>[0]) {
    const user = userEvent.setup(options)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    return user
  }
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('shows the title, language label and code as plain text in a box that scrolls on its own', () => {
    render(<CodeSnippetCard data={data} />)
    expect(screen.getByRole('region', { name: 'Embed the widget' })).toBeTruthy()
    expect(screen.getByText('html')).toBeTruthy()
    const box = screen.getByRole('region', { name: 'Embed the widget, code' })
    const pre = box.querySelector('pre')!
    expect(pre.textContent).toBe(EMBED)
    // Shown as text: the markup in the code is not turned into elements or links.
    expect(pre.querySelector('script, a')).toBeNull()
    expect(pre.className).toContain('whitespace-pre')
    expect(box.className).toContain('overflow-auto')
    // Focusable, so a keyboard can scroll a long line into view.
    expect(box.getAttribute('tabindex')).toBe('0')
  })

  it('leaves out the language label when there is none', () => {
    render(<CodeSnippetCard data={{ title: 'Install', code: 'npm install acme' }} />)
    expect(screen.queryByText('html')).toBeNull()
  })

  it('copies the exact code, reads "Copied", announces it, and goes back to "Copy"', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    render(<CodeSnippetCard data={data} />)
    const button = screen.getByRole('button', { name: 'Copy code' })
    expect(button.textContent).toBe('Copy')
    await setupUser({ advanceTimers: vi.advanceTimersByTime }).click(button)
    expect(writeText).toHaveBeenCalledWith(EMBED)
    expect(button.textContent).toBe('Copied')
    expect(screen.getByText('Code copied').getAttribute('aria-live')).toBe('polite')
    await act(async () => {
      vi.advanceTimersByTime(COPY_CONFIRM_MS)
    })
    expect(button.textContent).toBe('Copy')
    expect(screen.queryByText('Code copied')).toBeNull()
  })

  it('copies the code exactly as shown, keeping its indentation and line breaks', async () => {
    const code = '  server:\n    port: 8080\n'
    render(<CodeSnippetCard data={{ title: 'Config', language: 'yaml', code }} />)
    await setupUser().click(screen.getByRole('button', { name: 'Copy code' }))
    expect(writeText).toHaveBeenCalledWith(code)
  })

  it('works with the keyboard: Tab to Copy, Enter to copy', async () => {
    render(<CodeSnippetCard data={data} />)
    const user = setupUser()
    await user.tab()
    expect(screen.getByRole('button', { name: 'Copy code' })).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(writeText).toHaveBeenCalledWith(EMBED)
    expect(screen.getByRole('button', { name: 'Copy code' }).textContent).toBe('Copied')
    await user.tab()
    expect(screen.getByRole('region', { name: 'Embed the widget, code' })).toHaveFocus()
  })

  it('says so when copying is not possible', async () => {
    writeText.mockRejectedValue(new Error('blocked'))
    document.execCommand = vi.fn().mockReturnValue(false)
    render(<CodeSnippetCard data={data} />)
    await setupUser().click(screen.getByRole('button', { name: 'Copy code' }))
    expect(screen.getByRole('button', { name: 'Copy code' }).textContent).toBe("Couldn't copy")
    expect(screen.getByText("Couldn't copy the code")).toBeTruthy()
  })

  it('uses the brand color for the Copy button and a clear focus ring, with a comfortable tap target', () => {
    render(<CodeSnippetCard data={data} />)
    const button = screen.getByRole('button', { name: 'Copy code' })
    expect(button.className).toContain('text-brand-link')
    expect(button.className).toContain('bg-brand-50')
    expect(button.className).toContain('focus-visible:ring-brand-focus')
    expect(button.className).toContain('min-h-11')
  })

  it('keeps the title readable: the label and Copy wrap onto their own line rather than squeezing it', () => {
    render(<CodeSnippetCard data={{ ...data, language: 'x'.repeat(20) }} />)
    const header = screen.getByRole('heading').parentElement!
    expect(header.className).toContain('min-w-32')
    expect(header.parentElement!.className).toContain('flex-wrap')
    expect(screen.getByText('x'.repeat(20)).className).toContain('break-all')
    // The button keeps one width whether it reads Copy, Copied or Couldn't copy.
    expect(screen.getByRole('button', { name: 'Copy code' }).className).toContain('min-w-24')
  })

  it('wraps a long title instead of cutting it off', () => {
    render(<CodeSnippetCard data={{ ...data, title: 'T'.repeat(80) }} />)
    const title = screen.getByRole('heading', { name: 'T'.repeat(80) })
    expect(title.className).toContain('break-words')
    expect(title.className).toContain('min-w-0')
  })
})
