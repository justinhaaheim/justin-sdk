/**
 * The one way the tool-install commands run git (home-base-5igc3.100 D6).
 *
 * - By ABSOLUTE path, `/usr/bin/git`: launchd hands the `tool-fetch` chore an
 *   empty PATH, so a bare `git` would not be found there.
 * - With a timeout: a fetch against a remote that never answers must not hold
 *   up the hourly chore. A timed-out call is a failure with its own words.
 * - Never prompting: `GIT_TERMINAL_PROMPT=0`, so a remote that wants a password
 *   fails at once instead of waiting on a terminal nobody is at.
 * - Without optional locks: `GIT_OPTIONAL_LOCKS=0`, so `git status` does not
 *   rewrite the index of an install it only reads.
 *
 * Every outcome is a value (rule 7): a non-zero exit, a spawn error, a signal
 * and a timeout are each `failed` with the reason, never empty output.
 */

import {spawnSync} from 'child_process';

export const GIT_PATH = '/usr/bin/git';

export type GitResult =
  | {error: string; kind: 'failed'}
  | {kind: 'ok'; stdout: string};

export interface GitOptions {
  cwd: string;
  env: Readonly<Record<string, string | undefined>>;
  /** Defaults to {@link GIT_PATH}; tests point it at a stand-in. */
  gitPath?: string;
  timeoutMs: number;
}

export type GitRunner = (
  args: readonly string[],
  options: GitOptions,
) => GitResult;

/** Last non-empty lines of git's stderr, joined: what a record can carry. */
function stderrSummary(stderr: string): string {
  const lines = stderr
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
  return lines.slice(-3).join(' / ');
}

export const runGit: GitRunner = (args, options) => {
  const gitPath = options.gitPath ?? GIT_PATH;
  const child = spawnSync(gitPath, [...args], {
    cwd: options.cwd,
    encoding: 'utf-8',
    env: {
      ...options.env,
      GIT_OPTIONAL_LOCKS: '0',
      GIT_TERMINAL_PROMPT: '0',
    },
    killSignal: 'SIGKILL',
    maxBuffer: 16 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: options.timeoutMs,
  });
  const command = `git ${args.slice(0, 2).join(' ')}`;
  const error = child.error as (Error & {code?: string}) | undefined;
  if (error?.code === 'ETIMEDOUT') {
    return {
      error: `${command} timed out after ${options.timeoutMs >= 1000 ? `${Math.round(options.timeoutMs / 1000)} s` : `${options.timeoutMs} ms`}`,
      kind: 'failed',
    };
  }
  if (error != null) {
    return {
      error: `${command} could not run: ${error.message}`,
      kind: 'failed',
    };
  }
  if (child.status == null) {
    return {
      error: `${command} was killed by ${child.signal ?? 'an unknown signal'}`,
      kind: 'failed',
    };
  }
  if (child.status !== 0) {
    const said = stderrSummary(child.stderr ?? '');
    return {
      error: `${command} exited ${child.status}${said === '' ? '' : `: ${said}`}`,
      kind: 'failed',
    };
  }
  return {kind: 'ok', stdout: child.stdout ?? ''};
};
