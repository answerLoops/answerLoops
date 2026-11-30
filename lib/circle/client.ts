import { MOCK_EXTERNALS } from '@/lib/mock-mode'

/**
 * Circle.so Admin API v2 client. Circle inbound events arrive as a hand-built
 * automation Workflow "send webhook" action rather than a REST subscription, so
 * the payload shape is not contractual — this client is used to enrich a thin
 * webhook body by fetching the full post or comment by id.
 *
 * Auth: `Authorization: Bearer <token>` where the token is an Admin V2 token
 * from the community's Developers → Tokens page.
 */

// Fixed Circle host: no tenant-supplied host is ever used for these calls.
const CIRCLE_API_BASE = 'https://app.circle.so/api/admin/v2'

export async function circleFetch(token: string, path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers)
  headers.set('Authorization', `Bearer ${token}`)
  headers.set('Accept', 'application/json')
  if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json')
  return fetch(`${CIRCLE_API_BASE}${path}`, { ...init, headers, signal: init.signal ?? AbortSignal.timeout(10_000) })
}

/**
 * The ingest message id for a Circle post or comment. The webhook stores
 * incoming records under it, and the send dispatch returns a posted comment's
 * id in the same form, so the comment is recognised when Circle sends it back.
 */
export function circleMessageId(kind: 'post' | 'comment', id: string): string {
  return `circle-${kind}-${id}`
}

export interface CircleContent {
  id: string
  body: string
  authorId: string
  authorName: string
  /** The author's email when the payload carries one, else null. */
  authorEmail: string | null
  spaceId: string
  /**
   * Post id — for a comment this is the parent post; used as the ticket thread
   * key and where replies go. Empty for a comment whose parent post the record
   * does not name: never the comment's own id, which would send replies to an
   * unrelated post.
   */
  postId: string
  url: string | null
}

/** Circle post/comment `body` can be a plain string or `{ body: string }`. */
function readBody(raw: unknown): string {
  if (typeof raw === 'string') return raw
  if (raw && typeof raw === 'object' && typeof (raw as { body?: unknown }).body === 'string') {
    return (raw as { body: string }).body
  }
  return ''
}

interface CirclePostShape {
  id?: number | string
  name?: string
  body?: unknown
  url?: string
  space_id?: number | string
  user_id?: number | string
  user_name?: string
  user_email?: string
  post_id?: number | string
  postId?: number | string
  parent_post_id?: number | string
}

/** The parent post a comment record names, under any of the keys Circle payloads use for it. */
function parentPostId(raw: CirclePostShape): string {
  const parent = raw.post_id ?? raw.postId ?? raw.parent_post_id
  return parent != null && String(parent).trim() !== '' ? String(parent) : ''
}

/** Normalise a post or comment object (from the webhook payload OR the API) into CircleContent. */
export function normalizeCircleContent(raw: CirclePostShape, kind: 'post' | 'comment'): CircleContent | null {
  if (raw.id == null) return null
  const id = String(raw.id)
  return {
    id,
    body: [raw.name, readBody(raw.body)].filter(Boolean).join('\n\n').trim(),
    authorId: raw.user_id != null ? String(raw.user_id) : '',
    authorName: raw.user_name ?? 'Circle member',
    authorEmail: typeof raw.user_email === 'string' && raw.user_email.trim() ? raw.user_email.trim() : null,
    spaceId: raw.space_id != null ? String(raw.space_id) : '',
    postId: kind === 'comment' ? parentPostId(raw) : id,
    url: raw.url ?? null,
  }
}

/**
 * The outcome of looking up a post or comment in Circle's Admin API. Never
 * throws: a timeout or network failure is `unreachable`, a refused request
 * carries its status, and a body that isn't a record is `invalid`. `off`
 * means lookups are disabled (MOCK_EXTERNALS).
 */
export type CircleLookup =
  | { ok: true; record: CirclePostShape }
  | { ok: false; reason: 'off' | 'unreachable' | 'invalid' }
  | { ok: false; reason: 'status'; status: number }

export async function fetchCircleRecord(token: string, kind: 'post' | 'comment', id: string): Promise<CircleLookup> {
  if (MOCK_EXTERNALS) return { ok: false, reason: 'off' }
  let res: Response
  try {
    res = await circleFetch(token, `/${kind === 'comment' ? 'comments' : 'posts'}/${encodeURIComponent(id)}`)
  } catch {
    return { ok: false, reason: 'unreachable' }
  }
  if (!res.ok) return { ok: false, reason: 'status', status: res.status }
  try {
    const record: unknown = await res.json()
    if (!record || typeof record !== 'object' || Array.isArray(record)) return { ok: false, reason: 'invalid' }
    return { ok: true, record: record as CirclePostShape }
  } catch {
    return { ok: false, reason: 'invalid' }
  }
}
