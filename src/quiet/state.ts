/**
 * Quiet mode's state on disk: the one schema that the home-base `quiet` CLI
 * writes and that the session hook and the chores runner read (epic
 * home-base-9uobg, D1, D4, D5, D6).
 *
 * Node builtins only: the session hook reads this on every prompt and tool
 * batch, so it must load nothing else (D17).
 *
 * Every reader answers three ways: absent (quiet mode was never used here),
 * read, or unreadable with why. A damaged file is never "absent" and never
 * "off" (critical rule 7): a state file that cannot be read may mean processes
 * are paused right now.
 *
 * "Never throws" below holds in real use. Under `bun test`, every function
 * here that resolves the state directory throws instead of resolving to the
 * real one (`quietStateDir`).
 */
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import {homedir} from 'node:os';
import {dirname, join, resolve, sep} from 'node:path';

export type QuietEnv = Readonly<Record<string, string | undefined>>;

/** Overrides the whole state directory; every test and hand run sets it (D27). */
export const QUIET_STATE_DIR_ENV = 'QUIET_STATE_DIR';

export const QUIET_STATE_VERSION = 1;

/** How many characters of a process's args a `pause` line keeps (D5). */
export const ARGS_LIMIT = 200;

function fromEnv(env: QuietEnv, key: string): string | null {
  const value = env[key]?.trim();
  return value == null || value === '' ? null : value;
}

/**
 * Whether this process is an in-process test: `Bun.main` is a test file
 * (bun's default names: `*.test.*`, `*_test.*`, `*.spec.*`, `*_spec.*`).
 * Measured on bun 1.4.5 (2026-11-28, home-base-9uobg.7): `Bun.main` is the
 * running test file's path under `bun test`, and the entry script
 * (`quiet.ts`, the SDK's `cli.ts`, `chores.ts`) otherwise.
 *
 * `NODE_ENV=test` is NOT a marker here any more (second fix round G8,
 * decision E12): `bun test` sets it and its children inherit it, but mise or
 * direnv can leak it into a real shell or session, and the guard then stopped
 * `quiet off` from resuming anything. See `nodeEnvTestRealDir`.
 *
 * `main` is a parameter so a test can check each case; the guard passes the
 * RUNTIME `Bun.main`, never anything a caller injected.
 */
export function runsUnderTest(main: string | null): boolean {
  return main != null && /[._](?:test|spec)\.[cm]?[jt]sx?$/u.test(main);
}

function bunMain(): string | null {
  const main = (globalThis as {Bun?: {main?: unknown}}).Bun?.main;
  return typeof main === 'string' ? main : null;
}

function isUnder(path: string, dir: string): boolean {
  const full = resolve(path);
  const base = resolve(dir);
  return (
    full === base || full.startsWith(base.endsWith(sep) ? base : base + sep)
  );
}

/**
 * The directory `env` resolves to when it is the real one (no usable
 * `QUIET_STATE_DIR`, and `XDG_STATE_HOME` unset or under the home), or null.
 */
function realDirOf(env: QuietEnv): string | null {
  if (fromEnv(env, QUIET_STATE_DIR_ENV) != null) return null;
  const xdg = fromEnv(env, 'XDG_STATE_HOME');
  const home = homedir();
  return xdg == null || isUnder(xdg, home)
    ? join(xdg ?? join(home, '.local', 'state'), 'quiet')
    : null;
}

/**
 * `QUIET_STATE_DIR`, else `$XDG_STATE_HOME/quiet`, else `~/.local/state/quiet`.
 *
 * THROWS in an in-process test (`runsUnderTest`) when the answer would be the
 * real directory. On 2026-11-28 a test whose refusal a negative control had
 * broken wrote its fake episode into the real `~/.local/state/quiet/`, and the
 * session hook then told six live sessions that quiet mode had passed its
 * time limit (home-base-9uobg.7). In real use (the `quiet` CLI, the session
 * hook, chores under launchd) `Bun.main` is no test file, and this returns as
 * before, even when NODE_ENV=test leaked in (E12: the `quiet` CLI then
 * refuses `on` and warns for the rest, `nodeEnvTestRealDir`). No import: the
 * hook's no-state path loads only this file.
 */
export function quietStateDir(env: QuietEnv): string {
  const explicit = fromEnv(env, QUIET_STATE_DIR_ENV);
  if (explicit != null) return explicit;
  const real = realDirOf(env);
  if (real != null && runsUnderTest(bunMain())) {
    throw new Error(
      `quiet: under bun test, refusing the real state directory ${real}: set QUIET_STATE_DIR, or XDG_STATE_HOME outside ${homedir()}, to a directory under $TMPDIR`,
    );
  }
  const xdg = fromEnv(env, 'XDG_STATE_HOME');
  return join(xdg ?? join(homedir(), '.local', 'state'), 'quiet');
}

/**
 * E12 (G8): the real state directory `env` resolves to when this process
 * carries NODE_ENV=test (a child of `bun test`, or a shell where mise or
 * direnv leaked it) and is not itself a test file; else null. The `quiet` CLI
 * refuses `on` then and warns for `off`, `status` and the watchdog, which
 * still resume. Reads the RUNTIME `process.env.NODE_ENV`, like the guard.
 */
export function nodeEnvTestRealDir(env: QuietEnv): string | null {
  if (process.env.NODE_ENV !== 'test' || runsUnderTest(bunMain())) {
    return null;
  }
  return realDirOf(env);
}

export interface QuietPaths {
  dir: string;
  /**
   * `quiet.lock`: held by `quiet on` from reading the state to its last pause,
   * and by `quiet off` and the watchdog for a whole resume (fix round F1,
   * home-base-9uobg.7). Only the CLI takes it.
   */
  lock: string;
  /** `paused.jsonl`, append-only (D5). */
  paused: string;
  /** `sessions/`, the hook's once-per-episode markers (D6). */
  sessions: string;
  /** `state.json`, written whole (D4). */
  state: string;
  /** Where the watchdog's stderr goes, so a crash leaves a trace. */
  watchdogLog: string;
}

export function quietPaths(env: QuietEnv): QuietPaths {
  const dir = quietStateDir(env);
  return {
    dir,
    lock: join(dir, 'quiet.lock'),
    paused: join(dir, 'paused.jsonl'),
    sessions: join(dir, 'sessions'),
    state: join(dir, 'state.json'),
    watchdogLog: join(dir, 'watchdog.log'),
  };
}

/**
 * What a session marker records it was told (D6, D18, D20 to D22): `on`,
 * `ended`, `overdue` (past the deadline and still on) or `unreadable` (the
 * state file could not be read). The last two were added by the session hook
 * (home-base-9uobg.2): each of D21 and D22 is "once per session", apart from
 * the on-message.
 */
export type SessionMarkerKind = 'ended' | 'on' | 'overdue' | 'unreadable';

/**
 * The episode directory of the `unreadable` marker: a state file that cannot
 * be read names no episode. Not a time, so it can never be a real episode.
 */
export const UNREADABLE_MARKER_EPISODE = 'state-unreadable';

/**
 * The markers of one episode (D6): `sessions/<episode>/<session id>.on`,
 * `.ended`, `.overdue` and `.unreadable`, created by the hook with an
 * exclusive create.
 */
export function sessionMarkerPath(
  env: QuietEnv,
  episode: string,
  sessionId: string,
  which: SessionMarkerKind,
): string {
  return join(quietPaths(env).sessions, episode, `${sessionId}.${which}`);
}

// ---------------------------------------------------------------------------
// Process identity, shared by the CLI and the hook
// ---------------------------------------------------------------------------

/**
 * The environment of every `ps` quiet mode runs, in the CLI and in the hook.
 * `LC_ALL=C` gives `lstart` one parseable English form (D5). `TZ=UTC` makes it
 * the same string whatever the zone (fix round F7, home-base-9uobg.7): `lstart`
 * is local time, so a zone change during an episode, or `on` and `off` run
 * with different `TZ`, would make every recorded start time differ, and every
 * paused process would be skipped as reused and stay stopped.
 */
export function quietPsEnv(base: QuietEnv): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(base)) {
    if (value != null) env[key] = value;
  }
  return {...env, LC_ALL: 'C', TZ: 'UTC'};
}

function executableName(path: string): string {
  const last = path.split('/').pop() ?? path;
  return last.startsWith('-') ? last.slice(1) : last;
}

/**
 * Whether a process is Claude Code: its executable is named `claude`, or the
 * first word of its args is (fix round F9: the CLI and the hook must agree).
 * Here, not in the CLI, because the hook may load nothing but this file.
 */
export function isClaudeProcess(comm: string, args: string | null): boolean {
  if (executableName(comm) === 'claude') return true;
  const first = args?.trim().split(/\s+/u)[0] ?? '';
  return executableName(first) === 'claude';
}

// ---------------------------------------------------------------------------
// state.json (D4)
// ---------------------------------------------------------------------------

/**
 * How long past its deadline a state that still says on is not yet overdue
 * (fix round F5): the watchdog polls every 30 s and its resume takes a few
 * more. The hook's "its automatic resume did not run" and chores' note wait
 * this long.
 */
export const OVERDUE_GRACE_MS = 2 * 60 * 1000;

export const ENDED_BY = ['off', 'timeout', 'fallback'] as const;
export type QuietEndedBy = (typeof ENDED_BY)[number];

export interface QuietState {
  /** When the watchdog resumes everything if `quiet off` never runs (D16). */
  deadline: string;
  /** When the episode ended, or null while on. */
  endedAt: string | null;
  /** `off`, `timeout` or `fallback`; null while on. */
  endedBy: QuietEndedBy | null;
  /** The ISO time the episode began; it names the episode. */
  episode: string;
  on: boolean;
  since: string;
  v: typeof QUIET_STATE_VERSION;
  watchdogPid: number | null;
}

export type QuietStateRead =
  | {kind: 'absent'; path: string}
  | {kind: 'read'; path: string; state: QuietState}
  | {kind: 'unreadable'; path: string; why: string};

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorCode(error: unknown): string | null {
  const code = (error as {code?: unknown} | null)?.code;
  return typeof code === 'string' ? code : null;
}

function isInstant(value: unknown): value is string {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value));
}

function isPid(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

function isEndedBy(value: unknown): value is QuietEndedBy {
  return (
    typeof value === 'string' && (ENDED_BY as readonly string[]).includes(value)
  );
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value != null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** The text as the documented shape, or why it is not that shape. */
export function parseQuietState(
  text: string,
): {error: string; ok: false} | {ok: true; state: QuietState} {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return {error: `not JSON: ${errorText(error)}`, ok: false};
  }
  const record = asRecord(raw);
  if (record == null) return {error: 'not a JSON object', ok: false};
  const {deadline, endedAt, endedBy, episode, on, since, v, watchdogPid} =
    record;
  if (v !== QUIET_STATE_VERSION) {
    return {error: `v is ${String(v)}, not ${QUIET_STATE_VERSION}`, ok: false};
  }
  if (!isInstant(episode)) return {error: '`episode` is not a time', ok: false};
  if (typeof on !== 'boolean')
    return {error: '`on` is not a boolean', ok: false};
  if (!isInstant(since)) return {error: '`since` is not a time', ok: false};
  if (!isInstant(deadline)) {
    return {error: '`deadline` is not a time', ok: false};
  }
  if (endedAt !== null && !isInstant(endedAt)) {
    return {error: '`endedAt` is neither null nor a time', ok: false};
  }
  if (endedBy !== null && !isEndedBy(endedBy)) {
    return {
      error: '`endedBy` is neither null nor off, timeout or fallback',
      ok: false,
    };
  }
  if (watchdogPid !== null && !isPid(watchdogPid)) {
    return {error: '`watchdogPid` is neither null nor a pid', ok: false};
  }
  if (on && (endedAt !== null || endedBy !== null)) {
    return {error: '`on` is true but `endedAt` or `endedBy` is set', ok: false};
  }
  if (!on && (endedAt === null || endedBy === null)) {
    return {
      error: '`on` is false but `endedAt` or `endedBy` is missing',
      ok: false,
    };
  }
  return {
    ok: true,
    state: {
      deadline,
      endedAt,
      endedBy,
      episode,
      on,
      since,
      v: QUIET_STATE_VERSION,
      watchdogPid,
    },
  };
}

/** Read `state.json`. Never throws. A missing file is `absent`; anything else wrong is `unreadable`. */
export function readQuietState(env: QuietEnv): QuietStateRead {
  const path = quietPaths(env).state;
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return {kind: 'absent', path};
    return {kind: 'unreadable', path, why: errorText(error)};
  }
  const parsed = parseQuietState(text);
  return parsed.ok
    ? {kind: 'read', path, state: parsed.state}
    : {kind: 'unreadable', path, why: parsed.error};
}

export type QuietWrite =
  | {error: string; kind: 'failed'; path: string}
  | {kind: 'written'; path: string};

/** Write `state.json` whole: a temp file, then a rename (D4). Never throws. */
export function writeQuietState(env: QuietEnv, state: QuietState): QuietWrite {
  const path = quietPaths(env).state;
  const temp = `${path}.${process.pid}.tmp`;
  try {
    mkdirSync(dirname(path), {recursive: true});
    writeFileSync(temp, `${JSON.stringify(state, null, 2)}\n`);
    renameSync(temp, path);
    return {kind: 'written', path};
  } catch (error) {
    return {error: errorText(error), kind: 'failed', path};
  }
}

// ---------------------------------------------------------------------------
// paused.jsonl (D5)
// ---------------------------------------------------------------------------

/** The Claude Code process that a paused job ran under (D19, D31). */
export interface QuietOwner {
  pid: number;
  /** The `--session-id` in the claude process's args, when it has one. */
  sessionId: string | null;
  startedAt: string;
}

interface LineBase {
  /** When the line was written. */
  at: string;
  episode: string;
  pid: number;
  /** `ps -o lstart=` under LC_ALL=C, whitespace collapsed: with `pid`, the identity. */
  startedAt: string;
  v: typeof QUIET_STATE_VERSION;
}

/** Written BEFORE the SIGSTOP (D5). */
export interface PauseLine extends LineBase {
  /** The process's args, cut to ARGS_LIMIT characters. */
  args: string;
  /** This process's CPU over the sample, percent of one core. */
  cpuPercent: number;
  executable: string;
  /**
   * The terminal to type `fg` in after the resume, or null when none is needed
   * (D30): set only when the job ran in the foreground of an interactive shell
   * and its root was stopped, since that shell then takes the terminal back.
   */
  fgTty: string | null;
  /** The job's CPU over the sample, percent of one core (D9). */
  jobCpuPercent: number;
  jobRootArgs: string;
  jobRootPid: number;
  jobRootStartedAt: string;
  kind: 'pause';
  owner: QuietOwner | null;
}

export interface StoppedLine extends LineBase {
  kind: 'stopped';
}

export interface StopFailedLine extends LineBase {
  error: string;
  kind: 'stop-failed';
}

export interface ResumedLine extends LineBase {
  kind: 'resumed';
}

export interface ResumeSkippedLine extends LineBase {
  kind: 'resume-skipped';
  /** `gone`: no process has the pid. `start-time-differs`: the pid was reused. */
  why: 'gone' | 'start-time-differs';
}

export interface ResumeFailedLine extends LineBase {
  error: string;
  kind: 'resume-failed';
}

export type PausedLine =
  | PauseLine
  | ResumedLine
  | ResumeFailedLine
  | ResumeSkippedLine
  | StopFailedLine
  | StoppedLine;

export type PausedLineKind = PausedLine['kind'];

export type PausedLinesRead =
  | {kind: 'absent'; path: string}
  | {kind: 'read'; lines: PausedLine[]; path: string}
  | {kind: 'unreadable'; path: string; why: string};

function isText(value: unknown): value is string {
  return typeof value === 'string';
}

function isPercent(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function parseOwner(value: unknown): QuietOwner | null | string {
  if (value === null) return null;
  const record = asRecord(value);
  if (record == null) return '`owner` is neither null nor an object';
  const {pid, sessionId, startedAt} = record;
  if (!isPid(pid)) return '`owner.pid` is not a pid';
  if (!isText(startedAt) || startedAt === '') {
    return '`owner.startedAt` is not a start time';
  }
  if (sessionId !== null && !isText(sessionId)) {
    return '`owner.sessionId` is neither null nor text';
  }
  return {pid, sessionId, startedAt};
}

/** One line as the documented shape, or why it is not. */
export function parsePausedLine(
  text: string,
): {error: string; ok: false} | {line: PausedLine; ok: true} {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return {error: `not JSON: ${errorText(error)}`, ok: false};
  }
  const record = asRecord(raw);
  if (record == null) return {error: 'not a JSON object', ok: false};
  const {at, episode, kind, pid, startedAt, v} = record;
  if (v !== QUIET_STATE_VERSION) {
    return {error: `v is ${String(v)}, not ${QUIET_STATE_VERSION}`, ok: false};
  }
  if (!isInstant(at)) return {error: '`at` is not a time', ok: false};
  if (!isInstant(episode)) return {error: '`episode` is not a time', ok: false};
  if (!isPid(pid)) return {error: '`pid` is not a pid', ok: false};
  if (!isText(startedAt) || startedAt === '') {
    return {error: '`startedAt` is not a start time', ok: false};
  }
  const base = {at, episode, pid, startedAt, v: QUIET_STATE_VERSION} as const;
  switch (kind) {
    case 'pause': {
      const {
        args,
        cpuPercent,
        executable,
        fgTty,
        jobCpuPercent,
        jobRootArgs,
        jobRootPid,
        jobRootStartedAt,
      } = record;
      if (!isText(args)) return {error: '`args` is not text', ok: false};
      if (!isText(executable)) {
        return {error: '`executable` is not text', ok: false};
      }
      if (!isPercent(cpuPercent) || !isPercent(jobCpuPercent)) {
        return {error: 'a CPU percent is not a number ≥ 0', ok: false};
      }
      if (fgTty !== null && !isText(fgTty)) {
        return {error: '`fgTty` is neither null nor text', ok: false};
      }
      if (!isPid(jobRootPid)) {
        return {error: '`jobRootPid` is not a pid', ok: false};
      }
      if (!isText(jobRootArgs) || !isText(jobRootStartedAt)) {
        return {
          error: 'the job root args or start time is not text',
          ok: false,
        };
      }
      const owner = parseOwner(record.owner);
      if (typeof owner === 'string') return {error: owner, ok: false};
      return {
        line: {
          ...base,
          args,
          cpuPercent,
          executable,
          fgTty,
          jobCpuPercent,
          jobRootArgs,
          jobRootPid,
          jobRootStartedAt,
          kind,
          owner,
        },
        ok: true,
      };
    }
    case 'stopped':
    case 'resumed':
      return {line: {...base, kind}, ok: true};
    case 'stop-failed':
    case 'resume-failed': {
      const {error} = record;
      if (!isText(error)) return {error: '`error` is not text', ok: false};
      return {line: {...base, error, kind}, ok: true};
    }
    case 'resume-skipped': {
      const {why} = record;
      if (why !== 'gone' && why !== 'start-time-differs') {
        return {
          error: '`why` is neither gone nor start-time-differs',
          ok: false,
        };
      }
      return {line: {...base, kind, why}, ok: true};
    }
    default:
      return {error: `unknown kind ${JSON.stringify(kind)}`, ok: false};
  }
}

/**
 * Read `paused.jsonl` strictly: one line that does not parse makes the whole
 * file unreadable, so `quiet off` takes its fallback (D15) rather than
 * resuming from half a record. Never throws.
 */
export function readPausedLines(env: QuietEnv): PausedLinesRead {
  const path = quietPaths(env).paused;
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return {kind: 'absent', path};
    return {kind: 'unreadable', path, why: errorText(error)};
  }
  const lines: PausedLine[] = [];
  const rows = text.split('\n');
  for (const [index, row] of rows.entries()) {
    if (row.trim() === '') {
      // Only the newline after the last line may be empty.
      if (index === rows.length - 1) continue;
      return {kind: 'unreadable', path, why: `line ${index + 1} is empty`};
    }
    const parsed = parsePausedLine(row);
    if (!parsed.ok) {
      return {
        kind: 'unreadable',
        path,
        why: `line ${index + 1}: ${parsed.error}`,
      };
    }
    lines.push(parsed.line);
  }
  return {kind: 'read', lines, path};
}

/** Append one line to `paused.jsonl`. Never throws; a failed append is its own result. */
export function appendPausedLine(env: QuietEnv, line: PausedLine): QuietWrite {
  const path = quietPaths(env).paused;
  try {
    mkdirSync(dirname(path), {recursive: true});
    appendFileSync(path, `${JSON.stringify(line)}\n`);
    return {kind: 'written', path};
  } catch (error) {
    return {error: errorText(error), kind: 'failed', path};
  }
}

// ---------------------------------------------------------------------------
// Folding one episode
// ---------------------------------------------------------------------------

/**
 * Where one paused process stands:
 * - `paused`: its pause line was written and no outcome was: the SIGSTOP may
 *   or may not have been sent, so a resume must treat it as stopped.
 * - `stopped`: the SIGSTOP was sent.
 * - `resumed`: the SIGCONT was sent.
 * - `gone`: the resume found its pid gone or reused, and sent nothing.
 * - `failed`: a signal failed; `failedAt` says which.
 */
export type PausedProcessStatus =
  | 'failed'
  | 'gone'
  | 'paused'
  | 'resumed'
  | 'stopped';

export interface PausedProcess {
  error: string | null;
  failedAt: 'resume' | 'stop' | null;
  /** When its last line was written. */
  lastAt: string;
  pause: PauseLine;
  status: PausedProcessStatus;
}

export function processKey(pid: number, startedAt: string): string {
  return `${pid}@${startedAt}`;
}

/**
 * One episode's lines folded into one entry per process, in the order the
 * processes were paused. A line for a process with no pause line in the
 * episode is ignored: it says nothing about anything this episode stopped.
 */
export function foldEpisode(
  lines: readonly PausedLine[],
  episode: string,
): PausedProcess[] {
  const byKey = new Map<string, PausedProcess>();
  for (const line of lines) {
    if (line.episode !== episode) continue;
    const key = processKey(line.pid, line.startedAt);
    if (line.kind === 'pause') {
      // A later pause line restarts the record; it is listed where it now sits.
      byKey.delete(key);
      byKey.set(key, {
        error: null,
        failedAt: null,
        lastAt: line.at,
        pause: line,
        status: 'paused',
      });
      continue;
    }
    const entry = byKey.get(key);
    if (entry == null) continue;
    entry.lastAt = line.at;
    switch (line.kind) {
      case 'stopped':
        entry.status = 'stopped';
        entry.error = null;
        entry.failedAt = null;
        break;
      case 'stop-failed':
        entry.status = 'failed';
        entry.error = line.error;
        entry.failedAt = 'stop';
        break;
      case 'resumed':
        entry.status = 'resumed';
        entry.error = null;
        entry.failedAt = null;
        break;
      case 'resume-skipped':
        entry.status = 'gone';
        entry.error = null;
        entry.failedAt = null;
        break;
      case 'resume-failed':
        entry.status = 'failed';
        entry.error = line.error;
        entry.failedAt = 'resume';
        break;
    }
  }
  return [...byKey.values()];
}

/**
 * Whether a resume must still send this process a SIGCONT: it may be stopped
 * (`paused`, `stopped`) or an earlier resume failed. A failed STOP was never
 * stopped, and `resumed` and `gone` are done.
 */
export function needsResume(entry: PausedProcess): boolean {
  return (
    entry.status === 'paused' ||
    entry.status === 'stopped' ||
    (entry.status === 'failed' && entry.failedAt === 'resume')
  );
}
