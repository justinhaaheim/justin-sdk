/**
 * The SESSION MODEL (status report v4, epic home-base-vzwbj.4 D2; built by
 * home-base-vzwbj.4.3): everything `thread status`, `thread show` and (dispatch
 * 4) `thread inbox` know about one Claude Code session, MEASURED — never typed
 * by Claude. Read from four places:
 *
 *  - the beads: the session bead, its requests, their children and every
 *    question, from the export of every beads DB the sessions index names for
 *    the session (session-tree.ts says why the export, not br);
 *  - git, in the session's checkout: branch, merged into the default branch or
 *    not, worktree, the checkout's dirty paths (ignoring `.beads/`, which the
 *    session bead itself dirties) and the ones THIS session wrote
 *    (home-base-j8q3e.16), unpushed commits, and the commits THIS session made
 *    (attributed from its transcript, session-commits.ts — home-base-vzwbj.4.4);
 *  - the message log: first user message, last line, every user message;
 *  - the transcript: the last record's time (never the file mtime) and the
 *    context size through usage-check's reader.
 *
 * CRITICAL RULE 7 IS THE SHAPE OF THIS FILE. Every measurement is a
 * `Measured<T>`: a value, or a failure with its reason. Nothing defaults to 0,
 * [] or "clean"; a checkout that is gone makes every git measurement fail
 * with the path named, and status derivation then says "unknown", never
 * "answered".
 *
 * WHICH CHECKOUT (a decision of home-base-vzwbj.4.3, recorded in its notes):
 * the toplevel of the NEWEST working directory in the session's message log —
 * where the session is now, or ended — and the session bead's checkout only
 * when the log names none. A session that entered a worktree mid-session did
 * its work THERE; measuring the main checkout it started in would report
 * main's clean tree for a session with uncommitted worktree edits, which is
 * the reassuring direction rule 7 forbids. A newest directory that no longer
 * exists is measured as unreadable — never silently swapped for another.
 */

import type {ExportBehind} from './export-behind';
import type {MessageLine, MessageLogRead} from './message-log';
import type {EnvLike} from './paths';
import type {CommitEvidence, GitRun, SessionCommits} from './session-commits';
import type {SessionSighting} from './session-index';
import type {ExportIndexRead, SessionTree} from './session-tree';
import type {OpenToolRead} from './transcript-ending';

import {spawn} from 'child_process';
import {existsSync} from 'fs';
import {basename, dirname, isAbsolute, relative, resolve} from 'path';

import {findBeadsWorkspace} from '../beads/br';
import {EXIT_GRACE_MS, noExitReason, settleByDeadline} from '../exit-deadline';
import {revParseBatchArgs, splitRevParseBatch} from '../git-rev-parse-batch';
import {findProjectRoot} from '../health-notices';
import {readTranscriptFacts} from '../usage-check';
import {ownBeadsExportChecks, ownBeadsExportProblems} from './bd-own-export';
import {checkExportBehind} from './export-behind';
import {findTranscript} from './facts';
import {readMessageLog} from './message-log';
import {
  CMUX_SURFACE_LABEL_PREFIX,
  CMUX_WORKSPACE_LABEL_PREFIX,
  labelValue,
  SID_LABEL_PREFIX,
} from './session-bead';
import {
  attributeCommits,
  readCommitEvidence,
  subagentTranscripts,
} from './session-commits';
import {attributeCommitsShared} from './session-commits-shared';
import {
  corruptSightingsNote,
  readSessionIndex,
  readSessionSightings,
  sessionBeadSighting,
} from './session-index';
import {sessionIdForSelector, sessionIdFrom} from './session-select';
import {
  parseExportLine,
  readBeadsExport,
  readExportIndex,
  readSessionTree,
} from './session-tree';
import {
  ownDirtyPaths,
  porcelainSides,
  readWrittenPaths,
  type WriteEvidence,
  writtenDirtyPaths,
} from './session-writes';
import {
  cachedCommitEvidence,
  cachedContextTokens,
  cachedHelperTail,
  cachedLastRecordTimestamp,
  cachedOpenToolUse,
  cachedRawWrites,
} from './transcript-cache';
import {readOpenToolUse} from './transcript-ending';
import {readHelperTail, readLastRecordTimestamp} from './transcript-messages';

/** A measurement: its value, or why it could not be taken. Never a stand-in. */
export type Measured<T> = {ok: false; reason: string} | {ok: true; value: T};

export function measured<T>(value: T): Measured<T> {
  return {ok: true, value};
}

export function unmeasured<T>(reason: string): Measured<T> {
  return {ok: false, reason};
}

/**
 * `onRemoteDefault` (home-base-p05kz.3 item 3): not on the LOCAL default branch,
 * but every commit is on origin's. That work is landed; the local default is
 * only behind. Read from the local remote-tracking ref, with no fetch, so a stale
 * ref can only under-report it.
 */
export type MergeState =
  | 'isDefault'
  | 'merged'
  | 'notMerged'
  | 'onRemoteDefault';

/** How far the local default branch lags origin's, and the ref compared. */
export interface DefaultBehind {
  count: number;
  /** As a person says it: `origin/main`. */
  remote: string;
}

export type Unpushed =
  | {count: number; kind: 'counted'; upstream: string}
  | {kind: 'noUpstream'};

export type WorktreeKind = {kind: 'linked'; path: string} | {kind: 'primary'};

export interface GitMeasurements {
  /**
   * Commits on the branch that neither the local default branch nor origin's
   * has (`git rev-list --count <branch> ^<default> ^origin/<default>`; without
   * that ref, `<default>..<branch>`): the "N commits" of the dashboard's "merge
   * <branch> into main (N commits)" (home-base-j8q3e.1 D2, D3 rule 6;
   * home-base-p05kz.3 item 3). 0 on the default branch itself.
   */
  aheadOfDefault: Measured<number>;
  /** `HEAD` when detached. */
  branch: Measured<string>;
  /** The checkout measured (absolute), and why that one. */
  checkout: string;
  /**
   * Every dirty `git status --porcelain` entry of the checkout, whoever wrote
   * it, `.beads/` excluded (home-base-j8q3e.16). The inbox's per-checkout note
   * reads this; nothing on a card does, because these are not all this
   * session's files.
   */
  checkoutDirty: Measured<string[]>;
  checkoutSource: 'logCwd' | 'sessionBead';
  /**
   * The commits THIS session made: from its transcript (session-commits.ts),
   * or — labelled — the `--since` count when the transcript cannot be read
   * (home-base-vzwbj.4.4 item 4).
   */
  commits: Measured<SessionCommits>;
  /** The default branch "merged" is measured against, e.g. `main`. */
  defaultBranch: Measured<string>;
  /**
   * home-base-p05kz.3 item 3: how far the local default branch is behind
   * origin's. Null is a measured "nothing to say": this is the default branch
   * itself, or origin has no such branch here.
   */
  localDefaultBehind: Measured<DefaultBehind | null>;
  merged: Measured<MergeState>;
  /** The repo's name from git's common dir; null when git could not say. */
  repo: string | null;
  /**
   * The dirty paths THIS session wrote after their last commit
   * (home-base-j8q3e.16, the rules of session-writes.ts). Every word a card, the
   * status and Part 1 say about uncommitted files reads this, so none of them
   * names another session's. Unmeasured when the checkout is dirty and the
   * transcript cannot be read: never [] for that (critical rule 7).
   */
  uncommitted: Measured<string[]>;
  unpushed: Measured<Unpushed>;
  worktree: Measured<WorktreeKind>;
}

/** A helper agent (subagent) still in flight, and its newest record (null = undated). */
export interface HelperInFlight {
  agentFile: string;
  lastRecordAt: string | null;
}

export interface TranscriptMeasurements {
  contextTokens: Measured<number>;
  /**
   * F10 (home-base-j8q3e.1.10): the session's helper agents still in flight,
   * read in the same pass as `lastRecordAt`; unmeasured exactly when it is.
   */
  helpers: Measured<HelperInFlight[]>;
  lastRecordAt: Measured<string>;
  /**
   * home-base-5igc3.123.1 A1: the newest main-chain tool call with no result
   * (the one detector). Absent: not read (a model built before it).
   */
  openTool?: OpenToolRead;
  path: string | null;
}

export interface SessionModel {
  beads: SessionTree;
  /** From the session bead's labels; null = not recorded (not a failure). */
  cmux: {surface: string | null; workspace: string | null};
  /**
   * home-base-jm5kg.11.2: the session bead is in the database and not in the
   * export. `beads` then holds nothing reliable about this session's requests.
   */
  exportBehind?: ExportBehind | null;
  git: GitMeasurements;
  log: MessageLogRead;
  /** The repo's name, from the index (else git); null when neither knows. */
  repo: string | null;
  /**
   * The tag the session's name starts with (home-base-bomy5.7.1), resolved
   * once from the session's OWN checkout: its `projectTag`, else `repo`
   * uppercased; null exactly when `repo` is.
   */
  repoTag: string | null;
  sessionBeadId: string;
  sessionId: string;
  /** Every sighting the index holds for this session, newest first. */
  sightings: SessionSighting[];
  /** The request stage ladder in force (componentConfig.thread.stages). */
  stages: readonly string[];
  /** When the session's first prompt was sent. */
  startedAt: Measured<string>;
  transcript: TranscriptMeasurements;
  /** usage-check's wrap-up threshold; null means none is configured. */
  wrapUpAt: number | null;
}

export type SessionLoad =
  | {detail: string; kind: 'unreadable'}
  | {kind: 'loaded'; model: SessionModel}
  | {kind: 'noSession'; reason: string};

// ---------------------------------------------------------------------------
// The message log, read as the model needs it
// ---------------------------------------------------------------------------

/** The log's lines, or null when there is no log or it could not be read. */
export function logLines(
  log: MessageLogRead,
): readonly Readonly<MessageLine>[] | null {
  return log.kind === 'read' ? log.lines : null;
}

/** Why the log has no lines to give, or null when it was read. */
export function logProblem(log: MessageLogRead): string | null {
  if (log.kind === 'missing') return `no message log at ${log.path}`;
  if (log.kind === 'failed') return `could not read ${log.path}: ${log.error}`;
  return null;
}

/** The first user line: measured (null = the log has none), or unreadable. */
export function firstUserLine(
  log: MessageLogRead,
): Measured<MessageLine | null> {
  const lines = logLines(log);
  if (lines == null) return unmeasured(logProblem(log) ?? 'no message log');
  return measured(lines.find((line) => line.role === 'user') ?? null);
}

/** Every user line, oldest first. */
export function userLines(log: MessageLogRead): Measured<MessageLine[]> {
  const lines = logLines(log);
  if (lines == null) return unmeasured(logProblem(log) ?? 'no message log');
  return measured(lines.filter((line) => line.role === 'user'));
}

/** The last line of the log, whatever its role (null = an empty log). */
export function lastLogLine(log: MessageLogRead): Measured<MessageLine | null> {
  const lines = logLines(log);
  if (lines == null) return unmeasured(logProblem(log) ?? 'no message log');
  return measured(lines.at(-1) ?? null);
}

/** The newest assistant line (null = Claude has not yielded yet). */
export function lastAssistantLine(
  log: MessageLogRead,
): Measured<MessageLine | null> {
  const lines = logLines(log);
  if (lines == null) return unmeasured(logProblem(log) ?? 'no message log');
  return measured(
    [...lines].reverse().find((line) => line.role === 'assistant') ?? null,
  );
}

/** The newest `at` among the lines — the log's own idea of last activity. */
export function newestLogAt(log: MessageLogRead): string | null {
  const lines = logLines(log);
  if (lines == null) return null;
  let newest: string | null = null;
  for (const line of lines) {
    if (line.at != null && (newest == null || line.at > newest)) {
      newest = line.at;
    }
  }
  return newest;
}

// ---------------------------------------------------------------------------
// Git
// ---------------------------------------------------------------------------

/** How long one git command may run before it is killed and failed. */
const GIT_TIMEOUT_MS = 30_000;

/**
 * Run git ASYNCHRONOUSLY (home-base-vzwbj.4.9 F7): the inbox loads sessions
 * concurrently, and a synchronous spawn would serialise every one of them.
 * The outcome has the same three shapes the synchronous runner had: `error`
 * (git could not run), `exit` (non-zero, or killed: status -1), `ok`.
 */
async function runGit(
  cwd: string,
  args: string[],
  input?: string,
): Promise<GitRun> {
  // home-base-iprgd: the kill below ends a git that runs too long; this
  // settles the call even when git's exit is never reported. The failure
  // reads `git <args> could not run: git <args> gave no exit within 35 s …`.
  const deadlineMs = GIT_TIMEOUT_MS + EXIT_GRACE_MS;
  return await settleByDeadline<GitRun>({
    deadlineMs,
    late: () => ({
      kind: 'error',
      message: noExitReason(
        `git ${args.join(' ')}`,
        deadlineMs,
        GIT_TIMEOUT_MS,
      ),
    }),
    start: (done) => {
      let child: ReturnType<typeof spawn>;
      try {
        child = spawn('git', args, {
          cwd,
          stdio: [input == null ? 'ignore' : 'pipe', 'pipe', 'pipe'],
        });
        // home-base-9uzxw.2: `cat-file --batch-check` reads its names here. A
        // git that exits before reading them makes the write fail (EPIPE); its
        // exit, reported below, is the answer, so that error is not a crash.
        if (input != null) {
          child.stdin?.on('error', () => undefined);
          child.stdin?.end(input);
        }
      } catch (error) {
        done({
          kind: 'error',
          message: error instanceof Error ? error.message : String(error),
        });
        return null;
      }
      const out: Buffer[] = [];
      const err: Buffer[] = [];
      child.stdout?.on('data', (chunk: Buffer) => out.push(chunk));
      child.stderr?.on('data', (chunk: Buffer) => err.push(chunk));
      const timer = setTimeout(() => child.kill('SIGTERM'), GIT_TIMEOUT_MS);
      child.on('error', (error) => {
        clearTimeout(timer);
        done({kind: 'error', message: error.message});
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (code === 0) {
          done({kind: 'ok', stdout: Buffer.concat(out).toString('utf8')});
        } else {
          done({
            kind: 'exit',
            status: code ?? -1,
            stderr: Buffer.concat(err).toString('utf8').trim(),
          });
        }
      });
      return child;
    },
  });
}

function gitFailure(args: string[], run: GitRun): string {
  if (run.kind === 'error')
    return `git ${args.join(' ')} could not run: ${run.message}`;
  if (run.kind === 'exit') {
    const first = run.stderr.split('\n')[0] ?? '';
    return `git ${args.join(' ')} exited ${run.status}${first === '' ? '' : `: ${first}`}`;
  }
  return `git ${args.join(' ')} succeeded`;
}

/** Paths under `.beads/` are the session bead's own writes, not the work. */
export function isBeadsPath(path: string): boolean {
  const clean = path.replace(/^"|"$/g, '');
  return clean === '.beads' || clean.startsWith('.beads/');
}

/**
 * `git status --porcelain` entries, minus `.beads/`. A rename entry
 * (`R  old -> new`) counts as one path; it is excluded only when BOTH sides
 * are under `.beads/`.
 */
export function uncommittedFromPorcelain(porcelain: string): string[] {
  return porcelain
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => line.slice(3))
    .filter((path) => !path.split(' -> ').every(isBeadsPath));
}

function allFailed(
  checkout: string,
  checkoutSource: GitMeasurements['checkoutSource'],
  reason: string,
): GitMeasurements {
  return {
    aheadOfDefault: unmeasured(reason),
    branch: unmeasured(reason),
    checkout,
    checkoutDirty: unmeasured(reason),
    checkoutSource,
    commits: unmeasured(reason),
    defaultBranch: unmeasured(reason),
    localDefaultBehind: unmeasured(reason),
    merged: unmeasured(reason),
    repo: null,
    uncommitted: unmeasured(reason),
    unpushed: unmeasured(reason),
    worktree: unmeasured(reason),
  };
}

/** The repo's default branch: origin/HEAD, else a local `main`. */
async function defaultBranchOf(top: string): Promise<Measured<string>> {
  const args = ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'];
  const head = await runGit(top, args);
  if (head.kind === 'ok') {
    const ref = head.stdout.trim();
    const name = ref.replace(/^refs\/remotes\/origin\//, '');
    if (name !== '' && name !== ref) return measured(name);
  }
  const main = await runGit(top, [
    'rev-parse',
    '--verify',
    '--quiet',
    'refs/heads/main',
  ]);
  if (main.kind === 'ok') return measured('main');
  return unmeasured(
    `no default branch: refs/remotes/origin/HEAD is not set and there is no local main branch`,
  );
}

/**
 * origin's copy of the default branch (home-base-p05kz.3 item 3): the
 * remote-tracking ref, read locally with no fetch. Null: no such ref here. A
 * read that failed is unmeasured, never "no such ref" (rule 7).
 */
async function remoteDefaultRefOf(
  top: string,
  defaultBranch: Measured<string>,
): Promise<Measured<null | string>> {
  if (!defaultBranch.ok) return unmeasured(defaultBranch.reason);
  const ref = `refs/remotes/origin/${defaultBranch.value}`;
  const args = ['rev-parse', '--verify', '--quiet', ref];
  const run = await runGit(top, args);
  if (run.kind === 'ok') return measured(ref);
  // --verify --quiet exits 1, printing nothing, for a ref that does not exist.
  if (run.kind === 'exit' && run.status === 1) return measured(null);
  return unmeasured(gitFailure(args, run));
}

/**
 * home-base-p05kz.3 item 3, critical rule 7: `onRemoteDefault` needs git to say
 * yes about a ref it could read. No such ref is `notMerged`, and any failure on
 * the way is unmeasured, so missing evidence never reads as landed.
 */
async function mergeStateOf(
  top: string,
  branch: Measured<string>,
  defaultBranch: Measured<string>,
  remoteRef: Measured<null | string>,
): Promise<Measured<MergeState>> {
  if (!branch.ok) return unmeasured(branch.reason);
  if (!defaultBranch.ok) return unmeasured(defaultBranch.reason);
  if (branch.value === defaultBranch.value) return measured('isDefault');
  const args = [
    'merge-base',
    '--is-ancestor',
    branch.value,
    defaultBranch.value,
  ];
  const run = await runGit(top, args);
  if (run.kind === 'ok') return measured('merged');
  if (run.kind !== 'exit' || run.status !== 1) {
    return unmeasured(gitFailure(args, run));
  }
  if (!remoteRef.ok) return unmeasured(remoteRef.reason);
  if (remoteRef.value == null) return measured('notMerged');
  const remoteArgs = [
    'merge-base',
    '--is-ancestor',
    branch.value,
    remoteRef.value,
  ];
  const remote = await runGit(top, remoteArgs);
  if (remote.kind === 'ok') return measured('onRemoteDefault');
  if (remote.kind === 'exit' && remote.status === 1) {
    return measured('notMerged');
  }
  return unmeasured(gitFailure(remoteArgs, remote));
}

/** `git rev-list --count`, strictly: an empty answer is not "none" (rule 7). */
async function countOf(top: string, args: string[]): Promise<Measured<number>> {
  const run = await runGit(top, args);
  if (run.kind !== 'ok') return unmeasured(gitFailure(args, run));
  const text = run.stdout.trim();
  // Strict (rule 7): `Number('')` is 0, and an empty answer is not "none".
  if (!/^\d+$/.test(text)) {
    return unmeasured(
      `git ${args.join(' ')} printed ${JSON.stringify(text)}, not a count`,
    );
  }
  return measured(Number(text));
}

/**
 * home-base-j8q3e.1 D3 rule 6: how many commits the branch has that main lacks.
 * home-base-p05kz.3 item 3: origin's copy counts as main, so a stale local main
 * does not inflate the count ("64 commits" for a branch 0 ahead of origin/main).
 */
async function aheadOfDefaultOf(
  top: string,
  branch: Measured<string>,
  defaultBranch: Measured<string>,
  remoteRef: Measured<null | string>,
): Promise<Measured<number>> {
  if (!branch.ok) return unmeasured(branch.reason);
  if (!defaultBranch.ok) return unmeasured(defaultBranch.reason);
  if (branch.value === defaultBranch.value) return measured(0);
  return await countOf(
    top,
    remoteRef.ok && remoteRef.value != null
      ? [
          'rev-list',
          '--count',
          branch.value,
          `^${defaultBranch.value}`,
          `^${remoteRef.value}`,
        ]
      : ['rev-list', '--count', `${defaultBranch.value}..${branch.value}`],
  );
}

/** home-base-p05kz.3 item 3: the separate, smaller fact that local main is behind. */
async function localDefaultBehindOf(
  top: string,
  branch: Measured<string>,
  defaultBranch: Measured<string>,
  remoteRef: Measured<null | string>,
): Promise<Measured<DefaultBehind | null>> {
  if (!branch.ok) return unmeasured(branch.reason);
  if (!defaultBranch.ok) return unmeasured(defaultBranch.reason);
  if (!remoteRef.ok) return unmeasured(remoteRef.reason);
  if (branch.value === defaultBranch.value || remoteRef.value == null) {
    return measured(null);
  }
  const count = await countOf(top, [
    'rev-list',
    '--count',
    `${defaultBranch.value}..${remoteRef.value}`,
  ]);
  return count.ok
    ? measured({count: count.value, remote: `origin/${defaultBranch.value}`})
    : count;
}

/**
 * Primary checkout or linked worktree. `isWorktree` is the git dir compared
 * with the common dir (measured once in `measureCheckout`), and `commonDir` is
 * that common dir, so this runs no git of its own.
 */
function worktreeOf(
  top: string,
  isWorktree: Measured<boolean>,
  commonDir: string | null,
): Measured<WorktreeKind> {
  if (!isWorktree.ok) return unmeasured(isWorktree.reason);
  if (!isWorktree.value) return measured({kind: 'primary'});
  if (commonDir == null) return measured({kind: 'linked', path: top});
  const mainRoot = commonDir.endsWith('/.git') ? dirname(commonDir) : null;
  if (mainRoot == null) return measured({kind: 'linked', path: top});
  const rel = relative(mainRoot, top);
  return measured({
    kind: 'linked',
    path: rel === '' || rel.startsWith('..') || isAbsolute(rel) ? top : rel,
  });
}

async function unpushedOf(top: string): Promise<Measured<Unpushed>> {
  const nameArgs = [
    'rev-parse',
    '--abbrev-ref',
    '--symbolic-full-name',
    '@{upstream}',
  ];
  const name = await runGit(top, nameArgs);
  if (
    name.kind === 'exit' &&
    /no upstream|does not point to a branch/i.test(name.stderr)
  ) {
    return measured({kind: 'noUpstream'});
  }
  if (name.kind !== 'ok') return unmeasured(gitFailure(nameArgs, name));
  const upstream = name.stdout.trim();
  const countArgs = ['rev-list', '--count', '@{upstream}..HEAD'];
  const count = await runGit(top, countArgs);
  if (count.kind !== 'ok') return unmeasured(gitFailure(countArgs, count));
  const text = count.stdout.trim();
  if (!/^\d+$/.test(text)) {
    return unmeasured(
      `git ${countArgs.join(' ')} printed ${JSON.stringify(text)}, not a count`,
    );
  }
  return measured({count: Number(text), kind: 'counted', upstream});
}

/** The FALLBACK count: commits on HEAD since the first prompt (epic D2's rule). */
async function commitsSince(
  top: string,
  firstPromptAt: Measured<string>,
): Promise<Measured<number>> {
  if (!firstPromptAt.ok) {
    return unmeasured(
      `no first prompt to count from (${firstPromptAt.reason})`,
    );
  }
  const args = ['log', `--since=${firstPromptAt.value}`, '--format=%H', 'HEAD'];
  const run = await runGit(top, args);
  if (run.kind !== 'ok') return unmeasured(gitFailure(args, run));
  return measured(
    run.stdout.split('\n').filter((line) => /^[0-9a-f]{7,}$/.test(line.trim()))
      .length,
  );
}

/** Where the session's transcript is, or why it could not be found. */
export type TranscriptLocation =
  | {ok: false; reason: string}
  | {ok: true; path: string};

/** The session's commit evidence, from the transcript cache when it can. */
function readSessionCommitEvidence(
  transcript: TranscriptLocation,
): {evidence: CommitEvidence; ok: true} | {ok: false; reason: string} {
  return transcript.ok
    ? readCommitEvidence(transcript.path, cachedCommitEvidence)
    : {ok: false, reason: transcript.reason};
}

function measuredAttribution(
  attributed: Awaited<ReturnType<typeof attributeCommits>>,
): Measured<SessionCommits> {
  return attributed.ok
    ? measured(attributed.value)
    : unmeasured(attributed.reason);
}

/** The `--since` count when the transcript could not be read, LABELLED with why. */
async function commitsSinceFallback(
  top: string,
  readReason: string,
  firstPromptAt: Measured<string>,
): Promise<Measured<SessionCommits>> {
  const since = await commitsSince(top, firstPromptAt);
  if (!since.ok) {
    return unmeasured(
      `the transcript could not be read (${readReason}), and the fallback count failed too: ${since.reason}`,
    );
  }
  return measured({
    count: since.value,
    fallbackBecause: readReason,
    source: 'sinceFirstPrompt',
  });
}

/**
 * This session's commits (home-base-vzwbj.4.4 item 4): from the transcript
 * when it can be read, resolved in `top`; else the `--since` count, LABELLED
 * with why the transcript could not be used. Never a bare 0 for "could not
 * tell" (rule 7).
 */
async function sessionCommits(
  top: string,
  transcript: TranscriptLocation,
  firstPromptAt: Measured<string>,
): Promise<Measured<SessionCommits>> {
  const read = readSessionCommitEvidence(transcript);
  if (read.ok) {
    return measuredAttribution(
      await attributeCommits(
        read.evidence,
        (args) => runGit(top, args),
        // home-base-9uzxw.2 (D-PERF): every short sha in one git process.
        (args, input) => runGit(top, args, input),
      ),
    );
  }
  return await commitsSinceFallback(top, read.reason, firstPromptAt);
}

/**
 * What git says about a CHECKOUT, whoever's session it is: everything in
 * GitMeasurements except the session's own commits. One per distinct checkout
 * path per inbox run (home-base-vzwbj.4.9 F7) — many sessions share home-base
 * main, and these are most of a session's git subprocesses.
 */
export type CheckoutGit =
  | {kind: 'failed'; reason: string}
  | {
      aheadOfDefault: Measured<number>;
      branch: Measured<string>;
      /**
       * git's common dir, absolute (`<main checkout>/.git` for a normal repo);
       * null when git could not say. The dashboard's untracked sessions
       * (home-base-j8q3e.1.2) place a checkout in its repo from it, exactly as
       * repo-status's `resolveRepoRoot` does.
       */
      commonDir: string | null;
      defaultBranch: Measured<string>;
      kind: 'measured';
      localDefaultBehind: Measured<DefaultBehind | null>;
      merged: Measured<MergeState>;
      repo: string | null;
      top: string;
      uncommitted: Measured<string[]>;
      unpushed: Measured<Unpushed>;
      worktree: Measured<WorktreeKind>;
    };

/**
 * What one inbox run shares between the sessions it loads, and nothing else:
 * no entry outlives the run (the bead's AC 3 — nothing is cached ACROSS runs).
 * A failed measurement is shared like a good one: two sessions in one checkout
 * see the same checkout, and a session's own failures (its transcript, its
 * commits) are never in here.
 */
export interface LoadCache {
  checkouts: Map<string, Promise<CheckoutGit>>;
  /**
   * home-base-qzftf.24.2: each loaded session's commit evidence, waiting for
   * `settleSharedCommits`, which attributes every session of a checkout from
   * one `git log` and one `cat-file`. Null: each load attributes its own
   * commits, as before. Only a caller that runs `settleSharedCommits` after
   * its loads may turn it on (the inbox, `createLoadCache({shareCommitGit})`).
   */
  commitRequests: PendingCommits[] | null;
  /**
   * home-base-9uzxw.7: each beads export read AND indexed once per run, so a
   * session's tree is a few map lookups instead of three scans of the whole
   * file. A failed read is kept as the failure, never as an empty index.
   */
  exportIndexes: Map<string, ExportIndexRead>;
  /** `lastCommitCached`'s answers, by checkout top and path (j8q3e.6 D3). */
  lastCommits: Map<string, Promise<Measured<number | null>>>;
  /** Each directory's declared `projectTag`, for `resolveRepoTag` (bomy5.7.2). */
  repoTags: Map<string, string | null>;
}

/** One session whose commits wait for `settleSharedCommits`. */
export interface PendingCommits {
  evidence: CommitEvidence;
  /** The session's measurements; `settleSharedCommits` writes its `commits`. */
  target: GitMeasurements;
  top: string;
}

/**
 * Until `settleSharedCommits` runs, a deferred session's commits read as this
 * failure, never as a count: a caller that forgot to settle prints an
 * unknown, not "0 commits" (rule 7).
 */
export const COMMITS_NOT_SETTLED =
  'the commits of this session were not attributed: the run that loaded it did not settle its shared git calls';

/** The knob: this environment variable set to `off` gives every session its own commit git calls. */
export const SHARED_COMMIT_GIT_KNOB = 'JUSTIN_THREADS_SHARED_COMMIT_GIT';

/** Whether `env` leaves the shared commit git calls on (the default). */
export function sharedCommitGitOn(env: EnvLike): boolean {
  return env[SHARED_COMMIT_GIT_KNOB]?.trim().toLowerCase() !== 'off';
}

export function createLoadCache(
  options: {shareCommitGit?: boolean} = {},
): LoadCache {
  return {
    checkouts: new Map(),
    commitRequests: options.shareCommitGit === true ? [] : null,
    exportIndexes: new Map(),
    lastCommits: new Map(),
    repoTags: new Map(),
  };
}

/** One plain path's last commit time, cached per (checkout, path) per run. */
async function lastCommitOfPath(
  top: string,
  side: string,
  cache: LoadCache | null,
): Promise<Measured<number | null>> {
  const key = `${top}\n${side}`;
  let pending = cache?.lastCommits.get(key);
  if (pending == null) {
    const args = ['log', '-1', '--format=%ct', '--', side];
    pending = runGit(top, args).then((run): Measured<number | null> => {
      if (run.kind !== 'ok') return unmeasured(gitFailure(args, run));
      const text = run.stdout.trim();
      if (text === '') return measured(null);
      return /^\d+$/.test(text)
        ? measured(Number(text) * 1000)
        : unmeasured(`git ${args.join(' ')} printed ${JSON.stringify(text)}`);
    });
    cache?.lastCommits.set(key, pending);
  }
  return await pending;
}

/**
 * When `path` (a `git status --porcelain` entry, relative to `top`) was last
 * committed, in ms; null = never committed. home-base-j8q3e.6 D3 reads it only
 * for the few dirty paths a session wrote, once per path per run.
 *
 * A rename entry (`old -> new`) takes the NEWER of its two sides' last commits
 * (home-base-j8q3e.13 F10): a write matches either side (newestWriteOf), so a
 * session that wrote the old path before it was committed must not be blamed
 * when someone else later renames it (the new side, never committed, would
 * otherwise make any write count). Either side failing is unmeasured.
 */
export async function lastCommitCached(
  top: string,
  path: string,
  cache: LoadCache | null,
): Promise<Measured<number | null>> {
  const sides = await Promise.all(
    porcelainSides(path).map(
      async (side) => await lastCommitOfPath(top, side, cache),
    ),
  );
  let newest: number | null = null;
  for (const side of sides) {
    if (!side.ok) return side;
    if (side.value != null && (newest == null || side.value > newest)) {
      newest = side.value;
    }
  }
  return measured(newest);
}

async function measureCheckout(checkout: string): Promise<CheckoutGit> {
  if (!existsSync(checkout)) {
    return {
      kind: 'failed',
      reason: `checkout unreadable: ${checkout} no longer exists`,
    };
  }
  const topArgs = ['rev-parse', '--show-toplevel'];
  // ALL ASYNCHRONOUS (home-base-j8q3e.1.2): the dashboard measures every
  // checkout any recent session used (29 on 2026-10-15), and the synchronous
  // `readGitFacts` this used to call ran 8 git commands per checkout one after
  // another (2.3 s for 29), two of them repeats of `status` and the upstream
  // count below. Only the three it needed are kept: the branch, and the git
  // dir against the common dir (linked worktree or not, and the repo's name).
  const branchArgs = ['rev-parse', '--abbrev-ref', 'HEAD'];
  const gitDirArgs = ['rev-parse', '--absolute-git-dir'];
  const commonArgs = [
    'rev-parse',
    '--path-format=absolute',
    '--git-common-dir',
  ];
  // home-base-ejsq2.3 part B: those three and the top level from ONE git call
  // (the branch last: `--abbrev-ref` abbreviates every revision after it).
  // Anything but a clean answer runs the four separately, as before, so each
  // failure keeps its own text. They answer the same from the checkout as from
  // its top level: both find the same repository.
  const batchCalls = [topArgs, gitDirArgs, commonArgs, branchArgs];
  const batchRun = await runGit(checkout, revParseBatchArgs(batchCalls));
  const batch =
    batchRun.kind === 'ok'
      ? splitRevParseBatch(batchRun.stdout, batchCalls.length)
      : null;
  const topRun: GitRun =
    batch?.[0] != null
      ? {kind: 'ok', stdout: batch[0]}
      : await runGit(checkout, topArgs);
  if (topRun.kind !== 'ok' || topRun.stdout.trim() === '') {
    return {
      kind: 'failed',
      reason: `checkout unreadable: ${checkout} (${gitFailure(topArgs, topRun)})`,
    };
  }
  const top = topRun.stdout.trim();
  const fromBatch = (index: number, args: string[]): Promise<GitRun> => {
    const line = batch?.[index];
    return line != null
      ? Promise.resolve({kind: 'ok', stdout: line})
      : runGit(top, args);
  };
  const statusArgs = ['status', '--porcelain'];
  const [branchRun, gitDirRun, commonRun, defaultBranch, status, unpushed] =
    await Promise.all([
      fromBatch(3, branchArgs),
      fromBatch(1, gitDirArgs),
      fromBatch(2, commonArgs),
      defaultBranchOf(top),
      runGit(top, statusArgs),
      unpushedOf(top),
    ]);
  const branchName = branchRun.kind === 'ok' ? branchRun.stdout.trim() : '';
  const branch: Measured<string> =
    branchName !== ''
      ? measured(branchName)
      : unmeasured(`branch: ${gitFailure(branchArgs, branchRun)}`);
  const commonDir =
    commonRun.kind === 'ok' && commonRun.stdout.trim() !== ''
      ? resolve(commonRun.stdout.trim())
      : null;
  const gitDir =
    gitDirRun.kind === 'ok' && gitDirRun.stdout.trim() !== ''
      ? resolve(gitDirRun.stdout.trim())
      : null;
  const isWorktree: Measured<boolean> =
    gitDir != null && commonDir != null
      ? measured(gitDir !== commonDir)
      : unmeasured(
          `isWorktree: ${gitDir == null ? gitFailure(gitDirArgs, gitDirRun) : gitFailure(commonArgs, commonRun)}`,
        );
  const repo =
    commonDir != null
      ? basename(
          basename(commonDir) === '.git' ? dirname(commonDir) : commonDir,
        )
      : basename(top);
  const remoteRef = await remoteDefaultRefOf(top, defaultBranch);
  const [aheadOfDefault, merged, localDefaultBehind] = await Promise.all([
    aheadOfDefaultOf(top, branch, defaultBranch, remoteRef),
    mergeStateOf(top, branch, defaultBranch, remoteRef),
    localDefaultBehindOf(top, branch, defaultBranch, remoteRef),
  ]);
  return {
    aheadOfDefault,
    branch,
    commonDir,
    defaultBranch,
    kind: 'measured',
    localDefaultBehind,
    merged,
    repo,
    top,
    uncommitted:
      status.kind === 'ok'
        ? measured(uncommittedFromPorcelain(status.stdout))
        : unmeasured(gitFailure(statusArgs, status)),
    unpushed,
    worktree: worktreeOf(top, isWorktree, commonDir),
  };
}

/**
 * One checkout's git facts, measured once per run through `cache` and shared
 * by every session in it — tracked or not (home-base-j8q3e.1.2). A failed
 * measurement is shared like a good one.
 */
export async function measureCheckoutCached(
  checkout: string,
  cache: LoadCache | null,
): Promise<CheckoutGit> {
  let pending = cache?.checkouts.get(checkout);
  if (pending == null) {
    pending = measureCheckout(checkout);
    cache?.checkouts.set(checkout, pending);
  }
  return await pending;
}

/** j8q3e.6 D3: a checkout's dirty paths, and the ones one session wrote. */
export interface UncommittedDirt {
  /** Every dirty `git status --porcelain` entry of the checkout, `.beads/` excluded. */
  checkout: string[];
  /** Of `checkout`, the ones this session wrote after their last commit; unmeasured = could not be attributed. */
  own: Measured<string[]>;
  /** The checkout's top (git's), which the per-checkout note groups by. */
  top: string;
}

/**
 * j8q3e.6 D1-D3: which of the checkout's dirty paths this session wrote after
 * their last commit. Its transcript is read only when the checkout is dirty,
 * and `git log` runs only for the dirty paths it wrote. A transcript, or a
 * `git log`, that cannot be read makes `own` unmeasured (D2, rule 7), never [].
 * `readWrites` is injected by the tests.
 */
export async function attributeUncommitted(input: {
  cache: LoadCache | null;
  readWrites?: (
    transcriptPath: string,
  ) => {evidence: WriteEvidence; ok: true} | {ok: false; reason: string};
  shared: CheckoutGit;
  transcript: TranscriptLocation;
}): Promise<UncommittedDirt | null> {
  const {cache, shared, transcript} = input;
  if (shared.kind === 'failed' || !shared.uncommitted.ok) return null;
  const {top} = shared;
  const dirty = shared.uncommitted.value;
  if (dirty.length === 0) return {checkout: [], own: measured([]), top};
  // No count in the words: the checkout's count moves whenever another
  // session edits there, and this card must not (j8q3e.6 AC 4).
  const cannot = (why: string): UncommittedDirt => ({
    checkout: dirty,
    own: unmeasured(
      `the uncommitted files in ${top} could not be attributed to this session: ${why}`,
    ),
    top,
  });
  if (!transcript.ok) return cannot(transcript.reason);
  const writes = (
    input.readWrites ??
    ((path: string) => readWrittenPaths(path, cachedRawWrites))
  )(transcript.path);
  if (!writes.ok) return cannot(writes.reason);
  const written = writtenDirtyPaths(dirty, top, writes.evidence);
  const commits = await Promise.all(
    written.map(
      async (path) => [path, await lastCommitCached(top, path, cache)] as const,
    ),
  );
  const lastCommitMs = new Map<string, number | null>();
  for (const [path, commit] of commits) {
    if (!commit.ok) return cannot(commit.reason);
    lastCommitMs.set(path, commit.value);
  }
  return {
    checkout: dirty,
    own: measured(
      ownDirtyPaths({
        dirty: written,
        evidence: writes.evidence,
        lastCommitMs,
        top,
      }),
    ),
    top,
  };
}

/**
 * A tracked session's dirt, in the shape the per-checkout note reads; null when
 * the checkout's dirty paths are themselves unknown (the card says why).
 */
export function dirtOfGit(
  git: Pick<GitMeasurements, 'checkout' | 'checkoutDirty' | 'uncommitted'>,
): UncommittedDirt | null {
  if (!git.checkoutDirty.ok) return null;
  return {
    checkout: git.checkoutDirty.value,
    own: git.uncommitted,
    top: git.checkout,
  };
}

/**
 * Every git measurement for `checkout`. A checkout that is gone, or is not a
 * git checkout, fails EVERY measurement with the path named (rule 7). With a
 * `cache`, the checkout's half is measured once per run and shared; the
 * session's commits and its own uncommitted files (home-base-j8q3e.16) are
 * always its own.
 */
export async function measureGit(input: {
  cache?: LoadCache;
  checkout: string;
  checkoutSource: GitMeasurements['checkoutSource'];
  firstPromptAt: Measured<string>;
  transcript: TranscriptLocation;
}): Promise<GitMeasurements> {
  const {checkout, checkoutSource} = input;
  const shared = await measureCheckoutCached(checkout, input.cache ?? null);
  if (shared.kind === 'failed') {
    return allFailed(checkout, checkoutSource, shared.reason);
  }
  const dirt = await attributeUncommitted({
    cache: input.cache ?? null,
    shared,
    transcript: input.transcript,
  });
  // home-base-qzftf.24.2: with shared commit calls on, the evidence is read
  // now and attributed by `settleSharedCommits`, with the checkout's other
  // sessions. The `--since` fallback runs here as before.
  const pending = input.cache?.commitRequests ?? null;
  let commits: Measured<SessionCommits>;
  let deferred: CommitEvidence | null = null;
  if (pending == null) {
    commits = await sessionCommits(
      shared.top,
      input.transcript,
      input.firstPromptAt,
    );
  } else {
    const read = readSessionCommitEvidence(input.transcript);
    if (read.ok) {
      deferred = read.evidence;
      commits = unmeasured(COMMITS_NOT_SETTLED);
    } else {
      commits = await commitsSinceFallback(
        shared.top,
        read.reason,
        input.firstPromptAt,
      );
    }
  }
  const measurements: GitMeasurements = {
    aheadOfDefault: shared.aheadOfDefault,
    branch: shared.branch,
    checkout: shared.top,
    checkoutDirty: shared.uncommitted,
    checkoutSource,
    commits,
    defaultBranch: shared.defaultBranch,
    localDefaultBehind: shared.localDefaultBehind,
    merged: shared.merged,
    repo: shared.repo,
    uncommitted: dirt == null ? shared.uncommitted : dirt.own,
    unpushed: shared.unpushed,
    worktree: shared.worktree,
  };
  if (pending != null && deferred != null) {
    pending.push({evidence: deferred, target: measurements, top: shared.top});
  }
  return measurements;
}

/**
 * home-base-qzftf.24.2: attribute every deferred session's commits, each
 * checkout's sessions from one `git log` and one `cat-file`
 * (`attributeCommitsShared`), and write each answer into its session's
 * measurements. Each answer is the one the session's own calls gave. Call it
 * once the loads are done and before anything reads `git.commits`.
 */
export async function settleSharedCommits(cache: LoadCache): Promise<void> {
  const pending = cache.commitRequests;
  if (pending == null || pending.length === 0) return;
  const taken = pending.splice(0);
  const byTop = new Map<string, PendingCommits[]>();
  for (const request of taken) {
    const group = byTop.get(request.top) ?? [];
    group.push(request);
    byTop.set(request.top, group);
  }
  await Promise.all(
    [...byTop].map(async ([top, group]) => {
      const answers = await attributeCommitsShared(
        group.map((request) => request.evidence),
        async (args, input) => await runGit(top, args, input),
      );
      group.forEach((request, index) => {
        const answer = answers[index];
        request.target.commits =
          answer == null
            ? unmeasured(COMMITS_NOT_SETTLED)
            : measuredAttribution(answer);
      });
    }),
  );
}

// ---------------------------------------------------------------------------
// The transcript
// ---------------------------------------------------------------------------

/**
 * The session's last activity: the newest conversation record of its main
 * transcript AND of every subagent transcript beside it
 * (`<transcript dir>/<session id>/subagents/agent-*.jsonl`, the files the
 * commit attribution already reads) — home-base-vzwbj.4.9 F6. A conductor
 * waiting on its players writes nothing to its own transcript, so reading the
 * main file alone showed it ⚠️ idle, with a stale time, while players worked.
 *
 * A subagent file with no timestamped record is a measured "nothing there".
 * The listing or any subagent file that cannot be READ makes the whole answer
 * unmeasured, naming it (critical rule 7): the newest of the files that could
 * be read is not the newest activity when one file is unknown.
 *
 * From the same reads, the helper agents still in flight (F10,
 * home-base-j8q3e.1.10; `readHelperTail` says how a helper's tail is read).
 * Whatever makes the last activity unmeasured makes the helpers unmeasured
 * too, with the same reason. `now` (default the real clock) is only the
 * reader's: whether a text-ended helper tail is young enough to need the
 * whole-file scan for open shells (home-base-yd1co.2 D1). A replay passes the
 * time it replays.
 */
export function readActivity(
  transcriptPath: string,
  options: {now?: Date} = {},
): Pick<TranscriptMeasurements, 'helpers' | 'lastRecordAt'> {
  const fail = (
    reason: string,
  ): Pick<TranscriptMeasurements, 'helpers' | 'lastRecordAt'> => ({
    helpers: unmeasured(reason),
    lastRecordAt: unmeasured(reason),
  });
  // home-base-9uzxw.11: each file from the transcript cache when it can,
  // else read here as before. The subagent listing is never cached.
  const main =
    cachedLastRecordTimestamp(transcriptPath) ??
    readLastRecordTimestamp(transcriptPath);
  if (main.kind === 'failed') return fail(main.reason);
  const subagents = subagentTranscripts(transcriptPath);
  if (!subagents.ok) return fail(subagents.reason);
  let newest: {at: string; ms: number} | null = null;
  const consider = (at: string): void => {
    const ms = Date.parse(at);
    if (Number.isNaN(ms)) return;
    if (newest == null || ms > newest.ms) newest = {at, ms};
  };
  if (main.kind === 'found') consider(main.at);
  const inFlight: HelperInFlight[] = [];
  for (const file of subagents.files) {
    const read =
      cachedHelperTail(file, options) ?? readHelperTail(file, options);
    if (read.kind === 'failed') return fail(read.reason);
    if (read.kind !== 'found') continue;
    if (read.at != null) consider(read.at);
    if (read.inFlight) inFlight.push({agentFile: file, lastRecordAt: read.at});
  }
  const helpers = measured(inFlight);
  const found = newest as {at: string; ms: number} | null;
  if (found != null) return {helpers, lastRecordAt: measured(found.at)};
  if (main.kind === 'found') {
    // Found, but not a date Date.parse reads: the raw value, as before F6.
    return {helpers, lastRecordAt: measured(main.at)};
  }
  return {
    helpers,
    lastRecordAt: unmeasured(
      subagents.files.length === 0
        ? main.reason
        : `${main.reason}; nor does any of its ${subagents.files.length} subagent transcripts`,
    ),
  };
}

/** `readActivity`'s last activity alone (its doc above `readActivity`). */
export function readLastActivityAt(transcriptPath: string): Measured<string> {
  return readActivity(transcriptPath).lastRecordAt;
}

/**
 * The transcript measurements of a transcript whose path is already known (the
 * dashboard's untracked sessions are found BY their transcript,
 * home-base-j8q3e.1.2): its context size through usage-check's reader, and its
 * last activity, subagents included.
 */
export function measureTranscriptAt(path: string): TranscriptMeasurements {
  let contextTokens: Measured<number>;
  try {
    // usage-check's reader, never a sum of message.usage here (pkg CLAUDE.md:
    // an advisor record's usage double-counts). MAX_SAFE_INTEGER keeps its
    // second job — hunting back for a prior notice — from ever running.
    // home-base-9uzxw.11: the transcript cache computes the same call over
    // the same bytes (transcript-cache.ts), or says it cannot.
    const facts =
      cachedContextTokens(path) ??
      readTranscriptFacts({
        lowestSetpoint: Number.MAX_SAFE_INTEGER,
        scope: 'session',
        transcriptPath: path,
      });
    contextTokens =
      facts.contextTokens != null
        ? measured(facts.contextTokens)
        : unmeasured(
            `no context reading in ${path} (no assistant record with usage, or the file could not be read)`,
          );
  } catch (error) {
    contextTokens = unmeasured(
      `could not read the context size from ${path}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return {
    contextTokens,
    ...readActivity(path),
    openTool: cachedOpenToolUse(path) ?? readOpenToolUse(path),
    path,
  };
}

export function measureTranscript(
  sessionId: string,
  env: EnvLike,
): TranscriptMeasurements {
  const lookup = findTranscript(sessionId, env);
  if (lookup.status !== 'found') {
    const reason =
      lookup.status === 'not-found'
        ? `no transcript ${sessionId}.jsonl under ${lookup.searched}`
        : `could not look for the transcript: ${lookup.error}`;
    return {
      contextTokens: unmeasured(reason),
      helpers: unmeasured(reason),
      lastRecordAt: unmeasured(reason),
      path: null,
    };
  }
  return measureTranscriptAt(lookup.path);
}

// ---------------------------------------------------------------------------
// Finding the session
// ---------------------------------------------------------------------------

/** The `sid:` session id a bead carries, found in any export we know of. */
function sessionIdFromBead(
  beadId: string,
  input: {cwd: string; env: EnvLike},
):
  | {kind: 'failed'; reason: string}
  | {kind: 'found'; sessionId: string}
  | {kind: 'unknown'; searched: string[]} {
  const dirs: string[] = [];
  const index = readSessionIndex(input.env);
  if (index.kind === 'failed') {
    return {
      kind: 'failed',
      reason: `the sessions index is unreadable: ${index.path}: ${index.error}`,
    };
  }
  const workspace = findBeadsWorkspace(input.cwd);
  if (workspace.kind === 'found') dirs.push(workspace.beadsDir);
  if (index.kind === 'read') {
    for (const session of index.sessions) {
      for (const sighting of session.sightings) dirs.push(sighting.beadsDir);
    }
  }
  const needle = `"id":${JSON.stringify(beadId)}`;
  const searched: string[] = [];
  for (const dir of [...new Set(dirs)]) {
    const read = readBeadsExport(dir);
    searched.push(read.path);
    if (read.kind === 'failed' || !read.text.includes(needle)) continue;
    const line = read.text.split('\n').find((entry) => entry.includes(needle));
    if (line == null) continue;
    const parsed = parseExportLine(line, dir);
    if (!parsed.ok || parsed.issue.id !== beadId) continue;
    const sid = parsed.issue.labels.find((label) =>
      label.startsWith(SID_LABEL_PREFIX),
    );
    if (sid != null)
      return {kind: 'found', sessionId: sid.slice(SID_LABEL_PREFIX.length)};
  }
  return {kind: 'unknown', searched};
}

/**
 * Which session `selector` names: a session bead id or a Claude session id
 * (through the index), else any bead carrying a `sid:` label (a request or a
 * question — `thread show <id>`). No selector: `--session`, else
 * CLAUDE_CODE_SESSION_ID.
 */
export function resolveSessionId(input: {
  cwd: string;
  env: EnvLike;
  selector: string | null;
  sessionIdOption: string | null;
}):
  | {kind: 'failed'; reason: string}
  | {kind: 'found'; sessionId: string}
  | {kind: 'noSession'; reason: string} {
  const selector = input.selector?.trim() ?? '';
  if (selector === '') {
    const session = sessionIdFrom(input.sessionIdOption, input.env);
    return session.ok
      ? {kind: 'found', sessionId: session.id}
      : {kind: 'noSession', reason: session.reason};
  }
  const indexed = sessionIdForSelector(selector, input.env);
  if (indexed.kind === 'found') return indexed;
  if (indexed.kind === 'failed') return indexed;
  const viaBead = sessionIdFromBead(selector, input);
  if (viaBead.kind !== 'unknown') return viaBead;
  return {
    kind: 'noSession',
    reason: `${indexed.reason}, and no bead ${selector} carrying a ${SID_LABEL_PREFIX} label is in ${viaBead.searched.length > 0 ? viaBead.searched.join(' or ') : 'any beads export (the index names none, and the current directory has no beads workspace)'}`,
  };
}

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

/** The `Started: <ISO>` line the capture child wrote into the description. */
function startedFromDescription(description: string | null): string | null {
  const line = description
    ?.split('\n')
    .find((entry) => entry.startsWith('Started: '));
  const value = line?.slice('Started: '.length).trim() ?? '';
  return value === '' ? null : value;
}

/**
 * Load one session's model. `unreadable` only when the index itself cannot be
 * read; a gone checkout, an unreadable export or a missing transcript are
 * measurements that FAILED inside a loaded model, each with its reason.
 */
export async function loadSession(input: {
  /**
   * Shared by every session one inbox run loads (F7): each checkout's git
   * facts and each beads export, read once. Omitted: nothing is shared.
   */
  cache?: LoadCache;
  /**
   * home-base-5igc3.97.8: in a bd store whose export the SDK did not write or
   * check (its stamp), ask bd once for every bead of this session and write
   * the export again when it lacks one, before the tree is read
   * (bd-own-export.ts, mode `status`). Only `thread status` sets it, for the
   * session it reports on; a br store is never touched.
   */
  checkBdExport?: boolean;
  cwd: string;
  env: EnvLike;
  selector: string | null;
  sessionIdOption: string | null;
}): Promise<SessionLoad> {
  const {cwd, env} = input;
  const resolved = resolveSessionId(input);
  if (resolved.kind === 'failed')
    return {detail: resolved.reason, kind: 'unreadable'};
  if (resolved.kind === 'noSession')
    return {kind: 'noSession', reason: resolved.reason};
  const {sessionId} = resolved;

  const read = readSessionSightings(sessionId, env);
  if (read.kind === 'failed') {
    return {
      detail: `the sessions index is unreadable: ${read.path}: ${read.error}`,
      kind: 'unreadable',
    };
  }
  const sightings = read.kind === 'read' ? read.sightings : [];
  const created = sessionBeadSighting(sightings);
  // R9 (home-base-vzwbj.4.9): a corrupt index line naming this session is
  // said — in the refusal, and in Part 1 as a beads problem (a second DB it
  // named may hold requests nobody can see, so the status is not claimed).
  const corruptNote = corruptSightingsNote(read);
  if (created == null) {
    return {
      kind: 'noSession',
      reason: `${corruptNote != null ? `${corruptNote}; ` : ''}no session bead is recorded for session ${sessionId} in ${read.path} (componentConfig.thread.sessionBeads was off when its prompts were captured, the capture hook is not installed, or the repo has no beads workspace)`,
    };
  }

  // The session bead's own DB first, then every other DB the index names.
  const beadsDirs = [
    created.beadsDir,
    ...sightings.map((entry) => entry.beadsDir),
  ];
  const {cache} = input;
  // Before the read, so a rewritten export is the one read. A check that could
  // not be made is a problem, shown as unknown, never as no requests (rule 7).
  const exportProblems =
    input.checkBdExport === true
      ? ownBeadsExportProblems(
          ownBeadsExportChecks({beadsDirs, env, mode: 'status', sessionId}),
        )
      : [];
  const tree = readSessionTree({
    beadsDirs,
    ...(cache != null
      ? {
          readIndex: (dir: string): ExportIndexRead => {
            const known = cache.exportIndexes.get(dir);
            if (known != null) return known;
            // home-base-9uzxw.12: from the memo across loads when unchanged.
            const indexed = readExportIndex(dir);
            cache.exportIndexes.set(dir, indexed);
            return indexed;
          },
        }
      : {}),
    sessionBeadId: created.beadId,
    sessionId,
  });
  // home-base-jm5kg.11.2: every export was read and none holds the session
  // bead. Only the database can say whether it is gone or the export is behind.
  let exportBehind: ExportBehind | null = null;
  let sessionMissing = tree.sessionMissing;
  if (tree.session == null && tree.sessionMissing != null) {
    const check = checkExportBehind({
      beadId: created.beadId,
      beadsDir: created.beadsDir,
      env,
    });
    if (check.kind === 'behind') {
      exportBehind = check.behind;
      sessionMissing = null;
    } else if (check.kind === 'failed') {
      sessionMissing = `${tree.sessionMissing}; whether the export is only behind the database could not be checked: ${check.reason}`;
    }
  }
  const beads = {
    ...tree,
    problems: [
      ...tree.problems,
      ...exportProblems,
      ...(corruptNote == null ? [] : [corruptNote]),
    ],
    sessionMissing,
  };

  const log = readMessageLog(sessionId, env);
  const first = firstUserLine(log);
  const lines = logLines(log);
  const newestCwd =
    lines == null
      ? null
      : ([...lines].reverse().find((line) => line.cwd != null)?.cwd ?? null);

  const firstPromptAt: Measured<string> = first.ok
    ? first.value?.at != null
      ? measured(first.value.at)
      : unmeasured(
          first.value == null
            ? 'the message log has no user line'
            : 'the first user line has no time',
        )
    : unmeasured(first.reason);

  const transcript = measureTranscript(sessionId, env);
  const git = await measureGit({
    ...(cache != null ? {cache} : {}),
    checkout: newestCwd ?? created.checkoutPath,
    checkoutSource: newestCwd != null ? 'logCwd' : 'sessionBead',
    firstPromptAt,
    transcript:
      transcript.path != null
        ? {ok: true, path: transcript.path}
        : {
            ok: false,
            reason: transcript.lastRecordAt.ok
              ? 'no transcript path'
              : transcript.lastRecordAt.reason,
          },
  });

  const fromBead = startedFromDescription(beads.session?.description ?? null);
  const startedAt: Measured<string> = firstPromptAt.ok
    ? firstPromptAt
    : fromBead != null
      ? measured(fromBead)
      : unmeasured(firstPromptAt.reason);

  // Config (the ladder, the wrap-up threshold) is the session checkout's when
  // it exists, else the caller's directory.
  const configDir = existsSync(git.checkout) ? git.checkout : cwd;
  const {resolveReportWrapUpAt, resolveRepoTag, resolveThreadConfig} =
    await import('./config');
  const stages = resolveThreadConfig({cwd: configDir, env}).stages;
  const wrapUpAt = resolveReportWrapUpAt(findProjectRoot(configDir), env);
  const repo = created.repo ?? git.repo;
  // The tag, unlike the ladder, never falls back to the caller's directory: a
  // cross-repo inbox would print the caller's tag on every repo's sessions.
  const repoTag = resolveRepoTag({
    ...(cache != null ? {cache: cache.repoTags} : {}),
    checkout: git.checkout,
    env,
    repo,
  });

  // The cmux ids are display-only pointers: an unreadable session bead (said
  // on the Session line) simply shows no pane line.
  const session = beads.session;
  return {
    kind: 'loaded',
    model: {
      beads,
      cmux: {
        surface:
          session == null
            ? null
            : labelValue(session.labels, CMUX_SURFACE_LABEL_PREFIX),
        workspace:
          session == null
            ? null
            : labelValue(session.labels, CMUX_WORKSPACE_LABEL_PREFIX),
      },
      exportBehind,
      git,
      log,
      repo,
      repoTag,
      sessionBeadId: created.beadId,
      sessionId,
      sightings,
      stages,
      startedAt,
      transcript,
      wrapUpAt,
    },
  };
}
