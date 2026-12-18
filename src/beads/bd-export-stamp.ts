/**
 * Stamps of a bd store's export: which `issues.jsonl` the SDK itself wrote or
 * checked, so a reader can trust it without asking bd (home-base-5igc3.97.8).
 *
 * The `[thread]` line asked bd on every prompt in a bd repo (bd-own-export.ts),
 * which took the capture hook's synchronous part from 9.9 ms to 855 ms at
 * life's size and could wait up to the 60 s spawn timeout while another bd
 * process held the store. An export replaced by bd itself (Justin's own `bd`,
 * the daily loop) always gets a new file: bd 1.1.0 writes a temporary file and
 * renames it over the export (measured, scripts/measure-bd-export-race.ts), and
 * so does every SDK export (bd-store.ts). So a file's identity (device, inode,
 * size, mtime) says whether the export is still the one the SDK vouched for.
 *
 * Under `<threads state dir>/bd-export-stamps/<hash of the store's real
 * path>/`, never inside the repo:
 *   - `epoch.json`: a random token, replaced before and after EVERY SDK write
 *     to the store. A stamp counts only while the epoch it read is current, so
 *     an SDK write whose export failed (or whose process died) leaves no stamp
 *     that vouches for an export lacking it.
 *   - `export.json`: the export the SDK wrote last (identity of its temporary
 *     file before the rename, under the store's export lock). It holds every
 *     write that landed before it started, so it vouches for every session.
 *   - `sessions/<session id>.json`: an export a check found holding every bead
 *     the store held for that session. It vouches for that session only: the
 *     check lists one session's beads.
 *
 * Every write is a temporary file renamed into place. Anything unreadable is
 * not trusted: the reader then asks bd, which is the cautious direction.
 * Residual, accepted: an SDK writer that dies after its write landed and before
 * its second epoch bump, while another process's export that started before
 * that write landed renames after it, leaves that export trusted.
 *
 * Off (null) under a test runner when the state dir is not moved, so a test
 * never writes stamps into the real state dir.
 */

import type {Stats} from 'node:fs';

import {createHash, randomUUID} from 'node:crypto';
import {
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {join} from 'node:path';

import {runsUnderTest} from '../quiet/state';
import {
  resolveThreadsStateDir,
  THREADS_STATE_DIR_ENV_VAR,
} from '../thread/status-file';

type Env = Readonly<Record<string, string | undefined>>;

/** What identifies one export file. A rename keeps all four. */
export interface ExportIdentity {
  dev: number;
  ino: number;
  mtimeMs: number;
  size: number;
}

export function exportIdentityOf(stats: Stats): ExportIdentity {
  return {
    dev: stats.dev,
    ino: stats.ino,
    mtimeMs: stats.mtimeMs,
    size: stats.size,
  };
}

function sameIdentity(a: ExportIdentity, b: ExportIdentity): boolean {
  return (
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.mtimeMs === b.mtimeMs &&
    a.size === b.size
  );
}

function bunMain(): string | null {
  const main = (globalThis as {Bun?: {main?: unknown}}).Bun?.main;
  return typeof main === 'string' ? main : null;
}

/**
 * The stamps directory of the store whose handle is `handle`
 * (`<repo>/.beads/embeddeddolt`), or null when stamps are off: the store
 * cannot be resolved, or a test runner did not move the state dir. `env` is
 * the full environment (process.env with the caller's overrides over it).
 */
export function stampDirOf(handle: string, env: Env): string | null {
  const moved = env[THREADS_STATE_DIR_ENV_VAR];
  if ((moved == null || moved === '') && runsUnderTest(bunMain())) return null;
  let real: string;
  try {
    real = realpathSync(handle);
  } catch {
    return null;
  }
  const key = createHash('sha256').update(real).digest('hex').slice(0, 24);
  return join(resolveThreadsStateDir(env), 'bd-export-stamps', key);
}

function writeAtomic(path: string, value: unknown): boolean {
  const temporary = `${path}.tmp-${process.pid}-${randomUUID()}`;
  try {
    mkdirSync(join(path, '..'), {recursive: true});
    writeFileSync(temporary, `${JSON.stringify(value)}\n`);
    renameSync(temporary, path);
    return true;
  } catch {
    try {
      rmSync(temporary, {force: true});
    } catch {
      // Nothing more to do: the stamp was not written, which only costs a bd call.
    }
    return false;
  }
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * The store's current epoch: its token, null when no SDK write has set one,
 * or undefined when it cannot be read (then nothing is trusted or stamped).
 */
export function readExportEpoch(dir: string): null | string | undefined {
  const path = join(dir, 'epoch.json');
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    const code = (error as {code?: unknown}).code;
    return code === 'ENOENT' ? null : undefined;
  }
  try {
    const token = (JSON.parse(text) as {token?: unknown}).token;
    return typeof token === 'string' && token !== '' ? token : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A new epoch for the store: every stamp made before it stops counting. Run
 * before and after every SDK write. Never throws; a bump that cannot be
 * written also removes the store's stamps, best effort.
 */
export function bumpExportEpoch(handle: string, env: Env): void {
  const dir = stampDirOf(handle, env);
  if (dir == null) return;
  if (writeAtomic(join(dir, 'epoch.json'), {token: randomUUID()})) return;
  try {
    rmSync(join(dir, 'export.json'), {force: true});
    rmSync(join(dir, 'sessions'), {force: true, recursive: true});
  } catch {
    // The state dir refuses writes: see the header's residuals.
  }
}

export type StampScope = {kind: 'session'; sessionId: string} | {kind: 'store'};

function stampPath(dir: string, scope: StampScope): string {
  return scope.kind === 'store'
    ? join(dir, 'export.json')
    : join(dir, 'sessions', `${encodeURIComponent(scope.sessionId)}.json`);
}

/**
 * Record that the export with `identity` holds what `scope` says, as of
 * `epoch` (read BEFORE the export was written or the store was listed).
 * Never throws; an epoch that could not be read stamps nothing.
 */
export function writeExportStamp(input: {
  dir: string;
  epoch: null | string | undefined;
  identity: ExportIdentity;
  scope: StampScope;
}): void {
  if (input.epoch === undefined) return;
  writeAtomic(stampPath(input.dir, input.scope), {
    at: new Date().toISOString(),
    epoch: input.epoch,
    identity: input.identity,
  });
}

function stampMatches(
  path: string,
  epoch: null | string,
  identity: ExportIdentity,
): boolean {
  const value = readJson(path);
  if (value == null || typeof value !== 'object') return false;
  const stamp = value as {epoch?: unknown; identity?: unknown};
  if (stamp.epoch !== epoch) return false;
  const id = stamp.identity as Partial<ExportIdentity> | null | undefined;
  if (
    id == null ||
    typeof id.dev !== 'number' ||
    typeof id.ino !== 'number' ||
    typeof id.mtimeMs !== 'number' ||
    typeof id.size !== 'number'
  ) {
    return false;
  }
  return sameIdentity(id as ExportIdentity, identity);
}

/**
 * Is the export with `identity` one the SDK wrote (any session) or checked for
 * `sessionId`, at the current epoch? False for anything unreadable.
 */
export function exportStampTrusted(input: {
  dir: string;
  identity: ExportIdentity;
  sessionId: string;
}): boolean {
  const epoch = readExportEpoch(input.dir);
  if (epoch === undefined) return false;
  return (
    stampMatches(
      stampPath(input.dir, {kind: 'store'}),
      epoch,
      input.identity,
    ) ||
    stampMatches(
      stampPath(input.dir, {kind: 'session', sessionId: input.sessionId}),
      epoch,
      input.identity,
    )
  );
}
