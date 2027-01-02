import { describe, it, expect } from 'vitest'
import fs from 'fs'

// Every stored vector records the model that actually produced it, and
// similarity search only compares vectors from the workspace's pinned model.
// Without both, a model change mixes two vector spaces in one score and
// search quietly returns poor matches.

const read = (f: string) => fs.readFileSync(f, 'utf-8')

describe('stored vectors record the model that made them', () => {
  it.each([
    'app/api/kb/upload/route.ts', 'lib/notion/kb-sync.ts',
    'lib/github/kb-sync.ts', 'lib/actions/kb.ts', 'lib/ingest/pipeline.ts',
  ])('%s uses embedTextWithModel and no longer stamps EMBEDDING_MODEL', (f) => {
    const s = read(f)
    expect(s).toContain('embedTextWithModel(')
    expect(s).not.toMatch(/model:\s*EMBEDDING_MODEL|saveEmbedding\([^)]*EMBEDDING_MODEL/)
  })

  it('lib/ingest/url.ts stores the model that embedInBatches reports with each page', () => {
    const s = read('lib/ingest/url.ts')
    expect(s).toContain('embedInBatches(')
    expect(s).toContain('model: embedded!.model')
    expect(s).not.toMatch(/model:\s*EMBEDDING_MODEL/)
  })

  it('lib/github/kb-sync.ts stamps all three of its write sites', () => {
    expect(read('lib/github/kb-sync.ts').match(/embedTextWithModel\(/g)?.length).toBe(3)
  })
})

describe('rewriting a vector discards anything the re-embed job staged for that row', () => {
  // Otherwise an article edited after staging (its text changed, vector
  // rewritten) gets the stale staged vector copied over it at the switch.
  const fnBody = (src: string, name: string) => {
    const start = src.indexOf(`export async function ${name}`)
    return src.slice(start, src.indexOf('\n}\n', start))
  }

  it.each(['createArticle', 'upsertArticleFromSource'])('kb.ts %s clears the staged columns when it updates a row', (name) => {
    const body = fnBody(read('lib/db/queries/kb.ts'), name)
    expect(body).toMatch(/embeddingNext: null/)
    expect(body).toMatch(/embeddingVecNext: null/)
    expect(body).toMatch(/modelNext: null/)
  })

  it('saveEmbedding clears the staged ticket vector on conflict', () => {
    const body = fnBody(read('lib/db/queries/embeddings.ts'), 'saveEmbedding')
    const set = body.slice(body.indexOf('onConflictDoUpdate'))
    expect(set).toMatch(/vectorNext: null/)
    expect(set).toMatch(/modelNext: null/)
  })
})

describe('search only compares vectors on the workspace pin', () => {
  it('searchArticles filters kb_articles.model by the org pin', () => {
    const s = read('lib/db/queries/kb.ts')
    const body = (start: string) => {
      const fn = s.slice(s.indexOf(start))
      return fn.slice(0, fn.indexOf('\n}\n'))
    }
    // The filter is shared with setup's readiness check, so it has a function of its own.
    expect(body('export async function searchArticles')).toContain('...answerableArticle(orgId)')
    expect(body('export function answerableArticle')).toMatch(/kbArticles\.model[\s\S]*embedding_model_in_use/)
  })

  it('getCandidateVectors filters ticket_embeddings.model by the org pin', () => {
    const s = read('lib/db/queries/embeddings.ts')
    const fn = s.slice(s.indexOf('export async function getCandidateVectors'))
    expect(fn.slice(0, fn.indexOf('\n}\n'))).toMatch(/ticketEmbeddings\.model[\s\S]*embedding_model_in_use/)
  })

  it('the widget query cache key includes the model', () => {
    expect(read('lib/widget/embed-cache.ts')).toMatch(/keyFor\(orgId, [a-zA-Z]+, query\)/)
  })
})

describe('the KB review queue (kb_review_items) follows the same model rules', () => {
  // Its question vectors are compared with each other to merge duplicate
  // unseen questions, so they carry a model and only same-model rows meet.
  const recordFn = () => {
    const s = read('lib/db/queries/kb-review.ts')
    const start = s.indexOf('export async function recordReviewItem')
    return s.slice(start, s.indexOf('\n}\n', start))
  }

  it('the duplicate check only compares rows on the workspace pin', () => {
    expect(recordFn()).toMatch(/kbReviewItems\.model[\s\S]*embedding_model_in_use/)
  })

  it('a new review item is stamped with the workspace pin', () => {
    const insert = recordFn().slice(recordFn().indexOf('INSERT INTO kb_review_items'))
    expect(insert).toMatch(/\(SELECT embedding_model_in_use FROM orgs WHERE id = \$\{orgId\}\)/)
  })

  it('approving a review item stamps the article with the model that made its vector', () => {
    const s = read('app/api/kb/review/[id]/route.ts')
    expect(s).toContain('embedTextWithModel(')
    expect(s).not.toMatch(/model: EMBEDDING_MODEL/)
  })

  it('capturing an unanswered question no longer takes a purpose', () => {
    expect(read('lib/kb/review-capture.ts')).not.toMatch(/ModelPurpose|purpose/)
    expect(read('lib/ai/agent.ts')).not.toMatch(/\bpurpose,/)
  })
})
