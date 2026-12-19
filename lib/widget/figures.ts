/**
 * Figures in widget cards (prices, counts, limits, percentages, durations)
 * must appear in the knowledge-base text the answer was built from, the same
 * way links, emails and phone numbers must (lib/widget/genui-tools.ts). A card
 * with a figure that is not there is not shown; the text answer still is.
 *
 * Only the number is compared, written any way: currency symbols, thousands
 * separators (commas and spaces), a percent sign or the word "percent", units
 * and letter case make no difference. The digits and the decimal part must
 * match exactly, number for number: 14 never matches 140, and 1.5 never
 * matches 15. Text with no figures in it always passes.
 *
 * Whether a figure sits next to the right label is not checked here, only
 * that the knowledge base contains it.
 */

// Thousands separators: comma, space, no-break space and narrow no-break space.
const SEPARATED = /(?<![\d.])\d{1,3}(?:[, \u00a0\u202f]\d{3})+(?:\.\d+)?(?!\d)/g
const PLAIN = /(?<![\d.])\d+(?:\.\d+)?(?!\d)/g

/** A number as compared: its digits and decimal part, with separators removed. */
function canonical(written: string): string {
  return written.replace(/[, \u00a0\u202f]/g, '')
}

/**
 * Every figure written in `text`, as compared. A number written with thousands
 * separators ("1,428", "1 428") is read as one figure, never as its parts.
 */
export function figuresIn(text: string): string[] {
  const found: string[] = []
  // Read separated numbers first and blank them out, so their parts are not
  // read again as figures of their own.
  const rest = text.replace(SEPARATED, (m) => {
    found.push(canonical(m))
    return ' '
  })
  for (const m of rest.match(PLAIN) ?? []) found.push(canonical(m))
  return found
}

/**
 * Every figure the knowledge-base text contains, as compared. Here a number
 * written with spaces ("1 428") also counts as its separate parts, because in
 * prose it can be two numbers next to each other; the knowledge base is the
 * reference, so it is read generously and the card's figures strictly.
 */
export function knowledgeBaseFigures(text: string): Set<string> {
  const set = new Set(figuresIn(text))
  for (const m of text.match(PLAIN) ?? []) set.add(canonical(m))
  return set
}

/**
 * Whether every figure in `values` appears in the knowledge base. Pass the
 * set from knowledgeBaseFigures when checking several cards against the same
 * text, or the text itself for a one-off check.
 */
export function figuresGrounded(values: readonly string[], knowledgeBase: string | Set<string>): boolean {
  const kb = typeof knowledgeBase === 'string' ? knowledgeBaseFigures(knowledgeBase) : knowledgeBase
  return values.every((value) => figuresIn(value).every((figure) => kb.has(figure)))
}
