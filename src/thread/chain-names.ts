/**
 * The machine-wide registry of chain names (home-base-l2ejg.11, D5 in
 * home-base-l2ejg.3). Every chain of handed-off sessions gets a name from the
 * pool (chain-name-pool.ts) that no other chain has ever had.
 *
 * THE FILES: one per pool, in `<threads state dir>`, one line per chain root,
 * `{"root": "<first session bead id>", "name": "Moe II", "assignedAt": "<ISO>"}`.
 * Lines are only ever appended. A root's name is the first line naming it.
 *
 *   chain-names-final-fantasy.jsonl  CHAIN_NAMES_FILE: every name handed out
 *                                    since home-base-13h2s.9
 *   chain-names.jsonl                the Simpsons pool's: read, and written
 *                                    only to claim a reservation made in it
 *
 * WHY TWO (home-base-13h2s.9): every SDK on this Mac shares the registry, and
 * an SDK fails its whole read on a line whose name is not in its pool, so a
 * Final Fantasy name in chain-names.jsonl would stop every older SDK from
 * naming any chain. An older SDK reads only chain-names.jsonl, which holds
 * only Simpsons names, so it goes on naming chains from its own pool. This
 * SDK reads both files under the one lock, so it never names a root an older
 * SDK named, and never picks a name either file holds. A root in both files
 * was named here first (the older SDK could not see the line), so the
 * current file's line wins: it is read first.
 *
 * THE PICK: at random among the pool names no line holds; when every one is
 * held, among their generation-II spellings (`Moe II`), then III, and so on.
 * Generation II is the expected steady state, not an error: about 130 chains
 * were unfinished on 2026-11-14, and home-base alone starts about 18 a week.
 *
 * THE LOCK: held only around read, pick and append, never across a br call. It
 * is the O_EXCL + pid pattern of the question counter (question-counter.ts): a
 * holder that measurably died is stolen from, and so is a lock older than
 * STALE_LOCK_MS. It waits at most about a second: the capture child calls
 * this, and naming can wait for the next prompt.
 *
 * FAILURE IS NOT EMPTY (critical rule 7): a file that cannot be read, a line
 * that does not parse, a lock that cannot be taken or an append that fails
 * hands out no name, and the reason comes back in words. A line that does not
 * parse could hold a name, so it is never skipped. Nothing here throws.
 *
 * RESERVED AT SPAWN (home-base-9fp8c.2, D3 of home-base-9fp8c): `thread spawn`
 * picks a first session's name before launch, so its launch name already
 * carries the mark, and the new session's capture claims it. Two more line
 * shapes, both under the same lock:
 *
 *   reservation  {"root": "reservation:<id>", "name": "Moe II", "assignedAt": …}
 *   claim        {"root": "<bead id>", "name": "Moe II", "claims": "<id>", "assignedAt": …}
 *
 * The reservation keeps the plain shape, a non-empty root and a pool name, so
 * an SDK pinned before this reads it as one more taken name and never hands
 * that name out (pickChainName counts every line). No bead id starts with
 * `reservation:`, so no root reads its name from it. The claim is an ordinary
 * root line, the bead's first, so every reader of either age gives the bead
 * the reserved name; `claims` says which reservation it used, and a second
 * claim of the same id gets an ordinary pick. A reservation never claimed (a
 * spawn that failed after reserving) leaves its name used, which only moves
 * the pool towards the next generation.
 *
 * HELD AT BIRTH (home-base-9fp8c.6): the capture files the spawned session's
 * bead with its `chain:` label already on it, so no reader ever sees the bead
 * without its name and hands the root another one. The bead id is known only
 * once br has filed the bead, so the claim comes in two lines:
 *
 *   hold   {"root": "reservation:<id>:session:<session id>", "name": "Moe II", "claims": "<id>", …}
 *   claim  {"root": "<bead id>", "name": "Moe II", "claims": "<id>", …}
 *
 * The hold is written under the lock before the br create, so the claim is
 * exclusive from then on: a `/clear` (a new session id, the same environment)
 * finds the reservation claimed. Only the session that holds it may finish
 * it with the claim line, and a retry after a failed create finds its own
 * hold. The hold's root starts with `reservation:`, so every SDK of either
 * earlier age reads it right: a taken name (before home-base-9fp8c.2), and
 * a claim of `<id>` that is no chain's line (home-base-9fp8c.2).
 */

import type {ChainName} from './chain-name';
import type {EnvLike} from './paths';

import {
  appendFileSync,
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'fs';
import {dirname, join} from 'path';

import {chainNameText, parseChainName, sameChainName} from './chain-name';
import {CHAIN_NAME_POOL, KNOWN_CHAIN_NAMES} from './chain-name-pool';
import {pidAlive} from './commit';
import {resolveThreadConfig} from './config';
import {probeErrorMessage, threadsStateDir} from './paths';

/**
 * The file this SDK hands names out to (home-base-13h2s.9). `thread spawn`
 * reserves a name only for a session whose SDK assigns this very string
 * (chain-name-claim.ts), because only such an SDK finds the reservation.
 */
export const CHAIN_NAMES_FILE = 'chain-names-final-fantasy.jsonl';

/** The Simpsons pool's file, which every older SDK reads and writes. */
export const FIRST_POOL_CHAIN_NAMES_FILE = 'chain-names.jsonl';

/** `<threads state dir>/chain-names-final-fantasy.jsonl`: where names go. */
export function chainNamesPath(env: EnvLike = process.env): string {
  return join(threadsStateDir(env), CHAIN_NAMES_FILE);
}

/** `<threads state dir>/chain-names.jsonl`: the Simpsons pool's file. */
export function firstPoolChainNamesPath(env: EnvLike = process.env): string {
  return join(threadsStateDir(env), FIRST_POOL_CHAIN_NAMES_FILE);
}

/** Every registry file, in the order a root's line is looked for. */
function chainNamesPaths(env: EnvLike): string[] {
  return [chainNamesPath(env), firstPoolChainNamesPath(env)];
}

function lockPath(env: EnvLike): string {
  return join(threadsStateDir(env), 'chain-names.lock');
}

function errorCode(error: unknown): null | string {
  return error != null && typeof error === 'object' && 'code' in error
    ? String((error as {code: unknown}).code)
    : null;
}

// ---- the file ----------------------------------------------------------------

export interface ChainNameEntry {
  assignedAt: string;
  /** A claim or hold line: the reservation whose name it took; else null. */
  claims: null | string;
  /**
   * The registry file the line is in (home-base-13h2s.9): a claim or hold of
   * a reservation is written to the reservation's file.
   */
  file: string;
  /**
   * A hold line (root `reservation:<id>:session:<session id>`,
   * home-base-9fp8c.6): the session that holds the reservation; else null.
   */
  heldBy: null | string;
  name: ChainName;
  /** A reservation line (root `reservation:<id>`): its id; else null. */
  reservation: null | string;
  root: string;
}

/** The root of a reservation line: no bead id starts with it. */
export const RESERVATION_ROOT_PREFIX = 'reservation:';

/** Between the reservation id and the session id in a hold line's root. */
const HOLD_ROOT_INFIX = ':session:';

/** A session id that may go in a hold line's root: no `:`, no space. */
function isHolderId(text: string): boolean {
  return /^[A-Za-z0-9._-]{1,128}$/u.test(text);
}

/**
 * A reservation id `thread spawn` makes up (`20261128T210405Z-1a2b3c4d`): it
 * is typed into a pane, so plain ASCII only, and it is short.
 */
export function isReservationId(text: string): boolean {
  return /^[A-Za-z0-9-]{8,64}$/u.test(text);
}

export type ChainNamesRead =
  | {entries: ChainNameEntry[]; kind: 'read'}
  | {kind: 'failed'; reason: string};

/** One registry file's lines; see readChainNames. */
function readRegistryFile(
  path: string,
  known: ReadonlySet<string>,
): ChainNamesRead {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return {entries: [], kind: 'read'};
    return {
      kind: 'failed',
      reason: `${path} could not be read: ${probeErrorMessage(error)}`,
    };
  }
  const entries: ChainNameEntry[] = [];
  const lines = raw.split('\n');
  for (const [index, line] of lines.entries()) {
    if (line.trim() === '') continue;
    const bad = (why: string): ChainNamesRead => ({
      kind: 'failed',
      reason: `${path} line ${index + 1} ${why}, and it could hold a name, so none is handed out`,
    });
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return bad('is not JSON');
    }
    if (parsed == null || typeof parsed !== 'object')
      return bad('is not an object');
    const {assignedAt, claims, name, root} = parsed as Record<string, unknown>;
    if (typeof root !== 'string' || root === '') return bad('has no root');
    if (typeof name !== 'string') return bad('has no name');
    const chainName = parseChainName(name, known);
    if (chainName == null)
      return bad(`holds "${name}", which is not a chain name`);
    // home-base-9fp8c.2: a claim that cannot be read could be the one that
    // makes a reservation taken, so it fails the read like any bad line.
    if (claims !== undefined && (typeof claims !== 'string' || claims === ''))
      return bad('has a claims field that is not a reservation id');
    const reserved = root.startsWith(RESERVATION_ROOT_PREFIX)
      ? root.slice(RESERVATION_ROOT_PREFIX.length)
      : null;
    // home-base-9fp8c.6: a hold is `reservation:<id>:session:<session id>`.
    const holdAt = reserved?.indexOf(HOLD_ROOT_INFIX) ?? -1;
    const heldBy =
      reserved != null && holdAt >= 0
        ? reserved.slice(holdAt + HOLD_ROOT_INFIX.length)
        : null;
    entries.push({
      assignedAt: typeof assignedAt === 'string' ? assignedAt : '',
      claims: typeof claims === 'string' ? claims : null,
      file: path,
      heldBy,
      name: chainName,
      reservation: heldBy == null ? reserved : null,
      root,
    });
  }
  return {entries, kind: 'read'};
}

/**
 * Every line of the registry: the current file's, then the Simpsons pool's
 * (home-base-13h2s.9). A missing file holds none (no chain was named there
 * yet); any other failure, or any line that does not parse, in either file,
 * fails the read. `pool` is the set of names a line may hold (tests pass a
 * small one); by default every pool's names.
 */
export function readChainNames(
  env: EnvLike,
  pool: readonly string[] = KNOWN_CHAIN_NAMES,
): ChainNamesRead {
  const known = new Set(pool);
  const entries: ChainNameEntry[] = [];
  for (const path of chainNamesPaths(env)) {
    const read = readRegistryFile(path, known);
    if (read.kind === 'failed') return read;
    entries.push(...read.entries);
  }
  return {entries, kind: 'read'};
}

/** The name the registry gives `root`: its first line, or null. */
export function chainNameInRegistry(
  entries: readonly ChainNameEntry[],
  root: string,
): ChainName | null {
  return entries.find((entry) => entry.root === root)?.name ?? null;
}

/**
 * The line of the chain a name belongs to (`Moe II`, any case, `_` or spaces
 * for the space): the first line naming it that is neither a reservation nor
 * a hold, so a reserved name leads to the session that claimed it
 * (home-base-9fp8c.2, home-base-9fp8c.6), and a reservation nobody claimed
 * leads nowhere. `thread show <name>` and `--chain <name>` read it.
 */
export function chainEntryNamed(
  entries: readonly ChainNameEntry[],
  value: string,
): ChainNameEntry | null {
  const spelled = value.trim().replace(/[ _]+/gu, ' ').toLowerCase();
  return (
    entries.find(
      (entry) =>
        entry.reservation == null &&
        entry.heldBy == null &&
        chainNameText(entry.name).toLowerCase() === spelled,
    ) ?? null
  );
}

/**
 * A name no entry holds: random among the free pool names of the lowest
 * generation that has one. Never null: some generation always has a free name.
 */
export function pickChainName(
  entries: readonly ChainNameEntry[],
  pool: readonly string[],
  random: () => number,
): ChainName {
  const held = entries.map((entry) => entry.name);
  for (let generation = 1; ; generation += 1) {
    const free = pool.filter(
      (base) => !held.some((name) => sameChainName(name, {base, generation})),
    );
    if (free.length > 0) {
      const index = Math.min(
        free.length - 1,
        Math.floor(random() * free.length),
      );
      return {base: free[index] ?? free[0] ?? pool[0] ?? 'Homer', generation};
    }
  }
}

// ---- the lock ----------------------------------------------------------------

const LOCK_ATTEMPTS = 40;
const LOCK_SLEEP_MS = 25;
/** A lock older than this is stale whoever holds it (pid reuse, a hung run). */
const STALE_LOCK_MS = 60_000;

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function lockIsStale(path: string): boolean {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8').trim();
  } catch {
    return false;
  }
  if (/^[0-9]+$/.test(raw)) {
    const owner = Number(raw);
    if (owner !== process.pid && pidAlive(owner) === false) return true;
  }
  try {
    return Date.now() - statSync(path).mtimeMs > STALE_LOCK_MS;
  } catch {
    return false;
  }
}

/** Take the registry's lock, waiting up to about a second. */
function takeLock(
  env: EnvLike,
): {kind: 'failed'; reason: string} | {kind: 'held'} {
  const path = lockPath(env);
  try {
    mkdirSync(dirname(path), {recursive: true});
  } catch (error) {
    return {
      kind: 'failed',
      reason: `${dirname(path)} could not be created: ${probeErrorMessage(error)}`,
    };
  }
  let lastError: unknown = null;
  for (let attempt = 0; attempt < LOCK_ATTEMPTS; attempt += 1) {
    try {
      const fd = openSync(path, 'wx');
      try {
        writeFileSync(fd, String(process.pid));
      } finally {
        closeSync(fd);
      }
      return {kind: 'held'};
    } catch (error) {
      lastError = error;
      if (errorCode(error) !== 'EEXIST') break;
      if (lockIsStale(path)) {
        try {
          rmSync(path, {force: true});
          continue;
        } catch {
          // Another waiter took it first; wait like everyone else.
        }
      }
      sleepSync(LOCK_SLEEP_MS);
    }
  }
  return {
    kind: 'failed',
    reason:
      errorCode(lastError) === 'EEXIST'
        ? `its lock ${path} stayed held for ${(LOCK_ATTEMPTS * LOCK_SLEEP_MS) / 1000} s`
        : `its lock ${path} could not be taken: ${probeErrorMessage(lastError)}`,
  };
}

function releaseLock(env: EnvLike): void {
  try {
    rmSync(lockPath(env), {force: true});
  } catch {
    // A stranded lock is stolen once its holder is measurably gone, or stale.
  }
}

// ---- naming a chain ----------------------------------------------------------

export type ChainNameForRoot =
  /**
   * The registry already named this root. `unclaimed`: a reservation was
   * offered and not used, and why (home-base-9fp8c.2).
   */
  | {kind: 'found'; name: ChainName; unclaimed?: string}
  /** Named just now, and the line is in the file. `unclaimed` as above. */
  | {kind: 'assigned'; name: ChainName; unclaimed?: string}
  /** Named just now with the name `thread spawn` reserved for it. */
  | {kind: 'claimed'; name: ChainName}
  | {kind: 'failed'; reason: string};

export interface ChainNameForRootInput {
  env: EnvLike;
  /** TESTS ONLY: how long to hold the lock between the read and the append. */
  holdMs?: number;
  now?: Date;
  /** TESTS ONLY: a small pool, to reach generation II. */
  pool?: readonly string[];
  /** TESTS ONLY: the pick's random source. */
  random?: () => number;
  /**
   * home-base-9fp8c.2: the reservation `thread spawn` made for this session
   * (CHAIN_NAME_RESERVATION_ENV), offered for a root the registry does not
   * name yet. Null or absent: an ordinary pick.
   */
  reservation?: null | string;
  /** The chain's first session bead (chainRootOf). */
  root: string;
  /**
   * home-base-9fp8c.6: the session asking. A reservation this session holds
   * (its capture labelled the bead at birth) is its own to claim; absent or
   * null, every hold counts as another session's claim.
   */
  sessionId?: null | string;
}

/** nameForRoot's input; `claimOnly` never picks an ordinary name. */
interface NameForRootInput extends ChainNameForRootInput {
  claimOnly?: boolean;
}

/**
 * Append one line to the registry file `path`: null, or why it failed. A new
 * name goes to chainNamesPath; a claim or hold goes to its reservation's file.
 */
function appendLine(path: string, line: Record<string, string>): null | string {
  try {
    appendFileSync(path, `${JSON.stringify(line)}\n`);
    return null;
  } catch (error) {
    return `${path} could not be appended to: ${probeErrorMessage(error)}`;
  }
}

/**
 * Whether `reservation` can be claimed in `entries`: its name, or why not. A
 * reservation is claimed once; the second asker (a `/clear` in the same
 * process keeps the environment and files a new bead) gets an ordinary pick.
 * home-base-9fp8c.6: a hold by `sessionId` with no bead's claim after it is
 * that session's to finish (`held` says so); any other hold is a claim.
 */
function claimable(
  entries: readonly ChainNameEntry[],
  reservation: string,
  sessionId: null | string = null,
):
  | {file: string; held: boolean; kind: 'free'; name: ChainName}
  | {kind: 'not'; reason: string} {
  if (!isReservationId(reservation)) {
    return {
      kind: 'not',
      reason: `"${reservation}" is not a reservation id`,
    };
  }
  const reserved = entries.find((entry) => entry.reservation === reservation);
  if (reserved == null) {
    return {
      kind: 'not',
      reason: `the registry holds no reservation ${reservation}`,
    };
  }
  const claims = entries.filter((entry) => entry.claims === reservation);
  const [first] = claims;
  const file = reserved.file;
  if (first == null) {
    return {file, held: false, kind: 'free', name: reserved.name};
  }
  const byBead = claims.find((entry) => entry.heldBy == null);
  if (byBead == null && first.heldBy != null && first.heldBy === sessionId) {
    return {file, held: true, kind: 'free', name: reserved.name};
  }
  const by =
    byBead != null ? byBead.root : `session ${first.heldBy ?? first.root}`;
  return {
    kind: 'not',
    reason: `reservation ${reservation} (${chainNameText(reserved.name)}) was already claimed by ${by}`,
  };
}

/** A root already named, with what became of an offered reservation. */
function alreadyNamed(
  entries: readonly ChainNameEntry[],
  root: string,
  reservation: null | string,
): ChainNameForRoot | null {
  const entry = entries.find((candidate) => candidate.root === root);
  if (entry == null) return null;
  if (reservation == null || entry.claims === reservation) {
    return {kind: 'found', name: entry.name};
  }
  return {
    kind: 'found',
    name: entry.name,
    unclaimed: `the registry already named ${root} ${chainNameText(entry.name)}, so reservation ${reservation} was not used`,
  };
}

function nameForRoot(input: NameForRootInput): ChainNameForRoot {
  const {env, root} = input;
  const sessionId = input.sessionId ?? null;
  // home-base-13h2s.9: every pool's names are read; only the current pool's
  // are handed out. A test's small pool is both.
  const readable = input.pool ?? KNOWN_CHAIN_NAMES;
  const pool = input.pool ?? CHAIN_NAME_POOL;
  const reservation =
    input.reservation == null || input.reservation.trim() === ''
      ? null
      : input.reservation.trim();
  if (root.trim() === '')
    return {kind: 'failed', reason: 'the chain root is empty'};
  // A name already given needs no lock: lines are only ever appended.
  const before = readChainNames(env, readable);
  if (before.kind === 'failed') return before;
  const known = alreadyNamed(before.entries, root, reservation);
  if (known != null) return known;

  const lock = takeLock(env);
  if (lock.kind === 'failed') {
    return {
      kind: 'failed',
      reason: `the chain-name registry could not be locked: ${lock.reason}`,
    };
  }
  try {
    // Read again under the lock: another process may have named it, or taken
    // the name this one would pick, or claimed the reservation.
    const read = readChainNames(env, readable);
    if (read.kind === 'failed') return read;
    const raced = alreadyNamed(read.entries, root, reservation);
    if (raced != null) return raced;
    const assignedAt = (input.now ?? new Date()).toISOString();
    const claim =
      reservation == null
        ? null
        : claimable(read.entries, reservation, sessionId);
    // home-base-9fp8c.6: the claim at birth labelled the bead already, so an
    // ordinary pick here would name it twice; it fails instead.
    if (input.claimOnly === true && claim?.kind !== 'free') {
      return {
        kind: 'failed',
        reason: claim?.reason ?? 'no reservation was offered',
      };
    }
    if (claim?.kind === 'free' && reservation != null) {
      // home-base-13h2s.9: in the reservation's own file, so a Simpsons
      // reservation an older SDK made is claimed where older SDKs read.
      const failed = appendLine(claim.file, {
        assignedAt,
        claims: reservation,
        name: chainNameText(claim.name),
        root,
      });
      if (failed != null) return {kind: 'failed', reason: failed};
      return {kind: 'claimed', name: claim.name};
    }
    const name = pickChainName(read.entries, pool, input.random ?? Math.random);
    if (input.holdMs != null && input.holdMs > 0) sleepSync(input.holdMs);
    const failed = appendLine(chainNamesPath(env), {
      assignedAt,
      name: chainNameText(name),
      root,
    });
    if (failed != null) return {kind: 'failed', reason: failed};
    return claim?.kind === 'not'
      ? {kind: 'assigned', name, unclaimed: claim.reason}
      : {kind: 'assigned', name};
  } finally {
    releaseLock(env);
  }
}

export type ChainNameReservation =
  | {kind: 'failed'; reason: string}
  /** The reservation line is in the file. */
  | {kind: 'reserved'; name: ChainName};

/**
 * home-base-9fp8c.2: reserve a name for a chain whose first session has not
 * started yet, under `id`. The same lock, read and pick as a root's name, and
 * a `reservation:<id>` line; the session's capture claims it by `id`
 * (chainNameForRoot with `reservation`). Writes no bead. Never throws.
 */
export function reserveChainName(input: {
  env: EnvLike;
  /** TESTS ONLY: how long to hold the lock between the read and the append. */
  holdMs?: number;
  id: string;
  now?: Date;
  /** TESTS ONLY: a small pool. */
  pool?: readonly string[];
  /** TESTS ONLY: the pick's random source. */
  random?: () => number;
}): ChainNameReservation {
  const {env, id} = input;
  const readable = input.pool ?? KNOWN_CHAIN_NAMES;
  const pool = input.pool ?? CHAIN_NAME_POOL;
  if (!isReservationId(id)) {
    return {kind: 'failed', reason: `"${id}" is not a reservation id`};
  }
  try {
    const lock = takeLock(env);
    if (lock.kind === 'failed') {
      return {
        kind: 'failed',
        reason: `the chain-name registry could not be locked: ${lock.reason}`,
      };
    }
    try {
      const read = readChainNames(env, readable);
      if (read.kind === 'failed') return read;
      if (read.entries.some((entry) => entry.reservation === id)) {
        return {
          kind: 'failed',
          reason: `the registry already holds a reservation ${id}`,
        };
      }
      const name = pickChainName(
        read.entries,
        pool,
        input.random ?? Math.random,
      );
      if (input.holdMs != null && input.holdMs > 0) sleepSync(input.holdMs);
      const failed = appendLine(chainNamesPath(env), {
        assignedAt: (input.now ?? new Date()).toISOString(),
        name: chainNameText(name),
        root: `${RESERVATION_ROOT_PREFIX}${id}`,
      });
      if (failed != null) return {kind: 'failed', reason: failed};
      return {kind: 'reserved', name};
    } finally {
      releaseLock(env);
    }
  } catch (error) {
    return {
      kind: 'failed',
      reason: `the chain-name registry threw: ${probeErrorMessage(error)}`,
    };
  }
}

export type ChainNameHold =
  | {kind: 'failed'; reason: string}
  /** `before`: this session's hold was already in the file (a retry). */
  | {before: boolean; kind: 'held'; name: ChainName}
  /** The reservation is not this session's to take, and why. */
  | {kind: 'not'; reason: string};

/**
 * home-base-9fp8c.6: hold `reservation` for `sessionId` before its bead is
 * filed, so the capture can file the bead with the reserved name on it. Under
 * the lock: a reservation nobody claimed, or one this session already holds,
 * is held (one hold line, written once); any other is not. Writes no bead.
 * Never throws.
 */
export function holdChainNameReservation(input: {
  env: EnvLike;
  now?: Date;
  /** TESTS ONLY: a small pool. */
  pool?: readonly string[];
  reservation: string;
  sessionId: string;
}): ChainNameHold {
  const {env, reservation, sessionId} = input;
  const readable = input.pool ?? KNOWN_CHAIN_NAMES;
  if (!isReservationId(reservation)) {
    return {kind: 'not', reason: `"${reservation}" is not a reservation id`};
  }
  if (!isHolderId(sessionId)) {
    return {
      kind: 'not',
      reason: `the session id ${JSON.stringify(sessionId)} cannot go in a hold line`,
    };
  }
  try {
    const lock = takeLock(env);
    if (lock.kind === 'failed') {
      return {
        kind: 'failed',
        reason: `the chain-name registry could not be locked: ${lock.reason}`,
      };
    }
    try {
      const read = readChainNames(env, readable);
      if (read.kind === 'failed') return read;
      const claim = claimable(read.entries, reservation, sessionId);
      if (claim.kind === 'not') return claim;
      if (claim.held) return {before: true, kind: 'held', name: claim.name};
      // home-base-13h2s.9: in the reservation's own file, as the claim is.
      const failed = appendLine(claim.file, {
        assignedAt: (input.now ?? new Date()).toISOString(),
        claims: reservation,
        name: chainNameText(claim.name),
        root: `${RESERVATION_ROOT_PREFIX}${reservation}${HOLD_ROOT_INFIX}${sessionId}`,
      });
      if (failed != null) return {kind: 'failed', reason: failed};
      return {before: false, kind: 'held', name: claim.name};
    } finally {
      releaseLock(env);
    }
  } catch (error) {
    return {
      kind: 'failed',
      reason: `the chain-name registry threw: ${probeErrorMessage(error)}`,
    };
  }
}

export type ChainNameClaim =
  | {kind: 'claimed'; name: ChainName}
  | {kind: 'failed'; reason: string};

/**
 * home-base-9fp8c.6: finish a hold once the bead exists: the claim line, the
 * bead's first, so every root -> name reader gives the bead the held name.
 * Never an ordinary pick: the bead already carries the held name, so a claim
 * that cannot be made fails and says why. A claim already written by this
 * bead is claimed again, with nothing appended. Never throws.
 */
export function claimChainNameReservation(input: {
  env: EnvLike;
  now?: Date;
  /** TESTS ONLY: a small pool. */
  pool?: readonly string[];
  reservation: string;
  root: string;
  sessionId: string;
}): ChainNameClaim {
  try {
    const named = nameForRoot({...input, claimOnly: true});
    if (named.kind === 'claimed') return named;
    if (named.kind === 'failed') return named;
    if (named.unclaimed != null) {
      return {kind: 'failed', reason: named.unclaimed};
    }
    // A root already named carries no `unclaimed` only when its first line
    // claims this reservation; nameForRoot never picks with claimOnly.
    return named.kind === 'found'
      ? {kind: 'claimed', name: named.name}
      : {
          kind: 'failed',
          reason: `${input.root} was given an ordinary name, not the reservation's`,
        };
  } catch (error) {
    return {
      kind: 'failed',
      reason: `the chain-name registry threw: ${probeErrorMessage(error)}`,
    };
  }
}

/**
 * The name of the chain whose first session bead is `root`: the registry's, or
 * a new one appended to it. Writes no bead. Never throws.
 */
export function chainNameForRoot(
  input: ChainNameForRootInput,
): ChainNameForRoot {
  try {
    return nameForRoot(input);
  } catch (error) {
    return {
      kind: 'failed',
      reason: `the chain-name registry threw: ${probeErrorMessage(error)}`,
    };
  }
}

/**
 * componentConfig.thread.chainNames where `cwd` is. A config that throws reads
 * as off: off shows the titles as they were before names, the cautious side.
 */
export function chainNamesKnob(cwd: string, env: EnvLike): boolean {
  try {
    return resolveThreadConfig({cwd, env}).chainNames;
  } catch {
    return false;
  }
}

/**
 * home-base-9fp8c.2: whether a session starting in `cwd` will name its chain
 * itself, so a name reserved for it at spawn is claimed: the three knobs the
 * capture reads there (capture.ts runThreadCaptureApply), sessionBeads,
 * nameWorkspaces and chainNames. A config that throws reads as off, so
 * nothing is reserved that nobody claims.
 */
export function captureNamesChains(cwd: string, env: EnvLike): boolean {
  try {
    const config = resolveThreadConfig({cwd, env});
    return config.sessionBeads && config.nameWorkspaces && config.chainNames;
  } catch {
    return false;
  }
}

/** What a chain-name asker may offer beyond the root. */
export interface ChainNameAsk {
  /** A reservation to claim (home-base-9fp8c.2); only the capture offers one. */
  reservation?: null | string;
  /** The session offering it, whose own hold it may finish (home-base-9fp8c.6). */
  sessionId?: null | string;
}

/** Names chains by their root; the read side and the capture share the shape. */
export interface ChainNamer {
  nameFor: (root: string, ask?: ChainNameAsk) => ChainNameForRoot;
}

/**
 * The real namer over the registry, for one run (one inbox read, one status
 * block). The file is read once, on the first ask; a root it does not name is
 * assigned through chainNameForRoot, which reads again under the lock. A name
 * found or assigned is remembered for the run. A failure is not.
 *
 * `assign: false` only looks names up: a root the registry does not name
 * fails with that reason, and nothing is written. `thread status` and the
 * handoff block use it, so only the capture and the inbox hand names out.
 */
export function registryChainNamer(
  env: EnvLike,
  options: {assign?: boolean} = {},
): ChainNamer {
  const named = new Map<string, ChainName>();
  let loaded = false;
  return {
    nameFor: (root, ask = {}) => {
      // home-base-9fp8c.2: an offered reservation is decided under the lock,
      // where the claim is read and written, never from this run's copy.
      const reservation = ask.reservation ?? null;
      if (reservation != null && options.assign !== false) {
        const outcome = chainNameForRoot({
          env,
          reservation,
          root,
          sessionId: ask.sessionId ?? null,
        });
        if (outcome.kind !== 'failed') named.set(root, outcome.name);
        return outcome;
      }
      if (!loaded) {
        loaded = true;
        const read = readChainNames(env);
        if (read.kind === 'read') {
          // Reversed, so the FIRST line of a root wins, as everywhere else.
          for (const entry of [...read.entries].reverse()) {
            named.set(entry.root, entry.name);
          }
        }
      }
      const known = named.get(root);
      if (known != null) return {kind: 'found', name: known};
      if (options.assign === false) {
        return {
          kind: 'failed',
          reason: `the registry names no chain whose first session is ${root}, and this reader hands out none`,
        };
      }
      const outcome = chainNameForRoot({env, root});
      if (outcome.kind !== 'failed') named.set(root, outcome.name);
      return outcome;
    },
  };
}
