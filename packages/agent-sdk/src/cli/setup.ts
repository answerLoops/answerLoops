import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkPrereqs } from "./prereqs.js";
import { REPO_WEB_URL, ensureRepo } from "./repo.js";
import { ensureEnv } from "./env.js";
import { waitForHealth } from "./health.js";
import { installSkills } from "./skills.js";
import { composeCommand, composeFileArgs } from "./compose.js";
import { fail, log, run } from "./util.js";

export interface SetupOptions {
  targetDir: string;
  withSkills: boolean;
  /** Require DATABASE_URL instead of bundling a Postgres database. */
  externalDb?: boolean;
}

/** Bootstraps a self-hosted answerLoops instance via the published image. */
export async function runSetup(opts: SetupOptions): Promise<void> {
  await checkPrereqs();

  const repoDir = await ensureRepo(opts.targetDir);
  const { dbMode } = ensureEnv(repoDir, { externalDb: opts.externalDb });

  log(`Starting the stack (${composeCommand(dbMode, "up -d")})...`);
  const code = await run("docker", ["compose", ...composeFileArgs(dbMode), "up", "-d"], {
    cwd: repoDir,
  });
  if (code !== 0) fail(`docker compose up failed (exit ${code})`);
  log(`Run later compose commands for this install as: ${composeCommand(dbMode, "<command>")}`);

  const authUrl = readAuthUrl(repoDir) ?? "http://localhost:3000";
  await waitForHealth(
    `${authUrl.replace(/\/+$/, "")}/api/health`,
    undefined,
    composeCommand(dbMode, "logs app -f"),
  );

  if (opts.withSkills) {
    await installSkills(["answerloops-setup", "answerloops-operate"]);
  }

  log(`\nYour instance is live at ${authUrl}. Sign in with Google and complete onboarding.`);
  log(starLine(hyperlinksSupported()));
}

const STAR_LINK_TEXT = "Star answerLoops on GitHub";

/**
 * One friendly line after a successful setup. Self-hosting is free; a star
 * helps other teams find the project. The full URL is always printed as plain
 * text; on a terminal that can show it, the link text is also clickable.
 */
export function starLine(hyperlink: boolean): string {
  const text = hyperlink ? osc8(REPO_WEB_URL, STAR_LINK_TEXT) : STAR_LINK_TEXT;
  return `⭐ If answerLoops is useful to you, a star helps other teams find it: ${text} (${REPO_WEB_URL})`;
}

/** A terminal hyperlink (OSC 8): `text`, opening `url` when clicked. */
function osc8(url: string, text: string): string {
  return `\u001b]8;;${url}\u001b\\${text}\u001b]8;;\u001b\\`;
}

/**
 * Whether to print a clickable link: only on an interactive terminal, never in
 * CI or a log file, and not when the person asked for plain output (NO_COLOR,
 * TERM=dumb). Anywhere else the escape codes would show up as noise.
 */
export function hyperlinksSupported(
  isTTY: boolean | undefined = process.stdout.isTTY,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (!isTTY) return false;
  if (env.CI !== undefined && env.CI !== "") return false;
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== "") return false;
  if (env.TERM === "dumb") return false;
  return true;
}

function readAuthUrl(repoDir: string): string | undefined {
  try {
    const text = readFileSync(join(repoDir, ".env"), "utf8");
    const line = text.split("\n").find((l) => l.trim().startsWith("AUTH_URL="));
    return line?.slice(line.indexOf("=") + 1).trim();
  } catch {
    return undefined;
  }
}
