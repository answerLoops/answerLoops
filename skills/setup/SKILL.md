---
name: answerloops-setup
description: Sets up a self-hosted answerLoops instance with Docker Compose — checks prerequisites, walks .env configuration, starts the published image, and confirms it's healthy. Use when the user wants to self-host answerLoops, run it locally with Docker, or asks to deploy their own instance.
license: See the answerLoops repository LICENSE (AGPL-3.0).
---

# answerLoops self-host setup

Gets a self-hosted answerLoops instance running via the published Docker
image — no build step. The mechanical work (prereq checks, cloning,
`.env` scaffolding, starting the stack, health polling) is done by the
`answerloops` CLI, shipped as the bin of the
[`@answerloops/agent-sdk`](https://www.npmjs.com/package/@answerloops/agent-sdk)
npm package — this skill drives it and handles the parts a CLI can't:
collecting real credentials from you and deciding what's worth setting up
now versus later. Full reference docs live at
`content/docs/quickstart-self-host.mdx` and `content/docs/self-hosting/` in
the [answerLoops repo](https://github.com/answerLoops/answerLoops).

## What this skill does and doesn't do

Does: run `npx @answerloops/agent-sdk setup` (prereq checks, cloning,
`.env` scaffolding, starting Docker Compose, confirming health), walking you
through anything it reports missing.

Does not: create OAuth apps, generate AI provider keys, or invent any secret
value. `AUTH_SECRET`, `ENCRYPTION_KEY`, and the bundled database's
`POSTGRES_PASSWORD` are safe to generate — the CLI does this itself with real
randomness. Everything else in `.env` (`AUTH_URL`, the Google or GitHub
OAuth client ID and secret, and `DATABASE_URL` when the user brings their own
Postgres) comes from you, a real value obtained from an external provider's
dashboard.
Never write a placeholder that looks like a real key (no `sk-xxxx...`, no
fake-looking hex) — if the CLI reports one of these missing, collect the
real value from the user and add it to `.env` yourself, then re-run.

## Steps

### 1. Run the setup command

```bash
npx @answerloops/agent-sdk setup
```

This clones the repo (if not already in a checkout), checks Docker + git
are present, generates `AUTH_SECRET`/`ENCRYPTION_KEY` if absent, picks the
database (the `DATABASE_URL` the user gave, or a bundled Postgres when there
is none — it logs which), and either:

- starts the stack and polls until `/api/health` responds — success, or
- exits with a clear list of missing required config (`AUTH_URL`, at least
  one complete OAuth provider pair — `AUTH_GOOGLE_ID`/`AUTH_GOOGLE_SECRET` or
  `AUTH_GITHUB_ID`/`AUTH_GITHUB_SECRET` — plus `DATABASE_URL` only under
  `--external-db`) and exactly what each one is.

Before the first run, ask whether the user wants to bring their own Postgres.
If yes, put their real `DATABASE_URL` in `.env` (or export it) first, and
pass `--external-db` so a missing value stops the run instead of bundling a
database. If no, run it as is: the CLI generates `POSTGRES_PASSWORD`, writes
`DATABASE_URL` for the bundled database, and records
`ANSWERLOOPS_BUNDLED_DB=true` so later runs keep it. Never print or repeat
`POSTGRES_PASSWORD`, and never change it once the database exists.

### 2. Fill in whatever it reports missing

For each variable the CLI names:

- `DATABASE_URL` — only reported under `--external-db`. Get the user's
  real connection string for a Postgres with the `pgvector` extension and
  confirm it actually works. If they would rather not run one, re-run
  without `--external-db` to use the bundled database.
- `AUTH_URL` — the public URL they'll reach the instance at
  (`http://localhost:3000` for local, or their real domain).
- `AUTH_GOOGLE_ID` / `AUTH_GOOGLE_SECRET` or `AUTH_GITHUB_ID` / `AUTH_GITHUB_SECRET` —
  login supports Google and GitHub OAuth. The user must provide at least one
  complete pair:
  - Google: create an OAuth client in Google Cloud Console and register callback `{AUTH_URL}/api/auth/callback/google`.
  - GitHub: create an OAuth app in GitHub Developer Settings and register callback `{AUTH_URL}/api/auth/callback/github`.
  Wait for them to paste the real client ID and secret — do not proceed with a placeholder.

Add each real value to the `.env` the CLI created (in the cloned repo
directory), then re-run `npx @answerloops/agent-sdk setup` from that
directory — it picks up what's already there and only asks about what's
still missing.

Everything else (Discord, Slack, GitHub App, Telegram, email, etc.) is
optional — mention it exists, point at the matching doc page under
`content/docs/self-hosting/`, and let the user decide whether to configure
it now or later. Don't block on optional channels.

### 3. If it times out waiting for health

Don't guess — pull logs and show the user the actual failure. The CLI
prints the exact command for this install; with the bundled database it
needs both compose files:

```bash
# Your own Postgres
docker compose -f docker-compose.ghcr.yml logs app -f
# Bundled Postgres (ANSWERLOOPS_BUNDLED_DB=true in .env)
docker compose -f docker-compose.ghcr.yml -f docker-compose.ghcr.postgres.yml logs app -f
```

Common causes are a bad `DATABASE_URL`, a missing required env var, or a
port already in use on 3000.

### 4. Hand off

Once healthy, tell the user their instance is live at `{AUTH_URL}`, sign in
with Google or GitHub, and complete the in-app onboarding. If they also want their
agent to use the running instance via MCP, either run
`npx @answerloops/agent-sdk skills answerloops-operate` or point them at
`skills/operate`.

## Safety notes

- Never run `docker compose down -v` — the `-v` flag deletes the named
  Postgres volume (`answerloops_pgdata` for a bundled-database install) and
  every article, ticket, and org setting with it. To upgrade, re-run
  `npx @answerloops/agent-sdk setup` from the checkout; it keeps the same
  database. If the
  user asks to "reset" or "start over," confirm they specifically mean
  deleting all data before running anything with `-v`.
- Never commit `.env` — it's already gitignored in this repo; don't override
  that.
- If a secret scanner or manual read turns up a real-looking credential
  already sitting in a tracked file, stop and flag it — don't silently
  overwrite or ignore it.
