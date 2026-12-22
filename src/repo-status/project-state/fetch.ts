/**
 * The one write `repo-status status` may make: a narrow fetch from origin (design
 * D5 of home-base-5igc3.113). It moves refs/remotes/origin/* and FETCH_HEAD,
 * and nothing else: no tags, no pruning, no submodules, no auto-maintenance or
 * gc, no credential prompt.
 *
 * Refused, as couldNotCheck, when there is no origin or when origin's fetch
 * refspec is anything but the one default: another refspec could write refs
 * outside refs/remotes/origin/*, which the read-only promise (D2) forbids.
 *
 * FETCH_HEAD's age is read BEFORE the attempt and reported on failure, so a
 * failed fetch can never make the origin comparisons look fresh.
 *
 * MEASURED 2026-12-21 (git 2.54.0, Apple Git-157, home-base-5igc3.113.1): a
 * FAILED fetch still rewrites FETCH_HEAD, both when origin cannot be reached
 * (exit 128) and when a ref update fails after the transfer (exit 1). So after
 * a failure `readFetchAge` would call that failure a fresh fetch, for this run
 * and for every later reader (repo-status, a later --no-fetch run). On failure
 * the command therefore puts FETCH_HEAD back as it was: its bytes and its
 * mtime, or removes it when it did not exist before and git left it empty.
 */

import type {FetchOutcome} from './types';

import {execFileSync} from 'node:child_process';
import {
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import {resolve} from 'node:path';

import {gitRead} from '../checkouts';
import {readFetchAge} from '../fetch-age';

export const DEFAULT_REFSPEC = '+refs/heads/*:refs/remotes/origin/*';
export const FETCH_TIMEOUT_MS = 60_000;

export function fetchArgv(repo: string): string[] {
  return [
    '-c',
    'maintenance.auto=false',
    '-c',
    'gc.auto=0',
    '-C',
    repo,
    'fetch',
    'origin',
    '--no-tags',
    '--no-prune',
    '--no-recurse-submodules',
    '--quiet',
  ];
}

export function fetchCommand(repo: string): string {
  return `git ${fetchArgv(repo).join(' ')}`;
}

function firstLine(error: unknown): string {
  const e = error as {message?: string; signal?: string; stderr?: unknown};
  if (e.signal === 'SIGTERM') {
    return `timed out after ${FETCH_TIMEOUT_MS / 1000} s`;
  }
  const stderr =
    typeof e.stderr === 'string'
      ? e.stderr
      : Buffer.isBuffer(e.stderr)
        ? e.stderr.toString('utf8')
        : '';
  const line = stderr.split('\n').find((l) => l.trim() !== '');
  if (line != null) return line.trim();
  return e.message?.split('\n')[0] ?? 'no detail available';
}

/** FETCH_HEAD as it was before the attempt; `bytes` null when it did not exist. */
interface FetchHeadBefore {
  bytes: Buffer | null;
  mtime: Date | null;
  path: string;
}

function readFetchHeadBefore(repo: string): FetchHeadBefore | string {
  const where = gitRead(repo, ['rev-parse', '--git-path', 'FETCH_HEAD']);
  if (!where.ok) return `FETCH_HEAD could not be located: ${where.error}`;
  const path = resolve(repo, where.value.trim());
  try {
    return {bytes: readFileSync(path), mtime: statSync(path).mtime, path};
  } catch (error) {
    if ((error as {code?: string}).code === 'ENOENT') {
      return {bytes: null, mtime: null, path};
    }
    return `FETCH_HEAD could not be read: ${error instanceof Error ? error.message : String(error)}`;
  }
}

/** FETCH_HEAD still holds the bytes and time it had before the attempt. */
function unchanged(before: FetchHeadBefore): boolean {
  if (before.bytes == null || before.mtime == null) return false;
  try {
    return (
      readFileSync(before.path).equals(before.bytes) &&
      statSync(before.path).mtime.getTime() === before.mtime.getTime()
    );
  } catch {
    return false;
  }
}

/** Put FETCH_HEAD back after a failed fetch. Returns what was done, in words. */
function restoreFetchHead(before: FetchHeadBefore | string): string {
  if (typeof before === 'string') {
    return `not restored (${before}); a later fetch-age reading may be wrong`;
  }
  try {
    if (before.bytes == null || before.mtime == null) {
      let now: Buffer | null = null;
      try {
        now = readFileSync(before.path);
      } catch {
        return 'unchanged (there was none, and the failed fetch wrote none)';
      }
      if (now.length > 0) {
        return 'left as the failed fetch wrote it (there was none before, and it is not empty)';
      }
      rmSync(before.path);
      return 'removed the empty FETCH_HEAD the failed fetch wrote (there was none before)';
    }
    if (unchanged(before)) return 'unchanged by the failed fetch';
    writeFileSync(before.path, before.bytes);
    utimesSync(before.path, before.mtime, before.mtime);
    return 'restored to its bytes and time from before the failed fetch';
  } catch (error) {
    return `could not be restored (${error instanceof Error ? error.message : String(error)}); a later fetch-age reading may be wrong`;
  }
}

/** Why the fetch must not run, or null when it may. */
export function refuseReason(repo: string): string | null {
  const url = gitRead(repo, ['config', '--get', 'remote.origin.url']);
  if (!url.ok) return 'this repo has no origin remote';
  const specs = gitRead(repo, ['config', '--get-all', 'remote.origin.fetch']);
  if (!specs.ok) return 'origin has no fetch refspec';
  const lines = specs.value.split('\n').filter((l) => l.trim() !== '');
  if (lines.length !== 1 || lines[0] !== DEFAULT_REFSPEC) {
    return `origin's fetch refspec is not the one default (${DEFAULT_REFSPEC}): ${lines.join(', ')}`;
  }
  return null;
}

export function runFetch(repo: string, now: () => Date): FetchOutcome {
  const lastFetch = readFetchAge(repo);
  const command = fetchCommand(repo);
  const refused = refuseReason(repo);
  if (refused != null) {
    return {
      command: `git -C ${repo} config --get-all remote.origin.fetch`,
      fetchHead: 'untouched: the fetch did not run',
      kind: 'couldNotCheck',
      lastFetch,
      ranAt: null,
      reason: `fetch refused: ${refused}`,
      refused: true,
    };
  }
  const fetchHeadBefore = readFetchHeadBefore(repo);
  const started = now();
  try {
    execFileSync('git', fetchArgv(repo), {
      encoding: 'utf8',
      env: {...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0'},
      killSignal: 'SIGTERM',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: FETCH_TIMEOUT_MS,
    });
  } catch (error) {
    return {
      command,
      fetchHead: restoreFetchHead(fetchHeadBefore),
      kind: 'couldNotCheck',
      lastFetch,
      ranAt: started.toISOString(),
      reason: `fetch failed: ${firstLine(error)}`,
      refused: false,
    };
  }
  return {
    command,
    durationMs: now().getTime() - started.getTime(),
    kind: 'checked',
    ranAt: started.toISOString(),
  };
}
