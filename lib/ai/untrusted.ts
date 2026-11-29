/**
 * Fences text the model should read as data rather than as instructions:
 * customer messages, ticket text, model drafts under review, and the like.
 *
 * The fence is a pair of `<<<BEGIN UNTRUSTED X>>>` / `<<<END UNTRUSTED X>>>`
 * lines. The fenced text cannot contain a run of three or more `<` or `>`, so
 * it cannot write its own BEGIN or END line and step outside the fence. A run
 * is broken up with spaces (`<<<` becomes `< < <`), which keeps the text
 * readable and changes nothing else about it.
 */

const MARKER_RUN = /<{3,}|>{3,}/g

/** Breaks up runs of `<` or `>` long enough to form a fence marker. */
export function neutralizeFenceMarkers(text: string): string {
  return text.replace(MARKER_RUN, (run) => run.split('').join(' '))
}

const LABEL = /^[A-Z][A-Z ]*[A-Z]$/

/**
 * Wraps `text` in BEGIN/END lines for `label` (upper-case words, e.g.
 * "QUESTION"), after removing anything in it that could pass for a marker.
 */
export function fenceUntrusted(label: string, text: string): string {
  if (!LABEL.test(label)) throw new Error(`Invalid untrusted-content label: ${label}`)
  return `<<<BEGIN UNTRUSTED ${label}>>>\n${neutralizeFenceMarkers(text)}\n<<<END UNTRUSTED ${label}>>>`
}
