/**
 * `repo-status status --from-prompt` (home-base-5igc3.113.6, D11 of
 * home-base-5igc3.113): what the every-message switch runs on a prompt to the
 * mayor. It reads the prompt on stdin, finds the repos it names, and prints
 * READ FIRST for each, under a time budget and Claude Code's 10,000-character
 * hook cap. It reads the switch itself and prints nothing when it is off or
 * when no repo is named.
 */

import {spawn} from 'node:child_process';
import {existsSync, readdirSync} from 'node:fs';
import {join} from 'node:path';

import {capOutput, switchOn} from '../../prompt-context/hook';

/** At most this many repos per prompt; the rest are named, not read. */
export const MAX_PROMPT_REPOS = 3;

/**
 * The time budget for the READ FIRST run. Measured (dispatches 1, 2, 4):
 * a small repo 5 to 7 s, an app repo 7 s with every section, home-base 13 to
 * 25 s warm for repo-status alone. The hook stops at 23 s and the dispatcher at
 * about 25 s, so past 19 s this says what did not finish rather than block
 * the prompt.
 */
export const FROM_PROMPT_BUDGET_MS = 19_000;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

/**
 * The ~/Dev repos a prompt names: a folder name, or its words with spaces and
 * any case ("Garden Planner" is garden-planner). In the order they appear.
 */
export function reposNamedIn(
  prompt: string,
  names: readonly string[],
): string[] {
  const found: {at: number; name: string}[] = [];
  for (const name of names) {
    const words = name.split(/[-_.\s]+/u).filter((w) => w !== '');
    if (words.length === 0) continue;
    const pattern = new RegExp(
      `(?<![\\w-])${words.map(escapeRegExp).join('[-_.\\s]*')}(?![\\w-])`,
      'iu',
    );
    const match = pattern.exec(prompt);
    if (match != null) found.push({at: match.index, name});
  }
  return found.sort((a, b) => a.at - b.at).map((f) => f.name);
}

/** Every git repo directly under `devRoot`. */
export function devRepoNames(devRoot: string): string[] {
  try {
    return readdirSync(devRoot, {withFileTypes: true})
      .filter(
        (d) => d.isDirectory() && existsSync(join(devRoot, d.name, '.git')),
      )
      .map((d) => d.name);
  } catch {
    return [];
  }
}

export interface FromPromptDeps {
  /** The command that prints everything; the repo names are added to it. */
  command: string;
  devRoot: string;
  env: Record<string, string | undefined>;
  prompt: string;
  /** Prints READ FIRST of these repos, under the budget. */
  readFirst: (
    repos: readonly string[],
    budgetMs: number,
  ) => Promise<{error: string | null; stdout: string; timedOut: boolean}>;
  /** The tool that speaks, in its own lines. */
  tool: string;
}

/** The text to print; empty when the switch is off or no repo is named. */
export async function fromPrompt(deps: FromPromptDeps): Promise<string> {
  if (!switchOn(deps.env)) return '';
  const named = reposNamedIn(deps.prompt, devRepoNames(deps.devRoot));
  if (named.length === 0) return '';
  const repos = named.slice(0, MAX_PROMPT_REPOS);
  const skipped = named.slice(MAX_PROMPT_REPOS);
  const full = `${deps.command} ${named.join(' ')}`;
  const result = await deps.readFirst(repos, FROM_PROMPT_BUDGET_MS);
  const parts: string[] = [];
  if (result.timedOut) {
    parts.push(
      `${deps.tool}: READ FIRST for ${repos.join(', ')} was not finished in time (${FROM_PROMPT_BUDGET_MS / 1000} s): run ${full}`,
    );
  } else if (result.error != null || result.stdout.trim() === '') {
    parts.push(
      `${deps.tool}: READ FIRST for ${repos.join(', ')} could not be printed (${result.error ?? 'it printed nothing'}): run ${full}`,
    );
  } else {
    parts.push(result.stdout.trim());
  }
  if (skipped.length > 0) {
    parts.push(
      `Also named, not read (at most ${MAX_PROMPT_REPOS} per message): ${skipped.join(', ')}. Run ${deps.command} ${skipped.join(' ')}`,
    );
  }
  return capOutput(parts.join('\n\n'), full);
}

/**
 * The real READ FIRST run: this command again, as a child. At the budget its
 * whole process group is killed, because the child starts processes of its own
 * (gather.ts) that would otherwise go on reading. `env` is the environment as
 * the caller gave it, so the child reads the caller's GIT_OPTIONAL_LOCKS and
 * not the one this tool sets (M3b).
 */
export async function realReadFirst(
  argv: readonly string[],
  env: Record<string, string | undefined>,
  budgetMs: number,
): Promise<{error: string | null; stdout: string; timedOut: boolean}> {
  const [file, ...args] = argv;
  if (file == null) return {error: 'no command', stdout: '', timedOut: false};
  return await new Promise((resolve) => {
    const child = spawn(file, args, {
      detached: true,
      env: env as NodeJS.ProcessEnv,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const out: Buffer[] = [];
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      if (child.pid == null) return;
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        // The group ended between the timer and the kill.
      }
    }, budgetMs);
    child.stdout.on('data', (data: Buffer) => out.push(data));
    const finish = (error: string | null): void => {
      clearTimeout(timer);
      resolve({
        error: timedOut ? null : error,
        stdout: Buffer.concat(out).toString('utf8'),
        timedOut,
      });
    };
    child.on('error', (error) => finish(error.message));
    child.on('close', (code) =>
      finish(code === 0 ? null : `exit ${code ?? 'unknown'}`),
    );
  });
}
