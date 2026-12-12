/**
 * Progress reporting shared by the KB sync entry points (Notion workspace,
 * GitHub repo, GitHub discussions). The run route (app/api/kb/sync-jobs/run)
 * passes an `onProgress` that writes to the job row, throttled; every other
 * caller passes nothing.
 */
export interface KbSyncProgressOpts {
  /**
   * Called as documents are processed. `done` and `total` are item counts;
   * `item` is the title of the doc/page currently being embedded, when the
   * caller has one available (Notion does, from its sync loop; GitHub syncs
   * don't pass one).
   */
  onProgress?: (done: number, total: number, item?: string) => void
}

/** Most progress writes one run makes, so a long sync does not write once per document. */
const MAX_PROGRESS_WRITES = 100

/**
 * Wrap a raw progress sink so a per-document callback does not turn into a
 * write per document on a 2000-page workspace. By default it writes every
 * item for a sync of up to 100 documents (so the count a person watches
 * moves one at a time) and spaces writes out for larger ones, never making
 * more than about 100 writes. Always fires on the first and the final item.
 * Pass `step` to force a fixed gap.
 */
export function throttleProgress(
  sink: (done: number, total: number, item?: string) => void,
  step?: number,
): (done: number, total: number, item?: string) => void {
  let last = -1
  let fired = false
  return (done, total, item) => {
    const gap = step ?? Math.max(1, Math.floor(total / MAX_PROGRESS_WRITES))
    if (!fired || done === total || done - last >= gap || done < last) {
      fired = true
      last = done
      sink(done, total, item)
    }
  }
}
