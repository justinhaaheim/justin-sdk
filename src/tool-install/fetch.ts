/**
 * `justin-sdk tool fetch`: fetch one install's remote, measure how far behind
 * it is, and write its record (home-base-5igc3.100 D5, D6).
 *
 * The measurement, in `current/`:
 *   1. HEAD (`git rev-parse HEAD`) and the checked-out branch;
 *   2. `git fetch origin +refs/heads/<branch>:refs/remotes/origin/<branch>`,
 *      within the timeout (an explicit refspec, so the tracking ref is updated
 *      whatever the clone's configured refspec is);
 *   3. `origin/<branch>`'s commit, and behind/ahead from one
 *      `git rev-list --left-right --count HEAD...origin/<branch>`;
 *   4. dirty from `git status --porcelain`, `.installed.json` not counted.
 *
 * Any step that fails writes a FAILED record with its reason: a failed fetch
 * never leaves an older "checked" record standing as if it were fresh (rule 7).
 * The record is written by `writeToolInstallRecord` (temp file and rename).
 *
 * `tool fetch` retries (home-base-5igc3.100.7 F4): `fetchInstallsWithRetries`
 * fetches every install once, then only those whose measurement failed, up
 * to {@link FETCH_RETRY_ATTEMPTS} attempts in all. Only an install's final
 * attempt writes its record, so a reader between two attempts still sees the
 * last record, never a failure the next attempt may undo. `fetchInstall` is
 * one attempt that always writes: install, upgrade and rollback use it.
 */

import type {GitOptions, GitRunner} from './git';

import {
  carriedBehindSince,
  type FailedRecord,
  INSTALLED_MARKER_FILE,
  nextBehindSince,
  readToolInstallRecord,
  type RecordRead,
  TOOL_INSTALL_RECORD_VERSION,
  type ToolInstallRecord,
  toolInstallRecordPath,
  writeToolInstallRecord,
} from './tool-installs';

/** Per install (D6): a fetch that takes longer is recorded as failed. */
export const FETCH_TIMEOUT_MS = 60 * 1000;

/** Local git reads (no network) get this long. */
export const LOCAL_GIT_TIMEOUT_MS = 15 * 1000;

/**
 * Attempts per install, the first included (home-base-5igc3.100.7 F4). A
 * fetch just after the Mac wakes often fails before the network is up, and
 * one failed fetch turns the hourly tool-fetch chore red and posts a chores
 * edge banner. The policy is `claude-usage sample`'s, USAGE_RETRY_ATTEMPTS and
 * USAGE_RETRY_DELAYS_MS in ../claude-usage.ts: 3 attempts, 10 s then 30 s
 * apart. These are their own constants so the two policies can change apart.
 * Worst case for one install: 3 fetches of {@link FETCH_TIMEOUT_MS} plus 40 s
 * of waiting; the chore's timeout in home-base src/chores/jobs.ts covers it.
 */
export const FETCH_RETRY_ATTEMPTS = 3;

/** The wait before attempt 2, then 3; the last entry repeats past them. */
export const FETCH_RETRY_DELAYS_MS: readonly number[] = [10_000, 30_000];

const SHA_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;

export interface FetchDeps {
  env: Readonly<Record<string, string | undefined>>;
  git: GitRunner;
  /** Overrides `/usr/bin/git` (tests). */
  gitPath?: string;
  /** The clock; read once, when the measurement ends. */
  now: () => Date;
  recordDir: string;
  timeoutMs: number;
}

export type FetchOutcome =
  | {
      error: string;
      kind: 'failed';
      name: string;
      /** The failed record could not be written either: why. */
      writeError: string | null;
    }
  | {
      kind: 'checked';
      name: string;
      record: ToolInstallRecord & {result: 'checked'};
      recordPath: string;
    }
  | {
      error: string;
      kind: 'unwritten';
      name: string;
      record: ToolInstallRecord & {result: 'checked'};
    };

function gitOptions(
  deps: FetchDeps,
  cwd: string,
  timeoutMs: number,
): GitOptions {
  return {cwd, env: deps.env, gitPath: deps.gitPath, timeoutMs};
}

/** One line of output, or null when it is not exactly one non-empty line. */
function oneLine(stdout: string): string | null {
  const line = stdout.trim();
  return line === '' || line.includes('\n') ? null : line;
}

/**
 * Whether `git status --porcelain=v1 -z` lists anything but the marker. Each
 * entry is `XY <path>`; a rename adds its old path as the next entry, and a
 * rename is itself a change, so counting every entry whose path is not the
 * marker is enough.
 */
export function isDirty(porcelainZ: string): boolean {
  return porcelainZ
    .split('\0')
    .filter((entry) => entry !== '')
    .some((entry) => entry.slice(3) !== INSTALLED_MARKER_FILE);
}

/** `ahead\tbehind` from `rev-list --left-right --count HEAD...<remote>`. */
export function parseLeftRight(
  stdout: string,
): {ahead: number; behind: number} | null {
  const match = /^(\d+)\s+(\d+)$/u.exec(stdout.trim());
  if (match == null) return null;
  return {ahead: Number(match[1]), behind: Number(match[2])};
}

/** The commit HEAD names, by git; null with why when it cannot say. */
export function gitHead(
  deps: FetchDeps,
  cwd: string,
): {error: string; sha: null} | {sha: string} {
  const result = deps.git(
    ['rev-parse', '--verify', 'HEAD^{commit}'],
    gitOptions(deps, cwd, LOCAL_GIT_TIMEOUT_MS),
  );
  if (result.kind === 'failed') return {error: result.error, sha: null};
  const sha = oneLine(result.stdout);
  if (sha == null || !SHA_PATTERN.test(sha)) {
    return {
      error: `git rev-parse HEAD printed "${result.stdout.trim()}"`,
      sha: null,
    };
  }
  return {sha};
}

/** The checked-out branch, or why there is none (a detached HEAD). */
export function gitBranch(
  deps: FetchDeps,
  cwd: string,
): {branch: string} | {branch: null; error: string} {
  const result = deps.git(
    ['symbolic-ref', '--quiet', '--short', 'HEAD'],
    gitOptions(deps, cwd, LOCAL_GIT_TIMEOUT_MS),
  );
  if (result.kind === 'failed') {
    return {
      branch: null,
      error: `no checked-out branch (is HEAD detached?): ${result.error}`,
    };
  }
  const branch = oneLine(result.stdout);
  if (branch == null) {
    return {branch: null, error: 'git symbolic-ref printed no branch'};
  }
  return {branch};
}

/** `git remote get-url origin`, or why not. */
export function gitRemoteUrl(
  deps: FetchDeps,
  cwd: string,
): {error: string; url: null} | {url: string} {
  const result = deps.git(
    ['remote', 'get-url', 'origin'],
    gitOptions(deps, cwd, LOCAL_GIT_TIMEOUT_MS),
  );
  if (result.kind === 'failed') return {error: result.error, url: null};
  const url = oneLine(result.stdout);
  return url == null
    ? {error: 'git remote get-url printed nothing', url: null}
    : {url};
}

type Measured =
  | {
      ahead: number;
      behind: number;
      dirty: boolean;
      headSha: string;
      kind: 'measured';
      remoteSha: string;
    }
  | {error: string; headSha: string | null; kind: 'failed'};

function measure(deps: FetchDeps, cwd: string): Measured {
  const head = gitHead(deps, cwd);
  if (head.sha == null) {
    return {
      error: `HEAD could not be read: ${head.error}`,
      headSha: null,
      kind: 'failed',
    };
  }
  const headSha = head.sha;
  const fail = (error: string): Measured => ({error, headSha, kind: 'failed'});

  const branch = gitBranch(deps, cwd);
  if (branch.branch == null) return fail(branch.error);
  const tracking = `refs/remotes/origin/${branch.branch}`;

  const fetched = deps.git(
    [
      'fetch',
      '--quiet',
      '--no-tags',
      'origin',
      `+refs/heads/${branch.branch}:${tracking}`,
    ],
    gitOptions(deps, cwd, deps.timeoutMs),
  );
  if (fetched.kind === 'failed') return fail(fetched.error);

  const remote = deps.git(
    ['rev-parse', '--verify', `${tracking}^{commit}`],
    gitOptions(deps, cwd, LOCAL_GIT_TIMEOUT_MS),
  );
  if (remote.kind === 'failed') return fail(remote.error);
  const remoteSha = oneLine(remote.stdout);
  if (remoteSha == null || !SHA_PATTERN.test(remoteSha)) {
    return fail(`git rev-parse ${tracking} printed "${remote.stdout.trim()}"`);
  }

  const counted = deps.git(
    ['rev-list', '--left-right', '--count', `HEAD...${tracking}`],
    gitOptions(deps, cwd, LOCAL_GIT_TIMEOUT_MS),
  );
  if (counted.kind === 'failed') return fail(counted.error);
  const counts = parseLeftRight(counted.stdout);
  if (counts == null) {
    return fail(`git rev-list --count printed "${counted.stdout.trim()}"`);
  }

  const status = deps.git(
    ['status', '--porcelain=v1', '-z', '--untracked-files=normal'],
    gitOptions(deps, cwd, LOCAL_GIT_TIMEOUT_MS),
  );
  if (status.kind === 'failed') return fail(status.error);

  return {
    ahead: counts.ahead,
    behind: counts.behind,
    dirty: isDirty(status.stdout),
    headSha,
    kind: 'measured',
    remoteSha,
  };
}

/** What one fetch target needs: its name and its `current/` folder. */
export interface FetchTarget {
  currentDir: string;
  name: string;
}

/**
 * One attempt whose measurement failed. Nothing is written: the caller writes
 * the failed record with {@link recordFailure} when this is the final attempt.
 */
interface AttemptFailed {
  /** When the measurement ended: the failed record's checkedAt. */
  checkedAt: string;
  error: string;
  headSha: string | null;
  kind: 'attempt-failed';
  name: string;
  /** The record as it stood when the attempt began. */
  previous: RecordRead;
}

/**
 * Measure once. A measurement that worked writes its checked record now; one
 * that failed writes nothing and is returned as `attempt-failed`.
 */
function attemptFetch(
  deps: FetchDeps,
  install: FetchTarget,
): AttemptFailed | Exclude<FetchOutcome, {kind: 'failed'}> {
  const {currentDir, name} = install;
  const previous: RecordRead = readToolInstallRecord(
    toolInstallRecordPath(deps.recordDir, name),
  );
  const measured = measure(deps, currentDir);
  const checkedAt = deps.now().toISOString();

  if (measured.kind === 'failed') {
    return {
      checkedAt,
      error: measured.error,
      headSha: measured.headSha,
      kind: 'attempt-failed',
      name,
      previous,
    };
  }

  const record: ToolInstallRecord & {result: 'checked'} = {
    ahead: measured.ahead,
    behind: measured.behind,
    behindSince: nextBehindSince({
      behind: measured.behind,
      checkedAt,
      headSha: measured.headSha,
      name,
      previous,
    }),
    checkedAt,
    dirty: measured.dirty,
    headSha: measured.headSha,
    name,
    remoteSha: measured.remoteSha,
    result: 'checked',
    version: TOOL_INSTALL_RECORD_VERSION,
  };
  const written = writeToolInstallRecord(deps.recordDir, record);
  if (written.kind === 'failed') {
    return {error: written.error, kind: 'unwritten', name, record};
  }
  return {kind: 'checked', name, record, recordPath: written.path};
}

/**
 * Write the FAILED record of an install's final attempt: a failed fetch never
 * leaves an older checked record standing as if it were fresh (rule 7). It
 * carries behindSince across the failure while HEAD is unchanged.
 */
function recordFailure(
  deps: FetchDeps,
  measured: AttemptFailed,
): Extract<FetchOutcome, {kind: 'failed'}> {
  const {name, previous} = measured;
  const record: FailedRecord = {
    behindSince:
      measured.headSha == null
        ? null
        : carriedBehindSince({headSha: measured.headSha, name, previous}),
    checkedAt: measured.checkedAt,
    error: measured.error,
    headSha: measured.headSha,
    name,
    result: 'failed',
    version: TOOL_INSTALL_RECORD_VERSION,
  };
  const written = writeToolInstallRecord(deps.recordDir, record);
  return {
    error: measured.error,
    kind: 'failed',
    name,
    writeError: written.kind === 'failed' ? written.error : null,
  };
}

/**
 * Fetch one install once and write its record. Never throws. `checked` and
 * `failed` both wrote their record (unless `writeError` says otherwise);
 * `unwritten` measured but could not write.
 */
export function fetchInstall(
  deps: FetchDeps,
  install: FetchTarget,
): FetchOutcome {
  const tried = attemptFetch(deps, install);
  return tried.kind === 'attempt-failed' ? recordFailure(deps, tried) : tried;
}

// ─── retries (home-base-5igc3.100.7 F4) ─────────────────────────────────────

export interface FetchRetryPolicy {
  /** Attempts per install, the first included; 1 means no retry. */
  attempts: number;
  /** The wait before attempt 2, 3, …; the last entry repeats past them. */
  delaysMs: readonly number[];
  /** Injected, so tests never sleep. */
  sleep: (ms: number) => Promise<void>;
}

/** An attempt that failed before the install's final one. It wrote nothing. */
export interface EarlierFailedAttempt {
  /** 1-based. */
  attempt: number;
  error: string;
  /** When its measurement ended (ISO). */
  failedAt: string;
}

/** The wait before a retry pass, for a caller that prints progress. */
export interface FetchRetryWait {
  /** The attempt about to be made, 1-based: 2 or more. */
  attempt: number;
  /** Attempts per install, the first included. */
  attempts: number;
  delayMs: number;
  /** The installs that will be tried again, in order. */
  names: string[];
}

export interface RetriedFetch<I extends FetchTarget> {
  /** Every attempt that failed before the final one, oldest first. */
  failedAttempts: EarlierFailedAttempt[];
  install: I;
  /** The final attempt's outcome: the only attempt that wrote a record. */
  outcome: FetchOutcome;
}

interface RetryEntry<I extends FetchTarget> {
  failedAttempts: EarlierFailedAttempt[];
  install: I;
  /** Null until the install's final attempt. */
  outcome: FetchOutcome | null;
}

/**
 * Fetch every install, then retry only those whose measurement failed, one
 * pass per attempt with one wait before each pass, until each has worked or
 * used `policy.attempts`. An attempt that worked writes its record at once;
 * a failed one writes nothing unless it is the last, which writes the failed
 * record with the last error. A record that could not be written is not
 * retried: the fetch itself worked. Results come back in the input's order.
 * Never throws while `policy.sleep` and `onWait` do not.
 */
export async function fetchInstallsWithRetries<I extends FetchTarget>(
  deps: FetchDeps,
  installs: readonly I[],
  policy: FetchRetryPolicy,
  onWait?: (wait: FetchRetryWait) => void,
): Promise<RetriedFetch<I>[]> {
  const attempts = Math.max(1, policy.attempts);
  const entries: RetryEntry<I>[] = installs.map((install) => ({
    failedAttempts: [],
    install,
    outcome: null,
  }));
  let pending = entries;
  for (let attempt = 1; pending.length > 0; attempt += 1) {
    const final = attempt >= attempts;
    const failing: RetryEntry<I>[] = [];
    for (const entry of pending) {
      const tried = attemptFetch(deps, entry.install);
      if (tried.kind !== 'attempt-failed') {
        entry.outcome = tried;
      } else if (final) {
        entry.outcome = recordFailure(deps, tried);
      } else {
        entry.failedAttempts.push({
          attempt,
          error: tried.error,
          failedAt: tried.checkedAt,
        });
        failing.push(entry);
      }
    }
    pending = failing;
    if (pending.length > 0) {
      const delayMs =
        policy.delaysMs[Math.min(attempt - 1, policy.delaysMs.length - 1)] ?? 0;
      onWait?.({
        attempt: attempt + 1,
        attempts,
        delayMs,
        names: pending.map((entry) => entry.install.name),
      });
      await policy.sleep(delayMs);
    }
  }
  return entries.map((entry) => {
    // The loop ends only when no install is pending, and the final attempt
    // always sets an outcome, so this cannot fire.
    if (entry.outcome == null) {
      throw new Error(
        `tool fetch: ${entry.install.name} has no final attempt (a bug in fetchInstallsWithRetries)`,
      );
    }
    return {
      failedAttempts: entry.failedAttempts,
      install: entry.install,
      outcome: entry.outcome,
    };
  });
}
