import { createTool } from '@mastra/core/tools'
import {
  GENUI_TOOL_NAMES,
  calloutSchema,
  checklistSchema,
  keyFactsSchema,
  timelineSchema,
  comparisonSchema,
  codeSnippetSchema,
  tableSchema,
  diagramSchema,
  choicesSchema,
  contactSchema,
  followUpsSchema,
  linkCardSchema,
  safeContactHref,
  safeHttpsUrl,
  stepsSchema,
  type GenuiResult,
} from '@/lib/widget/genui'
import { figuresGrounded, figuresIn, knowledgeBaseFigures } from '@/lib/widget/figures'

/**
 * Mastra tools behind the widget's rich components.
 *
 * Each tool is display-only: it has no side effects and reaches no external
 * system. What it does is the server half of the safety story — the model
 * proposes a component, and `execute` decides what actually reaches the
 * visitor. Links and contact details are only allowed through when they appear
 * verbatim in the knowledge-base context this answer was grounded in, so the
 * model can't invent a URL, email or phone number and present it in an
 * official-looking card. Figures in a card's text (prices, counts, limits,
 * percentages) must appear in that context too (lib/widget/figures.ts); a card
 * with one that does not is refused, and the text answer still stands. The
 * client renders the *result*, not the arguments.
 */

const normalise = (s: string) => s.toLowerCase().replace(/\/+$/, '')
const digitsOnly = (s: string) => s.replace(/\D/g, '')

/** Whether a URL, email, phone number or figures are present in the grounded KB text. */
const collapseSpace = (s: string) => s.replace(/\s+/g, ' ').trim()

function makeGroundingCheck(groundedText: string) {
  const haystack = normalise(groundedText)
  const haystackDigits = digitsOnly(groundedText)
  let kbFigures: Set<string> | null = null
  let kbCode: string | null = null
  return {
    /** Whether every figure in these card texts is in the knowledge base. Text without figures passes. */
    figures(values: readonly (string | undefined)[]): boolean {
      kbFigures ??= knowledgeBaseFigures(groundedText)
      return figuresGrounded(values.filter((v): v is string => typeof v === 'string'), kbFigures)
    },
    url(url: string): boolean {
      return haystack.includes(normalise(url))
    },
    email(email: string): boolean {
      return haystack.includes(email.trim().toLowerCase())
    },
    phone(phone: string): boolean {
      const d = digitsOnly(phone)
      return d.length >= 6 && haystackDigits.includes(d)
    },
    /**
     * Whether every non-empty line of `code` is in the knowledge base, word for
     * word. Runs of spaces, tabs and line breaks count as one space on both
     * sides, so indentation and wrapping do not matter; letters, symbols and
     * case do.
     */
    code(code: string): boolean {
      kbCode ??= collapseSpace(groundedText)
      const lines = code.split('\n').map(collapseSpace).filter((line) => line !== '')
      return lines.length > 0 && lines.every((line) => kbCode!.includes(line))
    },
  }
}

const ok = <T>(data: T): GenuiResult<T> => ({ ok: true, data })
const refused: GenuiResult<never> = { ok: false }

const USAGE = `Use at most one component per reply, only when it is clearly clearer than plain text, and keep any accompanying text to a sentence or two.`
// A web address or email in text that is meant to be plain.
const LINK_LIKE = /\bhttps?:\/\/|\bwww\.|[^\s@]+@[^\s@]+\.[a-z]{2,}/i

// Every card with text: figures in it must come from the knowledge base.
const FIGURES = `Any number in the card (a price, count, limit, percentage or duration) must appear in the knowledge base context; a card with any other number is discarded.`

export interface GenuiToolOptions {
  /**
   * Present only when follow-up suggestions are available for this workspace:
   * without it the show_follow_ups tool does not exist, so the assistant cannot
   * call it. `ground` keeps the suggestions the knowledge base can answer
   * (lib/widget/follow-ups.ts) and returns none when fewer than two qualify.
   */
  followUps?: { ground: (labels: string[]) => Promise<string[]> }
}

/**
 * @param groundedText the knowledge-base context block the answer is built
 *   from — the only source links and contact details may come from. Pass a
 *   function when the context can grow during the turn (the model's own
 *   searches add articles); it is read again on every card call, so a link
 *   from an article found mid-turn is allowed and nothing else is.
 */
export function buildGenuiTools(groundedText: string | (() => string), options: GenuiToolOptions = {}) {
  const grounding = () => makeGroundingCheck(typeof groundedText === 'function' ? groundedText() : groundedText)
  const followUps = options.followUps

  return {
    [GENUI_TOOL_NAMES.steps]: createTool({
      id: GENUI_TOOL_NAMES.steps,
      description: `Show a numbered step-by-step guide card (setup, how-to, troubleshooting sequence). ${FIGURES} ${USAGE}`,
      inputSchema: stepsSchema,
      execute: async (input) => {
        const parsed = stepsSchema.parse(input)
        const text = [parsed.title, ...parsed.steps.flatMap((s) => [s.title, s.detail])]
        return grounding().figures(text) ? ok(parsed) : refused
      },
    }),

    [GENUI_TOOL_NAMES.checklist]: createTool({
      id: GENUI_TOOL_NAMES.checklist,
      description: `Show a checklist card of 2-8 things to have in place before starting: requirements, prerequisites or a before-you-start list, in any order. Use show_steps instead for actions to do one after another. Each item is one short plain-text line taken from the knowledge base context, with no links. The visitor can tick items off for themselves. ${FIGURES} ${USAGE}`,
      inputSchema: checklistSchema,
      execute: async (input) => {
        const parsed = checklistSchema.parse(input)
        const text = [parsed.title, ...parsed.items]
        // Plain text only: an item with a link in it is not drawn at all.
        if (text.some((t) => LINK_LIKE.test(t))) return refused
        return grounding().figures(text) ? ok(parsed) : refused
      },
    }),

    [GENUI_TOOL_NAMES.keyFacts]: createTool({
      id: GENUI_TOOL_NAMES.keyFacts,
      description: `Show a key facts card when the knowledge base context states two to four concrete numbers that answer the question, such as limits, response times, sizes or counts. Each fact is a short value with a number in it (for example "24 hours", "10 GB", "5 seats") and a short label (for example "Response time"). Do not use it for a single number (say that in text) or to compare options side by side. Plain text only, with no links. ${FIGURES} ${USAGE}`,
      inputSchema: keyFactsSchema,
      execute: async (input) => {
        const parsed = keyFactsSchema.parse(input)
        const text = [parsed.title ?? '', ...parsed.facts.flatMap((f) => [f.value, f.label])]
        // Plain text only: a fact with a link in it is not drawn at all.
        if (text.some((t) => LINK_LIKE.test(t))) return refused
        // Every value is a number from the knowledge base, never just words.
        if (parsed.facts.some((f) => figuresIn(f.value).length === 0)) return refused
        return grounding().figures(text) ? ok(parsed) : refused
      },
    }),

    [GENUI_TOOL_NAMES.timeline]: createTool({
      id: GENUI_TOOL_NAMES.timeline,
      description: `Show a timeline card of 3-6 stages that happen over time, in order: how a process works, review stages, trial or onboarding phases. Use show_steps instead for actions the visitor takes one after another. Each stage has a short label and a one-line description taken from the knowledge base context, in plain text with no links. Never add a date or duration the knowledge base does not state. Set current (the stage number, counting from 1) only when the knowledge base or the visitor's own message makes clear which stage they are at. ${FIGURES} ${USAGE}`,
      inputSchema: timelineSchema,
      execute: async (input) => {
        const parsed = timelineSchema.parse(input)
        const text = [parsed.title, ...parsed.stages.flatMap((s) => [s.label, s.detail])]
        // Plain text only: a stage with a link in it is not drawn at all.
        if (text.some((t) => LINK_LIKE.test(t))) return refused
        return grounding().figures(text) ? ok(parsed) : refused
      },
    }),

    [GENUI_TOOL_NAMES.comparison]: createTool({
      id: GENUI_TOOL_NAMES.comparison,
      description: `Show a comparison card when the visitor is weighing two to four options (plans, versions or setups) and the knowledge base context describes each of them. Each option has a short title, an optional short headline value such as a price, and one to six short points. Do not use it for a single option, or when the knowledge base does not cover every option. Set highlighted (the option number, counting from 1) only when the knowledge base recommends one option or the visitor's needs clearly point to it, with an optional short highlightLabel such as "Recommended". Plain text only, with no links. ${FIGURES} ${USAGE}`,
      inputSchema: comparisonSchema,
      execute: async (input) => {
        const parsed = comparisonSchema.parse(input)
        const text = [
          parsed.title ?? '',
          parsed.highlightLabel ?? '',
          ...parsed.options.flatMap((o) => [o.title, o.value ?? '', ...o.points]),
        ]
        // Plain text only: an option with a link in it is not drawn at all.
        if (text.some((t) => LINK_LIKE.test(t))) return refused
        return grounding().figures(text) ? ok(parsed) : refused
      },
    }),

    [GENUI_TOOL_NAMES.codeSnippet]: createTool({
      id: GENUI_TOOL_NAMES.codeSnippet,
      description: `Show a code card with a Copy button for a command, an embed snippet or a configuration line taken word for word from the knowledge base context. Copy the code exactly; never write, change or combine code of your own, and every line must appear in the knowledge base or the card is discarded. Give it a short plain-text title and, if useful, a one-word language label such as bash, html or json. ${FIGURES} ${USAGE}`,
      inputSchema: codeSnippetSchema,
      execute: async (input) => {
        const parsed = codeSnippetSchema.parse(input)
        const labels = [parsed.title, parsed.language ?? '']
        // The title and label are plain text: one with a link in it is not drawn.
        if (labels.some((t) => LINK_LIKE.test(t))) return refused
        const grounded = grounding()
        return grounded.code(parsed.code) && grounded.figures(labels) ? ok(parsed) : refused
      },
    }),

    [GENUI_TOOL_NAMES.table]: createTool({
      id: GENUI_TOOL_NAMES.table,
      description: `Show a table card when the answer is a list of items that each have the same two to four short attributes, such as integrations by category, limits by plan or settings with what they do, and the visitor asks for a table, chart or overview or the list has more than three items. Give two to four short column headings and one to ten rows, each with exactly one short cell per column, all taken from the knowledge base context. Use show_comparison instead when the visitor is weighing two to four options. Never write a table in Markdown; use this card, or a short list, instead. Plain text only, with no links. ${FIGURES} ${USAGE}`,
      inputSchema: tableSchema,
      execute: async (input) => {
        const parsed = tableSchema.parse(input)
        const text = [parsed.title ?? '', ...parsed.columns, ...parsed.rows.flat()]
        // Plain text only: a table with a link in it is not drawn at all.
        if (text.some((t) => LINK_LIKE.test(t))) return refused
        return grounding().figures(text) ? ok(parsed) : refused
      },
    }),

    [GENUI_TOOL_NAMES.diagram]: createTool({
      id: GENUI_TOOL_NAMES.diagram,
      description: `Show a diagram card (a small flowchart of boxes joined by arrows) when the visitor asks for a diagram, chart, flowchart or map of how something works or how its parts connect, and the knowledge base context describes those parts and how they relate. Give a short title, two to twelve boxes (each with a short id of letters, digits, - or _, and a short plain-word label), and up to sixteen arrows from one box id to another, each with an optional short label. Every box needs at least one arrow. Set direction to "right" only for a short chain of up to four boxes, otherwise leave it out and the diagram reads top to bottom. Labels are plain words: no double quotes, backticks, angle brackets, # or line breaks, or the card is discarded. Only show parts and connections the knowledge base states; never invent them. Never write diagram code such as Mermaid in your reply; use this card instead. ${FIGURES} ${USAGE}`,
      inputSchema: diagramSchema,
      execute: async (input) => {
        const parsed = diagramSchema.parse(input)
        const text = [parsed.title, ...parsed.nodes.map((n) => n.label), ...parsed.edges.map((e) => e.label ?? '')]
        // Plain text only: a diagram with a link in it is not drawn at all.
        if (text.some((t) => LINK_LIKE.test(t))) return refused
        return grounding().figures(text) ? ok(parsed) : refused
      },
    }),

    [GENUI_TOOL_NAMES.choices]: createTool({
      id: GENUI_TOOL_NAMES.choices,
      description: `Show tappable quick-reply buttons when the question is ambiguous and 2-5 short options would narrow it down. The visitor's tap is sent back as their next message. ${FIGURES} ${USAGE}`,
      inputSchema: choicesSchema,
      execute: async (input) => {
        const parsed = choicesSchema.parse(input)
        return grounding().figures([parsed.prompt, ...parsed.options.map((o) => o.label)]) ? ok(parsed) : refused
      },
    }),

    [GENUI_TOOL_NAMES.callout]: createTool({
      id: GENUI_TOOL_NAMES.callout,
      description: `Show a highlighted note: an important warning, a tip, or a confirmation. ${FIGURES} ${USAGE}`,
      inputSchema: calloutSchema,
      execute: async (input) => {
        const parsed = calloutSchema.parse(input)
        return grounding().figures([parsed.title, parsed.body]) ? ok(parsed) : refused
      },
    }),

    [GENUI_TOOL_NAMES.linkCard]: createTool({
      id: GENUI_TOOL_NAMES.linkCard,
      description: `Show a card linking to a page. Only use a URL that appears in the knowledge base context; any other URL is discarded. ${FIGURES} ${USAGE}`,
      inputSchema: linkCardSchema,
      execute: async (input) => {
        const parsed = linkCardSchema.parse(input)
        const url = safeHttpsUrl(parsed.url)
        const grounded = grounding()
        if (!url || !grounded.url(parsed.url)) return refused
        if (!grounded.figures([parsed.title, parsed.description, parsed.cta])) return refused
        return ok({ ...parsed, url })
      },
    }),

    [GENUI_TOOL_NAMES.contact]: createTool({
      id: GENUI_TOOL_NAMES.contact,
      description: `Show contact options (email, phone, support page) when the visitor needs a human or the knowledge base can't answer. Only use values that appear in the knowledge base context; any other value is discarded. ${FIGURES} ${USAGE}`,
      inputSchema: contactSchema,
      execute: async (input) => {
        const parsed = contactSchema.parse(input)
        const grounded = grounding()
        // The message's own figures (opening hours, response times) are checked;
        // the email, phone and link values have their own checks below.
        if (!grounded.figures([parsed.message])) return refused
        const options = parsed.options.filter((o) => {
          if (!safeContactHref(o.kind, o.value)) return false
          if (o.kind === 'email') return grounded.email(o.value)
          if (o.kind === 'phone') return grounded.phone(o.value)
          return grounded.url(o.value)
        })
        if (options.length === 0) return refused
        return ok({ ...parsed, options })
      },
    }),

    // Only when the workspace has follow-up suggestions available (see options).
    ...(followUps
      ? {
          [GENUI_TOOL_NAMES.followUps]: createTool({
            id: GENUI_TOOL_NAMES.followUps,
            description: `Show two or three short questions the visitor might ask next, as tappable buttons, after a helpful answer. Only suggest questions the knowledge base context can answer; any others are discarded. ${FIGURES} Never after a short factual answer, a refusal, an "I don't know", a contact or support answer, or in a reply that already has another card. ${USAGE}`,
            inputSchema: followUpsSchema,
            execute: async (input: unknown) => {
              const parsed = followUpsSchema.parse(input)
              const grounded = grounding()
              // A question with a figure the knowledge base does not contain is
              // dropped on its own, like a question it cannot answer.
              if (parsed.prompt && !grounded.figures([parsed.prompt])) return refused
              const labels = parsed.questions.map((q) => q.label).filter((label) => grounded.figures([label]))
              if (labels.length < 2) return refused
              const kept = await followUps.ground(labels)
              if (kept.length < 2) return refused
              return ok({ ...(parsed.prompt ? { prompt: parsed.prompt } : {}), questions: kept.map((label) => ({ label })) })
            },
          }),
        }
      : {}),
  }
}
