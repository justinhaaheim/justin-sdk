/**
 * The background-task ledger of one transcript, folded from its new bytes
 * only, across processes (home-base-5igc3.103.2). `triage live` runs as a
 * fresh process every 10 s while the Triage app is in front, and
 * `backgroundReaderOf` (handoff-predecessor.ts) is incremental only inside
 * one process, so without this every poll would read every live session's
 * whole transcript: a launch can be hours old, so the tail is not enough.
 *
 * THE CONTRACT:
 *
 *  - One entry per transcript path: the file's identity (dev and inode), the
 *    byte offset of its first incomplete line, a hash of its first
 *    `PREFIX_BYTES` bytes (at most up to that offset) and the folded ledger.
 *  - A file that shrank, has another identity (it was replaced), whose
 *    prefix hash differs, or whose byte before the offset is not a newline is
 *    read again from the start. So is an entry that does not parse or is of
 *    another `LEDGER_CACHE_VERSION`. Doubt means a full read.
 *  - A cache that cannot be read or written is ignored: the file is read in
 *    full and the answer is the same. A transcript that cannot be read is a
 *    failed read, never an empty ledger (critical rule 7), and is never
 *    cached.
 *  - Writes are atomic: a temporary file in the same folder, then a rename.
 *  - `JUSTIN_THREADS_TRANSCRIPT_CACHE=off` turns it off too: every read is
 *    a full read and nothing is written.
 *
 * Why not inside the transcript cache (transcript-cache.ts): a new fact there
 * needs `TRANSCRIPT_CACHE_VERSION` bumped, which invalidates every entry on
 * the Mac (the next inbox load re-reads every transcript of the window), plus
 * a new fold record and golden fixtures, in code every inbox load runs. This
 * file is the same idea at one fact's size, beside it under
 * `<cache>/justin-threads/ledgers/v<version>/`.
 */
import type {
  BackgroundLedger,
  BackgroundTask,
  UnreadableLaunch,
} from './handoff-predecessor';

import {createHash, randomUUID} from 'node:crypto';
import {
  closeSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';

import {emptyLedger, foldLedgerBytes} from './handoff-predecessor';
import {TRANSCRIPT_CACHE_KNOB} from './transcript-cache';

/**
 * BUMP IT whenever `foldLedgerLine` can fold the same bytes differently.
 * 2 (home-base-5igc3.103.9 F10): each unreadable launch is `{at, why}`, with
 * the record's time where it has one, in place of a bare string.
 */
export const LEDGER_CACHE_VERSION = 2;

/** The prefix whose hash must still match before a fold from the offset. */
export const LEDGER_PREFIX_BYTES = 4096;

type Env = Record<string, string | undefined>;

/** What one read did, for the tests and the measurements. */
export type LedgerCacheUse = {
  /** The offset the fold started from: 0 for a full read. */
  from: number;
  /** Why a cache entry was not used; null when it was, or none existed. */
  rejected: string | null;
  /** The offset after the fold: the start of the first incomplete line. */
  to: number;
  /** Whether the entry was written (false: the cache is off or a write failed). */
  written: boolean;
};

export type CachedLedgerRead =
  | {
      kind: 'read';
      tasks: BackgroundTask[];
      /** Launch-shaped records whose task id could not be read: running. */
      unreadable: UnreadableLaunch[];
      use: LedgerCacheUse;
    }
  | {kind: 'failed'; reason: string};

/** The folder this version's entries live in. */
export function ledgerCacheDir(env: Env): string {
  const xdg = env.XDG_CACHE_HOME;
  const root = xdg != null && xdg !== '' ? xdg : join(homedir(), '.cache');
  return join(
    root,
    'justin-threads',
    'ledgers',
    `v${String(LEDGER_CACHE_VERSION)}`,
  );
}

/** An entry's path: the first 40 hex digits of sha256(transcript path). */
export function ledgerEntryPath(env: Env, path: string): string {
  return join(
    ledgerCacheDir(env),
    `${createHash('sha256').update(path).digest('hex').slice(0, 40)}.json`,
  );
}

interface Entry {
  dev: string;
  ino: string;
  offset: number;
  path: string;
  prefix: string;
  tasks: BackgroundTask[];
  unreadable: UnreadableLaunch[];
  version: number;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

function validTask(value: unknown): value is BackgroundTask {
  if (!isObject(value)) return false;
  const {ended, id, kind, launchedAt} = value;
  if (typeof id !== 'string' || (kind !== 'agent' && kind !== 'shell')) {
    return false;
  }
  if (launchedAt !== null && typeof launchedAt !== 'string') return false;
  if (ended === null) return true;
  return (
    isObject(ended) &&
    typeof ended.status === 'string' &&
    (ended.at === null || typeof ended.at === 'string')
  );
}

function validUnreadable(value: unknown): value is UnreadableLaunch {
  return (
    isObject(value) &&
    typeof value.why === 'string' &&
    (value.at === null || typeof value.at === 'string')
  );
}

/** The entry for `path`, or why it cannot be used. */
function readEntry(
  env: Env,
  path: string,
): {entry: Entry; kind: 'entry'} | {kind: 'none'} | {kind: 'bad'; why: string} {
  let text: string;
  try {
    text = readFileSync(ledgerEntryPath(env, path), 'utf8');
  } catch (error) {
    if ((error as {code?: unknown}).code === 'ENOENT') return {kind: 'none'};
    return {
      kind: 'bad',
      why: `the cache entry could not be read: ${String(error)}`,
    };
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return {kind: 'bad', why: 'the cache entry is not JSON'};
  }
  if (
    !isObject(value) ||
    value.version !== LEDGER_CACHE_VERSION ||
    value.path !== path ||
    typeof value.dev !== 'string' ||
    typeof value.ino !== 'string' ||
    typeof value.prefix !== 'string' ||
    typeof value.offset !== 'number' ||
    !Number.isSafeInteger(value.offset) ||
    value.offset < 0 ||
    !Array.isArray(value.tasks) ||
    !value.tasks.every(validTask) ||
    !Array.isArray(value.unreadable) ||
    !value.unreadable.every(validUnreadable)
  ) {
    return {
      kind: 'bad',
      why: 'the cache entry is not of this version or shape',
    };
  }
  return {entry: value as unknown as Entry, kind: 'entry'};
}

/** sha256 of the file's first min(end, LEDGER_PREFIX_BYTES) bytes. */
function prefixHash(fd: number, end: number): string {
  const length = Math.min(end, LEDGER_PREFIX_BYTES);
  const buffer = Buffer.alloc(length);
  let got = 0;
  while (got < length) {
    const n = readSync(fd, buffer, got, length - got, got);
    if (n === 0) break;
    got += n;
  }
  return createHash('sha256').update(buffer.subarray(0, got)).digest('hex');
}

/** The byte at `position`, or null past the end. */
function byteAt(fd: number, position: number): number | null {
  const buffer = Buffer.alloc(1);
  return readSync(fd, buffer, 0, 1, position) === 1
    ? (buffer[0] ?? null)
    : null;
}

/** Why an entry cannot be continued for this open file; null when it can. */
function entryProblem(
  entry: Entry,
  fd: number,
  stat: {dev: bigint; ino: bigint; size: bigint},
): string | null {
  // NC-L10's rule: a replaced file keeps no cache, whatever its bytes say.
  if (entry.dev !== String(stat.dev) || entry.ino !== String(stat.ino)) {
    return 'the file was replaced (another device or inode)';
  }
  if (BigInt(entry.offset) > stat.size) return 'the file shrank';
  if (entry.offset > 0 && byteAt(fd, entry.offset - 1) !== 0x0a) {
    return 'the cached offset is not the start of a line';
  }
  if (prefixHash(fd, entry.offset) !== entry.prefix) {
    return 'the start of the file changed';
  }
  return null;
}

function writeEntry(env: Env, entry: Entry): boolean {
  const target = ledgerEntryPath(env, entry.path);
  const temp = `${target}.${randomUUID()}.tmp`;
  try {
    mkdirSync(ledgerCacheDir(env), {recursive: true});
    writeFileSync(temp, `${JSON.stringify(entry)}\n`);
    renameSync(temp, target);
    return true;
  } catch {
    try {
      unlinkSync(temp);
    } catch {
      // Never created, or already gone.
    }
    return false;
  }
}

/**
 * The ledger of the transcript at `path`, folded from the bytes its cache
 * entry has not seen. One descriptor for the stat, the checks and the fold.
 */
export function readBackgroundLedgerCached(
  path: string,
  env: Env,
): CachedLedgerRead {
  const cacheOn = env[TRANSCRIPT_CACHE_KNOB]?.trim().toLowerCase() !== 'off';
  let fd: number;
  try {
    fd = openSync(path, 'r');
  } catch (error) {
    return {
      kind: 'failed',
      reason: `${path} could not be opened: ${String(error)}`,
    };
  }
  try {
    const stat = fstatSync(fd, {bigint: true});
    const size = Number(stat.size);
    let ledger: BackgroundLedger = emptyLedger();
    let from = 0;
    let rejected: string | null = null;
    if (cacheOn) {
      const read = readEntry(env, path);
      if (read.kind === 'bad') rejected = read.why;
      if (read.kind === 'entry') {
        rejected = entryProblem(read.entry, fd, stat);
        if (rejected == null) {
          from = read.entry.offset;
          ledger = {
            tasks: new Map(read.entry.tasks.map((task) => [task.id, task])),
            unreadable: read.entry.unreadable.map((each) => ({...each})),
          };
        }
      }
    }
    const to = foldLedgerBytes(fd, ledger, from, size);
    const tasks = [...ledger.tasks.values()];
    const written =
      cacheOn &&
      writeEntry(env, {
        dev: String(stat.dev),
        ino: String(stat.ino),
        offset: to,
        path,
        prefix: prefixHash(fd, to),
        tasks,
        unreadable: ledger.unreadable,
        version: LEDGER_CACHE_VERSION,
      });
    return {
      kind: 'read',
      tasks,
      unreadable: ledger.unreadable.map((each) => ({...each})),
      use: {from, rejected, to, written},
    };
  } catch (error) {
    return {
      kind: 'failed',
      reason: `${path} could not be read: ${String(error)}`,
    };
  } finally {
    closeSync(fd);
  }
}
