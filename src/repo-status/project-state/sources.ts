/**
 * The session and bead sources of `repo-status status` (home-base-5igc3.113.4), each
 * read through the tool that already answers it (D7: compose, never
 * recompute):
 *
 *  - repo-status's session scan (`scanRepoSessions`, loaded with `await
 *    import` because it reaches zod), once per repo;
 *  - `bun run threads --json` (home-base's threads dashboard), once per run;
 *  - `readLiveSessions` (which session ids have a live claude process), once
 *    per run;
 *  - `triage live --json`, through its stdin/stdout contract only, never by
 *    importing src/triage/live.ts, once per run, naming the states it may
 *    answer with (`waking` and `paused`; home-base-5igc3.113.8);
 *  - `findHolders` for a bead's holders;
 *  - one transcript, by session id, for a session the scan did not read.
 *
 * Every reader returns a typed failure, never an empty result (D3). The
 * `SessionSources` interface is what the collector takes, so the tests hand in
 * stand-ins for all of them.
 */

import type {HoldersOutcome} from '../../thread/holders';
import type {EnvLike} from '../../thread/paths';
import type {PopUpAsk} from '../../thread/pop-up';
import type {PopUpQuestion} from '../../thread/transcript-ending';

import {execFile} from 'node:child_process';
import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';

import {findHomeBase, type HomeBase} from './home-base';

/** repo-status's session window (`status --sessions` defaults to 14 days). */
export const SCAN_DAYS = 14;

const THREADS_TIMEOUT_MS = 120_000;
const TRIAGE_TIMEOUT_MS = 60_000;

export interface ThreadsSession {
  beadId: string | null;
  /** `replied`, `cutOff`, `workingNow` or `unknown`; null when absent. */
  endingKind: string | null;
  lastActivityAt: string | null;
  openQuestions: number | null;
  /** The repo's folder name, as the inbox records it. */
  repo: string | null;
  requests: number | null;
  section: string;
  sessionId: string;
  status: string;
  title: string;
}

export type Failed = {command: string; kind: 'failed'; reason: string};

export type ThreadsRead =
  | Failed
  | {kind: 'read'; sessions: ThreadsSession[]; tookMs: number};

export type LiveProcessesRead =
  | Failed
  | {kind: 'read'; sessionIds: Set<string>; tookMs: number};

export interface TriageChain {
  /**
   * home-base-5igc3.123.1 A4: the pop-up of an asking session (its question,
   * choices and since when); null for any other state, or when not given.
   */
  ask?: PopUpAsk | null;
  cutOffAt: string | null;
  helpersRunning: number;
  newestRecordAt: string | null;
  reason: string | null;
  /** triage live's own word: one this code does not know is shown as it is. */
  state: string;
  turnEndedAt: string | null;
  windowSeenAt: string | null;
}

export type TriageRead =
  | Failed
  | {bySessionId: Map<string, TriageChain>; kind: 'read'; tookMs: number};

export interface ScanSession {
  branch: string | null;
  cwd: string | null;
  firstUserMessage: string | null;
  /** The last user or assistant record (home-base-5igc3.113.3). */
  lastTimestamp: string;
  resumeCommand: string | null;
  sessionId: string;
}

export type ScanRead =
  | Failed
  | {
      failures: string[];
      kind: 'read';
      sessions: ScanSession[];
      tookMs: number;
    };

export type TranscriptRead =
  | {kind: 'failed'; reason: string}
  | {kind: 'notFound'; reason: string}
  | {
      cwd: string | null;
      firstUserMessage: string | null;
      kind: 'found';
      lastTimestamp: string | null;
      /** The main checkout its working directory belongs to; null when unknown. */
      repoRoot: string | null;
      resumeCommand: string | null;
    };

/** Every working directory a transcript records, the most recent last. */
export type WorkingDirsRead =
  | {dirs: string[]; kind: 'read'}
  | {kind: 'failed'; reason: string};

/**
 * May holder lookups open this repo's beads database? (home-base-5igc3.113.10
 * F7.) br run on a database written by another br version migrates it:
 * home-base's br 0.7.6 rebuilt another repo's schema-4 database as schema 19
 * (home-base-owau7, 2026-12-18). Only when all three are read and
 * equal: the version the repo pins in its mise.toml, the br that runs with the
 * repo as its directory (the one br.ts spawns for that database), and the br
 * the command runs.
 */
export type BrGate = {kind: 'ok'} | {kind: 'refused'; reason: string};

/** One version, or why it could not be read. */
export type VersionRead =
  | {kind: 'failed'; reason: string}
  | {kind: 'read'; text: string};

export function decideBrGate(input: {
  homeBase: VersionRead;
  pinned: VersionRead;
  repoRoot: string;
  wouldRun: VersionRead;
}): BrGate {
  const {homeBase, pinned, repoRoot, wouldRun} = input;
  const why = (part: string, read: VersionRead): string | null =>
    read.kind === 'failed' ? `${part} could not be read: ${read.reason}` : null;
  const unread = [
    why('the br version this repo pins', pinned),
    why(`the br that runs in ${repoRoot}`, wouldRun),
    why('the br home-base runs', homeBase),
  ].filter((w): w is string => w != null);
  if (unread.length > 0) {
    return {
      kind: 'refused',
      reason: `${unread.join('; ')}; so whether opening its database would migrate it is unknown (home-base-owau7)`,
    };
  }
  if (
    pinned.kind !== 'read' ||
    wouldRun.kind !== 'read' ||
    homeBase.kind !== 'read'
  ) {
    return {kind: 'refused', reason: 'unreachable'};
  }
  if (pinned.text !== homeBase.text) {
    return {
      kind: 'refused',
      reason: `this repo pins br ${pinned.text} and home-base runs br ${homeBase.text}; opening its database would migrate it (home-base-owau7)`,
    };
  }
  if (wouldRun.text !== pinned.text) {
    return {
      kind: 'refused',
      reason: `this repo pins br ${pinned.text}, but the br that runs in it is ${wouldRun.text}; opening its database would migrate it (home-base-owau7)`,
    };
  }
  return {kind: 'ok'};
}

const BEADS_RUST = 'github:Dicklesworthstone/beads_rust';

/** The br version a repo pins in its mise.toml (or .mise.toml), read as TOML. */
export function readBrPin(repoRoot: string): VersionRead {
  const tried: string[] = [];
  for (const name of ['mise.toml', '.mise.toml']) {
    const path = join(repoRoot, name);
    if (!existsSync(path)) continue;
    tried.push(path);
    let doc: unknown;
    try {
      doc = Bun.TOML.parse(readFileSync(path, 'utf8'));
    } catch (error) {
      return {
        kind: 'failed',
        reason: `${path}: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    const tools = (doc as {tools?: Record<string, unknown>} | null)?.tools;
    const entry = tools?.[BEADS_RUST];
    if (entry == null) continue;
    const version =
      typeof entry === 'string'
        ? entry
        : (entry as {version?: unknown}).version;
    if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/u.test(version)) {
      return {
        kind: 'failed',
        reason: `${path} pins ${BEADS_RUST} as ${JSON.stringify(entry)}, not one exact version`,
      };
    }
    return {kind: 'read', text: version};
  }
  return {
    kind: 'failed',
    reason:
      tried.length === 0
        ? `no mise.toml in ${repoRoot}`
        : `${tried.join(' and ')} pin no ${BEADS_RUST}`,
  };
}

export interface SessionSources {
  /** F7: whether holder lookups may open this repo's database. Once per repo. */
  brGate: (repoRoot: string) => Promise<BrGate>;
  /** Looks only in `db` (the repo's own `.beads/beads.db`), never another repo's (F7). */
  holders: (
    beadId: string,
    repoRoot: string,
    db: string,
  ) => Promise<HoldersOutcome>;
  liveProcesses: () => Promise<LiveProcessesRead>;
  scan: (repoRoot: string, now: Date) => Promise<ScanRead>;
  /**
   * The session running this command, when it runs inside Claude Code: a
   * live-process read that does not see it is incomplete (the sandbox hides
   * other processes), never "none running".
   */
  selfSessionId: string | null;
  threads: () => Promise<ThreadsRead>;
  transcript: (sessionId: string) => Promise<TranscriptRead>;
  triageLive: (sessionIds: readonly string[]) => Promise<TriageRead>;
  workingDirs: (sessionId: string) => Promise<WorkingDirsRead>;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface ChildResult {
  error: string | null;
  status: number | null;
  stderr: string;
  stdout: string;
}

/** Run a command to completion, with a time limit; never throws. */
export async function runChild(
  argv: readonly string[],
  options: {cwd?: string; env?: EnvLike; input?: string; timeoutMs: number},
): Promise<ChildResult> {
  const [file, ...args] = argv;
  if (file == null) {
    return {error: 'no command', status: null, stderr: '', stdout: ''};
  }
  return await new Promise((resolve) => {
    const child = execFile(
      file,
      args,
      {
        cwd: options.cwd,
        encoding: 'utf8',
        env: options.env as NodeJS.ProcessEnv | undefined,
        killSignal: 'SIGKILL',
        maxBuffer: 256 * 1024 * 1024,
        timeout: options.timeoutMs,
      },
      (error, stdout, stderr) => {
        const killed =
          error != null && 'killed' in error && error.killed === true;
        resolve({
          error:
            error == null
              ? null
              : killed
                ? `timed out after ${options.timeoutMs / 1000} s`
                : errorMessage(error),
          status:
            error == null
              ? 0
              : typeof (error as {code?: unknown}).code === 'number'
                ? (error as {code: number}).code
                : null,
          stderr,
          stdout,
        });
      },
    );
    child.stdin?.on('error', () => {
      // A child that exits before reading stdin: its exit says why.
    });
    child.stdin?.end(options.input ?? '');
  });
}

function lastLine(text: string): string {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '');
  return lines[lines.length - 1] ?? '';
}

export function childFailure(result: ChildResult, what: string): string {
  const errLine = lastLine(result.stderr);
  const said = errLine === '' ? lastLine(result.stdout) : errLine;
  const head = result.error ?? `exit ${result.status ?? 'unknown'}`;
  return `${what} failed (${head})${said === '' ? ', printing nothing' : `: ${said.slice(0, 300)}`}`;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * Parse `threads --json` (version 1). Anything that is not that shape is a
 * failure with why, never an empty list.
 */
export function parseThreadsJson(
  text: string,
): {ok: false; reason: string} | {ok: true; sessions: ThreadsSession[]} {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    return {ok: false, reason: `not JSON: ${errorMessage(error)}`};
  }
  if (value == null || typeof value !== 'object') {
    return {ok: false, reason: 'not an object'};
  }
  const doc = value as {sessions?: unknown; version?: unknown};
  if (doc.version !== 1) {
    return {
      ok: false,
      reason: `version ${JSON.stringify(doc.version)}, expected 1`,
    };
  }
  if (!Array.isArray(doc.sessions)) {
    return {ok: false, reason: 'no sessions list'};
  }
  const sessions: ThreadsSession[] = [];
  for (const raw of doc.sessions as unknown[]) {
    if (raw == null || typeof raw !== 'object') {
      return {ok: false, reason: 'a session entry is not an object'};
    }
    const s = raw as Record<string, unknown>;
    const sessionId = stringOrNull(s.sessionId);
    if (sessionId == null) {
      return {ok: false, reason: 'a session entry has no sessionId'};
    }
    const ending = s.ending as {kind?: unknown} | null | undefined;
    sessions.push({
      beadId: stringOrNull(s.beadId),
      endingKind: stringOrNull(ending?.kind),
      lastActivityAt: stringOrNull(s.lastActivityAt),
      openQuestions: numberOrNull(s.openQuestions),
      repo: stringOrNull(s.repo),
      requests: Array.isArray(s.requests) ? s.requests.length : null,
      section: stringOrNull(s.section) ?? 'unknown',
      sessionId: sessionId.toLowerCase(),
      status: stringOrNull(s.status) ?? 'unknown',
      title: stringOrNull(s.title) ?? '(no title)',
    });
  }
  return {ok: true, sessions};
}

const THREADS_COMMAND = 'bun run threads --json (in home-base)';

/** `bun run threads --json`, once per run, from home-base's own folder. */
export async function readThreads(
  argv: readonly string[],
  env: EnvLike = process.env,
  cwd?: string,
): Promise<ThreadsRead> {
  const command = THREADS_COMMAND;
  const started = Date.now();
  const result = await runChild(argv, {
    cwd,
    env,
    timeoutMs: THREADS_TIMEOUT_MS,
  });
  if (result.status !== 0) {
    return {
      command,
      kind: 'failed',
      reason: childFailure(result, 'threads --json'),
    };
  }
  const parsed = parseThreadsJson(result.stdout);
  if (!parsed.ok) {
    return {
      command,
      kind: 'failed',
      reason: `threads --json printed something unreadable: ${parsed.reason}`,
    };
  }
  return {
    kind: 'read',
    sessions: parsed.sessions,
    tookMs: Date.now() - started,
  };
}

/**
 * The states beyond its first four that this reader understands. triage live
 * answers `waking` and `paused` only to a caller that names them; to any other
 * a paused session reads as idle or closed, which is wrong here.
 */
const STATES_UNDERSTOOD = ['waking', 'paused', 'asking'] as const;

/** triage live's `ask` key, read leniently: anything not of its shape is null. */
function askOf(value: unknown): PopUpAsk | null {
  if (value == null || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  const questions = Array.isArray(v.questions)
    ? v.questions.flatMap((raw): PopUpQuestion[] => {
        const q = (raw ?? {}) as Record<string, unknown>;
        const question = stringOrNull(q.question);
        if (question == null) return [];
        return [
          {
            header: stringOrNull(q.header),
            multiSelect:
              typeof q.multiSelect === 'boolean' ? q.multiSelect : null,
            options: Array.isArray(q.options)
              ? q.options.filter(
                  (option): option is string => typeof option === 'string',
                )
              : [],
            question,
          },
        ];
      })
    : null;
  return {
    questions,
    since: stringOrNull(v.since),
    tool: stringOrNull(v.tool),
    waitingFor: stringOrNull(v.waitingFor),
  };
}

/**
 * Parse `triage live --json`'s stdout (version 1). A state this code does not
 * know is kept word for word: the list of states can grow in home-base before
 * a repo updates its SDK, and it must never read as idle or closed.
 */
export function parseTriageLive(
  text: string,
):
  | {bySessionId: Map<string, TriageChain>; ok: true}
  | {ok: false; reason: string} {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    return {ok: false, reason: `not JSON: ${errorMessage(error)}`};
  }
  const doc = value as {chains?: unknown; version?: unknown} | null;
  if (doc?.version !== 1 || !Array.isArray(doc.chains)) {
    return {ok: false, reason: 'not version 1 with a chains list'};
  }
  const bySessionId = new Map<string, TriageChain>();
  for (const raw of doc.chains as unknown[]) {
    const c = (raw ?? {}) as Record<string, unknown>;
    const sessionId = stringOrNull(c.sessionId);
    const state = stringOrNull(c.state);
    if (sessionId == null || state == null) {
      return {
        ok: false,
        reason: `a chain entry has no session id or no state (${JSON.stringify(c.state)})`,
      };
    }
    bySessionId.set(sessionId.toLowerCase(), {
      ask: askOf(c.ask),
      cutOffAt: stringOrNull(c.cutOffAt),
      helpersRunning: numberOrNull(c.helpersRunning) ?? 0,
      newestRecordAt: stringOrNull(c.newestRecordAt),
      reason: stringOrNull(c.reason),
      state,
      turnEndedAt: stringOrNull(c.turnEndedAt),
      windowSeenAt: stringOrNull(c.windowSeenAt),
    });
  }
  return {bySessionId, ok: true};
}

const TRIAGE_COMMAND =
  'bun run triage live --json (in home-base; stdin: the session ids)';

/**
 * `triage live --json` for these session ids, through its contract (D7):
 * stdin `{version: 1, chains: [{key, sessionId}], states}`.
 */
export async function readTriageLive(
  sessionIds: readonly string[],
  argv: readonly string[],
  env: EnvLike = process.env,
  cwd?: string,
): Promise<TriageRead> {
  const command = TRIAGE_COMMAND;
  const started = Date.now();
  const input = JSON.stringify({
    chains: sessionIds.map((id) => ({key: id, sessionId: id})),
    states: STATES_UNDERSTOOD,
    version: 1,
  });
  const result = await runChild(argv, {
    cwd,
    env,
    input,
    timeoutMs: TRIAGE_TIMEOUT_MS,
  });
  if (result.status !== 0) {
    return {
      command,
      kind: 'failed',
      reason: childFailure(result, 'triage live --json'),
    };
  }
  const parsed = parseTriageLive(result.stdout);
  if (!parsed.ok) {
    return {
      command,
      kind: 'failed',
      reason: `triage live --json printed something unreadable: ${parsed.reason}`,
    };
  }
  return {
    bySessionId: parsed.bySessionId,
    kind: 'read',
    tookMs: Date.now() - started,
  };
}

/** `readLiveSessions` (ps, the cmux tree, the hook store, `claude agents`). */
async function readLiveProcesses(env: EnvLike): Promise<LiveProcessesRead> {
  const command = 'bun run justin-sdk thread live (readLiveSessions)';
  const started = Date.now();
  try {
    const {readLiveSessions, realLiveSessionDeps} = await import(
      '../../thread/live-sessions'
    );
    const live = await readLiveSessions(realLiveSessionDeps(env));
    if (live.kind === 'failed') {
      return {command, kind: 'failed', reason: live.reason};
    }
    return {
      kind: 'read',
      sessionIds: new Set(
        [...live.bySessionId.keys()].map((id) => id.toLowerCase()),
      ),
      tookMs: Date.now() - started,
    };
  } catch (error) {
    return {command, kind: 'failed', reason: errorMessage(error)};
  }
}

/** repo-status's 14-day session scan of one repo. */
async function scanRepo(
  repoRoot: string,
  now: Date,
  env: EnvLike,
): Promise<ScanRead> {
  const command = `bun run justin-sdk repo-status status --ledger-only --sessions --repo ${repoRoot}`;
  const started = Date.now();
  try {
    const {scanRepoSessions} = await import('../sessions');
    const scan = await scanRepoSessions({
      days: SCAN_DAYS,
      env,
      now,
      repoRoot,
      // The legacy bd thread index is not read: the session beads come from
      // threads --json, which reads the current store.
      threads: {error: 'not read here', ok: false},
    });
    return {
      failures: scan.failures,
      kind: 'read',
      sessions: scan.sessions.map((s) => ({
        branch: s.branch,
        cwd: s.cwd,
        firstUserMessage: s.firstUserMessage,
        lastTimestamp: s.lastTimestamp,
        resumeCommand: s.resumeCommand,
        sessionId: s.sessionId.toLowerCase(),
      })),
      tookMs: Date.now() - started,
    };
  } catch (error) {
    return {command, kind: 'failed', reason: errorMessage(error)};
  }
}

/** One session's transcript, found by id, read with the SDK's fold. */
async function readOneTranscript(
  sessionId: string,
  env: EnvLike,
  cache: Map<string, unknown>,
): Promise<TranscriptRead> {
  try {
    const {findTranscript} = await import('../../thread/facts');
    const {extractTranscriptMessages} = await import(
      '../../thread/transcript-messages'
    );
    const {resolveRepoRoot} = await import('../sessions');
    const found = findTranscript(sessionId, env);
    if (found.status === 'failed') return {kind: 'failed', reason: found.error};
    if (found.status === 'not-found') {
      return {
        kind: 'notFound',
        reason: `no ${sessionId}.jsonl under ${found.searched}`,
      };
    }
    const messages = extractTranscriptMessages(found.path);
    const cwd = messages.cwd ?? messages.firstCwd;
    return {
      cwd,
      firstUserMessage: messages.firstUserMessage,
      kind: 'found',
      lastTimestamp: messages.lastTimestamp,
      repoRoot: resolveRepoRoot(
        cwd,
        cache as Map<string, ReturnType<typeof resolveRepoRoot>>,
      ).root,
      resumeCommand: messages.resumeCommand,
    };
  } catch (error) {
    return {kind: 'failed', reason: errorMessage(error)};
  }
}

const CWD_FIELD = /"cwd":"((?:[^"\\]|\\.)*)"/u;

/**
 * Every distinct `cwd` the transcript's records carry, ordered by when each
 * was last seen (most recent last). The SDK's fold keeps only the first and
 * the last; a session that entered a worktree and left it again names the
 * worktree only in between.
 */
async function readWorkingDirs(
  sessionId: string,
  env: EnvLike,
): Promise<WorkingDirsRead> {
  try {
    const {findTranscript} = await import('../../thread/facts');
    const {forEachTranscriptLine} = await import(
      '../../thread/transcript-messages'
    );
    const found = findTranscript(sessionId, env);
    if (found.status === 'failed') return {kind: 'failed', reason: found.error};
    if (found.status === 'not-found') {
      return {
        kind: 'failed',
        reason: `no transcript ${sessionId}.jsonl under ${found.searched}`,
      };
    }
    const lastSeen = new Map<string, number>();
    forEachTranscriptLine(found.path, (line, index) => {
      const match = CWD_FIELD.exec(line);
      if (match?.[1] == null) return;
      const dir = JSON.parse(`"${match[1]}"`) as string;
      lastSeen.set(dir, index);
    });
    return {
      dirs: [...lastSeen.entries()].sort((a, b) => a[1] - b[1]).map(([d]) => d),
      kind: 'read',
    };
  } catch (error) {
    return {kind: 'failed', reason: errorMessage(error)};
  }
}

/**
 * The real sources. `homeBase` is where threads and triage live (M6): not
 * found, each part that needs it says so.
 */
export function realSources(
  env: EnvLike = process.env,
  homeBase: HomeBase = findHomeBase(),
): SessionSources {
  const resolveCache = new Map<string, unknown>();
  const self = env.CLAUDE_CODE_SESSION_ID;
  return {
    brGate: async (repoRoot) => {
      const {brVersionIn} = await import('../../beads/br');
      const asRead = (v: ReturnType<typeof brVersionIn>): VersionRead =>
        v.kind === 'read' ? {kind: 'read', text: v.text} : v;
      return decideBrGate({
        homeBase:
          homeBase.kind === 'found'
            ? asRead(brVersionIn(homeBase.root))
            : {kind: 'failed', reason: homeBase.reason},
        pinned: readBrPin(repoRoot),
        repoRoot,
        wouldRun: asRead(brVersionIn(repoRoot)),
      });
    },
    holders: async (beadId, repoRoot, db) => {
      const {findHolders} = await import('../../thread/holders');
      try {
        return await findHolders({beadId, cwd: repoRoot, db, env});
      } catch (error) {
        return {kind: 'failed', reason: errorMessage(error)};
      }
    },
    liveProcesses: async () => await readLiveProcesses(env),
    scan: async (repoRoot, now) => await scanRepo(repoRoot, now, env),
    selfSessionId: self != null && self !== '' ? self.toLowerCase() : null,
    threads: async () =>
      homeBase.kind === 'found'
        ? await readThreads(
            [process.execPath, homeBase.threads, '--json'],
            env,
            homeBase.root,
          )
        : {command: THREADS_COMMAND, kind: 'failed', reason: homeBase.reason},
    transcript: async (sessionId) =>
      await readOneTranscript(sessionId, env, resolveCache),
    triageLive: async (ids) =>
      homeBase.kind === 'found'
        ? await readTriageLive(
            ids,
            [process.execPath, homeBase.triage, 'live', '--json'],
            env,
            homeBase.root,
          )
        : {command: TRIAGE_COMMAND, kind: 'failed', reason: homeBase.reason},
    workingDirs: async (sessionId) => await readWorkingDirs(sessionId, env),
  };
}

/** The canned answers of `PROJECT_STATE_SOURCES_FIXTURE` (tests only). */
export interface SourcesFixture {
  /** Stand-in br versions for the F7 gate; absent, every one is 0.7.6. */
  brVersions?: {
    homeBase: VersionRead;
    pinned: VersionRead;
    wouldRun: VersionRead;
  };
  holders?: Record<string, HoldersOutcome>;
  liveProcesses?: Failed | {kind: 'read'; sessionIds: string[]};
  scan?: ScanRead;
  selfSessionId?: string | null;
  threads?: ThreadsRead;
  transcripts?: Record<string, TranscriptRead>;
  triage?: Failed | {chains: Record<string, TriageChain>; kind: 'read'};
  workingDirs?: Record<string, WorkingDirsRead>;
}

/**
 * Stand-in sources from a JSON file, so the command's own tests run it end
 * to end without reading this Mac's sessions (the variable
 * PROJECT_STATE_SOURCES_FIXTURE; tests only). A source the file leaves out
 * reads as checked and empty.
 */
export function fixtureSources(fixture: SourcesFixture): SessionSources {
  const live = fixture.liveProcesses ?? {kind: 'read', sessionIds: []};
  const triage = fixture.triage ?? {chains: {}, kind: 'read'};
  const same: VersionRead = {kind: 'read', text: '0.7.6'};
  const versions = fixture.brVersions ?? {
    homeBase: same,
    pinned: same,
    wouldRun: same,
  };
  return {
    brGate: async (repoRoot) =>
      await Promise.resolve(decideBrGate({...versions, repoRoot})),
    holders: async (beadId) =>
      await Promise.resolve(
        fixture.holders?.[beadId] ?? {kind: 'notFound', searched: []},
      ),
    liveProcesses: async () =>
      await Promise.resolve(
        live.kind === 'read'
          ? {kind: 'read', sessionIds: new Set(live.sessionIds), tookMs: 0}
          : live,
      ),
    scan: async () =>
      await Promise.resolve(
        fixture.scan ?? {failures: [], kind: 'read', sessions: [], tookMs: 0},
      ),
    selfSessionId: fixture.selfSessionId ?? null,
    threads: async () =>
      await Promise.resolve(
        fixture.threads ?? {kind: 'read', sessions: [], tookMs: 0},
      ),
    transcript: async (id) =>
      await Promise.resolve(
        fixture.transcripts?.[id] ?? {kind: 'notFound', reason: 'fixture'},
      ),
    triageLive: async (ids) =>
      await Promise.resolve(
        triage.kind === 'read'
          ? {
              bySessionId: new Map(
                ids.flatMap((id) => {
                  const chain = triage.chains[id];
                  return chain == null ? [] : [[id, chain] as const];
                }),
              ),
              kind: 'read',
              tookMs: 0,
            }
          : triage,
      ),
    workingDirs: async (id) =>
      await Promise.resolve(
        fixture.workingDirs?.[id] ?? {kind: 'failed', reason: 'fixture'},
      ),
  };
}
