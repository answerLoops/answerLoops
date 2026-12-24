---
name: verify
description: "Check a change to answerLoops by running the real app and trying to break it. Use before shipping any change to a page, component, API route or bot behaviour, but not for docs, copy-only edits or tests alone."
user-invocable: true
---

Passing unit tests is not verification. Run the app, use the change the way a
person would, and look at it.

## 1. Start the real app

From the repository root:

```bash
pnpm install --frozen-lockfile
sh .claude/skills/verify/start.sh
```

`start.sh` needs Docker. It creates a disposable database, applies the real
migrations, and serves the marketing site and app at http://localhost:3210 with
the homepage diagnostic on. A local stand-in answers the diagnostic, so nothing
is billed, emailed or posted. Run it in the background and wait for `Ready`.
If a page is missing or an import fails, that is a finding. Do not swap in a
hand-made preview.

`sh .claude/skills/verify/start.sh stop` removes the database when you are done.
Stop the app yourself, by the process you started.

## 2. Use the change

Drive it in a browser, not only with `curl`. For every change:

- Do the main thing end to end and confirm the result, not just the click.
- Look at 1280×800, 768 and 375 wide. Nothing cut off, nothing sideways, and the
  main button visible without scrolling.
- Read the browser console and the server output. Any new error is a finding.
- Read every sentence on screen and ask whether it is true in this state.

Then try to break it: empty input, very long input, a double submit, Back and
reload halfway, the service failing, and the feature switched off.

### Homepage diagnostic

Pick **Discourse** and enter one of these. Each returns a different result:

| Link | Must show |
|---|---|
| `https://draft.example.org` | A draft from a guide. Approve moves the ticket on and says nothing was posted |
| `https://guide.example.org` | The linked guide, marked Resolved. No draft wording, no Approve |
| `https://reply.example.org` | Already answered in the thread, marked Resolved. The reworded reply is never shown as ours |
| `https://blocked.example.org` | Already answered, but it says we couldn't read enough guides, never that one is missing. No `Title:` or `[RESOLVED]` |
| `https://open.example.org` | The ticket with no draft, and the example under it |
| `https://none.example.org` | An invitation to paste a question. Never says the community had no questions |
| `https://long.example.org` | A long draft scrolls, and Approve stays in view |
| `https://slow.example.org` | Progress, then the result, with one request |
| `https://fail.example.org` | A plain error, with the link still filled in |

The preview allows three runs an hour per visitor. The fourth must show the
limit message. `sh .claude/skills/verify/start.sh reset` clears the count.

The stand-in proves the page, the proxy and the limits. It does not prove the
quality of live answers, so say that when you report.

## 3. Run the checks

`pnpm test`, `pnpm typecheck`, `pnpm lint` and `pnpm build`. Stop the dev server
before building: both write to `.next`.

## 4. Report

Say what you ran, what you saw in each state and size, and what you did not
check. If it did not build or start, give the error. Fix what you find, then
repeat the part that failed. Never report a state you did not look at.
