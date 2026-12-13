import { API_SCOPES } from '@/lib/agent/scopes'

/**
 * The single source of truth for the Agent API's OpenAPI description.
 *
 * Every path below actually exists and works. It is served verbatim at two
 * URLs so an agent finds it wherever it looks:
 *   - /openapi.json                 (the conventional root location scanners probe)
 *   - /api/v1/agent/openapi.json    (kept — linked from .well-known/ai-plugin.json
 *                                    and consumed by scripts/generate-api-reference)
 *
 * Every operation path carries a /v1/ prefix so a breaking change to the
 * response shape or an operation's semantics can ship as /v2/ alongside it
 * rather than mutating what a caller already integrated against. The MCP
 * server (POST /api/mcp) is deliberately unversioned here — MCP has its own
 * protocol-version negotiation (the Mcp-Protocol-Version header), and this
 * spec doesn't describe that surface.
 *
 * MCP-native clients (Claude Code, Cursor) should use the MCP server at
 * POST /api/mcp instead; this REST surface exists for tooling that speaks
 * HTTP + OpenAPI, not JSON-RPC.
 *
 * Least-privilege: each operation declares the one scope it needs in its
 * `security` block, drawn from lib/agent/scopes.ts. This requires OpenAPI
 * 3.1.0 — 3.0.x only allows a non-empty scope array against an oauth2 /
 * openIdConnect scheme, and strict validators reject it against a plain
 * bearer scheme. The same scope names are also published as machine-readable
 * RFC 9728 protected-resource metadata at /.well-known/oauth-protected-resource
 * and carried on each MCP tool's `_meta.requiredScope`.
 *
 * `origin` is the absolute base URL the spec advertises in `servers` — passed
 * as the request origin by the route handlers so a self-hosted instance
 * describes itself correctly; the checked-in reference copy
 * (content/docs/reference/api/openapi.json) uses the default.
 */
export function buildAgentOpenApiSpec(origin = 'https://answerloops.com') {
  const scoped = (scope: keyof typeof API_SCOPES) => [{ bearerAuth: [scope] }]

  // Attached to every response below (success and business-logic error alike)
  // — see components.headers' comment for why.
  const rateLimitHeaders = {
    'RateLimit-Limit': { $ref: '#/components/headers/RateLimit-Limit' },
    'RateLimit-Remaining': { $ref: '#/components/headers/RateLimit-Remaining' },
    'RateLimit-Reset': { $ref: '#/components/headers/RateLimit-Reset' },
  }

  return {
    openapi: '3.1.0',
    info: {
      title: 'answerLoops Agent API',
      description:
        'REST API for AI agents and non-MCP frameworks (LangChain, AutoGen, custom bots) to search a knowledge base, read the latest FAQ, list/create tickets, and generate grounded answers — the same pipeline every other answerLoops channel uses. MCP-native clients (Claude Code, Cursor) should use the MCP server at POST /api/mcp instead; this REST surface exists for tooling that speaks HTTP + OpenAPI, not JSON-RPC.',
      version: '1.1.1',
    },
    servers: [{ url: origin }],
    security: [{ bearerAuth: [] }],
    // Machine-readable scope catalogue. Mirrored in the RFC 9728 metadata at
    // /.well-known/oauth-protected-resource (scopes_supported).
    'x-api-scopes': Object.fromEntries(
      Object.entries(API_SCOPES).map(([name, description]) => [name, { description }])
    ),
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          description:
            'Org-scoped API key generated in Settings → API Keys (al_live_ prefix). Shared with the MCP server — the same key authenticates both surfaces. A key carries a set of least-privilege scopes; each operation lists the scope it requires. A key missing a required scope gets 403 with a `WWW-Authenticate: Bearer error="insufficient_scope"` header. Scope catalogue: see the `x-api-scopes` object and /.well-known/oauth-protected-resource.',
        },
      },
      schemas: {
        Error: {
          type: 'object',
          properties: {
            error: {
              type: 'object',
              properties: {
                message: { type: 'string' },
                code: {
                  type: 'string',
                  enum: ['rate_limited', 'deflection_limit_reached', 'call_limit_reached', 'budget_limit_reached', 'trial_limit_reached'],
                  description:
                    'Present on 429 responses; distinguishes the per-minute rate limit (retry after `Retry-After` seconds) from the monthly AI reply quota, the monthly call-attempt quota, the monthly overage budget the workspace owner set, and the trial reply limit. None of the last four clear on retry: they need a plan change, a budget change, or the next billing cycle. Absent on other error statuses.',
                },
              },
              required: ['message'],
            },
          },
          required: ['error'],
        },
        Ticket: {
          type: 'object',
          properties: {
            id: { type: 'integer' },
            content: { type: 'string' },
            category: { type: 'string', nullable: true },
            priority: { type: 'string' },
            status: { type: 'string' },
            ai_summary: { type: 'string', nullable: true },
            created_at: { type: 'string' },
          },
        },
      },
      responses: {
        InsufficientScope: {
          description: 'Valid key, but it lacks the scope this operation requires',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
        },
        PayloadTooLarge: {
          description: 'Request body exceeds the 64 KB cap',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
        },
      },
      // Per draft-ietf-httpapi-ratelimit-headers — every authenticated response
      // (success or business-logic error) carries these, not just a 429, so a
      // well-behaved client can slow down before it gets throttled instead of
      // only finding out after.
      headers: {
        'RateLimit-Limit': { description: "The org's per-minute request ceiling (plan-scaled).", schema: { type: 'integer' } },
        'RateLimit-Remaining': { description: 'Requests left in the current one-minute window.', schema: { type: 'integer' } },
        'RateLimit-Reset': { description: 'Seconds until the current window resets.', schema: { type: 'integer' } },
      },
    },

    paths: {
      '/api/v1/agent/kb/search': {
        get: {
          operationId: 'searchKb',
          summary: "Semantically search the organization's knowledge base",
          description:
            "Search your workspace's knowledge base by meaning with the Agent API. GET /api/v1/agent/kb/search returns matching articles, most relevant first.",
          security: scoped('kb:read'),
          parameters: [
            { name: 'query', in: 'query', required: true, schema: { type: 'string', maxLength: 2000 } },
            { name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 20, default: 5 } },
          ],
          responses: {
            '200': {
              description: 'Matching KB articles, most relevant first',
              headers: rateLimitHeaders,
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      results: {
                        type: 'array',
                        items: {
                          type: 'object',
                          properties: {
                            question: { type: 'string' },
                            answer: { type: 'string' },
                            score: { type: 'number' },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
            '400': { description: 'Missing or invalid query', headers: rateLimitHeaders, content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
            '401': { description: 'Missing/invalid/revoked API key', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
            '403': { $ref: '#/components/responses/InsufficientScope' },
            '429': { description: 'Rate limit exceeded', headers: rateLimitHeaders, content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
          },
        },
      },
      '/api/v1/agent/kb/canaries': {
        get: {
          operationId: 'getCanaries',
          summary: "List the organization's canary questions and each one's latest result",
          description:
            "A canary is a question pinned with the phrases its answer must and must not contain. It is re-checked against the knowledge base after every sync, after an embedding model change, and on request from the dashboard. After changing docs, every canary should be 'passing'.",
          security: scoped('kb:read'),
          responses: {
            '200': {
              description: 'Canary questions with their latest results',
              headers: rateLimitHeaders,
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      summary: {
                        type: 'object',
                        properties: {
                          total: { type: 'integer' },
                          passing: { type: 'integer' },
                          failing: { type: 'integer' },
                          could_not_check: { type: 'integer' },
                          not_checked: { type: 'integer' },
                          edited: { type: 'integer', description: 'Canaries changed since their last check' },
                        },
                      },
                      latest_run: {
                        type: 'object',
                        nullable: true,
                        properties: {
                          trigger: { type: 'string', enum: ['sync', 'embedding_change', 'manual'] },
                          status: { type: 'string', enum: ['running', 'completed', 'skipped', 'failed'] },
                          skip_reason: { type: 'string', nullable: true },
                          total: { type: 'integer' },
                          passed: { type: 'integer' },
                          failed: { type: 'integer' },
                          errored: { type: 'integer' },
                          started_at: { type: 'string', format: 'date-time' },
                          finished_at: { type: 'string', format: 'date-time', nullable: true },
                        },
                      },
                      canaries: {
                        type: 'array',
                        items: {
                          type: 'object',
                          properties: {
                            id: { type: 'integer' },
                            question: { type: 'string' },
                            must_include: { type: 'array', items: { type: 'string' } },
                            must_not_include: { type: 'array', items: { type: 'string' } },
                            note: { type: 'string', nullable: true },
                            status: { type: 'string', enum: ['passing', 'failing', 'could_not_check', 'not_checked', 'edited'] },
                            last_result: {
                              type: 'object',
                              nullable: true,
                              properties: {
                                outcome: { type: 'string', enum: ['pass', 'fail', 'error'] },
                                checked_at: { type: 'string', format: 'date-time' },
                                missing: { type: 'array', items: { type: 'string' }, description: 'Must-include phrases no retrieved article contains' },
                                stale: {
                                  type: 'array',
                                  description: 'Must-not-include phrases still present, with the article holding each',
                                  items: {
                                    type: 'object',
                                    properties: {
                                      phrase: { type: 'string' },
                                      article_id: { type: 'integer' },
                                      article_title: { type: 'string', nullable: true },
                                    },
                                  },
                                },
                                article_ids: { type: 'array', items: { type: 'integer' }, description: 'The articles retrieval returned for the question' },
                              },
                            },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
            '401': { description: 'Missing/invalid/revoked API key', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
            '403': { $ref: '#/components/responses/InsufficientScope' },
          },
        },
      },
      '/api/v1/agent/faq': {
        get: {
          operationId: 'getFaq',
          summary: "Get the organization's most recently published FAQ digest",
          description:
            "Read your workspace's most recently published FAQ digest with the Agent API. GET /api/v1/agent/faq needs an API key with the faq:read scope.",
          security: scoped('faq:read'),
          responses: {
            '200': {
              description: 'Latest FAQ digest, or a message if none has been generated yet',
              headers: rateLimitHeaders,
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      message: { type: 'string', description: 'Present only when no FAQ has been generated for the org yet' },
                      week_start: { type: 'string' },
                      week_end: { type: 'string' },
                      ticket_count: { type: 'integer' },
                      content: { type: 'string' },
                    },
                  },
                },
              },
            },
            '401': { description: 'Missing/invalid/revoked API key', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
            '403': { $ref: '#/components/responses/InsufficientScope' },
          },
        },
      },
      '/api/v1/agent/tickets': {
        get: {
          operationId: 'getTickets',
          summary: 'List support tickets for the organization',
          description:
            "List your workspace's support tickets with the Agent API, most recent first, filtered by status, priority, or category and paged with a cursor.",
          security: scoped('tickets:read'),
          parameters: [
            { name: 'status', in: 'query', required: false, schema: { type: 'string', enum: ['open', 'in_progress', 'resolved', 'closed', 'duplicate'] } },
            { name: 'priority', in: 'query', required: false, schema: { type: 'string', enum: ['critical', 'high', 'medium', 'low'] } },
            { name: 'category', in: 'query', required: false, schema: { type: 'string', enum: ['bug', 'feature_request', 'documentation', 'how_to', 'general_question'] } },
            { name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 20, default: 10 }, description: 'Max results per page' },
            {
              name: 'cursor',
              in: 'query',
              required: false,
              schema: { type: 'string' },
              description: "Opaque value from a previous response's next_cursor. Omit for the first page.",
            },
          ],
          responses: {
            '200': {
              description: 'Most recent tickets first, page-sized to `limit`',
              headers: rateLimitHeaders,
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      tickets: { type: 'array', items: { $ref: '#/components/schemas/Ticket' } },
                      next_cursor: {
                        type: 'string',
                        nullable: true,
                        description: 'Pass as `cursor` to fetch the next page. null once there are no more tickets.',
                      },
                    },
                  },
                },
              },
            },
            '400': { description: 'Invalid filter value or malformed cursor', headers: rateLimitHeaders, content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
            '401': { description: 'Missing/invalid/revoked API key', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
            '403': { $ref: '#/components/responses/InsufficientScope' },
          },
        },
        post: {
          operationId: 'createTicket',
          summary: 'Open a new support ticket on behalf of a user',
          security: scoped('tickets:write'),
          description:
            'Runs through the same AI triage/answer pipeline as every other channel (Discord, Slack, email) — the ticket may get auto-answered if confidence is high, otherwise it queues for human review.',
          parameters: [
            {
              name: 'Idempotency-Key',
              in: 'header',
              required: false,
              schema: { type: 'string', maxLength: 200 },
              description:
                "Retrying with the same key returns the original ticket instead of opening a duplicate. Equivalent to the request body's idempotencyKey field — this header takes precedence when both are sent.",
            },
          ],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    content: { type: 'string', maxLength: 4000, description: "The user's question or issue, verbatim" },
                    authorName: { type: 'string', description: 'Name/identifier of the end user this ticket is on behalf of (optional)' },
                    idempotencyKey: { type: 'string', maxLength: 200, description: 'Optional caller-supplied key — retrying with the same key returns the original ticket instead of opening a duplicate' },
                  },
                  required: ['content'],
                },
              },
            },
          },
          responses: {
            '201': {
              description: 'Ticket created (or the original ticket, if idempotencyKey matched a prior call)',
              headers: rateLimitHeaders,
              content: {
                'application/json': {
                  schema: { type: 'object', properties: { ticket_id: { type: 'integer' }, duplicate: { type: 'boolean' } } },
                },
              },
            },
            '400': { description: 'Missing/invalid content', headers: rateLimitHeaders, content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
            '401': { description: 'Missing/invalid/revoked API key', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
            '403': { $ref: '#/components/responses/InsufficientScope' },
            '413': { $ref: '#/components/responses/PayloadTooLarge' },
          },
        },
      },
      '/api/v1/agent/answers': {
        post: {
          operationId: 'generateAnswer',
          summary: "Generate a grounded answer using the organization's knowledge base, without opening a ticket",
          security: scoped('answers:write'),
          description:
            "Counts against the org's monthly AI reply limit — if the limit is reached, returns 429 instead of generating for free. Only high-confidence generations count toward that limit.",
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { type: 'object', properties: { question: { type: 'string', maxLength: 2000 } }, required: ['question'] },
              },
            },
          },
          responses: {
            '200': {
              description: 'Generated answer with confidence score',
              headers: rateLimitHeaders,
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      answer: { type: 'string' },
                      confidence: { type: 'integer' },
                      answered_fully: { type: 'boolean' },
                      high_confidence: { type: 'boolean' },
                      category: {
                        type: ['string', 'null'],
                        enum: ['bug', 'feature_request', 'documentation', 'how_to', 'general_question', null],
                        description:
                          'What kind of message the question is. For `bug` and `feature_request` no answer is generated: `answer` explains that the team needs to follow up and `high_confidence` is false. Null when the question could not be classified.',
                      },
                    },
                  },
                },
              },
            },
            '400': { description: 'Missing/invalid question', headers: rateLimitHeaders, content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
            '401': { description: 'Missing/invalid/revoked API key', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
            '403': { $ref: '#/components/responses/InsufficientScope' },
            '413': { $ref: '#/components/responses/PayloadTooLarge' },
            '429': { description: 'Rate limit exceeded, monthly AI reply limit reached, or monthly call limit reached — see `error.code`', headers: rateLimitHeaders, content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
          },
        },
      },
    },
  }
}
