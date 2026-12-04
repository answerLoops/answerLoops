/**
 * How many articles the channel and agent answer paths hand the assistant.
 * Canary questions (lib/kb/canary-runner.ts) check exactly this many, so a
 * canary can't pass on an article the assistant would never be given. Kept in
 * a module of its own, with no database imports, so every path can share it.
 */
export const ANSWER_CONTEXT_ARTICLES = 3
