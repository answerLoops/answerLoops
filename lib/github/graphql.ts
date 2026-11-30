import type { Octokit } from '@octokit/rest'

// @octokit/rest has no bundled GraphQL plugin, so we grab the installation
// token off the same authenticated client and hit the GraphQL endpoint
// directly rather than pulling in another dependency for one query.
export async function githubGraphql<T>(
  octokit: Octokit,
  query: string,
  variables: Record<string, unknown>
): Promise<T> {
  const { token } = await (octokit.auth as (opts: { type: string }) => Promise<{ token: string }>)({ type: 'installation' })

  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/vnd.github+json',
    },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(20_000),
  })

  const body = (await res.json()) as { data: T; errors?: Array<{ message: string }> }
  if (!res.ok || body.errors?.length) {
    throw new Error(body.errors?.map((e) => e.message).join('; ') ?? `GitHub GraphQL request failed: ${res.status}`)
  }
  return body.data
}
