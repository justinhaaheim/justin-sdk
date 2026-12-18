/**
 * Which sessions must never reach the threads repo (home-base-bj5xm).
 *
 * ~/Dev/threads is pushed to GitHub every hour. Until this module, every
 * session of every repo with capture on wrote its messages there, including
 * sessions about a private personal matter. This module decides, for one
 * session, whether anything about it may be written into that repo. Every
 * write in the bd adapter (bd.ts) asks it first, so a writer added later is
 * checked without having to remember to (D2).
 *
 * A SESSION IS PRIVATE (D1) when any of these holds:
 *
 *   - it was marked private: `thread private` wrote
 *     `<threads state dir>/private-sessions/<session id>.json`. That directory
 *     is local state, never a git repo.
 *   - one of its working directories is inside a repo listed in the USER
 *     config, `componentConfig.thread.privateRepos` (~ expanded, matched by
 *     path prefix, so worktrees under the repo are covered and a deleted
 *     checkout still matches). The user file only: the hourly backfill decides
 *     for sessions of every repo from home-base, often after their checkout is
 *     gone, so a per-repo flag could not be read.
 *
 * UNKNOWN MEANS PRIVATE (D3). No session id, no working directory, a relative
 * one, a mark that could not be read, and a user config that exists but could
 * not be read, parsed or validated all return `private` with the reason. Only
 * a missing user config file means "no repo is private".
 *
 * WHAT IT DOES NOT DO. It never edits, blanks or deletes what is already in
 * the threads repo; it stops new writes only. The session's messages still go
 * to the local message log (~/.local/state/justin-threads/messages/), which is
 * never pushed (D4).
 */

import type {EnvLike} from './paths';

import {
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'fs';
import {homedir} from 'os';
import {dirname, isAbsolute, join, resolve, sep} from 'path';

import {describeConfigOutcome, readUserConfig} from '../sdk-config';
import {threadsStateDir} from './paths';

/** The directory, under the threads state dir, that holds the marks. */
export const PRIVATE_SESSIONS_DIRNAME = 'private-sessions';

/**
 * The shape the message log accepts as a file name (`SESSION_ID_SHAPE` in
 * message-log.ts). Repeated rather than imported, so the bd adapter, which
 * imports this module, does not pull the message log into its import graph.
 */
const SAFE_SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

export function privateSessionsDir(env: EnvLike = process.env): string {
  return join(threadsStateDir(env), PRIVATE_SESSIONS_DIRNAME);
}

export function privateMarkPath(
  sessionId: string,
  env: EnvLike = process.env,
): string {
  return join(privateSessionsDir(env), `${sessionId}.json`);
}

/** Whose session a write is for. */
export interface WriteOwner {
  /**
   * Every working directory known for the session. Empty means it cannot be
   * told, which is private (D3).
   */
  cwds: readonly string[];
  sessionId: string | null;
}

/** The verdict. `reason` is what every refusal and skip prints. */
export type Privacy = {kind: 'private'; reason: string} | {kind: 'public'};

function errorCode(error: unknown): string | null {
  if (error == null || typeof error !== 'object' || !('code' in error)) {
    return null;
  }
  const code = (error as {code: unknown}).code;
  return typeof code === 'string' ? code : null;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function homeOf(env: EnvLike): string {
  const home = env.HOME;
  return home != null && home !== '' ? home : homedir();
}

/** `~` and `~/x` expanded against HOME; anything else returned as given. */
export function expandHome(path: string, env: EnvLike = process.env): string {
  if (path === '~') return homeOf(env);
  if (path.startsWith('~/')) return join(homeOf(env), path.slice(2));
  return path;
}

/** What the user config says about private repos. */
export type PrivateReposRead =
  | {kind: 'read'; path: string; repos: string[]}
  | {kind: 'unreadable'; reason: string};

/**
 * `componentConfig.thread.privateRepos` from the USER file, expanded to
 * absolute paths.
 *
 * A missing file is `read` with no repos. A file that cannot be read, is not
 * JSON, or breaks the schema is `unreadable`, and so is an entry that is not
 * an absolute or `~` path: guessing what a relative path was meant to name
 * could leave a private repo unprotected (D3).
 */
export function readPrivateRepos(env: EnvLike = process.env): PrivateReposRead {
  const outcome = readUserConfig(env);
  if (outcome.status === 'absent') {
    return {kind: 'read', path: outcome.path, repos: []};
  }
  if (outcome.status !== 'ok') {
    return {
      kind: 'unreadable',
      reason: `the user config cannot be used (${describeConfigOutcome(outcome)}), so every session counts as private until it is fixed`,
    };
  }
  const entries = outcome.config.componentConfig?.thread?.privateRepos ?? [];
  const repos: string[] = [];
  for (const entry of entries) {
    const expanded = expandHome(entry, env);
    if (!isAbsolute(expanded)) {
      return {
        kind: 'unreadable',
        reason: `componentConfig.thread.privateRepos in ${outcome.path} lists ${JSON.stringify(entry)}, which is not an absolute or ~ path, so every session counts as private until it is fixed`,
      };
    }
    repos.push(resolve(expanded));
  }
  return {kind: 'read', path: outcome.path, repos};
}

/**
 * Does the inbox leave private sessions out (home-base-5igc3.97 D10(b))? Yes
 * unless the USER file sets `componentConfig.thread.privateInInbox` to true; a
 * project file's value is never read. A user file that cannot be used hides
 * them: it fails closed, like privateRepos.
 */
export function hidePrivateInInbox(env: EnvLike = process.env): boolean {
  const outcome = readUserConfig(env);
  if (outcome.status !== 'ok') return true;
  return outcome.config.componentConfig?.thread?.privateInInbox !== true;
}

/** What the inbox left out as private: how many, and why (each reason once). */
export interface HiddenPrivate {
  count: number;
  reasons: string[];
}

/** The one line the inbox prints for what it left out as private. */
export function hiddenPrivateLine(hidden: HiddenPrivate): string {
  const [first] = hidden.reasons;
  return `🔒 ${hidden.count} private session${hidden.count === 1 ? '' : 's'} hidden${first == null ? '' : ` (${first}${hidden.reasons.length > 1 ? `; and ${hidden.reasons.length - 1} more reason${hidden.reasons.length === 2 ? '' : 's'}` : ''})`}. To show them, set componentConfig.thread.privateInInbox to true in the user config.`;
}

/** Whether a session carries the `thread private` mark. */
export type SessionMark =
  | {kind: 'marked'; path: string}
  | {kind: 'unknown'; reason: string}
  | {kind: 'unmarked'};

export function readSessionMark(
  sessionId: string,
  env: EnvLike = process.env,
): SessionMark {
  if (!SAFE_SESSION_ID.test(sessionId)) {
    return {
      kind: 'unknown',
      reason: `session id ${JSON.stringify(sessionId)} is not a safe file name, so its private mark cannot be looked up`,
    };
  }
  const path = privateMarkPath(sessionId, env);
  try {
    statSync(path);
    return {kind: 'marked', path};
  } catch (error) {
    // ENOENT covers a missing directory too: no session was ever marked.
    if (errorCode(error) === 'ENOENT') return {kind: 'unmarked'};
    return {
      kind: 'unknown',
      reason: `its private mark ${path} could not be checked (${errorText(error)})`,
    };
  }
}

/** What `thread private` did. */
export type MarkOutcome =
  | {error: string; kind: 'failed'; path: string}
  | {kind: 'already'; path: string}
  | {kind: 'marked'; path: string};

/**
 * Record that a session is private. Never throws.
 *
 * `inheritedFrom` (home-base-eckbt D2): the private session that started this
 * one, written into the mark as `inheritedFrom` so `thread private --check`
 * can say why. Absent or null: the mark is `{at, sessionId}`, as before.
 */
export function markSessionPrivate(
  sessionId: string,
  env: EnvLike = process.env,
  now: Date = new Date(),
  inheritedFrom: null | string = null,
): MarkOutcome {
  const path = SAFE_SESSION_ID.test(sessionId)
    ? privateMarkPath(sessionId, env)
    : join(privateSessionsDir(env), '(unsafe session id)');
  if (!SAFE_SESSION_ID.test(sessionId)) {
    return {
      error: `session id ${JSON.stringify(sessionId)} is not a safe file name`,
      kind: 'failed',
      path,
    };
  }
  const mark = {
    at: now.toISOString(),
    sessionId,
    ...(inheritedFrom == null ? {} : {inheritedFrom}),
  };
  try {
    mkdirSync(privateSessionsDir(env), {recursive: true});
  } catch (error) {
    // home-base-eckbt: never `already`. A FILE where the directory goes
    // throws EEXIST here too, and reading that as "the mark exists" would
    // start a launcher's child unmarked.
    return {error: errorText(error), kind: 'failed', path};
  }
  try {
    writeFileSync(path, `${JSON.stringify(mark)}\n`, {flag: 'wx'});
    return {kind: 'marked', path};
  } catch (error) {
    if (errorCode(error) === 'EEXIST') return {kind: 'already', path};
    return {error: errorText(error), kind: 'failed', path};
  }
}

/**
 * The private session a mark says started this one (home-base-eckbt D2), or
 * null when the mark names none or cannot be read. Wording only: whether the
 * session is private is decided by readSessionMark, never by this.
 */
export function readMarkOrigin(
  sessionId: string,
  env: EnvLike = process.env,
): null | string {
  if (!SAFE_SESSION_ID.test(sessionId)) return null;
  try {
    const parsed = JSON.parse(
      readFileSync(privateMarkPath(sessionId, env), 'utf8'),
    ) as unknown;
    if (parsed == null || typeof parsed !== 'object') return null;
    const origin = (parsed as {inheritedFrom?: unknown}).inheritedFrom;
    return typeof origin === 'string' && origin !== '' ? origin : null;
  } catch {
    return null;
  }
}

function realOrNull(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

function withoutTrailingSep(path: string): string {
  return path.length > 1 && path.endsWith(sep) ? path.slice(0, -1) : path;
}

/**
 * Is `child` the directory `parent` or inside it?
 *
 * Compared case-insensitively (macOS volumes usually are), and both as given
 * and with symlinks resolved where the path still exists. Every variant can
 * only ADD a match, which is the safe direction here.
 */
export function pathInside(child: string, parent: string): boolean {
  const children = [resolve(child), realOrNull(child)];
  const parents = [resolve(parent), realOrNull(parent)];
  for (const rawChild of children) {
    if (rawChild == null) continue;
    const c = withoutTrailingSep(rawChild).toLowerCase();
    for (const rawParent of parents) {
      if (rawParent == null) continue;
      const p = withoutTrailingSep(rawParent).toLowerCase();
      if (p === sep) return true;
      if (c === p || c.startsWith(`${p}${sep}`)) return true;
    }
  }
  return false;
}

/**
 * Whether any of `cwds` is inside a private repo (D1), unknown meaning private
 * (D3). `whose` names them in the reason ("session <id>"). sessionPrivacy's
 * second half; on its own it judges a command that runs in no Claude session
 * (home-base-5igc3.97 D10(a), cross-store.ts), which has no mark to read.
 */
export function cwdsPrivacy(
  given: readonly string[],
  whose: string,
  env: EnvLike = process.env,
  privateRepos?: PrivateReposRead,
): Privacy {
  const cwds = given.filter((cwd) => cwd !== '');
  if (cwds.length === 0) {
    return {
      kind: 'private',
      reason: `the working directory of ${whose} is unknown`,
    };
  }
  const relative = cwds.find((cwd) => !isAbsolute(cwd));
  if (relative != null) {
    return {
      kind: 'private',
      reason: `${whose} records the working directory ${JSON.stringify(relative)}, which is not absolute`,
    };
  }
  const repos = privateRepos ?? readPrivateRepos(env);
  if (repos.kind === 'unreadable') {
    return {kind: 'private', reason: repos.reason};
  }
  for (const cwd of cwds) {
    for (const repo of repos.repos) {
      if (pathInside(cwd, repo)) {
        return {
          kind: 'private',
          reason: `${cwd} is inside ${repo}, which componentConfig.thread.privateRepos lists`,
        };
      }
    }
  }
  return {kind: 'public'};
}

/**
 * The decision (D1, D3). Never throws. `privateRepos` is the user config's
 * list read once by a caller that judges many sessions (home-base-5igc3.97
 * D10(b): the inbox); absent, it is read here.
 */
export function sessionPrivacy(
  owner: WriteOwner,
  env: EnvLike = process.env,
  privateRepos?: PrivateReposRead,
): Privacy {
  const {sessionId} = owner;
  if (sessionId == null || sessionId === '') {
    return {
      kind: 'private',
      reason:
        'the write names no session, so its private mark cannot be checked',
    };
  }
  const mark = readSessionMark(sessionId, env);
  if (mark.kind === 'marked') {
    return {
      kind: 'private',
      reason: `session ${sessionId} was marked private (${mark.path})`,
    };
  }
  if (mark.kind === 'unknown') return {kind: 'private', reason: mark.reason};
  return cwdsPrivacy(owner.cwds, `session ${sessionId}`, env, privateRepos);
}

/**
 * Is a session in a private REPO? (home-base-5igc3.97.4 F4; D10 says the
 * views leave out sessions in a private repo.) Judged by the directories it
 * was seen in and the roots of the beads stores it wrote to, through
 * cwdsPrivacy: in a privateRepos repo, or the user config unreadable, or no
 * directory known, is private. A `thread private` mark is NOT read: such a
 * session in a public repo stays in Justin's views.
 */
export function sessionRepoPrivacy(
  sessionId: string,
  places: readonly {beadsDir?: string | null; checkoutPath?: string | null}[],
  env: EnvLike = process.env,
  privateRepos?: PrivateReposRead,
): Privacy {
  const directories: string[] = [];
  for (const place of places) {
    if (place.checkoutPath != null && place.checkoutPath !== '') {
      directories.push(place.checkoutPath);
    }
    // `<root>/.beads` → `<root>`; a relative or empty one says nothing.
    if (place.beadsDir != null && isAbsolute(place.beadsDir)) {
      directories.push(dirname(place.beadsDir));
    }
  }
  return cwdsPrivacy(directories, `session ${sessionId}`, env, privateRepos);
}

function metaString(
  meta: Record<string, unknown> | null | undefined,
  key: string,
): string | null {
  const value = meta?.[key];
  return typeof value === 'string' && value !== '' ? value : null;
}

/**
 * The owner a thread bead's metadata names: its session and every directory
 * it recorded. A bead that recorded none gives an owner that is private (D3).
 */
export function ownerOfMetadata(
  meta: Record<string, unknown> | null | undefined,
): WriteOwner {
  return {
    cwds: ['cwd', 'repoPath', 'worktreePath']
      .map((key) => metaString(meta, key))
      .filter((value): value is string => value != null),
    sessionId: metaString(meta, 'sessionId'),
  };
}

/** An owner from a session id and whatever directories are known. */
export function ownerOf(
  sessionId: string | null,
  cwds: readonly (null | string | undefined)[],
): WriteOwner {
  return {
    cwds: cwds.filter(
      (cwd): cwd is string => typeof cwd === 'string' && cwd !== '',
    ),
    sessionId,
  };
}

/**
 * What a launcher does about the privacy of the session it starts
 * (home-base-eckbt D1, D2). A session started from a private session's text is
 * private itself, and is marked BEFORE it exists, because this module stops
 * new writes only and never removes what was written.
 *
 *   - `none`: no session launched it (no id at all), so there is nothing to
 *     inherit and nothing is marked.
 *   - `public`: every launching session is public; the launch is exactly what
 *     it was before this change.
 *   - `private`: a launching session is private, or its privacy cannot be
 *     told (D3: unknown means private). The new session gets the
 *     pre-assigned id `childSessionId`, which the launcher marks private
 *     before it starts anything and passes as `claude --session-id`.
 */
export type ChildPrivacy =
  | {
      childSessionId: string;
      kind: 'private';
      /** The launching session whose verdict made the child private. */
      parentSessionId: string;
      /** Why that session counts as private (its sessionPrivacy reason). */
      reason: string;
    }
  | {kind: 'none'}
  | {kind: 'public'};

/** A ChildPrivacy that is private: the plan every launcher carries. */
export type PrivateChild = Extract<ChildPrivacy, {kind: 'private'}>;

/**
 * The command Justin types to start, by hand, the private session a handoff
 * block names (home-base-eckbt D3): its id is already marked private.
 */
export function privateStartCommand(plan: PrivateChild): string {
  return `claude --session-id ${plan.childSessionId}`;
}

/**
 * Decide ChildPrivacy (home-base-eckbt D2). `sources` are the sessions whose
 * words go into the new session: the one running the launcher
 * (CLAUDE_CODE_SESSION_ID) and, for a handoff, the session handed off. Each is
 * judged by sessionPrivacy(ownerOf(<its id>, [cwd])), so its "unknown means
 * private" reasons count. Empty and repeated ids are dropped; none left is
 * `none`. Never throws, and writes nothing: the caller marks the child.
 */
export function childPrivacy(input: {
  cwd: string;
  env: EnvLike;
  /** The child's id when it must be private (a fresh UUID in real runs). */
  newSessionId: () => string;
  sources: readonly (null | string | undefined)[];
  /**
   * home-base-eckbt.1 D2: a source whose session could not be found at all
   * (a `--continues` bead that cannot be read or names no session). Set:
   * private (D3), its `from` standing in for the parent in the mark and the
   * output. Absent or null: none.
   */
  unknown?: null | {from: string; reason: string};
}): ChildPrivacy {
  const ids = [
    ...new Set(
      input.sources.filter(
        (id): id is string => typeof id === 'string' && id.trim() !== '',
      ),
    ),
  ];
  for (const id of ids) {
    const verdict = sessionPrivacy(ownerOf(id, [input.cwd]), input.env);
    if (verdict.kind === 'private') {
      return {
        childSessionId: input.newSessionId(),
        kind: 'private',
        parentSessionId: id,
        reason: verdict.reason,
      };
    }
  }
  const unknown = input.unknown ?? null;
  if (unknown != null) {
    return {
      childSessionId: input.newSessionId(),
      kind: 'private',
      parentSessionId: unknown.from,
      reason: `it cannot be told whether it is private: ${unknown.reason}`,
    };
  }
  return ids.length === 0 ? {kind: 'none'} : {kind: 'public'};
}

/**
 * Write the child's mark before it exists (home-base-eckbt D2). The caller
 * FAILS CLOSED: on `failed` it starts nothing. `already` is a mark that
 * exists, which is what is needed.
 */
export function markChildPrivate(
  plan: Extract<ChildPrivacy, {kind: 'private'}>,
  env: EnvLike,
  now: Date,
): MarkOutcome {
  return markSessionPrivate(
    plan.childSessionId,
    env,
    now,
    plan.parentSessionId,
  );
}

/** One line on why the new session is private, for a launcher's output. */
export function childPrivacyText(
  plan: Extract<ChildPrivacy, {kind: 'private'}>,
): string {
  return `the session that starts it (${plan.parentSessionId}) is private (${plan.reason}), so the new session is private too: its id ${plan.childSessionId} is marked private before it starts and passed as --session-id, so nothing from it is written to the threads repo`;
}

export interface ThreadPrivateOptions {
  /** Print the verdict for this session and change nothing. */
  check?: boolean;
  /** The directory the verdict is checked for (default: the current one). */
  cwd?: string;
  env?: EnvLike;
  now?: Date;
  /** Default: CLAUDE_CODE_SESSION_ID. */
  sessionId?: string | null;
}

/**
 * `thread private`: mark the session private (D1, option a of home-base-sg9q9.4).
 *
 * Exit 0 marked (or already marked, or `--check` ran) · 1 the mark could not be
 * written · 2 no session id.
 */
export function runThreadPrivate(options: ThreadPrivateOptions = {}): number {
  const env = options.env ?? process.env;
  const sessionId =
    options.sessionId != null && options.sessionId !== ''
      ? options.sessionId
      : (env.CLAUDE_CODE_SESSION_ID ?? '');
  if (sessionId === '') {
    console.error(
      'thread private: no session id (CLAUDE_CODE_SESSION_ID is unset and --session was not passed). Nothing was marked.',
    );
    return 2;
  }
  if (options.check === true) {
    const cwd = options.cwd ?? process.cwd();
    const verdict = sessionPrivacy(ownerOf(sessionId, [cwd]), env);
    // home-base-eckbt D2: a mark a launcher wrote names the private session
    // that started this one.
    const origin = readMarkOrigin(sessionId, env);
    const why =
      origin == null
        ? verdict.kind === 'private'
          ? verdict.reason
          : ''
        : `it was started by private session ${origin}, so it was marked private before it started (${privateMarkPath(sessionId, env)})`;
    console.log(
      verdict.kind === 'private'
        ? `Session ${sessionId} is PRIVATE: nothing from it is written to the threads repo. Why: ${why}.`
        : `Session ${sessionId} is not private: its messages are written to the threads repo, which is pushed to GitHub. Run this command without --check to mark it private.`,
    );
    return 0;
  }
  const marked = markSessionPrivate(sessionId, env, options.now);
  if (marked.kind === 'failed') {
    console.error(
      `thread private: could NOT mark session ${sessionId} private: ${marked.error} (${marked.path}). Its messages are still written to the threads repo.`,
    );
    return 1;
  }
  console.log(
    `${marked.kind === 'already' ? 'Session already private' : 'Session marked private'}: ${sessionId}.`,
  );
  console.log(
    '  From now on nothing from this session is written to the threads repo, which is pushed to GitHub. What it wrote before stays there.',
  );
  console.log(
    `  Its messages are still kept in the local message log, which is never pushed. The mark: ${marked.path}`,
  );
  return 0;
}
