import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

/**
 * The workflow edits issues that other people wrote, so these checks run its
 * script against a stand-in `gh` and read back what it would have saved.
 */
const root = process.cwd()
const read = (file: string) => readFile(path.join(root, file), 'utf8')
const LINK = '[Star the repo](https://github.com/answerLoops/answerLoops)'

async function script(): Promise<string> {
  const yml = await read('.github/workflows/issue-star-line.yml')
  const block = yml.split('        run: |\n')[1]
  return block.replace(/^ {10}/gm, '')
}

/** Returns the body the script saved, or null when it left the issue alone. */
async function run(body: string): Promise<string | null> {
  const dir = await mkdtemp(path.join(tmpdir(), 'star-line-'))
  try {
    await writeFile(path.join(dir, 'original.md'), body)
    await writeFile(
      path.join(dir, 'gh'),
      '#!/bin/sh\ncase "$*" in\n  *PATCH*) cp new.md saved.md ;;\n  *) cat original.md ;;\nesac\n',
    )
    await chmod(path.join(dir, 'gh'), 0o755)
    execFileSync('bash', ['-c', await script()], {
      cwd: dir,
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, REPO: 'owner/repo', ISSUE: '1' },
    })
    if (!existsSync(path.join(dir, 'saved.md'))) return null
    return await readFile(path.join(dir, 'saved.md'), 'utf8')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

describe('issue star line workflow', () => {
  it('puts the line at the top and keeps the original body', async () => {
    const saved = await run('Something broke.\n')
    expect(saved?.startsWith('> ⭐')).toBe(true)
    expect(saved).toContain(LINK)
    expect(saved?.endsWith('\n\nSomething broke.\n')).toBe(true)
  })

  it('handles an empty body', async () => {
    expect(await run('')).toContain(LINK)
  })

  it('leaves an issue that already has the line', async () => {
    expect(await run(`> ${LINK}\n\nText\n`)).toBeNull()
  })

  it('never executes text from the issue body', async () => {
    const body = '$(touch pwned) `id` ${HOME}\n'
    expect(await run(body)).toContain(body)
  })

  it('runs only for new issues, with issue access and nothing else', async () => {
    const yml = await read('.github/workflows/issue-star-line.yml')
    expect(yml).toContain('types: [opened]')
    expect(yml).toMatch(/^permissions: \{\}$/m)
    expect(yml).toMatch(/permissions:\n {6}issues: write\n\n/)
    expect(yml).not.toMatch(/uses:/)
    expect(yml).not.toContain('github.event.issue.body')
  })

  it('shows the line on every issue form and in the pull request template', async () => {
    for (const form of ['bug_report', 'documentation', 'feature_request', 'integration_request']) {
      expect(await read(`.github/ISSUE_TEMPLATE/${form}.yml`)).toContain(LINK)
    }
    expect(await read('.github/PULL_REQUEST_TEMPLATE.md')).toContain(LINK)
  })
})
