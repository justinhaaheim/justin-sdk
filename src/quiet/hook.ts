/**
 * `justin-sdk quiet hook`: the Claude Code hook that tells a session quiet
 * mode is on, so a paused command is not mistaken for a hang, and afterwards
 * which of its commands were paused (epic home-base-9uobg, D3, D6, D17 to D22,
 * D25; bead home-base-9uobg.2). UserPromptSubmit and PostToolBatch.
 *
 * IT RUNS IN EVERY SESSION, ON EVERY PROMPT AND TOOL BATCH (D17). So:
 *  - This file imports only node builtins and `./state` (cli.ts reaches it by
 *    a dynamic import, so nothing of the command tree loads). `hook-output`,
 *    which the message must go through, is imported only once there is
 *    something to say; `tests/quiet-hook.test.ts` checks what the fast path
 *    loads with no state file.
 *  - With no state file it reads one missing file, takes one `stat` of
 *    `paused.jsonl` (H1, home-base-9uobg.9) and, when that is missing too,
 *    returns. With a state file from an episode that ended more than 6 hours
 *    ago it returns after reading it, before the payload or the knob.
 *  - No state file but a record (H1: a state deleted while processes were
 *    paused): when the record's last episode owes a resume, or the record
 *    cannot be read, each session is told once to have Justin run quiet off.
 *  - `ps` runs only when the episode paused jobs that have an owner AND there
 *    is a message to give (D19).
 *
 * EACH MESSAGE IS GIVEN ONCE (D6): its marker under
 * `sessions/<episode>/<session id>.<kind>` is created with an exclusive create
 * before the message is printed, so two hooks of one session cannot both
 * print it. A subagent shares its parent's session id, so its markers carry
 * its agent id too: it is told on its own (a deviation from D6's literal name,
 * recorded on the bead).
 *
 * NEVER A DECISION. Exit 0, or 1 with one line on stderr when something threw;
 * a throw prints no JSON.
 *
 * UNKNOWN IS NEVER "NONE" (critical rule 7). A failed `ps` or an unreadable
 * `paused.jsonl` means this session's ownership is unknown: it gets the
 * general message and is never told that it owns nothing.
 */

// Type only: erased at run time, so it loads nothing.
import type {HookMessage} from '../hook-output';

import {spawnSync} from 'node:child_process';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  statSync,
  unlinkSync,
} from 'node:fs';
import {homedir} from 'node:os';
import {dirname, isAbsolute, join} from 'node:path';

import {
  foldEpisode,
  isClaudeProcess,
  needsResume,
  type PausedProcess,
  processKey,
  type QuietEnv,
  type QuietOwner,
  quietPaths,
  quietPsEnv,
  type QuietState,
  type QuietStateRead,
  readPausedLines,
  readQuietState,
  type SessionMarkerKind,
  sessionMarkerPath,
  STATE_MISSING_MARKER_EPISODE,
  UNREADABLE_MARKER_EPISODE,
} from './state';

/** componentConfig.quiet.sessionNotice when no file sets it (D25, D26). */
export const QUIET_SESSION_NOTICE_DEFAULT = true;

/** How long after the end a session may still be told what was paused (D20). */
export const ENDED_NOTICE_WINDOW_MS = 6 * 60 * 60 * 1000;

/**
 * How long the hook's one `ps` may take. Under the dispatcher's 25 s limit on
 * UserPromptSubmit (hook-dispatch.ts handlerTimeoutMs), so a `ps` that hangs
 * on a loaded Mac still leaves time to give the general message.
 */
export const HOOK_PS_TIMEOUT_MS = 10_000;

// ---------------------------------------------------------------------------
// The knob (D25), read by hand: never zod on this path
// ---------------------------------------------------------------------------

function homeOf(env: QuietEnv): string {
  const home = env.HOME;
  return home != null && home !== '' ? home : homedir();
}

/** The user config file, the same join as sdk-config's `userConfigPath`. */
export function quietUserConfigPath(env: QuietEnv): string {
  const xdg = env.XDG_CONFIG_HOME;
  const base =
    xdg != null && xdg !== '' && isAbsolute(xdg)
      ? xdg
      : join(homeOf(env), '.config');
  return join(base, 'justin-sdk', 'config.json');
}

/** One file's `componentConfig.quiet.sessionNotice`: the boolean, or null. */
function knobIn(path: string): boolean | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    // Absent or unreadable: neither silences the notice. The cautious
    // direction for a notice about paused processes is to give it.
    return null;
  }
  const value = (
    (
      (parsed as {componentConfig?: unknown} | null)?.componentConfig as
        | Record<string, unknown>
        | undefined
    )?.quiet as {sessionNotice?: unknown} | undefined
  )?.sessionNotice;
  return typeof value === 'boolean' ? value : null;
}

/**
 * Is the session notice on here? `false` in the USER file silences it in every
 * repo; `false` in the repo's justin-sdk.config.json silences it in that repo.
 * Anything else, a file that cannot be read included, leaves it on.
 */
export function quietSessionNoticeEnabled(args: {
  env: QuietEnv;
  projectRoot: string | null;
}): boolean {
  if (knobIn(quietUserConfigPath(args.env)) === false) return false;
  if (
    args.projectRoot != null &&
    knobIn(join(args.projectRoot, 'justin-sdk.config.json')) === false
  ) {
    return false;
  }
  return QUIET_SESSION_NOTICE_DEFAULT;
}

// ---------------------------------------------------------------------------
// Which Claude Code process this hook runs under (D19)
// ---------------------------------------------------------------------------

export interface ChainRow {
  /**
   * The args (`ps -o args=`, a separate call for the pids of this hook's
   * parent chain only), or null when they were not read. F9: claude is
   * recognised by its args' first word too, as the CLI does.
   */
  args: string | null;
  /** The executable (`ps -o comm`, the LAST column, so it is not cut). */
  comm: string;
  pid: number;
  ppid: number;
  /** `ps -o lstart=` under LC_ALL=C, whitespace collapsed, as the CLI records it. */
  startedAt: string;
}

export type ProcessListing =
  | {kind: 'failed'; why: string}
  | {kind: 'listed'; rows: ChainRow[]};

const ROW =
  /^\s*(\d+)\s+(\d+)\s+([A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(\S.*)$/u;

function collapse(text: string): string {
  return text.trim().split(/\s+/u).join(' ');
}

/** Parse `ps -axo pid=,ppid=,lstart=,comm=`. One line that does not parse fails it all. */
export function parseChainListing(stdout: string): ProcessListing {
  const rows: ChainRow[] = [];
  for (const [index, line] of stdout.split('\n').entries()) {
    if (line.trim() === '') continue;
    const match = ROW.exec(line.trimEnd());
    if (match == null) {
      return {kind: 'failed', why: `ps line ${index + 1} did not parse`};
    }
    const [, pid, ppid, lstart, comm] = match;
    rows.push({
      args: null,
      comm: comm ?? '',
      pid: Number(pid),
      ppid: Number(ppid),
      startedAt: collapse(lstart ?? ''),
    });
  }
  return {kind: 'listed', rows};
}

function runPs(
  args: readonly string[],
): {status: number | null; stdout: string} | {why: string} {
  const result = spawnSync('/bin/ps', [...args], {
    encoding: 'utf8',
    // F7: LC_ALL=C and TZ=UTC, the same as the CLI, so start times match.
    env: quietPsEnv(process.env),
    killSignal: 'SIGKILL',
    maxBuffer: 64 * 1024 * 1024,
    timeout: HOOK_PS_TIMEOUT_MS,
  });
  if (result.error != null) {
    return {why: `ps could not run: ${result.error.message}`};
  }
  if (result.signal != null) {
    return {
      why: `ps was ended by ${result.signal} (it took longer than ${HOOK_PS_TIMEOUT_MS / 1000} s)`,
    };
  }
  return {status: result.status, stdout: result.stdout};
}

/** The pids from `selfPid` up its parents, as far as the listing reaches. */
export function chainPids(
  rows: readonly ChainRow[],
  selfPid: number,
): number[] {
  const byPid = new Map(rows.map((row) => [row.pid, row]));
  const pids: number[] = [];
  let current = byPid.get(selfPid);
  while (current != null && !pids.includes(current.pid)) {
    pids.push(current.pid);
    if (current.ppid <= 1) break;
    current = byPid.get(current.ppid);
  }
  return pids;
}

/**
 * The args of `pids` from `ps -o pid=,args= -p …`, one record per asked pid.
 * A line counts as a new record only when it starts with an asked pid not
 * yet seen (F11); anything else continues the record before it.
 */
export function parseArgsLines(
  stdout: string,
  pids: readonly number[],
): Map<number, string> {
  const wanted = new Set(pids);
  const args = new Map<number, string>();
  let last: number | null = null;
  for (const line of stdout.split('\n')) {
    if (line.trim() === '') continue;
    const match = /^\s*(\d+)(?:\s(.*))?$/u.exec(line);
    const pid = match == null ? null : Number(match[1]);
    if (pid != null && wanted.has(pid) && !args.has(pid)) {
      last = pid;
      args.set(pid, (match?.[2] ?? '').trim());
    } else if (last != null) {
      args.set(last, `${args.get(last) ?? ''} ${line.trim()}`);
    }
  }
  return args;
}

/**
 * Every process's pid, parent, start time and executable from one `/bin/ps`,
 * then the args of this hook's parent chain from a second one (F9). A failed
 * args call leaves `args` null, which `findOwnClaude` treats as unknown.
 */
export function realListProcesses(): ProcessListing {
  const listed = runPs(['-axo', 'pid=,ppid=,lstart=,comm=']);
  if ('why' in listed) return {kind: 'failed', why: listed.why};
  if (listed.status !== 0) {
    return {kind: 'failed', why: `ps exited ${String(listed.status)}`};
  }
  const listing = parseChainListing(listed.stdout);
  if (listing.kind === 'failed') return listing;
  const chain = chainPids(listing.rows, process.pid);
  if (chain.length === 0) return listing;
  const read = runPs(['-o', 'pid=,args=', '-p', chain.join(',')]);
  // `ps -p` exits 1 when any asked pid is gone, so only the lines count.
  if ('why' in read) return listing;
  const args = parseArgsLines(read.stdout, chain);
  return {
    kind: 'listed',
    rows: listing.rows.map((row) => ({
      ...row,
      args: args.get(row.pid) ?? null,
    })),
  };
}

export type Ownership =
  | {claude: {pid: number; startedAt: string} | null; kind: 'known'}
  | {kind: 'unknown'; why: string};

/**
 * Walk from this process up its parents until an executable named `claude`.
 * `known` with null: the chain reached launchd without one (a hand run in a
 * plain terminal), so this process owns nothing. A listing without this
 * process, or with a gap in the chain, is `unknown`: the sandbox's `ps`
 * prints nothing, which must not read as "no owner".
 */
export function findOwnClaude(
  listing: ProcessListing,
  selfPid: number,
): Ownership {
  if (listing.kind === 'failed') return {kind: 'unknown', why: listing.why};
  const byPid = new Map(listing.rows.map((row) => [row.pid, row]));
  let current = byPid.get(selfPid);
  if (current == null) {
    return {kind: 'unknown', why: `ps did not list this hook (pid ${selfPid})`};
  }
  const seen = new Set<number>();
  // F9: the same test as the CLI's (`isClaudeProcess`: executable or args).
  // A chain row whose args were not read could be claude under another
  // executable name, so reaching the top past one is unknown, never "none".
  let argsMissing: number | null = null;
  for (;;) {
    if (isClaudeProcess(current.comm, current.args)) {
      return {
        claude: {pid: current.pid, startedAt: current.startedAt},
        kind: 'known',
      };
    }
    if (current.args == null) argsMissing ??= current.pid;
    seen.add(current.pid);
    if (current.ppid <= 1) {
      return argsMissing == null
        ? {claude: null, kind: 'known'}
        : {
            kind: 'unknown',
            why: `ps did not give the args of pid ${argsMissing}`,
          };
    }
    const parent = byPid.get(current.ppid);
    if (parent == null) {
      return {
        kind: 'unknown',
        why: `ps did not list pid ${current.ppid}, the parent of pid ${current.pid}`,
      };
    }
    if (seen.has(parent.pid)) {
      return {
        kind: 'unknown',
        why: `the parent chain loops at pid ${parent.pid}`,
      };
    }
    current = parent;
  }
}

function isOwner(
  owner: QuietOwner | null,
  claude: {pid: number; startedAt: string} | null,
): boolean {
  return (
    owner != null &&
    owner.pid === claude?.pid &&
    owner.startedAt === claude.startedAt
  );
}

// ---------------------------------------------------------------------------
// Paused jobs of one episode
// ---------------------------------------------------------------------------

export interface PausedJob {
  /** The job root's args (`jobRootArgs`). */
  args: string;
  /** The earliest pause line of the job. */
  firstPausedAt: string;
  /**
   * E11 (G5): one of its processes is still owed a resume (`needsResume`): a
   * failed SIGCONT, an outcome the resume could not judge (it writes no line),
   * or a `resumed` line never written. It may still be paused.
   */
  mayBePaused: boolean;
  owner: QuietOwner | null;
  pid: number;
}

/** One entry per job root, in pause order; a job none of whose processes was stopped is left out. */
export function jobsOf(entries: readonly PausedProcess[]): PausedJob[] {
  const jobs = new Map<string, PausedJob>();
  for (const entry of entries) {
    if (entry.status === 'failed' && entry.failedAt === 'stop') continue;
    const {pause} = entry;
    const key = processKey(pause.jobRootPid, pause.jobRootStartedAt);
    const job = jobs.get(key) ?? {
      args: pause.jobRootArgs,
      firstPausedAt: pause.at,
      mayBePaused: false,
      owner: pause.owner,
      pid: pause.jobRootPid,
    };
    if (Date.parse(pause.at) < Date.parse(job.firstPausedAt)) {
      job.firstPausedAt = pause.at;
    }
    if (needsResume(entry)) job.mayBePaused = true;
    jobs.set(key, job);
  }
  return [...jobs.values()];
}

// ---------------------------------------------------------------------------
// The hook
// ---------------------------------------------------------------------------

export interface QuietHookDeps {
  /** Prints the hook output. The real one is `emitHookOutput`, imported only here. */
  emit: (message: HookMessage) => Promise<void>;
  env: QuietEnv;
  /** Every process's pid, parent, start time and executable, or why not. */
  listProcesses: () => ProcessListing;
  now: () => Date;
  /** The payload; the real hook reads stdin once. */
  readStdin: () => string;
  /** The pid whose parent chain is walked: this process. */
  selfPid: number;
  /** The zone the times are written in; undefined is the Mac's own. */
  timeZone: string | undefined;
  /**
   * H3 (home-base-9uobg.9): the Mac's last wake in ms (null: could not read),
   * called only with a live watchdog past the grace. null here: the real
   * `readWakeTime` from `./watchdog-alive`.
   */
  wakeTime: (() => number | null) | null;
  /**
   * E10: whether the state's watchdog is alive (null: could not check),
   * called only past the deadline plus the grace. null here: the real check,
   * `readWatchdogAlive` from `./watchdog-alive`, imported only past the
   * deadline.
   */
  watchdogAlive: ((state: QuietState) => boolean | null) | null;
  writeStderr: (text: string) => void;
}

function realDeps(): QuietHookDeps {
  return {
    emit: async (message) => {
      const {emitHookOutput} = await import('../hook-output');
      emitHookOutput(message);
    },
    env: process.env,
    listProcesses: realListProcesses,
    now: () => new Date(),
    readStdin: () => {
      if (process.stdin.isTTY === true) return '';
      try {
        return readFileSync(0, 'utf8');
      } catch {
        return '';
      }
    },
    selfPid: process.pid,
    timeZone: undefined,
    wakeTime: null,
    watchdogAlive: null,
    writeStderr: (text) => {
      process.stderr.write(text);
    },
  };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** `2:04pm`: the clock time of an ISO instant (D18 to D21 spell times this way). */
export function clockTime(iso: string, timeZone: string | undefined): string {
  return new Date(iso)
    .toLocaleTimeString('en-US', {
      hour: 'numeric',
      hour12: true,
      minute: '2-digit',
      timeZone,
    })
    .replace(/\s/gu, '')
    .toLowerCase();
}

interface Payload {
  cwd: string | null;
  event: string;
  /** The session id, with the agent id for a subagent: the marker's name. */
  markerKey: string;
}

const SAFE_ID = /^[A-Za-z0-9_-]+$/u;

function readPayload(raw: string): Payload {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('the hook payload is not JSON');
  }
  const fields =
    parsed != null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  if (fields == null) throw new Error('the hook payload is not a JSON object');
  const {agent_id: agentId, cwd, hook_event_name: event} = fields;
  const sessionId = fields.session_id;
  if (typeof sessionId !== 'string' || !SAFE_ID.test(sessionId)) {
    throw new Error('the hook payload has no usable session_id');
  }
  if (typeof event !== 'string' || event === '') {
    throw new Error('the hook payload has no hook_event_name');
  }
  let markerKey = sessionId;
  if (typeof agentId === 'string' && agentId !== '') {
    if (!SAFE_ID.test(agentId)) {
      throw new Error('the hook payload has an unusable agent_id');
    }
    markerKey = `${sessionId}--agent-${agentId}`;
  }
  return {
    cwd: typeof cwd === 'string' && cwd !== '' ? cwd : null,
    event,
    markerKey,
  };
}

/**
 * What one run wants to say, and the marker that makes it once. A null `text`
 * records the marker and prints nothing (F4): once this session is known to
 * own none of an ended episode's jobs, later runs stop at the marker instead
 * of reading `paused.jsonl` and running `ps` on every prompt for 6 hours.
 */
interface Notice {
  episode: string;
  kind: SessionMarkerKind;
  text: string | null;
}

type Ctx = QuietHookDeps & {payload: Payload};

function marker(ctx: Ctx, episode: string, kind: SessionMarkerKind): string {
  return sessionMarkerPath(ctx.env, episode, ctx.payload.markerKey, kind);
}

function jobLine(job: PausedJob): string {
  return `\`${job.args}\` (pid ${job.pid})`;
}

/**
 * The episode's jobs that have an owner, and whether this session owns them.
 * `ps` runs here and only here, and only when some job has an owner.
 */
function ownedJobs(
  ctx: Ctx,
  episode: string,
): /** J8: `episodeOwed`: any entry of the episode is owed a resume, whoever owns it, or the record is missing. */
| {episodeOwed: boolean; jobs: PausedJob[]; kind: 'known'}
  | {episodeOwed: boolean; kind: 'none-recorded'}
  /** H4: `mayBePaused`: the record cannot be read, or an entry of the episode is owed a resume. */
  | {kind: 'unknown'; mayBePaused: boolean; why: string} {
  const read = readPausedLines(ctx.env);
  // J8 (home-base-9uobg.10, S1 b, S8): `quiet on` creates paused.jsonl
  // before it writes the state on, so a missing record is no all-clear: it
  // may have been deleted with processes still paused.
  if (read.kind === 'absent') return {episodeOwed: true, kind: 'none-recorded'};
  if (read.kind === 'unreadable') {
    return {
      kind: 'unknown',
      mayBePaused: true,
      why: `the record of paused commands cannot be read: ${read.why}`,
    };
  }
  const folded = foldEpisode(read.lines, episode);
  const episodeOwed = folded.some(needsResume);
  const owned = jobsOf(folded).filter((job) => job.owner != null);
  if (owned.length === 0) return {episodeOwed, kind: 'none-recorded'};
  const ownership = findOwnClaude(ctx.listProcesses(), ctx.selfPid);
  if (ownership.kind === 'unknown') {
    return {
      kind: 'unknown',
      mayBePaused: folded.some(needsResume),
      why: ownership.why,
    };
  }
  return {
    episodeOwed,
    jobs: owned.filter((job) => isOwner(job.owner, ownership.claude)),
    kind: 'known',
  };
}

/** J8: what a session told quiet was on hears when anything may still be stopped. */
const STILL_STOPPED_TEXT =
  'Some commands quiet mode paused may still be stopped. Tell Justin to run `quiet off`.';

const ON_TEXT =
  'Justin is on a call. Busy processes started from cmux are paused, and a command of yours may hang until quiet mode ends. Do not kill or retry a command that seems stuck. Do not start builds, test suites or other heavy work until it ends.';

const RERUN_TEXT =
  "A command that ran into Claude Code's time limit while paused was stopped: rerun it.";

/**
 * H1 (home-base-9uobg.9, R1): no state file, but `paused.jsonl` exists. When
 * its last episode has an entry owed a resume, or it cannot be read, the
 * session is told once (`sessions/state-missing/<session>.missing`). No ps.
 */
function missingStateNotice(ctx: Ctx): Notice | null {
  const lines = readPausedLines(ctx.env);
  if (lines.kind === 'absent') return null;
  // J6 (home-base-9uobg.10, S7): the marker is per episode, so a second
  // incident in a long-lived session is told too.
  const notice = (key: string, text: string): Notice | null => {
    const episode = `${STATE_MISSING_MARKER_EPISODE}-${key}`;
    return existsSync(marker(ctx, episode, 'missing'))
      ? null
      : {episode, kind: 'missing', text};
  };
  if (lines.kind === 'unreadable') {
    return notice(
      'unreadable',
      `Quiet mode's state file is missing, and its record of paused processes cannot be read, so processes may still be paused. Tell Justin to run \`quiet off\`.\n(${lines.path}: ${lines.why})`,
    );
  }
  const last = lines.lines[lines.lines.length - 1]?.episode ?? null;
  if (last == null || !foldEpisode(lines.lines, last).some(needsResume)) {
    return null;
  }
  return notice(
    last,
    "Quiet mode's state file is missing, but its record shows processes that may still be paused. Tell Justin to run `quiet off`.",
  );
}

/** The message for this run, or null when there is nothing new to say. */
async function decide(
  ctx: Ctx,
  nowMs: number,
  read: QuietStateRead,
): Promise<Notice | null> {
  const t = (iso: string) => clockTime(iso, ctx.timeZone);

  if (read.kind === 'absent') return missingStateNotice(ctx);
  if (read.kind === 'unreadable') {
    if (existsSync(marker(ctx, UNREADABLE_MARKER_EPISODE, 'unreadable'))) {
      return null;
    }
    return {
      episode: UNREADABLE_MARKER_EPISODE,
      kind: 'unreadable',
      text: `Quiet mode's state file cannot be read, so processes may be paused. Tell Justin to run \`quiet off\`.\n(${read.path}: ${read.why})`,
    };
  }

  const {state} = read;
  const {episode} = state;

  if (state.on) {
    // F5: the watchdog polls every 30 s, so a state still on just past its
    // deadline is normal (OVERDUE_GRACE_MS). E10 (G4): past the grace too, a
    // live watchdog of this episode means its resume is due (a Mac waking
    // from sleep runs the hooks before the watchdog's next poll), until
    // OVERDUE_HARD_MS; `quietOverdue` decides both. Until then it is treated
    // as within the grace. Imported here, past the deadline, and not before.
    if (nowMs > Date.parse(state.deadline)) {
      if (existsSync(marker(ctx, episode, 'overdue'))) return null;
      const {quietOverdue, readWakeTime, readWatchdogAlive} = await import(
        './watchdog-alive'
      );
      const verdict = quietOverdue(
        state,
        nowMs,
        () =>
          ctx.watchdogAlive == null
            ? readWatchdogAlive(ctx.env, state)
            : ctx.watchdogAlive(state),
        // H3: the 15 minutes start at the later of the deadline and the last wake.
        () => (ctx.wakeTime == null ? readWakeTime() : ctx.wakeTime()),
      );
      if (verdict === 'not-run' || verdict === 'not-finished') {
        const why =
          verdict === 'not-run'
            ? 'its automatic resume did not run'
            : 'its automatic resume has not finished';
        return {
          episode,
          kind: 'overdue',
          text: `Quiet mode passed its time limit at ${t(state.deadline)} and is still on: ${why}. Tell Justin to run \`quiet off\`.`,
        };
      }
    }
    if (existsSync(marker(ctx, episode, 'on'))) return null;
    const lines = [
      `Quiet mode is on since ${t(state.since)}, until ${t(state.deadline)} at the latest. ${ON_TEXT}`,
    ];
    const owned = ownedJobs(ctx, episode);
    if (owned.kind === 'unknown') {
      lines.push(
        `This hook could not tell which of the paused commands are this session's (${owned.why}).`,
      );
    } else if (owned.kind === 'known' && owned.jobs.length > 0) {
      lines.push(
        'These commands of this session are paused:',
        ...owned.jobs.map((job) => `- ${jobLine(job)}`),
      );
    }
    return {episode, kind: 'on', text: lines.join('\n')};
  }

  // Ended (D20). The state's endedAt is set whenever `on` is false.
  const endedAt = state.endedAt ?? state.since;
  if (nowMs - Date.parse(endedAt) > ENDED_NOTICE_WINDOW_MS) return null;
  if (existsSync(marker(ctx, episode, 'ended'))) return null;
  const told =
    existsSync(marker(ctx, episode, 'on')) ||
    existsSync(marker(ctx, episode, 'overdue'));
  const owned = ownedJobs(ctx, episode);
  const ended = `Quiet mode ended at ${t(endedAt)}.`;

  if (owned.kind === 'unknown') {
    // Cautious: this session may own a paused job, told or not. H4: and
    // when the record cannot be read or anything is owed a resume, say so.
    const still = owned.mayBePaused
      ? ' Some of the commands it paused may still be paused. Tell Justin to run `quiet off`.'
      : '';
    return {
      episode,
      kind: 'ended',
      text: `${ended} This hook could not tell whether any of the commands it paused were yours (${owned.why}).${still} ${RERUN_TEXT}`,
    };
  }
  const jobs = owned.kind === 'known' ? owned.jobs : [];
  // J8 (S8): a told session hears it whenever anything of the episode is
  // owed a resume or the record is missing, whoever owns it.
  const stillStopped =
    told && owned.episodeOwed ? ` ${STILL_STOPPED_TEXT}` : '';
  if (jobs.length === 0) {
    // F4: ownership is known (none of the jobs is this session's, or no job
    // has an owner), so the marker is written even when nothing is said.
    return {
      episode,
      kind: 'ended',
      text: told ? `${ended}${stillStopped}` : null,
    };
  }

  const starts = new Set(jobs.map((job) => t(job.firstPausedAt)));
  const sentence =
    starts.size === 1
      ? `These commands of yours were paused from ${t(jobs[0]?.firstPausedAt ?? state.since)} to ${t(endedAt)}: ${jobs.map(jobLine).join(', ')}.`
      : `These commands of yours were paused until ${t(endedAt)}: ${jobs
          .map((job) => `${jobLine(job)} from ${t(job.firstPausedAt)}`)
          .join(', ')}.`;
  const lines = [`${ended} ${sentence} ${RERUN_TEXT}`];
  // E11: a failed, unjudged or unrecorded resume: never "paused until the end" alone.
  for (const job of jobs.filter((each) => each.mayBePaused)) {
    lines.push(
      `${jobLine(job)} may still be paused. Tell Justin to run \`quiet off\`.`,
    );
  }
  if (stillStopped !== '') lines.push(STILL_STOPPED_TEXT);
  return {episode, kind: 'ended', text: lines.join('\n')};
}

type Claim =
  | {kind: 'claimed'}
  | {kind: 'failed'; why: string}
  | {kind: 'taken'};

/** Create the marker with an exclusive create: only one run wins it. */
function claimMarker(path: string): Claim {
  try {
    mkdirSync(dirname(path), {recursive: true});
    closeSync(openSync(path, 'wx'));
    return {kind: 'claimed'};
  } catch (error) {
    const code = (error as {code?: unknown} | null)?.code;
    if (code === 'EEXIST') return {kind: 'taken'};
    return {kind: 'failed', why: errorText(error)};
  }
}

/**
 * Whether the state could have something to say before the payload is read:
 * a state file from an episode that ended over 6 hours ago is the steady state
 * once quiet mode has been used, and it must cost no more than reading it.
 */
function mayHaveNotice(
  read: QuietStateRead,
  nowMs: number,
  env: QuietEnv,
): boolean {
  if (read.kind === 'absent') {
    // H1: one stat of the record, only here. Missing: never used, nothing to
    // say. Any other answer (it exists, or the stat failed): look further.
    try {
      statSync(quietPaths(env).paused);
      return true;
    } catch (error) {
      return (error as {code?: unknown} | null)?.code !== 'ENOENT';
    }
  }
  if (read.kind === 'unreadable' || read.state.on) return true;
  const endedAt = read.state.endedAt ?? read.state.since;
  return nowMs - Date.parse(endedAt) <= ENDED_NOTICE_WINDOW_MS;
}

/** The hook. Returns the exit code: 0, or 1 when something threw (one stderr line, no JSON). */
export async function runQuietHook(
  overrides: Partial<QuietHookDeps> = {},
): Promise<number> {
  const deps = {...realDeps(), ...overrides};
  let claimed: string | null = null;
  try {
    const nowMs = deps.now().getTime();
    const read = readQuietState(deps.env);
    if (!mayHaveNotice(read, nowMs, deps.env)) return 0;
    const payload = readPayload(deps.readStdin());
    const projectRoot =
      deps.env.CLAUDE_PROJECT_DIR != null && deps.env.CLAUDE_PROJECT_DIR !== ''
        ? deps.env.CLAUDE_PROJECT_DIR
        : payload.cwd;
    if (!quietSessionNoticeEnabled({env: deps.env, projectRoot})) return 0;

    const ctx: Ctx = {...deps, payload};
    const notice = await decide(ctx, nowMs, read);
    if (notice == null) return 0;

    const path = marker(ctx, notice.episode, notice.kind);
    const claim = claimMarker(path);
    if (claim.kind === 'taken') return 0;
    // F4: a silent marker. A failed claim only means the check runs again.
    if (notice.text == null) return 0;
    let text = notice.text;
    if (claim.kind === 'failed') {
      // Better said twice than never: without its marker the notice repeats.
      text += `\n(This notice could not be recorded as given, so it may repeat: ${claim.why}.)`;
    } else {
      claimed = path;
    }
    await deps.emit({event: payload.event, forClaude: text});
    return 0;
  } catch (error) {
    if (claimed != null) {
      // The message was not printed: let the next run give it.
      try {
        unlinkSync(claimed);
      } catch {
        // The marker stays; the stderr line below still says what failed.
      }
    }
    deps.writeStderr(
      `justin-sdk quiet hook failed: ${errorText(error).replace(/\s+/gu, ' ')}\n`,
    );
    return 1;
  }
}
