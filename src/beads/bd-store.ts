/**
 * The bd store: the typed helpers of `br.ts` (list, show, children, create,
 * update, close, reopen) for a repo whose beads live in bd 1.1.0's embedded
 * Dolt store (home-base-5igc3.97.1; the epic home-base-5igc3.97 holds the
 * decisions D1 to D14 and the measured facts B1 to B17 cited below).
 *
 * `br.ts` stays the only call surface (D1): a helper whose target's `db` is a
 * bd store handle (`<repo root>/.beads/embeddeddolt`, D2, `trackerOfDb`)
 * comes here, and gets the same Br* outcome types back. Nothing outside
 * `br.ts` imports this file.
 *
 * MEASURED on bd 1.1.0 (`bun run scripts/measure-bd-facts.ts --bd <path>`,
 * 2026-12-18), beyond the epic's B-facts:
 *   - `show a b --json` with `b` missing exits 0, prints only `a`, and names
 *     `b` on stderr: `Error fetching b: no issue found matching "b"`. With
 *     every id missing it exits 1 with `{"error": "no issues found matching
 *     the provided IDs"}` on stdout (B7).
 *   - `children <missing id> --json` exits 0 and prints `[]`, the same as a
 *     bead with no children, so an empty answer is checked with `show`.
 *   - Repeated `-t` keeps only the LAST type, and `--type=a,b` prints nothing
 *     usable; repeated `-l` is AND (B15). So a list of several types is one
 *     call per type.
 *   - bd has no `--status` on create (B8) and no `--force` on update; it sets
 *     `in_progress` on a parent with an open child without refusing, so br's
 *     `force` has nothing to do here.
 *   - `close` closes a parent with an open child, and closes an already closed
 *     bead again (exit 0, new reason). br refuses both (exit 3), and the close
 *     reason is the answer store, so the close here checks both first and
 *     refuses the same way (`bdClose`).
 *   - `update --parent=` removes the parent.
 *   - From a linked git worktree, bd uses the PRIMARY checkout's
 *     `.beads/embeddeddolt` (`bd where` names it; the worktree's `.beads/`
 *     holds only the committed files). Discovery in `br.ts` follows that.
 */
import type {ExportIdentity} from './bd-export-stamp';
import type {
  BrChild,
  BrChildrenOutcome,
  BrCreateInput,
  BrCreateOutcome,
  BrEnding,
  BrEnv,
  BrFailed,
  BrIssue,
  BrListFilters,
  BrListOutcome,
  BrShowManyOutcome,
  BrShowOutcome,
  BrUpdateInput,
  BrWriteOutcome,
} from './br';

import {spawnSync} from 'node:child_process';
import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import {dirname, join} from 'node:path';

import {
  bumpExportEpoch,
  exportIdentityOf,
  readExportEpoch,
  stampDirOf,
  writeExportStamp,
} from './bd-export-stamp';
import {BR_SPAWN_TIMEOUT_MS, brEndingOf, brSpawnEnv, parseBrIssues} from './br';

/** The export every reader of `.beads/` reads (D7). */
const EXPORT_NAME = 'issues.jsonl';

/** The most bd may print before it is stopped. */
const BD_MAX_BUFFER = 64 * 1024 * 1024;

/**
 * The variables cleared for every bd call. bd finds its workspace from the cwd
 * (always the repo root, D4); a `BEADS_DIR` or `BEADS_DB` exported in a shell
 * would point it somewhere else.
 */
const CLEARED_ENV: BrEnv = {BEADS_DB: undefined, BEADS_DIR: undefined};

/**
 * bd's own auto-export off for every call the store makes
 * (home-base-5igc3.97.4 F2). With `export.auto` true (life), each bd write
 * also ran bd's throttled auto-export and `git add`, and then this store's
 * own export (D7) ran: two exports per write, and bd's was the unlocked half
 * of the F1 race. Measured on bd 1.1.0 (scripts/measure-bd-auto-export.ts):
 * `BD_EXPORT_AUTO=false` (viper's env override of `export.auto`) leaves the
 * write and its Dolt history entry as they are, and bd neither rewrites nor
 * stages `issues.jsonl`; `BEADS_EXPORT_AUTO`, `--sandbox` and `--readonly`
 * do not do it. Reads ignore it. Justin's own `bd` commands keep the repo's
 * setting.
 */
const NO_AUTO_EXPORT_ENV: BrEnv = {BD_EXPORT_AUTO: 'false'};

/** One bd store, from its handle. */
interface BdStore {
  beadsDir: string;
  env: BrEnv | undefined;
  handle: string;
  /** The repo root: bd's cwd, so bd finds this `.beads/` and no other (B1). */
  root: string;
}

function storeOf(handle: string, env: BrEnv | undefined): BdStore {
  const beadsDir = dirname(handle);
  return {beadsDir, env, handle, root: dirname(beadsDir)};
}

/** One finished bd process. */
interface BdRun {
  ending: BrEnding;
  ok: boolean;
  /** One line: why it failed; null when ok. */
  reason: string | null;
  stderr: string | null;
  stdout: string;
}

/**
 * Which bd runs (D4): `JUSTIN_SDK_BD_BIN` when set, else the repo's native
 * binary, else its `node_modules/.bin/bd` (a node wrapper, which needs node on
 * the PATH). None of them is its own failure, naming `bun install`.
 */
export function resolveBdBinary(
  root: string,
  env: Record<string, string>,
): {bin: string; kind: 'found'} | {kind: 'failed'; reason: string} {
  const override = env.JUSTIN_SDK_BD_BIN;
  if (override != null && override !== '') {
    return existsSync(override)
      ? {bin: override, kind: 'found'}
      : {
          kind: 'failed',
          reason: `JUSTIN_SDK_BD_BIN names ${override}, which does not exist`,
        };
  }
  const native = join(root, 'node_modules', '@beads', 'bd', 'bin', 'bd');
  try {
    accessSync(native, constants.X_OK);
    return {bin: native, kind: 'found'};
  } catch {
    // Not there or not executable: the wrapper is next.
  }
  const wrapper = join(root, 'node_modules', '.bin', 'bd');
  if (existsSync(wrapper)) return {bin: wrapper, kind: 'found'};
  return {
    kind: 'failed',
    reason: `no bd binary for ${root}: neither node_modules/@beads/bd/bin/bd nor node_modules/.bin/bd exists there; run \`bun install\` in ${root}`,
  };
}

/** Trimmed text, or null when there is none. Never `''`. */
function textOrNull(raw: string | null | undefined): string | null {
  const trimmed = (raw ?? '').trim();
  return trimmed === '' ? null : trimmed;
}

/**
 * The words of a Claude Code sandbox that refused bd's Dolt LOCK file (B11):
 * `openat LOCK: operation not permitted`. Every bd call fails so, reads too.
 */
const SANDBOX_LOCK_TEXT = /openat [^\n]*LOCK[^\n]*: operation not permitted/i;

/** Did bd fail because the sandbox refused its store? (D8.) */
export function saysBdSandboxRefused(text: string): boolean {
  return SANDBOX_LOCK_TEXT.test(text);
}

/**
 * Does bd's stderr describe another process holding the store? Copied from
 * `isLockedText` in src/thread/bd.ts (which stays as it is), and asked only
 * AFTER the sandbox test: the sandbox's own words contain "LOCK" too, and a
 * sandbox refusal never clears by waiting.
 */
export function isBdLockedText(text: string): boolean {
  if (/\block(s|ed|ing|file|files)?\b/i.test(text)) return true;
  return /resource temporarily unavailable/i.test(text);
}

/**
 * Text after which a bd WRITE certainly wrote nothing: bd refused before it
 * opened the store, or could not find the bead (measured: `unknown flag`,
 * `no issue found matching`, `invalid issue type`). Anything else may have
 * written (D6, critical rule 7).
 */
const NOTHING_WRITTEN_TEXT =
  /unknown flag|unknown command|no issues? found matching|invalid issue type/i;

/**
 * Did a bd write land and fail only in its auto-export's `git add`? Copied
 * from `isExportOnlyFailure` in src/thread/bd.ts (home-base-p1uj.10): bd
 * exits 1 there although the write is in Dolt.
 */
export function isBdExportOnlyFailure(stderr: string): boolean {
  if (!/auto-export/i.test(stderr)) return false;
  return /git add failed|index\.lock|git-add failed/i.test(stderr);
}

/** bd's auto-export warnings, which every write prints with no Dolt remote (B13). */
function withoutExportNoise(stderr: string | null): string | null {
  if (stderr == null) return null;
  return textOrNull(
    stderr
      .split('\n')
      .filter((line) => !line.trim().startsWith('beads: '))
      .join('\n'),
  );
}

/**
 * One bd process. `timeoutMs` (default BR_SPAWN_TIMEOUT_MS) is shorter only
 * for the prompt-time read (home-base-5igc3.97.8: bd waits while another bd
 * process holds the store, and a prompt must not).
 */
function spawnBd(
  store: BdStore,
  args: string[],
  timeoutMs: number = BR_SPAWN_TIMEOUT_MS,
): BdRun {
  const env = brSpawnEnv({...CLEARED_ENV, ...store.env, ...NO_AUTO_EXPORT_ENV});
  const binary = resolveBdBinary(store.root, env);
  if (binary.kind === 'failed') {
    return {
      ending: 'notStarted',
      ok: false,
      reason: binary.reason,
      stderr: null,
      stdout: '',
    };
  }
  const proc = spawnSync(binary.bin, args, {
    cwd: store.root,
    encoding: 'utf-8',
    env,
    maxBuffer: BD_MAX_BUFFER,
    timeout: timeoutMs,
  });
  const stderr = textOrNull(proc.stderr);
  const stdout = proc.stdout ?? '';
  const ending = brEndingOf(proc);
  if (proc.error != null) {
    const code =
      typeof (proc.error as {code?: unknown}).code === 'string'
        ? String((proc.error as {code?: unknown}).code)
        : null;
    return {
      ending,
      ok: false,
      reason:
        code === 'ETIMEDOUT'
          ? `bd timed out after ${timeoutMs / 1000} s`
          : ending === 'notStarted'
            ? `bd could not run: ${proc.error.message}`
            : `bd ended with an error, so whether it started is unknown: ${proc.error.message}`,
      stderr,
      stdout,
    };
  }
  if (proc.status !== 0) {
    const said = withoutExportNoise(stderr) ?? stderr;
    const first = said?.split('\n')[0] ?? '';
    const how =
      proc.status != null
        ? `exited ${proc.status}`
        : `was killed (${proc.signal ?? 'unknown signal'})`;
    return {
      ending,
      ok: false,
      reason: `bd ${how}${first !== '' ? `: ${first}` : ''}`,
      stderr,
      stdout,
    };
  }
  return {ending, ok: true, reason: null, stderr, stdout};
}

function commandOf(args: readonly string[]): string {
  return `bd ${args.join(' ')}`;
}

/**
 * A failed bd run as a `BrFailed` (D8). A sandbox-refused store is its own
 * reason; a lock says "database is locked", which `saysBeadsLocked` reads;
 * `write` says whether a failure may have written.
 */
function failedOf(
  store: BdStore,
  args: readonly string[],
  run: BdRun,
  write: boolean,
): BrFailed {
  const said = withoutExportNoise(run.stderr);
  const text = [said ?? '', run.stdout].join('\n');
  const detail =
    said == null
      ? []
      : said
          .split('\n')
          .slice(1, 5)
          .filter((line) => line.trim() !== '');
  if (saysBdSandboxRefused(text)) {
    return {
      command: commandOf(args),
      detail,
      ending: run.ending,
      kind: 'failed',
      mayHaveWritten: false,
      reason: `this session's sandbox cannot open the bd store ${store.handle}, so bd could not run (${said?.split('\n')[0] ?? 'openat LOCK: operation not permitted'}). Nothing was read or written`,
    };
  }
  const nothingWritten =
    run.ending === 'notStarted' || NOTHING_WRITTEN_TEXT.test(text);
  const locked = run.ending === 'exited' && isBdLockedText(text);
  return {
    command: commandOf(args),
    detail,
    ending: run.ending,
    kind: 'failed',
    ...(write ? {mayHaveWritten: !nothingWritten} : {}),
    reason: locked
      ? `the beads database is locked by another bd process: ${run.reason ?? 'bd failed'}`
      : (run.reason ?? 'bd failed without saying why'),
  };
}

/** A failure of ours, not bd's: bd was not run. */
function refused(
  args: readonly string[],
  reason: string,
  extra: Partial<BrFailed> = {},
): BrFailed {
  return {
    command: commandOf(args),
    detail: [],
    ending: 'notStarted',
    kind: 'failed',
    reason,
    ...extra,
  };
}

/** The store's handle must exist: a stale recorded path is never a new store. */
function missingStore(
  store: BdStore,
  args: readonly string[],
): BrFailed | null {
  return existsSync(store.handle)
    ? null
    : refused(args, `bd store not found: ${store.handle}`, {
        mayHaveWritten: false,
      });
}

/** A run of bd whose stdout is JSON, parsed; a failure is `failed`. */
function runJson(
  store: BdStore,
  args: string[],
  timeoutMs?: number,
):
  | {failed: BrFailed; ok: false; run: BdRun | null}
  | {ok: true; run: BdRun; value: unknown} {
  const missing = missingStore(store, args);
  if (missing != null) return {failed: missing, ok: false, run: null};
  const run = spawnBd(store, args, timeoutMs);
  if (!run.ok) {
    return {failed: failedOf(store, args, run, false), ok: false, run};
  }
  try {
    return {ok: true, run, value: JSON.parse(run.stdout)};
  } catch (error) {
    return {
      failed: {
        command: commandOf(args),
        detail: [],
        ending: run.ending,
        kind: 'failed',
        reason: `${commandOf(args.slice(0, 1))} printed something that is not JSON: ${error instanceof Error ? error.message : String(error)}`,
      },
      ok: false,
      run,
    };
  }
}

/** bd's answer when NO id of a show exists (B7). */
function isNoIssuesFound(run: BdRun | null): boolean {
  if (run == null || run.ok) return false;
  try {
    const parsed: unknown = JSON.parse(run.stdout);
    const error =
      parsed != null && typeof parsed === 'object'
        ? (parsed as {error?: unknown}).error
        : undefined;
    return (
      typeof error === 'string' && /no issues? found matching/i.test(error)
    );
  } catch {
    return false;
  }
}

/** The ids a show's stderr names as missing (`Error fetching <id>: no issue found`). */
function missingIdsOf(stderr: string | null): Set<string> {
  const ids = new Set<string>();
  for (const match of (stderr ?? '').matchAll(
    /Error fetching (\S+): no issue found matching/g,
  )) {
    if (match[1] != null) ids.add(match[1]);
  }
  return ids;
}

function shapeFailed(
  args: readonly string[],
  reason: string,
  ending: BrEnding,
): BrFailed {
  return {command: commandOf(args), detail: [], ending, kind: 'failed', reason};
}

/** Parse a bare array of issues; anything else is `failed`, never `[]` (D5). */
function issuesOf(
  args: readonly string[],
  value: unknown,
  ending: BrEnding,
): {failed: BrFailed; ok: false} | {issues: BrIssue[]; ok: true} {
  if (!Array.isArray(value)) {
    return {
      failed: shapeFailed(
        args,
        `${commandOf(args.slice(0, 1))} --json printed no array of issues`,
        ending,
      ),
      ok: false,
    };
  }
  const parsed = parseBrIssues(value);
  if (!parsed.ok) {
    return {
      failed: shapeFailed(
        args,
        `${commandOf(args.slice(0, 1))} --json: ${parsed.reason}`,
        ending,
      ),
      ok: false,
    };
  }
  return {issues: parsed.issues, ok: true};
}

// ---------------------------------------------------------------------------
// Reads (D5)
// ---------------------------------------------------------------------------

/**
 * `bd list --json --limit 0`, one call per type (repeated `-t` keeps only the
 * last), merged in order without repeats. Labels are AND, as in br.
 * `timeoutMs` bounds each call (default BR_SPAWN_TIMEOUT_MS).
 */
export function bdList(
  handle: string,
  env: BrEnv | undefined,
  filters: BrListFilters,
  timeoutMs?: number,
): BrListOutcome {
  const store = storeOf(handle, env);
  const types: (string | null)[] =
    filters.types != null && filters.types.length > 0 ? filters.types : [null];
  const seen = new Set<string>();
  const issues: BrIssue[] = [];
  for (const type of types) {
    const args = ['list', '--json', '--limit', '0'];
    if (filters.all) args.push('--all');
    if (type != null) args.push('-t', type);
    for (const label of filters.labels ?? []) args.push('-l', label);
    const call = runJson(store, args, timeoutMs);
    if (!call.ok) return call.failed;
    const parsed = issuesOf(args, call.value, call.run.ending);
    if (!parsed.ok) return parsed.failed;
    for (const issue of parsed.issues) {
      if (seen.has(issue.id)) continue;
      seen.add(issue.id);
      issues.push(issue);
    }
  }
  return {issues, kind: 'ok'};
}

/**
 * `bd config get <key> --json` (home-base-5igc3.97.5 D11, read only). bd
 * 1.1.0 prints `{"key", "schema_version", "value"}`, with `value` "" when the
 * key is not set (measured 2026-12-18). A sandbox-refused store is the same
 * `failed` reason every bd read gives (D8); a shape it does not know is
 * `failed`, never "not set" (critical rule 7).
 */
export function bdConfigGet(
  handle: string,
  env: BrEnv | undefined,
  key: string,
): BrFailed | {kind: 'ok'; value: string} {
  const store = storeOf(handle, env);
  const args = ['config', 'get', key, '--json'];
  const call = runJson(store, args);
  if (!call.ok) return call.failed;
  const value =
    call.value != null && typeof call.value === 'object'
      ? (call.value as Record<string, unknown>).value
      : undefined;
  if (typeof value !== 'string') {
    return {
      command: commandOf(args),
      detail: [],
      ending: call.run.ending,
      kind: 'failed',
      reason: `${commandOf(args)} printed JSON with no string "value"`,
    };
  }
  return {kind: 'ok', value};
}

/** `bd show <ids…> --json` in one call (several ids are allowed, measured). */
export function bdShowMany(
  handle: string,
  env: BrEnv | undefined,
  ids: readonly string[],
): BrShowManyOutcome {
  const store = storeOf(handle, env);
  const unique = [...new Set(ids)];
  if (unique.length === 0) {
    return {calls: 0, issues: [], kind: 'ok', notFound: []};
  }
  const args = ['show', ...unique, '--json'];
  const call = runJson(store, args);
  if (!call.ok) {
    if (isNoIssuesFound(call.run)) {
      return {calls: 1, issues: [], kind: 'ok', notFound: unique};
    }
    return {...call.failed, calls: 1};
  }
  const parsed = issuesOf(args, call.value, call.run.ending);
  if (!parsed.ok) return {...parsed.failed, calls: 1};
  const shown = new Set(parsed.issues.map((issue) => issue.id));
  const named = missingIdsOf(call.run.stderr);
  const absent = unique.filter((id) => !shown.has(id));
  const unexplained = absent.filter((id) => !named.has(id));
  if (unexplained.length > 0) {
    // Asked for, not returned, and not named missing: bd changed shape.
    return {
      ...shapeFailed(
        args,
        `bd show --json returned no record for ${unexplained.join(', ')} and did not say it is missing`,
        call.run.ending,
      ),
      calls: 1,
    };
  }
  return {calls: 1, issues: parsed.issues, kind: 'ok', notFound: absent};
}

/** `bd show <id> --json`; a missing bead is `notFound`, never failed (B7). */
export function bdShow(
  handle: string,
  env: BrEnv | undefined,
  id: string,
): BrShowOutcome {
  const many = bdShowMany(handle, env, [id]);
  if (many.kind === 'failed') {
    const {calls: _calls, ...failed} = many;
    return failed;
  }
  if (many.notFound.includes(id)) return {id, kind: 'notFound'};
  const [issue, ...rest] = many.issues;
  if (issue == null || rest.length > 0 || issue.id !== id) {
    return shapeFailed(
      ['show', id, '--json'],
      `bd show --json returned ${many.issues.length} records for one id`,
      'exited',
    );
  }
  return {issue, kind: 'ok'};
}

/**
 * `bd children <id> --json`, normalised to `BrChild` (D5: bd's show carries
 * only `dependent_count`). bd answers `[]` for a missing id too (measured), so
 * an empty answer is checked with `show`: `notFound`, or no children. A
 * record whose `parent` is not `id` is skipped (see the loop).
 */
export function bdChildren(
  handle: string,
  env: BrEnv | undefined,
  id: string,
): BrChildrenOutcome {
  const store = storeOf(handle, env);
  const args = ['children', id, '--json'];
  const call = runJson(store, args);
  if (!call.ok) return call.failed;
  if (!Array.isArray(call.value)) {
    return shapeFailed(
      args,
      'bd children --json printed no array',
      call.run.ending,
    );
  }
  const children: BrChild[] = [];
  for (const entry of call.value as unknown[]) {
    const value =
      entry != null && typeof entry === 'object' && !Array.isArray(entry)
        ? (entry as Record<string, unknown>)
        : null;
    const childId = typeof value?.id === 'string' ? value.id : null;
    const status = typeof value?.status === 'string' ? value.status : null;
    const title = typeof value?.title === 'string' ? value.title : null;
    if (childId == null || status == null || title == null) {
      return shapeFailed(
        args,
        'bd children --json: a child has no id, status or title',
        call.run.ending,
      );
    }
    // bd lists a dot-numbered child whose parent link was removed (its
    // `parent` is then absent, measured): a child here is one linked to `id`,
    // as br's `dependents` are.
    if (value?.parent !== id) continue;
    children.push({id: childId, status, title});
  }
  if (children.length === 0) {
    const shown = bdShow(handle, env, id);
    if (shown.kind === 'notFound') return shown;
    if (shown.kind === 'failed') return shown;
  }
  return {children, kind: 'ok'};
}

// ---------------------------------------------------------------------------
// Writes (D6) and the export after each (D7)
// ---------------------------------------------------------------------------

/**
 * The lock that makes export-and-rename one step per store
 * (home-base-5igc3.97.4 F1): an empty directory in `.beads/`, taken with an
 * exclusive `mkdir` (git never sees an empty directory). Without it, two
 * writers' exports could finish out of order, and the older snapshot would
 * land last and drop the newer write from the export.
 */
const EXPORT_LOCK_NAME = '.export-lock';

/**
 * A lock older than this is a dead holder's: a live holder's `bd export` is
 * killed at BR_SPAWN_TIMEOUT_MS (60 s), and the rename after it is one call.
 */
const EXPORT_LOCK_STALE_MS = 120_000;

/** How long a waiter sleeps between tries. An export takes about 2.4 s at life's size (B15). */
const EXPORT_LOCK_POLL_MS = 50;

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function errorCodeOf(error: unknown): string | null {
  const code =
    error != null && typeof error === 'object'
      ? (error as {code?: unknown}).code
      : undefined;
  return typeof code === 'string' ? code : null;
}

/** Is the lock at `lockPath` older than EXPORT_LOCK_STALE_MS? False when it cannot be read. */
function exportLockIsStale(lockPath: string): boolean {
  try {
    return Date.now() - statSync(lockPath).mtimeMs > EXPORT_LOCK_STALE_MS;
  } catch {
    return false;
  }
}

/**
 * Take the store's export lock, waiting up to BR_SPAWN_TIMEOUT_MS; a lock
 * older than EXPORT_LOCK_STALE_MS is taken over. `failed` when it stays held
 * or cannot be made: the caller then reports the write as landed with its
 * export not written, never as written-and-exported.
 */
function takeExportLock(
  store: BdStore,
): {kind: 'failed'; reason: string} | {kind: 'held'; path: string} {
  const lockPath = join(store.beadsDir, EXPORT_LOCK_NAME);
  const deadline = Date.now() + BR_SPAWN_TIMEOUT_MS;
  for (;;) {
    try {
      mkdirSync(lockPath);
      return {kind: 'held', path: lockPath};
    } catch (error) {
      if (errorCodeOf(error) !== 'EEXIST') {
        return {
          kind: 'failed',
          reason: `the export lock ${lockPath} could not be made: ${error instanceof Error ? error.message : String(error)}`,
        };
      }
    }
    if (exportLockIsStale(lockPath)) {
      try {
        rmSync(lockPath, {force: true, recursive: true});
      } catch (error) {
        return {
          kind: 'failed',
          reason: `the stale export lock ${lockPath} could not be taken over: ${error instanceof Error ? error.message : String(error)}`,
        };
      }
      continue;
    }
    if (Date.now() >= deadline) {
      return {
        kind: 'failed',
        reason: `the export lock ${lockPath} stayed held for ${BR_SPAWN_TIMEOUT_MS / 1000} s`,
      };
    }
    sleepSync(EXPORT_LOCK_POLL_MS);
  }
}

/**
 * The export and its rename; the caller holds the store's export lock. Then
 * the stamp (bd-export-stamp.ts, home-base-5igc3.97.8): the identity of the
 * temporary file, taken before the rename (a rename keeps it, and an outside
 * export renamed after ours must not be stamped as ours), with the epoch read
 * before the export started.
 */
function exportUnderLock(store: BdStore): BrFailed | null {
  const target = join(store.beadsDir, EXPORT_NAME);
  const temporary = join(store.beadsDir, `.issues.jsonl.tmp-${process.pid}`);
  const args = ['export', '-o', temporary];
  const stampEnv = brSpawnEnv(store.env);
  const stampDir = stampDirOf(store.handle, stampEnv);
  const epoch = stampDir == null ? undefined : readExportEpoch(stampDir);
  const run = spawnBd(store, args);
  if (!run.ok) {
    rmSync(temporary, {force: true});
    const failed = failedOf(store, args, run, true);
    return {
      ...failed,
      mayHaveWritten: true,
      reason: `the write is in the bd store, but writing ${target} failed, so the export does not hold it yet: ${failed.reason}`,
    };
  }
  let identity: ExportIdentity | null;
  try {
    identity = exportIdentityOf(statSync(temporary));
  } catch {
    identity = null;
  }
  try {
    renameSync(temporary, target);
  } catch (error) {
    rmSync(temporary, {force: true});
    return {
      command: commandOf(args),
      detail: [],
      ending: 'exited',
      kind: 'failed',
      mayHaveWritten: true,
      reason: `the write is in the bd store, but ${temporary} could not be renamed over ${target}, so the export does not hold it yet: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  if (stampDir != null && identity != null) {
    writeExportStamp({
      dir: stampDir,
      epoch,
      identity,
      scope: {kind: 'store'},
    });
  }
  return null;
}

/**
 * Write the export from the store (D7): `bd export -o` to a temporary file in
 * `.beads/`, renamed over `issues.jsonl`, so a reader sees the old file or the
 * new one, never half of either. Not staged in git. null when it was written.
 *
 * Export and rename run under the store's export lock (F1), so exports finish
 * in the order they start. Every write runs its export after it lands, so the
 * export that renames last started after every write before it: the export
 * never goes backwards.
 */
function exportAfterWrite(store: BdStore): BrFailed | null {
  const lock = takeExportLock(store);
  if (lock.kind === 'failed') {
    return {
      command: commandOf(['export']),
      detail: [],
      ending: 'notStarted',
      kind: 'failed',
      mayHaveWritten: true,
      reason: `the write is in the bd store, but ${lock.reason}, so the export does not hold it yet`,
    };
  }
  try {
    return exportUnderLock(store);
  } finally {
    try {
      rmSync(lock.path, {force: true, recursive: true});
    } catch {
      // The export's outcome stands. A lock left behind makes the next writer
      // wait, then fail by name, or take it over once it is stale.
    }
  }
}

/**
 * Write the export from the store NOW, under the store's export lock, as after
 * a write (home-base-5igc3.97.8). For a reader that found the store holding a
 * bead of its session that the export lacks: an outside export (Justin's own
 * `bd` with auto-export on, or the daily loop's `bd export -o`) that read the
 * store before an SDK write and renamed after the SDK's export, which the
 * store's lock cannot order (measured 2026-12-18:
 * scripts/measure-bd-export-race.ts). null when the export was written.
 */
export function bdRefreshExport(
  handle: string,
  env: BrEnv | undefined,
): BrFailed | null {
  const store = storeOf(handle, env);
  const missing = missingStore(store, ['export']);
  if (missing != null) return missing;
  return exportAfterWrite(store);
}

/**
 * One bd WRITE process, between two epoch bumps (bd-export-stamp.ts,
 * home-base-5igc3.97.8): every export stamp made before the write lands stops
 * counting, whatever the write's outcome, so an export it never reached is not
 * trusted. The export after it stamps again.
 */
function spawnBdWrite(store: BdStore, args: string[]): BdRun {
  const stampEnv = brSpawnEnv(store.env);
  bumpExportEpoch(store.handle, stampEnv);
  try {
    return spawnBd(store, args);
  } finally {
    bumpExportEpoch(store.handle, stampEnv);
  }
}

/**
 * One bd write: run it, count an export-only failure as written (D6), then
 * write the export. `null` when it landed and the export holds it.
 */
function writeAndExport(
  store: BdStore,
  args: string[],
): {failed: BrFailed; ok: false} | {ok: true; run: BdRun} {
  const missing = missingStore(store, args);
  if (missing != null) return {failed: missing, ok: false};
  const run = spawnBdWrite(store, args);
  const landed =
    run.ok ||
    (run.ending === 'exited' && isBdExportOnlyFailure(run.stderr ?? ''));
  if (!landed) {
    return {failed: failedOf(store, args, run, true), ok: false};
  }
  const exported = exportAfterWrite(store);
  return exported == null ? {ok: true, run} : {failed: exported, ok: false};
}

/** The id `bd create --json` printed (one object, B8), or null. */
function createdIdOf(stdout: string): string | null {
  const start = stdout.indexOf('{');
  if (start === -1) return null;
  try {
    const parsed: unknown = JSON.parse(stdout.slice(start));
    const id =
      parsed != null && typeof parsed === 'object'
        ? (parsed as {id?: unknown}).id
        : undefined;
    return typeof id === 'string' && id !== '' && !/\s/.test(id) ? id : null;
  } catch {
    return null;
  }
}

/**
 * `bd create --json`. Every create with a parent passes `--no-inherit-labels`
 * (B2: bd copies every parent label otherwise). A status other than open is a
 * second call (bd has no `--status` on create); if it fails, the outcome names
 * the bead it created.
 */
export function bdCreate(
  handle: string,
  env: BrEnv | undefined,
  input: BrCreateInput,
): BrCreateOutcome {
  const store = storeOf(handle, env);
  const args = [
    'create',
    '--json',
    `--title=${input.title}`,
    `--type=${input.type}`,
  ];
  if (input.priority != null) args.push(`--priority=${input.priority}`);
  if (input.labels != null && input.labels.length > 0) {
    args.push(`--labels=${input.labels.join(',')}`);
  }
  if (input.parent != null) {
    args.push(`--parent=${input.parent}`, '--no-inherit-labels');
  }
  if (input.description != null) {
    args.push(`--description=${input.description}`);
  }
  const missing = missingStore(store, args);
  if (missing != null) return missing;
  const run = spawnBdWrite(store, args);
  const landed =
    run.ok ||
    (run.ending === 'exited' && isBdExportOnlyFailure(run.stderr ?? ''));
  if (!landed) return failedOf(store, args, run, true);
  const id = createdIdOf(run.stdout);
  if (id == null) {
    return {
      command: commandOf(args),
      detail: [],
      ending: run.ending,
      kind: 'failed',
      mayHaveWritten: true,
      reason: `bd create --json exited 0 but printed no id, so whether a bead was created is unknown (stdout: ${JSON.stringify(run.stdout.slice(0, 200))})`,
    };
  }
  if (input.status != null && input.status !== 'open') {
    const statusArgs = ['update', id, `--status=${input.status}`];
    const set = spawnBdWrite(store, statusArgs);
    const setLanded =
      set.ok ||
      (set.ending === 'exited' && isBdExportOnlyFailure(set.stderr ?? ''));
    if (!setLanded) {
      const failed = failedOf(store, statusArgs, set, true);
      const exported = exportAfterWrite(store);
      return {
        ...failed,
        createdId: id,
        mayHaveWritten: true,
        reason: `created ${id}, but setting its status to ${input.status} failed: ${failed.reason}${exported == null ? '' : `; ${exported.reason}`}`,
      };
    }
  }
  const exported = exportAfterWrite(store);
  if (exported != null) return {...exported, createdId: id};
  return {id, kind: 'ok'};
}

/**
 * `bd update <id> …`, one call. bd spells acceptance `--acceptance`, and
 * `--parent=` removes the parent (measured). br's `force` has no bd flag and
 * nothing to do: bd does not refuse to claim a parent with open children.
 */
export function bdUpdate(
  handle: string,
  env: BrEnv | undefined,
  id: string,
  input: BrUpdateInput,
): BrWriteOutcome {
  const args = ['update', id];
  if (input.title != null) args.push(`--title=${input.title}`);
  if (input.status != null) args.push(`--status=${input.status}`);
  if (input.description != null) {
    args.push(`--description=${input.description}`);
  }
  if (input.acceptanceCriteria != null) {
    args.push(`--acceptance=${input.acceptanceCriteria}`);
  }
  if (input.notes != null) args.push(`--notes=${input.notes}`);
  for (const label of input.addLabels ?? []) args.push(`--add-label=${label}`);
  for (const label of input.removeLabels ?? []) {
    args.push(`--remove-label=${label}`);
  }
  if (input.parent != null) {
    args.push(
      input.parent.kind === 'remove'
        ? '--parent='
        : `--parent=${input.parent.id}`,
    );
  }
  if (args.length === 2) {
    return refused(args, 'brUpdate was called with nothing to change', {
      mayHaveWritten: false,
    });
  }
  const done = writeAndExport(storeOf(handle, env), args);
  return done.ok ? {kind: 'ok'} : done.failed;
}

/**
 * `bd close <id> --reason=…`, ONE id. br refuses to close a closed bead and,
 * without `force`, a parent with an open child (exit 3, nothing written); bd
 * does both (measured), and a second close would replace the close reason,
 * which holds an answer. So both are checked first and refused the br way.
 */
export function bdClose(
  handle: string,
  env: BrEnv | undefined,
  id: string,
  reason: string,
  options: {force?: boolean},
): BrWriteOutcome {
  const args = ['close', id, `--reason=${reason}`];
  const shown = bdShow(handle, env, id);
  if (shown.kind === 'notFound') {
    return refused(args, `bd close refused: no issue found matching ${id}`, {
      mayHaveWritten: false,
    });
  }
  if (shown.kind === 'failed') {
    return {...shown, ending: 'notStarted', mayHaveWritten: false};
  }
  if (shown.issue.status === 'closed') {
    return refused(
      args,
      `bd close refused: ${id} is already closed (its close reason is kept)`,
      {mayHaveWritten: false},
    );
  }
  if (options.force !== true) {
    const kids = bdChildren(handle, env, id);
    if (kids.kind !== 'ok') {
      const why =
        kids.kind === 'notFound' ? `${id} was not found` : kids.reason;
      return refused(
        args,
        `bd close refused: whether ${id} has open children could not be read: ${why}`,
        {mayHaveWritten: false},
      );
    }
    const open = kids.children.filter((child) => child.status !== 'closed');
    if (open.length > 0) {
      return refused(
        args,
        `bd close refused: ${id}: parent issue has ${open.length}/${kids.children.length} open children (${open.map((child) => child.id).join(', ')})`,
        {mayHaveWritten: false},
      );
    }
  }
  const done = writeAndExport(storeOf(handle, env), args);
  return done.ok ? {kind: 'ok'} : done.failed;
}

/** `bd reopen <id>`, ONE id. */
export function bdReopen(
  handle: string,
  env: BrEnv | undefined,
  id: string,
): BrWriteOutcome {
  const done = writeAndExport(storeOf(handle, env), ['reopen', id]);
  return done.ok ? {kind: 'ok'} : done.failed;
}

/**
 * bd keeps no sync status (D7): Dolt is the source of truth, and this store
 * writes the export after every write. Whether the export on disk is current
 * cannot be told from bd, so this is a distinct "cannot tell" failure, which
 * every caller reads as unknown, never as in sync or zero lag.
 */
export function bdSyncNotApplicable(handle: string): {
  failed: BrFailed;
  notApplicable: true;
  ok: false;
} {
  return {
    failed: {
      command: 'bd (no sync status)',
      detail: [],
      ending: 'notStarted',
      kind: 'failed',
      reason: `cannot tell whether the export of the bd store ${handle} is current: bd keeps no sync status (Dolt is the source of truth, and the export is rewritten after each write through the SDK)`,
    },
    notApplicable: true,
    ok: false,
  };
}
