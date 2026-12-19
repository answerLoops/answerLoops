import { after } from 'next/server'

/** Runs a task after the caller has moved on. The task never rejects. */
export type Defer = (task: () => Promise<void>) => void

/**
 * Runs best-effort work once the response has gone out: `after()` from
 * `next/server` inside a request scope, otherwise the next turn of the event
 * loop. `after()` throws synchronously outside a request scope (the Discord bot
 * process, scripts, tests), which is the signal to fall back. Either way the
 * caller has already moved on, so the task can never delay a reply.
 */
export const deferAfterResponse: Defer = (task) => {
  try {
    after(task)
    return
  } catch {
    // Not inside a request (the bot process, a script, a test): run it in process instead.
  }
  setTimeout(() => {
    void task()
  }, 0)
}
