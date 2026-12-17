/**
 * Escapes LIKE wildcard characters so a value is matched as literal text.
 * Backslash is Postgres's default LIKE escape character, so no ESCAPE clause
 * is needed in the query.
 */
export function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`)
}
