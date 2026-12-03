/**
 * Every session's commits in one checkout from ONE `git log` and ONE
 * `git cat-file --batch-check` (home-base-qzftf.24.2). One Triage load ran
 * both per session: 297 `git log --all` and 266 `cat-file` in 34 and 30
 * checkouts, 563 of its 905 git processes (measured 2026-12-02).
 *
 * The answer each session gets is the one its own calls gave, so
 * `attributeCommits` runs unchanged, per session, with runners that serve its
 * calls from the shared ones:
 *
 *  - cat-file answers each stdin line on its own, so the batch of every
 *    session's names gives each name the line a batch of its own gave. Each
 *    session then judges its own lines exactly as before
 *    (`batchShortShaLookups`).
 *  - `git log --all --since=<T>` walks from every ref, newest first, and stops
 *    at each commit older than T without walking its parents (git's
 *    `--since`, unlike `--since-as-filter`). Run from the earliest session's
 *    T, the walk is the same as a later session's until it reaches the first
 *    commit older than that session's T; from there the later session's walk
 *    shows nothing more. So a session's own output is the shared output up to
 *    the first line older than its own T (`windowLogPrefix`). In a history
 *    whose committer times go backwards, the lines after that one can hold
 *    newer commits, which its own walk would not have shown, so the cut is at
 *    that line, never a filter by time. git reads `--since=<ISO>` to the
 *    whole second, dropping the milliseconds (measured 2026-12-02 on git
 *    2.54.0 with `git rev-parse --since=…`; tests/thread-shared-commit-git
 *    checks it on the git that runs the tests).
 *
 * A shared call that fails, or whose output cannot be cut or split with
 * certainty, is never served: each session then runs its own call, exactly
 * as before, so a failure stays that session's own failure and is never an
 * empty list (critical rule 7). Every other call (the per-sha rev-parse a
 * session falls back to) runs as before.
 */

import type {
  CommitEvidence,
  GitInputRunner,
  GitRun,
  GitRunner,
  SessionCommits,
} from './session-commits';

import {
  attributeCommits,
  BATCH_CHECK_ARGS,
  batchableShortShas,
  batchName,
  commitWindows,
  earliestWindowStart,
  shortShasOf,
  windowLogArgs,
} from './session-commits';

/** A git runner bound to one checkout, with or without stdin. */
export type CheckoutGitRunner = (
  args: string[],
  input?: string,
) => Promise<GitRun>;

type Attributed =
  | {ok: false; reason: string}
  | {ok: true; value: Extract<SessionCommits, {source: 'transcript'}>};

/** git's own reading of `--since=<new Date(ms).toISOString()>`: the whole second. */
export function sinceSeconds(ms: number): number {
  return Math.floor(ms / 1000);
}

/**
 * The lines of a shared `git log --all --since=<earlier> --format=%H %ct`
 * that a run from `seconds` would have printed: every line up to the first
 * commit older than `seconds`. Null when any line is not `<sha> <seconds>`,
 * because then the cut cannot be placed with certainty.
 */
export function windowLogPrefix(
  stdout: string,
  seconds: number,
): string | null {
  const kept: string[] = [];
  for (const line of stdout.split('\n')) {
    if (line.trim() === '') continue;
    const match = /^[0-9a-f]{40} (\d+)$/.exec(line.trim());
    if (match == null) return null;
    if (Number(match[1]) < seconds) break;
    kept.push(line);
  }
  return kept.length === 0 ? '' : `${kept.join('\n')}\n`;
}

/** One session's own `git log`, as `attributeCommits` would run it. */
interface OwnLog {
  args: string[];
  earliest: number;
}

function ownLogOf(
  evidence: Pick<CommitEvidence, 'calls' | 'confirmations'>,
): OwnLog | null {
  const windowed = commitWindows(evidence.calls);
  if (!windowed.ok) return null;
  const earliest = earliestWindowStart(windowed.windows);
  // A time git might read differently (before 1970, or not finite) is never
  // shared: that session runs its own log.
  if (earliest == null || !Number.isFinite(earliest) || earliest < 0) {
    return null;
  }
  return {args: windowLogArgs(earliest), earliest};
}

function sameArgs(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((arg, index) => arg === b[index]);
}

/**
 * The shared cat-file's line for each name, or null when it cannot be split
 * per name with certainty (git failed, or the line count is not the name count).
 */
async function sharedBatch(
  names: readonly string[],
  run: CheckoutGitRunner,
): Promise<Map<string, string> | null> {
  if (names.length === 0) return null;
  const batch = await run(BATCH_CHECK_ARGS, `${names.join('\n')}\n`);
  if (batch.kind !== 'ok') return null;
  const lines = batch.stdout.split('\n');
  if (lines.at(-1) === '') lines.pop();
  if (lines.length !== names.length) return null;
  return new Map(names.map((name, index) => [name, lines[index] ?? '']));
}

/**
 * Each request's `attributeCommits` answer, in request order, from at most
 * one shared cat-file and one shared log for the checkout `run` is bound to
 * (plus each session's own call wherever a shared one cannot be served).
 */
export async function attributeCommitsShared(
  requests: readonly Pick<CommitEvidence, 'calls' | 'confirmations'>[],
  run: CheckoutGitRunner,
): Promise<Attributed[]> {
  const names: string[] = [];
  const seen = new Set<string>();
  for (const request of requests) {
    const shorts = shortShasOf(request.confirmations);
    if (!batchableShortShas(shorts)) continue;
    for (const name of shorts.map(batchName)) {
      if (seen.has(name)) continue;
      seen.add(name);
      names.push(name);
    }
  }
  const ownLogs = requests.map(ownLogOf);
  const earliest = Math.min(
    ...ownLogs.flatMap((own) => (own == null ? [] : [own.earliest])),
  );
  const [batchLines, sharedLog] = await Promise.all([
    sharedBatch(names, run),
    Number.isFinite(earliest)
      ? run(windowLogArgs(earliest))
      : Promise.resolve(null),
  ]);

  return await Promise.all(
    requests.map(async (request, index) => {
      const own = ownLogs[index] ?? null;
      const git: GitRunner = async (args) => {
        if (
          own != null &&
          sharedLog?.kind === 'ok' &&
          sameArgs(args, own.args)
        ) {
          const prefix = windowLogPrefix(
            sharedLog.stdout,
            sinceSeconds(own.earliest),
          );
          if (prefix != null) return {kind: 'ok', stdout: prefix};
        }
        return await run(args);
      };
      const batch: GitInputRunner = async (args, input) => {
        if (batchLines != null && sameArgs(args, BATCH_CHECK_ARGS)) {
          const asked = input.split('\n');
          if (asked.at(-1) === '') asked.pop();
          const lines = asked.map((name) => batchLines.get(name));
          if (lines.every((line) => line != null)) {
            return {kind: 'ok', stdout: `${lines.join('\n')}\n`};
          }
        }
        return await run(args, input);
      };
      return await attributeCommits(request, git, batch);
    }),
  );
}
