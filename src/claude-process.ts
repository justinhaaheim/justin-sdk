/**
 * The process facts behind `triage live` (home-base-5igc3.103.2; F1 and S3 in
 * the design of home-base-5igc3.103) and the inbox (home-base-5igc3.123.1 A5):
 * which sessions have a live claude process, from Claude Code's own registry,
 * verified with ONE `ps` per run. Moved here from home-base's
 * src/triage/live-process.ts so the inbox can share it.
 *
 * The registry (measured 2026-12-19, Claude Code 2.1.341 and 2.1.353):
 * `<claude config dir>/sessions/<pid>.json`, with `pid`, `sessionId`,
 * `procStart` (equal to `ps -o lstart=` under TZ=UTC and LC_ALL=C, runs of
 * spaces collapsed), `startedAt` (ms), `status` ("busy" or "idle"),
 * `statusUpdatedAt` and `kind`. Beside each json sits `<pid>.<hash>.key`: a
 * secret. Names are filtered on `.json` before anything is read, and nothing
 * else is ever opened, copied or printed.
 *
 * An entry is live only when `ps` lists its pid with a start time equal to
 * its `procStart`: identity is pid AND start time, as in quiet (D5). The
 * listing is `ps -axo pid=,stat=,lstart=`: measured 2026-12-19 at about
 * 0.035 s of CPU for 1,600 processes, where `ps -p` with more than one pid
 * took about 0.28 s and quiet's full columns (with `tty`) about 0.3 s. A
 * listing that failed, timed out or lacks this very process is a failed
 * listing (the sandbox's empty answer), never "not running" and never "not
 * stopped" (critical rule 7).
 */
import type {RegistryRead} from './claude-registry';

import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';

import {
  collapse,
  errorText,
  readRegistry,
  registryDir,
} from './claude-registry';
import {quietPsEnv} from './quiet/state';

/** One `ps` run's outcome (home-base's src/quiet/ps.ts has the same shape). */
export interface PsOutput {
  /** Why the program could not run at all, or null when it ran. */
  error: string | null;
  /** The signal that ended it (a timeout's SIGKILL), or null when it exited. */
  signal: string | null;
  status: number | null;
  stderr: string;
  stdout: string;
}

export type PsRunner = (args: readonly string[]) => PsOutput;

/**
 * `/bin/ps` under LC_ALL=C and TZ=UTC (`quietPsEnv`, the form every recorded
 * start time uses), killed after `timeoutMs`.
 */
export function makeProcessPs(timeoutMs = 30_000): PsRunner {
  return (args) => {
    const result = spawnSync('/bin/ps', [...args], {
      encoding: 'utf8',
      env: quietPsEnv(process.env),
      killSignal: 'SIGKILL',
      maxBuffer: 64 * 1024 * 1024,
      timeout: timeoutMs,
    });
    return {
      error: result.error == null ? null : result.error.message,
      signal: result.signal ?? null,
      status: result.status,
      stderr: result.stderr ?? '',
      stdout: result.stdout ?? '',
    };
  };
}

export type ProcessStat = {startedAt: string; stat: string};

export type ProcessTable =
  | {byPid: Map<number, ProcessStat>; kind: 'listed'}
  | {kind: 'failed'; why: string};

const STAT_LINE =
  /^\s*(\d+)\s+(\S+)\s+([A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s*$/u;

function psFailure(output: PsOutput): string {
  if (output.error != null) return `ps could not run: ${output.error}`;
  if (output.signal != null) {
    return `ps was ended by ${output.signal} (it took longer than its time limit)`;
  }
  const stderr = output.stderr.trim();
  return `ps exited ${String(output.status)}${stderr === '' ? '' : `: ${stderr}`}`;
}

/**
 * Every process's stat and start time, from one `ps -axo pid=,stat=,lstart=`
 * (`run` is quiet's `makePs`: /bin/ps under TZ=UTC and LC_ALL=C, killed after
 * 30 s). Strict: one line that does not parse fails the listing, because a
 * skipped line could be the claude process asked about.
 */
export function listProcessStats(run: PsRunner, selfPid: number): ProcessTable {
  const output = run(['-axo', 'pid=,stat=,lstart=']);
  // NC-L7's rule: a killed ps may have printed part of its answer; none of it is trusted.
  if (output.error != null || output.signal != null || output.status !== 0) {
    return {kind: 'failed', why: psFailure(output)};
  }
  const byPid = new Map<number, ProcessStat>();
  for (const [index, line] of output.stdout.split('\n').entries()) {
    if (line.trim() === '') continue;
    const match = STAT_LINE.exec(line);
    if (match == null) {
      return {kind: 'failed', why: `ps line ${index + 1} did not parse`};
    }
    byPid.set(Number(match[1]), {
      startedAt: collapse(match[3] ?? ''),
      stat: match[2] ?? '',
    });
  }
  if (!byPid.has(selfPid)) {
    return {
      kind: 'failed',
      why: `ps did not list this process (pid ${selfPid}), so it cannot see the others either; in Claude Code, run it with the sandbox off`,
    };
  }
  return {byPid, kind: 'listed'};
}

/** One session's process, as LS1 reads it. */
export type SessionProcess =
  /** The registry was read whole and no live entry names the session. */
  | {kind: 'none'}
  | {
      kind: 'live';
      pid: number;
      /** Its `ps -o lstart=` start time, as the registry and the pause record hold it (not printed). */
      procStart: string;
      registryStatus: string | null;
      startedAtMs: number;
      statusUpdatedAtMs: number | null;
      /** ps stat holds `T`: stopped (SIGSTOP, Ctrl-Z, a debugger). */
      stopped: boolean;
      /** The registry's `waitingFor` (home-base-5igc3.123.1); null when it has none. */
      waitingFor: string | null;
    }
  | {
      kind: 'unknown';
      /** The one registry entry that names it, when there is exactly one. */
      pid: number | null;
      reason: string;
      registryStatus: string | null;
      startedAtMs: number | null;
      statusUpdatedAtMs: number | null;
    };

/** Pure: the session's process from the registry and the one listing. */
export function processOfSession(
  sessionId: string,
  registry: RegistryRead,
  table: ProcessTable,
): SessionProcess {
  if (registry.kind === 'unreadable') {
    return {
      kind: 'unknown',
      pid: null,
      reason: registry.reason,
      registryStatus: null,
      startedAtMs: null,
      statusUpdatedAtMs: null,
    };
  }
  const named = registry.entries.filter(
    (entry) => entry.sessionId === sessionId,
  );
  const only = named.length === 1 ? named[0] : undefined;
  const unknown = (reason: string): SessionProcess => ({
    kind: 'unknown',
    pid: only?.pid ?? null,
    reason,
    registryStatus: only?.status ?? null,
    startedAtMs: only?.startedAtMs ?? null,
    statusUpdatedAtMs: only?.statusUpdatedAtMs ?? null,
  });
  const problems = registry.problems.length;
  const unread = `${problems} of ${registry.files} files of Claude Code's session registry could not be read (${registry.problems[0] ?? ''})`;
  if (table.kind === 'failed') {
    if (named.length === 0 && problems === 0) return {kind: 'none'};
    return unknown(
      named.length === 0 ? unread : `the process listing failed: ${table.why}`,
    );
  }
  const live = named.filter(
    (entry) => table.byPid.get(entry.pid)?.startedAt === entry.procStart,
  );
  if (live.length > 1) {
    return unknown(
      `${live.length} live entries of Claude Code's session registry name it (pids ${live.map((entry) => entry.pid).join(', ')})`,
    );
  }
  const entry = live[0];
  if (entry == null) {
    return problems === 0 ? {kind: 'none'} : unknown(unread);
  }
  return {
    kind: 'live',
    pid: entry.pid,
    procStart: entry.procStart,
    registryStatus: entry.status,
    startedAtMs: entry.startedAtMs,
    statusUpdatedAtMs: entry.statusUpdatedAtMs,
    stopped: (table.byPid.get(entry.pid)?.stat ?? '').includes('T'),
    waitingFor: entry.waitingFor,
  };
}

/** The `registry` key of the output. */
export function registryState(
  registry: RegistryRead,
  table: ProcessTable,
): {
  liveSessions: number | null;
  reason: string | null;
  state: 'ok' | 'unreadable';
} {
  if (registry.kind === 'unreadable') {
    return {liveSessions: null, reason: registry.reason, state: 'unreadable'};
  }
  if (table.kind === 'failed') {
    return {
      liveSessions: null,
      reason: `which registry entries are live is unknown: the process listing failed: ${table.why}`,
      state: 'unreadable',
    };
  }
  const live = new Set(
    registry.entries
      .filter(
        (entry) => table.byPid.get(entry.pid)?.startedAt === entry.procStart,
      )
      .map((entry) => entry.sessionId),
  );
  if (registry.problems.length > 0) {
    return {
      liveSessions: live.size,
      reason: `${registry.problems.length} of ${registry.files} files could not be read: ${registry.problems.join('; ')}`,
      state: 'unreadable',
    };
  }
  return {liveSessions: live.size, reason: null, state: 'ok'};
}

/**
 * The `ps` stand-in of a `--fixture` run: `<folder>/ps.json`, `{selfPid,
 * output: {stdout, status, signal, error, stderr}}`. Real `ps` never runs
 * against fixture pids; a missing or bad file is a failed listing.
 */
export function fixturePs(folder: string): {run: PsRunner; selfPid: number} {
  const failed = (why: string): {run: PsRunner; selfPid: number} => ({
    run: () => ({
      error: why,
      signal: null,
      status: null,
      stderr: '',
      stdout: '',
    }),
    selfPid: -1,
  });
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(join(folder, 'ps.json'), 'utf8'));
  } catch (error) {
    return failed(
      `the fixture's ps.json could not be read: ${errorText(error)}`,
    );
  }
  const v = value as {output?: Partial<PsOutput>; selfPid?: unknown} | null;
  if (v == null || typeof v.selfPid !== 'number' || v.output == null) {
    return failed("the fixture's ps.json has no selfPid or output");
  }
  const output: PsOutput = {
    error: v.output.error ?? null,
    signal: v.output.signal ?? null,
    status: v.output.status ?? 0,
    stderr: v.output.stderr ?? '',
    stdout: v.output.stdout ?? '',
  };
  return {run: () => output, selfPid: v.selfPid};
}

/**
 * home-base-5igc3.123.1 A5: each session's process for the inbox, from this
 * Mac's registry and ONE `ps` listing, both read on the first call only. A
 * registry with no entry runs no `ps`. Only the inbox's real wiring builds
 * it: a test that injects its panes never reads this Mac's registry.
 */
export function realSessionProcesses(
  env: Record<string, string | undefined>,
  selfPid: number = process.pid,
): (sessionId: string) => SessionProcess {
  let read: {registry: RegistryRead; table: ProcessTable} | null = null;
  return (sessionId) => {
    if (read == null) {
      const registry = readRegistry(registryDir(env));
      const table: ProcessTable =
        registry.kind === 'read' && registry.entries.length === 0
          ? {byPid: new Map(), kind: 'listed'}
          : listProcessStats(makeProcessPs(), selfPid);
      read = {registry, table};
    }
    return processOfSession(sessionId, read.registry, read.table);
  };
}
