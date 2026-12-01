/**
 * Which compose files a self-hosted install runs with. Every published-image
 * install uses docker-compose.ghcr.yml. An install whose database the
 * installer bundled also passes docker-compose.ghcr.postgres.yml, which adds
 * the `postgres` service and points the app and bot at it. The choice is
 * recorded in .env (see env.ts), so re-runs and upgrades keep the same files.
 */

export type DbMode = "bundled" | "external";

export const BASE_COMPOSE_FILE = "docker-compose.ghcr.yml";
export const BUNDLED_DB_COMPOSE_FILE = "docker-compose.ghcr.postgres.yml";

/** The project name docker-compose.ghcr.yml pins with its top-level `name:`. */
export const DEFAULT_PROJECT_NAME = "answerloops";

/** Name of the overlay's volume key; Docker prefixes it with the project name. */
export const BUNDLED_DB_VOLUME_KEY = "pgdata";

export function composeFiles(mode: DbMode): string[] {
  return mode === "bundled" ? [BASE_COMPOSE_FILE, BUNDLED_DB_COMPOSE_FILE] : [BASE_COMPOSE_FILE];
}

/** `-f <file>` pairs for every compose file this mode uses, in order. */
export function composeFileArgs(mode: DbMode): string[] {
  return composeFiles(mode).flatMap((f) => ["-f", f]);
}

/** A ready-to-paste `docker compose -f ... <subcommand>` line for this mode. */
export function composeCommand(mode: DbMode, subcommand: string): string {
  return ["docker", "compose", ...composeFileArgs(mode), subcommand].join(" ");
}

/**
 * The volume the bundled database keeps its data in. Compose takes the project
 * name from COMPOSE_PROJECT_NAME (the shell first, then .env) ahead of the
 * file's `name:`, so honour the same order to name the volume correctly.
 */
export function bundledVolumeName(projectFromShell?: string, projectFromEnvFile?: string): string {
  const project = projectFromShell || projectFromEnvFile || DEFAULT_PROJECT_NAME;
  return `${project}_${BUNDLED_DB_VOLUME_KEY}`;
}
