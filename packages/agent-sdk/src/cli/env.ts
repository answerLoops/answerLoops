import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BUNDLED_DB_COMPOSE_FILE, bundledVolumeName, type DbMode } from "./compose.js";
import { log, fail } from "./util.js";

const BASE_REQUIRED_VARS = ["DATABASE_URL", "AUTH_URL"] as const;

/** Sign-in needs at least one complete pair; see ensureEnv. */
const OAUTH_PROVIDER_VARS = [
  "AUTH_GOOGLE_ID",
  "AUTH_GOOGLE_SECRET",
  "AUTH_GITHUB_ID",
  "AUTH_GITHUB_SECRET",
] as const;

const HOW_TO_GET: Record<string, string> = {
  DATABASE_URL:
    "a Postgres connection string you run and control, e.g. postgresql://user:pass@host:5432/db",
  AUTH_URL: "the public URL this instance will be reachable at, e.g. http://localhost:3000",
  AUTH_GOOGLE_ID:
    "a Google OAuth client ID — console.cloud.google.com, register callback {AUTH_URL}/api/auth/callback/google",
  AUTH_GOOGLE_SECRET: "the matching Google OAuth client secret from the same client",
  AUTH_GITHUB_ID:
    "a GitHub OAuth app client ID — github.com/settings/developers, register callback {AUTH_URL}/api/auth/callback/github",
  AUTH_GITHUB_SECRET: "the matching GitHub OAuth app client secret from the same app",
};

/** Generated here when absent: pure randomness, nothing that identifies an external account. */
const GENERATED_SECRETS = ["AUTH_SECRET", "ENCRYPTION_KEY"] as const;

/**
 * Written to .env when the installer bundles Postgres. It is the record of
 * that choice: while it is "true", every run keeps the bundled database and
 * its compose overlay, whatever DATABASE_URL says. Recorded explicitly rather
 * than inferred from DATABASE_URL's host, because a database of your own can
 * also be reachable at a host named `postgres`.
 */
export const BUNDLED_DB_FLAG = "ANSWERLOOPS_BUNDLED_DB";

/** Password for the bundled database. Its volume is initialised with it, so it must never change. */
export const BUNDLED_DB_PASSWORD_VAR = "POSTGRES_PASSWORD";

/** User and database name the bundled database is created with (see docker-compose.ghcr.postgres.yml). */
export const BUNDLED_DB_USER = "community";
export const BUNDLED_DB_NAME = "community";

/** Where the app reaches the bundled database: the `postgres` service on the compose network. */
export function bundledDatabaseUrl(password: string): string {
  return `postgres://${BUNDLED_DB_USER}:${password}@postgres:5432/${BUNDLED_DB_NAME}`;
}

export interface EnsureEnvOptions {
  /** Never bundle a database: require DATABASE_URL, as the installer did before bundling existed. */
  externalDb?: boolean;
}

export interface EnsureEnvResult {
  dbMode: DbMode;
}

/** Minimal KEY=VALUE parser — no quoting/escaping support, matches what .env.example actually uses. */
function parseEnvFile(path: string): Record<string, string> {
  if (!existsSync(path)) return {};
  const out: Record<string, string> = {};
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    out[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
  }
  return out;
}

/**
 * Writes KEY=VALUE pairs into the .env at envPath. A key already present with
 * an empty value (as in a copy of .env.example) is filled in on its own line,
 * so the file never ends up with the same key twice; anything else is appended.
 */
function writeEnvValues(envPath: string, values: Array<[string, string]>): void {
  const exists = existsSync(envPath);
  if (values.length === 0) {
    if (!exists) writeFileSync(envPath, "");
    return;
  }

  const lines = exists ? readFileSync(envPath, "utf8").split("\n") : [];
  const toAppend: string[] = [];
  for (const [key, value] of values) {
    const idx = lines.findIndex((l) => {
      const t = l.trim();
      return t.startsWith(`${key}=`) && t.slice(key.length + 1).trim() === "";
    });
    if (idx !== -1) lines[idx] = `${key}=${value}`;
    else toAppend.push(`${key}=${value}`);
  }

  let text = lines.join("\n");
  if (toAppend.length > 0) {
    if (text.length > 0 && !text.endsWith("\n")) text += "\n";
    text += toAppend.join("\n") + "\n";
  }
  writeFileSync(envPath, text);
}

function genSecret(): string {
  return randomBytes(32).toString("hex");
}

/**
 * Ensures repoDir/.env exists with AUTH_SECRET/ENCRYPTION_KEY set (generated
 * here if absent — these are pure-random, safe to generate, unlike anything
 * that identifies an external account), and decides where the database lives:
 *
 * - DATABASE_URL already set (in .env or the environment): that database is
 *   used, exactly as before bundling existed.
 * - DATABASE_URL not set: a bundled Postgres is used. POSTGRES_PASSWORD is
 *   generated, DATABASE_URL is pointed at the bundled `postgres` service, and
 *   ANSWERLOOPS_BUNDLED_DB=true records the choice for later runs.
 * - `externalDb`: never bundle; a missing DATABASE_URL is reported like any
 *   other missing value.
 *
 * Never invents AUTH_URL or OAuth provider credentials (at least one complete
 * Google or GitHub pair is required): those come from the user, checked
 * against both the existing .env and the calling process's own environment
 * (so a value already exported by whoever is driving this — a human or an
 * agent that collected it in conversation — is picked up without
 * re-prompting). Compose hands the containers only what is in .env, so a
 * value found only in the environment is saved to .env as well.
 *
 * Generated values are written to .env and never printed.
 */
export function ensureEnv(repoDir: string, opts: EnsureEnvOptions = {}): EnsureEnvResult {
  const envPath = join(repoDir, ".env");
  const existing = parseEnvFile(envPath);
  const updates = new Map<string, string>();
  const current = (key: string): string | undefined =>
    updates.get(key) || existing[key] || process.env[key] || undefined;

  // Decided first: it can refuse to continue, and should do so before .env changes.
  const dbMode = chooseDbMode(repoDir, existing, opts);

  for (const secretVar of GENERATED_SECRETS) {
    if (!existing[secretVar] && !process.env[secretVar]) {
      updates.set(secretVar, genSecret());
      log(`✓ generated ${secretVar}`);
    }
  }

  if (dbMode === "bundled") {
    let password = existing[BUNDLED_DB_PASSWORD_VAR];
    if (!password) {
      password = genSecret();
      updates.set(BUNDLED_DB_PASSWORD_VAR, password);
      log(`✓ generated ${BUNDLED_DB_PASSWORD_VAR}`);
    }
    const bundledUrl = bundledDatabaseUrl(password);
    if (!existing.DATABASE_URL) {
      updates.set("DATABASE_URL", bundledUrl);
    } else if (existing.DATABASE_URL !== bundledUrl) {
      log(
        `! DATABASE_URL in ${envPath} is not used: this install runs the bundled database ` +
          `(${BUNDLED_DB_FLAG}=true). To use your own Postgres instead, remove the ` +
          `${BUNDLED_DB_FLAG} line and re-run.`,
      );
    }
    if (process.env.DATABASE_URL && process.env.DATABASE_URL !== bundledUrl) {
      log(
        `! The DATABASE_URL in your environment is not used: this install runs the bundled ` +
          `database (${BUNDLED_DB_FLAG}=true in ${envPath}).`,
      );
    }
    if (existing[BUNDLED_DB_FLAG] !== "true") updates.set(BUNDLED_DB_FLAG, "true");
  }

  // Values exported in the environment but missing from .env would pass the
  // check below yet never reach the containers, which read only .env.
  for (const key of [...GENERATED_SECRETS, ...BASE_REQUIRED_VARS, ...OAUTH_PROVIDER_VARS]) {
    if (!existing[key] && !updates.has(key) && process.env[key]?.trim()) {
      updates.set(key, process.env[key]!.trim());
      log(`✓ saved ${key} from your environment to ${envPath}`);
    }
  }

  writeEnvValues(envPath, [...updates]);

  if (dbMode === "bundled") {
    const volume = bundledVolumeName(
      process.env.COMPOSE_PROJECT_NAME,
      existing.COMPOSE_PROJECT_NAME,
    );
    log(`✓ using a bundled Postgres database (data in the ${volume} volume)`);
  } else if (current("DATABASE_URL")) {
    log("✓ using the database in DATABASE_URL");
  }

  const has = (key: string): boolean => Boolean(current(key)?.trim());
  const missingBase = BASE_REQUIRED_VARS.filter((v) => !has(v));

  const hasGoogleId = has("AUTH_GOOGLE_ID");
  const hasGoogleSecret = has("AUTH_GOOGLE_SECRET");
  const hasGoogle = hasGoogleId && hasGoogleSecret;

  const hasGithubId = has("AUTH_GITHUB_ID");
  const hasGithubSecret = has("AUTH_GITHUB_SECRET");
  const hasGithub = hasGithubId && hasGithubSecret;

  const hasAtLeastOneProvider = hasGoogle || hasGithub;

  if (missingBase.length > 0 || !hasAtLeastOneProvider) {
    console.error(`Missing required configuration in ${envPath}:`);
    for (const v of missingBase) {
      console.error(`  ${v} — ${HOW_TO_GET[v]}`);
    }
    if (missingBase.includes("DATABASE_URL") && opts.externalDb) {
      console.error("  (Or run setup without --external-db to use a bundled Postgres database.)");
    }
    if (!hasAtLeastOneProvider) {
      console.error(
        `  At least one complete OAuth provider pair is required (Google or GitHub):`,
      );
      if (!hasGoogle) {
        if (!hasGoogleId) console.error(`    AUTH_GOOGLE_ID — ${HOW_TO_GET.AUTH_GOOGLE_ID}`);
        if (!hasGoogleSecret) console.error(`    AUTH_GOOGLE_SECRET — ${HOW_TO_GET.AUTH_GOOGLE_SECRET}`);
      }
      if (!hasGithub) {
        if (!hasGithubId) console.error(`    AUTH_GITHUB_ID — ${HOW_TO_GET.AUTH_GITHUB_ID}`);
        if (!hasGithubSecret) console.error(`    AUTH_GITHUB_SECRET — ${HOW_TO_GET.AUTH_GITHUB_SECRET}`);
      }
    }
    console.error(
      `\nAdd these to ${envPath} (or export them before running this command), then re-run.`,
    );
    fail("Required environment variables not set.");
  }

  log(`✓ ${envPath} has everything required`);
  return { dbMode };
}

/**
 * Bundled when .env already records it, or when there is no DATABASE_URL and
 * bundling is allowed. Fails, before anything is written, on choices that
 * cannot work: --external-db on an install that already bundles its database,
 * a bundled install that lost its POSTGRES_PASSWORD, or a checkout too old to
 * have the bundled-database overlay.
 */
function chooseDbMode(
  repoDir: string,
  existing: Record<string, string>,
  opts: EnsureEnvOptions,
): DbMode {
  const envPath = join(repoDir, ".env");
  const alreadyBundled = existing[BUNDLED_DB_FLAG] === "true";
  const hasDatabaseUrl = Boolean(existing.DATABASE_URL || process.env.DATABASE_URL);

  if (alreadyBundled) {
    if (opts.externalDb) {
      fail(
        `This install uses the bundled database (${BUNDLED_DB_FLAG}=true in ${envPath}). ` +
          `To switch to your own Postgres, set DATABASE_URL to it, remove the ${BUNDLED_DB_FLAG} ` +
          `line, and re-run. Back up the bundled database first if you want to keep its data.`,
      );
    }
    if (!existing[BUNDLED_DB_PASSWORD_VAR]) {
      fail(
        `${BUNDLED_DB_PASSWORD_VAR} is missing from ${envPath}, but this install uses the bundled ` +
          `database (${BUNDLED_DB_FLAG}=true). Its data was created with that password, so a new ` +
          `one would lock the app out. Restore the original ${BUNDLED_DB_PASSWORD_VAR} line, then re-run.`,
      );
    }
  } else if (hasDatabaseUrl || opts.externalDb) {
    return "external";
  }

  if (!existsSync(join(repoDir, BUNDLED_DB_COMPOSE_FILE))) {
    fail(
      `${BUNDLED_DB_COMPOSE_FILE} is missing from ${repoDir}, and the bundled database needs it. ` +
        `Update the checkout (git pull), or set DATABASE_URL to your own Postgres, then re-run.`,
    );
  }
  return "bundled";
}
