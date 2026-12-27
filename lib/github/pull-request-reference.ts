export type PullRequestRelationship = 'fixes' | 'mentions'

export interface GithubPullReference {
  owner: string
  repo: string
  number: number
}

export function githubPullUrl({ owner, repo, number }: GithubPullReference) {
  return `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pull/${number}`
}

export function referencedGithubIssues(body: string, repository: GithubPullReference) {
  const clean = body
    .replace(/<!--[^]*?-->/g, ' ')
    .replace(/^[ \t]*(`{3,}|~{3,})[^\n]*\n[^]*?^[ \t]*\1[ \t]*$/gm, ' ')
    .replace(/`[^`\n]*`/g, ' ')
  const references = new Map<number, PullRequestRelationship>()
  const tokens = /(?:https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/issues\/|(?<![\w/#])(?:([\w.-]+)\/([\w.-]+))?#)([1-9]\d*)(?![\w/-])/gi

  for (const match of clean.matchAll(tokens)) {
    const [, urlOwner, urlRepo, shortOwner, shortRepo, digits] = match
    const owner = urlOwner ?? shortOwner ?? repository.owner
    const repo = urlRepo ?? shortRepo ?? repository.repo
    if (owner.toLowerCase() !== repository.owner.toLowerCase() || repo.toLowerCase() !== repository.repo.toLowerCase()) continue

    const number = Number(digits)
    if (!Number.isSafeInteger(number) || number > 2147483647 || number === repository.number) continue

    const preceding = clean.slice(Math.max(0, match.index - 24), match.index)
    const fixes = /\b(?:close[sd]?|fix(?:es|ed)?|resolve[sd]?):?\s*$/i.test(preceding)
    if (fixes || !references.has(number)) references.set(number, fixes ? 'fixes' : 'mentions')
  }
  return references
}

type PullCommentKind = 'issuecomment' | 'discussion_r'

export function githubPullCommentSource(
  { owner, repo, number }: GithubPullReference,
  kind: PullCommentKind,
  id: number,
) {
  return `github-pr-comment:${owner}/${repo}#${number}:${kind}:${id}`
}

export function githubPullCommentLink(source: string | null) {
  const match = source?.match(/^github-pr-comment:([\w.-]+)\/([\w.-]+)#([1-9]\d*):(issuecomment|discussion_r):([1-9]\d*)$/)
  if (!match) return null
  const [, owner, repo, number, kind, id] = match
  const anchor = kind === 'issuecomment' ? `issuecomment-${id}` : `discussion_r${id}`
  return { number: Number(number), url: `${githubPullUrl({ owner, repo, number: Number(number) })}#${anchor}` }
}
