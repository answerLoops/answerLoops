import { z } from 'zod'

/**
 * Closed catalog of rich components the widget assistant can show.
 *
 * The model never emits markup or code — it fills in these typed slots, and
 * the widget renders them with prebuilt components. Every schema is
 * length-bounded so a runaway generation can't blow up the layout, and the
 * same schemas run twice: on the server when a tool executes (see
 * genui-tools.ts, which also checks that links and contact values come from the
 * knowledge base) and again on the client before anything is drawn, so a
 * payload only ever draws if it matches a shape the catalog defines.
 */

export const GENUI_TOOL_NAMES = {
  steps: 'show_steps',
  checklist: 'show_checklist',
  keyFacts: 'show_key_facts',
  timeline: 'show_timeline',
  comparison: 'show_comparison',
  codeSnippet: 'show_code_snippet',
  choices: 'show_choices',
  callout: 'show_callout',
  linkCard: 'show_link_card',
  contact: 'show_contact_options',
  followUps: 'show_follow_ups',
} as const

export const stepsSchema = z.object({
  title: z.string().min(1).max(80),
  steps: z
    .array(z.object({ title: z.string().min(1).max(100), detail: z.string().max(300).optional() }))
    .min(2)
    .max(8),
})

/**
 * Things to have in place before starting (requirements, prerequisites), in
 * any order, unlike steps. Each item is one short line of plain text; the
 * visitor can tick items off for themselves, and nothing about that is kept.
 */
export const CHECKLIST_ITEM_MAX_CHARS = 160
export const checklistSchema = z.object({
  title: z.string().trim().min(1).max(80),
  items: z.array(z.string().trim().min(1).max(CHECKLIST_ITEM_MAX_CHARS)).min(2).max(8),
})

/**
 * Two to four important numbers that answer the question, each a short value
 * shown large ("24 hours", "10 GB") with a short label under it ("Response
 * time"). Values must each hold a number; the server also checks every number
 * against the knowledge base and refuses links (see genui-tools.ts).
 *
 * Words are kept short too. With a mouse the facts sit side by side, and a fact
 * is never narrower than its longest word so no word is split; a short longest
 * word means a fact always fits inside the card.
 */
export const KEY_FACT_VALUE_MAX_CHARS = 24
export const KEY_FACT_LABEL_MAX_CHARS = 40
export const KEY_FACT_VALUE_WORD_MAX_CHARS = 14
export const KEY_FACT_LABEL_WORD_MAX_CHARS = 20
// Only ordinary spaces end a word here: a line can't break at a no-break
// space, so words joined by one count as a single word.
const wordsAtMost = (max: number) => (text: string) => text.split(/[ \t\n\r]+/).every((word) => word.length <= max)
export const keyFactsSchema = z.object({
  title: z.string().trim().min(1).max(80).optional(),
  facts: z
    .array(
      z.object({
        value: z.string().trim().min(1).max(KEY_FACT_VALUE_MAX_CHARS).refine(wordsAtMost(KEY_FACT_VALUE_WORD_MAX_CHARS)),
        label: z.string().trim().min(1).max(KEY_FACT_LABEL_MAX_CHARS).refine(wordsAtMost(KEY_FACT_LABEL_WORD_MAX_CHARS)),
      })
    )
    .min(2)
    .max(4),
})

/**
 * Stages something moves through over time (how a request is reviewed, the
 * phases of a trial), in order, unlike steps, which are actions the visitor
 * takes. `current` optionally marks where things stand, as a stage number
 * counted from 1; it must name one of the stages.
 */
export const timelineSchema = z
  .object({
    title: z.string().trim().min(1).max(80),
    stages: z
      .array(z.object({ label: z.string().trim().min(1).max(60), detail: z.string().trim().min(1).max(160) }))
      .min(3)
      .max(6),
    current: z.number().int().min(1).max(6).optional(),
  })
  .refine((t) => t.current === undefined || t.current <= t.stages.length, { path: ['current'] })

/**
 * Two to four options side by side (plans, versions, setups), each with a
 * title, an optional headline value such as a price, and a few short points.
 * `highlighted` optionally marks one option, as a column number counted from 1,
 * with a short label ("Recommended" unless another is given). Plain text only;
 * the server checks every figure against the knowledge base and refuses links.
 */
export const comparisonSchema = z
  .object({
    title: z.string().trim().min(1).max(80).optional(),
    options: z
      .array(
        z.object({
          title: z.string().trim().min(1).max(40),
          value: z.string().trim().min(1).max(24).optional(),
          points: z.array(z.string().trim().min(1).max(80)).min(1).max(6),
        })
      )
      .min(2)
      .max(4),
    highlighted: z.number().int().min(1).max(4).optional(),
    highlightLabel: z.string().trim().min(1).max(24).optional(),
  })
  .refine((c) => c.highlighted === undefined || c.highlighted <= c.options.length, { path: ['highlighted'] })

/**
 * A command, embed snippet or configuration from the knowledge base, shown in
 * a monospace box with a Copy button. The code is displayed as text, never run
 * or read as formatting. The server only lets it through when every line of it
 * is in the knowledge base (see genui-tools.ts).
 */
export const CODE_SNIPPET_MAX_CHARS = 2000
export const codeSnippetSchema = z.object({
  title: z.string().trim().min(1).max(80),
  language: z
    .string()
    .trim()
    .min(1)
    .max(20)
    .regex(/^[A-Za-z0-9+#._-]+$/)
    .optional(),
  code: z
    .string()
    .min(1)
    .max(CODE_SNIPPET_MAX_CHARS)
    .refine((code) => code.trim().length > 0),
})

/**
 * The "Sources" row under a completed reply: up to three published knowledge-
 * base pages, each a plain title and the https address it was imported from.
 * Not a card the assistant chooses: the chat route adds it after the reply
 * when the owner has switched source links on (lib/widget/source-links.ts).
 */
export const SOURCE_LINKS_TOOL_NAME = 'show_sources'
export const SOURCE_LINKS_MAX = 3
export const SOURCE_LINK_TITLE_MAX_CHARS = 80
export const sourceLinksSchema = z.object({
  links: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(SOURCE_LINK_TITLE_MAX_CHARS),
        url: z.string().min(1).max(2000),
      })
    )
    .min(1)
    .max(SOURCE_LINKS_MAX),
})
export type SourceLinksData = z.infer<typeof sourceLinksSchema>

export const choicesSchema = z.object({
  prompt: z.string().min(1).max(160),
  options: z.array(z.object({ label: z.string().min(1).max(60) })).min(2).max(5),
})

/**
 * Two or three suggested next questions, offered after an answer. Each is a
 * short question a visitor might ask; the server keeps only the ones the
 * knowledge base can answer (see lib/widget/follow-ups.ts).
 */
export const FOLLOW_UP_QUESTION_MAX_CHARS = 60
export const followUpsSchema = z.object({
  prompt: z.string().min(1).max(60).optional(),
  questions: z.array(z.object({ label: z.string().min(1).max(FOLLOW_UP_QUESTION_MAX_CHARS) })).min(2).max(3),
})

export const calloutSchema = z.object({
  tone: z.enum(['info', 'warning', 'success']),
  title: z.string().min(1).max(80),
  body: z.string().min(1).max(400),
})

export const linkCardSchema = z.object({
  title: z.string().min(1).max(100),
  description: z.string().max(240).optional(),
  url: z.string().min(1).max(500),
  cta: z.string().max(30).optional(),
})

export const contactSchema = z.object({
  message: z.string().min(1).max(240),
  options: z
    .array(
      z.object({
        kind: z.enum(['email', 'phone', 'url']),
        label: z.string().min(1).max(40),
        value: z.string().min(1).max(200),
      })
    )
    .min(1)
    .max(3),
})

export type StepsData = z.infer<typeof stepsSchema>
export type ChecklistData = z.infer<typeof checklistSchema>
export type KeyFactsData = z.infer<typeof keyFactsSchema>
export type TimelineData = z.infer<typeof timelineSchema>
export type ComparisonData = z.infer<typeof comparisonSchema>
export type CodeSnippetData = z.infer<typeof codeSnippetSchema>
export type ChoicesData = z.infer<typeof choicesSchema>
export type FollowUpsData = z.infer<typeof followUpsSchema>
export type CalloutData = z.infer<typeof calloutSchema>
export type LinkCardData = z.infer<typeof linkCardSchema>
export type ContactData = z.infer<typeof contactSchema>

/**
 * What a genui tool returns to the stream: either the sanitized payload to
 * draw, or `ok: false` meaning "draw nothing" (the model asked for something
 * the guard refused). The renderer only ever draws `data` from a result — never
 * the raw tool-call arguments the model produced.
 */
export type GenuiResult<T> = { ok: true; data: T } | { ok: false }

const EMAIL_PATTERN = /^[^\s@<>"'()]+@[^\s@<>"'()]+\.[^\s@<>"'()]+$/
const PHONE_PATTERN = /^\+?[0-9][0-9\s().-]{5,24}$/

/**
 * Turns a model-supplied URL into an href that is safe to put on an anchor,
 * or null. https only (no http, javascript:, data:, protocol-relative), no
 * embedded credentials. Returned in normalised form so callers compare and
 * render the same string.
 */
export function safeHttpsUrl(raw: string): string | null {
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    return null
  }
  if (url.protocol !== 'https:') return null
  if (url.username || url.password) return null
  return url.toString()
}

/** href for a contact option, or null when the value doesn't fit its kind. */
export function safeContactHref(kind: 'email' | 'phone' | 'url', value: string): string | null {
  const v = value.trim()
  if (kind === 'url') return safeHttpsUrl(v)
  if (kind === 'email') return EMAIL_PATTERN.test(v) ? `mailto:${v}` : null
  return PHONE_PATTERN.test(v) ? `tel:${v.replace(/[^\d+]/g, '')}` : null
}

/** Parses a tool-result string back into a catalog payload, or null. */
export function parseGenuiResult<S extends z.ZodType>(raw: unknown, schema: S): z.infer<S> | null {
  if (typeof raw !== 'string') return null
  let json: unknown
  try {
    json = JSON.parse(raw)
  } catch {
    return null
  }
  if (!json || typeof json !== 'object' || (json as { ok?: unknown }).ok !== true) return null
  const parsed = schema.safeParse((json as { data?: unknown }).data)
  return parsed.success ? parsed.data : null
}
