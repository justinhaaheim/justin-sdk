/**
 * tool-installs — which tools are installed under `~/.local/share`, and how far
 * behind its remote each one is (home-base-5igc3.100, decisions D1, D2, D5).
 * Exported as `@justinhaaheim/justin-sdk/tool-installs`.
 *
 * WHY (Justin, 2026-12-18): tools now run from an install, "just a clone of the
 * repo", upgraded by a pull, like oh-my-zsh. "One thing it doesn't natively do
 * is warn/alert if the tool is running an old version of the code." This
 * module is the read side of that warning: `justin-sdk tool fetch` measures and
 * writes one record per install, and everything that shows the warning reads
 * the record through here.
 *
 *   <data>/<name>/current/                 the install: a git clone (D1)
 *   <data>/<name>/current/.installed.json  {installedAt, sha}: marks it (D2)
 *   <state>/justin-sdk/tool-installs/<name>.json   the record (D5)
 *
 * `<data>` is `$XDG_DATA_HOME` or `~/.local/share`; `<state>` is
 * `$XDG_STATE_HOME` or `~/.local/state`.
 *
 * READERS. `justin-sdk tool list`, home-base `vitals` (dispatch 2) and the
 * first-prompt repo-state block (dispatch 3). The first-prompt hook runs on a
 * keystroke in every enrolled repo, so THIS MODULE IS LIGHT ON PURPOSE: it
 * imports node's fs and path and health-notices.ts (itself node builtins only),
 * never zod, and it starts no process. No git, no network. The writer, which
 * runs git, lives in fetch.ts.
 *
 * HEAD IS READ BY HAND (the conductor's question, answered here). The status
 * must say unknown when the install's HEAD is not the one the record measured.
 * Comparing the record with `.installed.json`'s sha would be cheaper, but that
 * sha changes only when an install or upgrade writes it: a `git pull` or a
 * `git checkout` inside `current/` moves HEAD and leaves the marker alone, so a
 * checkout of an older commit would still read as the record's "up to date".
 * So `readHeadSha` reads `.git/HEAD`, then the loose ref, then `packed-refs`,
 * which is git's own lookup order for the files backend. Anything it cannot
 * resolve (a `.git` file, reftable storage, an unborn branch) is unreadable,
 * and an unreadable HEAD reads as unknown. tests/tool-installs.test.ts checks
 * it against `git rev-parse HEAD`, packed refs and a detached HEAD included.
 *
 * RULE 7, the point of the whole module. `current` is said only when a fresh,
 * successful measurement of THIS HEAD found it not behind. Each of these is
 * unknown, never current, and carries the reason:
 *   - no record (never checked);
 *   - a record that cannot be read or parsed, or names another install;
 *   - a failed fetch;
 *   - a record older than STALE_AFTER_MS, or dated in the future;
 *   - a HEAD that cannot be read, or is not the HEAD the record measured.
 * A broken install (a `current/` with `.git` but no parseable
 * `.installed.json`) and a folder that could not be examined are listed with
 * an unknown status too; neither is skipped silently.
 */

import type {Dirent} from 'fs';

import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'fs';
import {join, resolve} from 'path';

import {xdgDataHome, xdgStateHome} from '../health-notices';

export const TOOL_INSTALL_RECORD_VERSION = 1;

/**
 * A record older than this is not trusted (D5). The `tool-fetch` chore runs
 * hourly, so a normal record is at most about an hour old; three hours leaves
 * room for two missed ticks.
 */
export const STALE_AFTER_MS = 3 * 60 * 60 * 1000;

/**
 * A record dated further ahead than this is unknown: a clock that moved back
 * would otherwise keep it "fresh" for as long as the jump.
 */
export const FUTURE_TOLERANCE_MS = 5 * 60 * 1000;

/** The install itself, inside `<data>/<name>/` (D1). */
export const CURRENT_DIR_NAME = 'current';

/** The file that marks `current/` as an install (D1, D2). */
export const INSTALLED_MARKER_FILE = '.installed.json';

/** The command that measures, named in every "never checked" reason. */
export const FETCH_COMMAND = 'justin-sdk tool fetch';

export type Env = Readonly<Record<string, string | undefined>>;

export interface ToolInstallPaths {
  /** `<data>`: every `<data>/<name>/current/` is looked at. */
  dataDir: string;
  /** Where the records are: `<state>/justin-sdk/tool-installs`. */
  recordDir: string;
}

/** The real paths for `env`; tests pass XDG_DATA_HOME and XDG_STATE_HOME. */
export function toolInstallPaths(env: Env): ToolInstallPaths {
  return {
    dataDir: xdgDataHome({...env}),
    recordDir: join(xdgStateHome({...env}), 'justin-sdk', 'tool-installs'),
  };
}

export function toolInstallRecordPath(recordDir: string, name: string): string {
  return join(recordDir, `${name}.json`);
}

// ─── shapes ──────────────────────────────────────────────────────────────────

/** `current/.installed.json`, written by the install (D1). */
export interface InstalledMarker {
  /** ISO-8601. */
  installedAt: string;
  /** The commit that was installed. */
  sha: string;
}

/** A fetch that measured (D5). */
export interface CheckedRecord {
  /** Commits on HEAD that `origin/<branch>` lacks. */
  ahead: number;
  /** Commits on `origin/<branch>` that HEAD lacks. 0: up to date. */
  behind: number;
  /**
   * The `checkedAt` of the first fetch that saw THIS HEAD behind; carried
   * forward while HEAD is unchanged and still behind; null when behind is 0.
   */
  behindSince: string | null;
  /** ISO-8601: when the measurement was taken. */
  checkedAt: string;
  /** Uncommitted changes in `current/`, `.installed.json` not counted. */
  dirty: boolean;
  /** HEAD when measured. */
  headSha: string;
  name: string;
  /** `origin/<branch>` after the fetch. */
  remoteSha: string;
  result: 'checked';
  version: typeof TOOL_INSTALL_RECORD_VERSION;
}

/**
 * A fetch that did not measure. Always read as unknown. `headSha` and
 * `behindSince` are kept so that a failure between two behind fetches does
 * not restart the behind clock: the next fetch carries `behindSince` forward
 * when HEAD is still this one. Both are null when not known.
 */
export interface FailedRecord {
  /** Still behind since this, as far as the last measurement knew. */
  behindSince: string | null;
  /** ISO-8601: when the attempt ended. */
  checkedAt: string;
  /** Why, in one line. */
  error: string;
  /** HEAD at the attempt; null when it could not be read. */
  headSha: string | null;
  name: string;
  result: 'failed';
  version: typeof TOOL_INSTALL_RECORD_VERSION;
}

export type ToolInstallRecord = CheckedRecord | FailedRecord;

/** The status every reader shows (D5). */
export type InstallStatus =
  | {behind: number; kind: 'behind'; since: string}
  | {kind: 'current'}
  | {kind: 'unknown'; why: string};

// ─── small parsers ───────────────────────────────────────────────────────────

const SHA_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;

function isSha(value: unknown): value is string {
  return typeof value === 'string' && SHA_PATTERN.test(value);
}

function isInstant(value: unknown): value is string {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value));
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorCode(error: unknown): string | null {
  const code = (error as {code?: unknown} | null)?.code;
  return typeof code === 'string' ? code : null;
}

type Parsed<T> = {error: string; ok: false} | {ok: true; value: T};

function parseObject(text: string): Parsed<Record<string, unknown>> {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return {error: `not JSON: ${errorText(error)}`, ok: false};
  }
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) {
    return {error: 'not a JSON object', ok: false};
  }
  return {ok: true, value: raw as Record<string, unknown>};
}

/** `.installed.json`'s text as the marker, or why it is not one. */
export function parseInstalledMarker(text: string): Parsed<InstalledMarker> {
  const parsed = parseObject(text);
  if (!parsed.ok) return parsed;
  const {installedAt, sha} = parsed.value;
  if (!isInstant(installedAt)) {
    return {error: '`installedAt` is not a timestamp', ok: false};
  }
  if (!isSha(sha)) return {error: '`sha` is not a commit id', ok: false};
  return {ok: true, value: {installedAt, sha}};
}

/** A record's text as the documented shape, or why it is not that shape. */
export function parseToolInstallRecord(
  text: string,
): Parsed<ToolInstallRecord> {
  const parsed = parseObject(text);
  if (!parsed.ok) return parsed;
  const raw = parsed.value;
  if (raw.version !== TOOL_INSTALL_RECORD_VERSION) {
    return {error: `version is ${String(raw.version)}, not 1`, ok: false};
  }
  const {checkedAt, name, result} = raw;
  if (!isText(name)) return {error: '`name` is not a name', ok: false};
  if (!isInstant(checkedAt)) {
    return {error: '`checkedAt` is not a timestamp', ok: false};
  }
  if (result === 'failed') {
    const {behindSince, error, headSha} = raw;
    if (!isText(error)) return {error: '`error` is empty', ok: false};
    if (headSha !== null && !isSha(headSha)) {
      return {error: '`headSha` is neither null nor a commit id', ok: false};
    }
    if (behindSince !== null && !isInstant(behindSince)) {
      return {
        error: '`behindSince` is neither null nor a timestamp',
        ok: false,
      };
    }
    return {
      ok: true,
      value: {
        behindSince,
        checkedAt,
        error,
        headSha,
        name,
        result,
        version: TOOL_INSTALL_RECORD_VERSION,
      },
    };
  }
  if (result !== 'checked') {
    return {error: '`result` is neither "checked" nor "failed"', ok: false};
  }
  const {ahead, behind, behindSince, dirty, headSha, remoteSha} = raw;
  if (!isSha(headSha))
    return {error: '`headSha` is not a commit id', ok: false};
  if (!isSha(remoteSha)) {
    return {error: '`remoteSha` is not a commit id', ok: false};
  }
  if (!isCount(behind)) return {error: '`behind` is not a count', ok: false};
  if (!isCount(ahead)) return {error: '`ahead` is not a count', ok: false};
  if (typeof dirty !== 'boolean') {
    return {error: '`dirty` is not true or false', ok: false};
  }
  if (behind === 0 && behindSince !== null) {
    return {error: '`behindSince` is set while behind is 0', ok: false};
  }
  if (behind > 0 && !isInstant(behindSince)) {
    return {error: '`behindSince` is not a timestamp while behind', ok: false};
  }
  return {
    ok: true,
    value: {
      ahead,
      behind,
      behindSince: behind > 0 ? (behindSince as string) : null,
      checkedAt,
      dirty,
      headSha,
      name,
      remoteSha,
      result,
      version: TOOL_INSTALL_RECORD_VERSION,
    },
  };
}

export type RecordRead =
  | {error: string; kind: 'unreadable'; path: string}
  | {kind: 'absent'; path: string}
  | {kind: 'read'; path: string; record: ToolInstallRecord};

/** Read one record. Never throws. */
export function readToolInstallRecord(path: string): RecordRead {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return {kind: 'absent', path};
    return {error: errorText(error), kind: 'unreadable', path};
  }
  const parsed = parseToolInstallRecord(text);
  return parsed.ok
    ? {kind: 'read', path, record: parsed.value}
    : {error: parsed.error, kind: 'unreadable', path};
}

export type RecordWrite =
  | {error: string; kind: 'failed'; path: string}
  | {kind: 'written'; path: string};

/**
 * Write one record whole: a temp file, then a rename, so a reader never sees
 * half of one (D5). Never throws; a failed write is its own result.
 */
export function writeToolInstallRecord(
  recordDir: string,
  record: ToolInstallRecord,
): RecordWrite {
  const path = toolInstallRecordPath(recordDir, record.name);
  const temp = `${path}.${process.pid}.tmp`;
  try {
    mkdirSync(recordDir, {recursive: true});
    writeFileSync(temp, `${JSON.stringify(record, null, 2)}\n`);
    renameSync(temp, path);
    return {kind: 'written', path};
  } catch (error) {
    try {
      rmSync(temp, {force: true});
    } catch {
      // The temp file is all that is left behind; the result already says why.
    }
    return {error: errorText(error), kind: 'failed', path};
  }
}

/**
 * The previous record's `behindSince` when it is for this install and this
 * same HEAD, else null. A failed fetch measured nothing, so its record keeps
 * only this: the start time carries across the failure, and nothing new is
 * claimed.
 */
export function carriedBehindSince(input: {
  headSha: string;
  name: string;
  previous: RecordRead;
}): string | null {
  const {headSha, name, previous} = input;
  if (
    previous.kind === 'read' &&
    previous.record.name === name &&
    previous.record.headSha === headSha
  ) {
    return previous.record.behindSince;
  }
  return null;
}

/**
 * The `behindSince` of a new measurement (D5): null when not behind; the
 * previous record's when it measured this same HEAD and was behind then (a
 * failed record keeps it across the failure); otherwise this measurement's
 * own `checkedAt`.
 */
export function nextBehindSince(input: {
  behind: number;
  checkedAt: string;
  headSha: string;
  name: string;
  previous: RecordRead;
}): string | null {
  if (input.behind === 0) return null;
  return carriedBehindSince(input) ?? input.checkedAt;
}

// ─── HEAD, by hand ───────────────────────────────────────────────────────────

export type HeadRead =
  | {error: string; kind: 'unreadable'}
  | {kind: 'read'; sha: string};

function readTrimmed(path: string): string {
  return readFileSync(path, 'utf8').trim();
}

/** The sha a ref names in `packed-refs`, or null when it is not there. */
function packedRef(gitDir: string, ref: string): string | null {
  let text: string;
  try {
    text = readFileSync(join(gitDir, 'packed-refs'), 'utf8');
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return null;
    throw error;
  }
  for (const line of text.split('\n')) {
    if (line.startsWith('#') || line.startsWith('^')) continue;
    const space = line.indexOf(' ');
    if (space < 0) continue;
    if (line.slice(space + 1).trim() === ref) {
      const sha = line.slice(0, space);
      return isSha(sha) ? sha : null;
    }
  }
  return null;
}

/** Refs are names under the git dir; anything that could climb out is refused. */
function isSafeRef(ref: string): boolean {
  return (
    ref.startsWith('refs/') &&
    !ref.split('/').some((part) => part === '' || part === '.' || part === '..')
  );
}

/**
 * The commit `current/`'s HEAD names, read from the files git keeps: `.git/HEAD`,
 * then the loose ref, then `packed-refs` (git's own order). Starts no process.
 * Never throws.
 */
export function readHeadSha(currentDir: string): HeadRead {
  const gitDir = join(currentDir, '.git');
  try {
    if (!statSync(gitDir).isDirectory()) {
      return {
        error: `${gitDir} is not a folder (a linked worktree or submodule?); HEAD is read only from a .git folder`,
        kind: 'unreadable',
      };
    }
    let content = readTrimmed(join(gitDir, 'HEAD'));
    // A symbolic ref can point at another symbolic ref; git allows 5 levels.
    for (let depth = 0; depth < 5; depth += 1) {
      if (SHA_PATTERN.test(content)) return {kind: 'read', sha: content};
      if (!content.startsWith('ref:')) {
        return {
          error: `cannot read "${content.slice(0, 60)}" as a commit or a ref`,
          kind: 'unreadable',
        };
      }
      const ref = content.slice(4).trim();
      if (!isSafeRef(ref)) {
        return {error: `HEAD names "${ref}", not a ref`, kind: 'unreadable'};
      }
      try {
        content = readTrimmed(join(gitDir, ref));
        continue;
      } catch (error) {
        if (errorCode(error) !== 'ENOENT') throw error;
      }
      const packed = packedRef(gitDir, ref);
      if (packed == null) {
        return {
          error: `${ref} is neither a ref file nor in packed-refs (an unborn branch, or ref storage other than files)`,
          kind: 'unreadable',
        };
      }
      return {kind: 'read', sha: packed};
    }
    return {error: 'HEAD is a chain of more than 5 refs', kind: 'unreadable'};
  } catch (error) {
    return {error: errorText(error), kind: 'unreadable'};
  }
}

// ─── discovery (D2) ──────────────────────────────────────────────────────────

/**
 * One folder under `<data>` that is, or might be, an install.
 *
 * - `install`: `current/` is a folder holding `.git` and a parseable marker.
 * - `broken`: `current/` is a folder holding `.git`, but the marker is missing
 *   or cannot be parsed. Listed, never skipped (rule 7).
 * - `unreadable`: the folder could not be examined, so whether it is an
 *   install is not known. Listed, never skipped (rule 7).
 *
 * Everything else is not an install and is not listed: a folder with no
 * `current/` (a tool's own data folder, such as claude-usage), a `current/`
 * without `.git`, a file, and a `current` that is a SYMLINK. An install's
 * `current/` is always a real folder, swapped in by rename (D1, D4);
 * browser-automation-central's `current -> releases/<tag>` is another
 * pattern, and bead home-base-5igc3.100.1 decides whether it moves.
 */
export type InstallEntry =
  | {
      currentDir: string;
      kind: 'broken';
      name: string;
      /** Why the marker does not count. */
      problem: string;
    }
  | {
      currentDir: string;
      kind: 'install';
      marker: InstalledMarker;
      name: string;
    }
  | {
      currentDir: string;
      error: string;
      kind: 'unreadable';
      name: string;
    };

export type InstallsFound =
  | {dataDir: string; entries: InstallEntry[]; kind: 'listed'}
  | {dataDir: string; error: string; kind: 'unreadable'};

/** One `<data>/<name>`: an entry, or null when it is not an install. */
function examine(dataDir: string, name: string): InstallEntry | null {
  const currentDir = join(dataDir, name, CURRENT_DIR_NAME);
  try {
    let current;
    try {
      current = lstatSync(currentDir);
    } catch (error) {
      const code = errorCode(error);
      // No current/, or <name> is a file: not an install.
      if (code === 'ENOENT' || code === 'ENOTDIR') return null;
      throw error;
    }
    if (!current.isDirectory()) return null;
    try {
      statSync(join(currentDir, '.git'));
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return null;
      throw error;
    }
    let text: string;
    try {
      text = readFileSync(join(currentDir, INSTALLED_MARKER_FILE), 'utf8');
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') throw error;
      return {
        currentDir,
        kind: 'broken',
        name,
        problem: `${INSTALLED_MARKER_FILE} is missing from a git clone at ${currentDir}`,
      };
    }
    const marker = parseInstalledMarker(text);
    if (!marker.ok) {
      return {
        currentDir,
        kind: 'broken',
        name,
        problem: `${INSTALLED_MARKER_FILE} cannot be read: ${marker.error}`,
      };
    }
    return {currentDir, kind: 'install', marker: marker.value, name};
  } catch (error) {
    return {currentDir, error: errorText(error), kind: 'unreadable', name};
  }
}

/**
 * Every install under `dataDir`, sorted by name (D2: the folders on disk are
 * the list; there is no manifest). A `dataDir` that does not exist holds no
 * installs; one that exists and cannot be read is `unreadable`. Never throws.
 */
export function findInstalls(dataDir: string): InstallsFound {
  let entries: Dirent[];
  try {
    entries = readdirSync(dataDir, {withFileTypes: true});
  } catch (error) {
    if (errorCode(error) === 'ENOENT') {
      return {dataDir, entries: [], kind: 'listed'};
    }
    return {dataDir, error: errorText(error), kind: 'unreadable'};
  }
  const found: InstallEntry[] = [];
  for (const entry of entries) {
    // A plain file is never an install; a folder or a symlink to one may be.
    if (entry.isFile()) continue;
    const examined = examine(dataDir, entry.name);
    if (examined != null) found.push(examined);
  }
  found.sort((a, b) => a.name.localeCompare(b.name));
  return {dataDir, entries: found, kind: 'listed'};
}

// ─── the status (D5) ─────────────────────────────────────────────────────────

const HOUR_MS = 60 * 60 * 1000;

function hoursAgo(ageMs: number): string {
  const hours = Math.floor(ageMs / HOUR_MS);
  return hours === 1 ? '1 hour' : `${hours} hours`;
}

function short(sha: string): string {
  return sha.slice(0, 7);
}

/**
 * The status of one install, from its record and its HEAD now. Pure: the
 * caller reads both and passes `now`. `current` only when a fresh, successful
 * measurement of this very HEAD found it not behind; every other case is
 * unknown with its reason (rule 7), or behind.
 */
export function installStatus(input: {
  head: HeadRead;
  name: string;
  now: Date;
  record: RecordRead;
}): InstallStatus {
  const {head, name, now, record: read} = input;
  if (read.kind === 'absent') {
    return {
      kind: 'unknown',
      why: `never checked: there is no record at ${read.path} (run \`${FETCH_COMMAND} ${name}\`)`,
    };
  }
  if (read.kind === 'unreadable') {
    return {
      kind: 'unknown',
      why: `its record at ${read.path} cannot be read: ${read.error}`,
    };
  }
  const {record} = read;
  if (record.name !== name) {
    return {
      kind: 'unknown',
      why: `its record at ${read.path} is for "${record.name}", not "${name}"`,
    };
  }
  if (record.result === 'failed') {
    return {
      kind: 'unknown',
      why: `the last check, at ${record.checkedAt}, failed: ${record.error}`,
    };
  }
  const ageMs = now.getTime() - Date.parse(record.checkedAt);
  if (ageMs > STALE_AFTER_MS) {
    return {
      kind: 'unknown',
      why: `the last check is ${hoursAgo(ageMs)} old (more than ${hoursAgo(STALE_AFTER_MS)} is not trusted); the hourly fetch may not be running`,
    };
  }
  if (ageMs < -FUTURE_TOLERANCE_MS) {
    return {
      kind: 'unknown',
      why: `its record is dated ${record.checkedAt}, in the future (did the clock move?)`,
    };
  }
  if (head.kind === 'unreadable') {
    return {kind: 'unknown', why: `HEAD could not be read: ${head.error}`};
  }
  if (head.sha !== record.headSha) {
    return {
      kind: 'unknown',
      why: `HEAD moved since the last check (it is ${short(head.sha)}; the check measured ${short(record.headSha)})`,
    };
  }
  if (record.behind > 0 && record.behindSince != null) {
    return {behind: record.behind, kind: 'behind', since: record.behindSince};
  }
  if (record.behind > 0) {
    // The parser refuses this shape; kept so the type cannot lie.
    return {kind: 'unknown', why: 'its record is behind with no start time'};
  }
  return {kind: 'current'};
}

/**
 * One listed install with its status. Every kind carries `name` and `status`,
 * so a reader that needs only those (vitals, the first-prompt line) handles
 * one list; a broken or unreadable folder reads as unknown.
 */
export type ListedInstall =
  | {
      currentDir: string;
      head: HeadRead;
      kind: 'install';
      marker: InstalledMarker;
      name: string;
      record: RecordRead;
      status: InstallStatus;
    }
  | {
      currentDir: string;
      kind: 'broken';
      name: string;
      problem: string;
      status: {kind: 'unknown'; why: string};
    }
  | {
      currentDir: string;
      error: string;
      kind: 'unreadable';
      name: string;
      status: {kind: 'unknown'; why: string};
    };

export type InstallsWithStatus =
  | {
      dataDir: string;
      installs: ListedInstall[];
      kind: 'listed';
      recordDir: string;
    }
  | {dataDir: string; error: string; kind: 'unreadable'; recordDir: string};

/**
 * Every install under `paths.dataDir` with its status, for vitals (dispatch 2)
 * and the first-prompt line (dispatch 3). Reads files only: no git, no
 * network. Never throws.
 */
export function listInstallsWithStatus(input: {
  now: Date;
  paths: ToolInstallPaths;
}): InstallsWithStatus {
  const {now, paths} = input;
  const found = findInstalls(paths.dataDir);
  if (found.kind === 'unreadable') {
    return {
      dataDir: paths.dataDir,
      error: found.error,
      kind: 'unreadable',
      recordDir: paths.recordDir,
    };
  }
  const installs = found.entries.map((entry): ListedInstall => {
    switch (entry.kind) {
      case 'broken':
        return {
          ...entry,
          status: {kind: 'unknown', why: `broken install: ${entry.problem}`},
        };
      case 'unreadable':
        return {
          ...entry,
          status: {
            kind: 'unknown',
            why: `could not tell whether ${resolve(entry.currentDir)} is an install: ${entry.error}`,
          },
        };
      case 'install': {
        const head = readHeadSha(entry.currentDir);
        const record = readToolInstallRecord(
          toolInstallRecordPath(paths.recordDir, entry.name),
        );
        return {
          ...entry,
          head,
          record,
          status: installStatus({head, name: entry.name, now, record}),
        };
      }
    }
  });
  return {
    dataDir: paths.dataDir,
    installs,
    kind: 'listed',
    recordDir: paths.recordDir,
  };
}
