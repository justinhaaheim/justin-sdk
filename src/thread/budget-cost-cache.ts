/**
 * INCREMENTAL TRANSCRIPT PRICING for the chain budget (home-base-5pvrz.3, epic
 * home-base-5pvrz B2 and B9).
 *
 * B9: the brake (dispatch 4) recomputes a chain's spend on every tool call past
 * its cache, so pricing must not re-read a long chain. Each transcript FILE has
 * a cached state: how many bytes were read, the dollars so far, and the last
 * request's key and kept copy. A second read prices only the bytes added since.
 * A file that shrank, or whose first bytes changed, is read whole again.
 *
 * THE SAME PRICES AS session-cost.ts. Each line is parsed and priced with its
 * `requestFromRecord` and `pricePart`. A request's several assistant records
 * share one key and the copy with the most output is kept (session-cost.ts
 * `addRequest`). Records of one request are CONSECUTIVE in a file (a verified
 * fact of the dispatch brief), so only the last request can still change: the
 * state keeps every earlier request as `finalized` dollars and the last one
 * apart, and a later copy of it replaces it when it has more output. A cold
 * read is the same algorithm from byte 0, so a warm read performs the same
 * additions in the same order and equals it exactly.
 *
 * ONE DIFFERENCE FROM session-cost.ts: a request is kept once per FILE, not
 * once per session. session-cost.ts de-duplicates across a main transcript and
 * its subagent transcripts too. Whether any request is recorded in two files
 * is measured in the real run (bead notes), not assumed.
 *
 * A TORN LAST LINE (a live session mid-append) is not read: the state stops at
 * the last newline, and the line is priced whole on the next read. Every
 * complete line that looks like an assistant record but is not JSON is counted
 * in `unparseableLines`, and the caller makes the figure "at least" for it
 * (critical rule 7).
 *
 * Each state also keeps its dollars BY MODEL (home-base-5pvrz.6), so the week
 * share can convert them per model family; they add up to the dollars.
 *
 * And its dollars BY MINUTE (home-base-5igc3.41, the weekly budget): each
 * finalized request's dollars land in the minute it is dated in, so the spend
 * since any instant (the usage week's start) is a sum over the state, never a
 * re-read. A minute is exact for every week start the usage readings give
 * (live.json resets on the hour, samples.jsonl on the minute); a start inside a
 * minute counts that whole minute, the cautious side. Undated requests are
 * counted apart (`finalizedUndated`), and the caller makes the week's figure
 * "at least" for them (critical rule 7).
 *
 * The cache is `<threads state dir>/budget/cost-cache/<session
 * id>.v3.<price table hash>.json`, one file per session holding the state of
 * its main and subagent transcripts, written atomically (temp file and rename).
 * A cache that cannot be read or parsed is ignored and the files are read
 * whole: the cache is never the truth, only a place to resume from.
 *
 * THE PRICE TABLE IS IN THE NAME (home-base-7wt4o), because the state holds
 * dollars. Until 2026-12-22 it was not, and a session that had used a model
 * before the table had its price stayed "at least" for good. A new price now
 * means one whole read per session.
 */

import type {EnvLike} from './paths';

import {createHash} from 'node:crypto';
import {
  closeSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import {join} from 'node:path';

import {pricePart, priceTableHash, requestFromRecord} from '../session-cost';
import {threadsStateDir} from './paths';

/** Bytes of a file's start that identify it (B9: "changed identity"). */
export const HEAD_BYTES = 4096;

/** Bytes per read of the forward reader. */
const CHUNK_BYTES = 8 * 1024 * 1024;

const ASSISTANT_MARKER = Buffer.from('"type":"assistant"');

/** At most this many distinct no-price reasons are kept per file. */
const MAX_REASONS = 5;

/** The last request of a file: it may still gain a copy with more output. */
export interface LastRequest {
  atMs: number | null;
  key: string;
  outputRank: number;
  pricedUsd: number;
  unpricedParts: number;
  /** `pricedUsd` by canonical model id (home-base-5pvrz.6: the week share). */
  usdByModel: Record<string, number>;
}

/** What one transcript file has cost, up to `bytesRead`. */
export interface FileCostState {
  /** The offset just past the last complete line read. */
  bytesRead: number;
  finalizedRequests: number;
  /** Finalized requests with no date: never counted in a week. */
  finalizedUndated: number;
  finalizedUnpricedParts: number;
  /** Dollars of every request before `last`, priced parts only. */
  finalizedUsd: number;
  /**
   * Dated finalized dollars by minute: key `Math.floor(atMs / 60000)`
   * (home-base-5igc3.41). Undated ones are in `finalizedUsd` only.
   */
  finalizedUsdByMinute: Record<string, number>;
  /** `finalizedUsd` by canonical model id; its values add up to it. */
  finalizedUsdByModel: Record<string, number>;
  /** sha1 of the file's first `head.bytes` bytes. */
  head: {bytes: number; sha1: string};
  last: LastRequest | null;
  /** Epoch ms of the newest dated request read, or null for none. */
  latestAtMs: number | null;
  /** Complete lines read: the fallback key of an unkeyed request uses it. */
  lines: number;
  path: string;
  unparseableLines: number;
  /** Why a part had no price (`no list price for X`), at most MAX_REASONS. */
  unpricedReasons: string[];
}

/** The totals of a state. */
export interface FileCostTotals {
  pricedUsd: number;
  /** `pricedUsd` by canonical model id. */
  pricedUsdByModel: Record<string, number>;
  requests: number;
  unpricedParts: number;
}

/** Add each model's dollars of `from` into `into`. */
export function addUsdByModel(
  into: Record<string, number>,
  from: Readonly<Record<string, number>>,
): void {
  for (const [model, usd] of Object.entries(from)) {
    into[model] = (into[model] ?? 0) + usd;
  }
}

export function totalsOf(state: FileCostState): FileCostTotals {
  const pricedUsdByModel = {...state.finalizedUsdByModel};
  if (state.last != null)
    addUsdByModel(pricedUsdByModel, state.last.usdByModel);
  return {
    pricedUsd: state.finalizedUsd + (state.last?.pricedUsd ?? 0),
    pricedUsdByModel,
    requests: state.finalizedRequests + (state.last == null ? 0 : 1),
    unpricedParts:
      state.finalizedUnpricedParts + (state.last?.unpricedParts ?? 0),
  };
}

const MINUTE_MS = 60_000;

function minuteOf(atMs: number): number {
  return Math.floor(atMs / MINUTE_MS);
}

/** A minute counts from `startMs` when any of it is at or after the start. */
function minuteCounts(minute: number, startMs: number): boolean {
  return (minute + 1) * MINUTE_MS > startMs;
}

/**
 * The state's priced dollars dated at or after `startMs` (home-base-5igc3.41,
 * the weekly budget), from the minute tally and the last request, and how
 * many requests have no date and so could not be placed.
 */
export function usdSinceOf(
  state: FileCostState,
  startMs: number,
): {undated: number; usd: number} {
  let usd = 0;
  for (const [minute, dollars] of Object.entries(state.finalizedUsdByMinute)) {
    if (minuteCounts(Number(minute), startMs)) usd += dollars;
  }
  let undated = state.finalizedUndated;
  const {last} = state;
  if (last != null) {
    if (last.atMs == null) undated += 1;
    else if (minuteCounts(minuteOf(last.atMs), startMs)) usd += last.pricedUsd;
  }
  return {undated, usd};
}

function sha1(bytes: Buffer): string {
  return createHash('sha1').update(bytes).digest('hex');
}

export function emptyFileState(path: string): FileCostState {
  return {
    bytesRead: 0,
    finalizedRequests: 0,
    finalizedUndated: 0,
    finalizedUnpricedParts: 0,
    finalizedUsd: 0,
    finalizedUsdByMinute: {},
    finalizedUsdByModel: {},
    head: {bytes: 0, sha1: sha1(Buffer.alloc(0))},
    last: null,
    latestAtMs: null,
    lines: 0,
    path,
    unparseableLines: 0,
    unpricedReasons: [],
  };
}

function readAt(fd: number, offset: number, length: number): Buffer {
  const buffer = Buffer.alloc(length);
  let done = 0;
  while (done < length) {
    const got = readSync(fd, buffer, done, length - done, offset + done);
    if (got === 0) break;
    done += got;
  }
  return done === length ? buffer : buffer.subarray(0, done);
}

/** How a read went: what it did, and how many bytes it read past the head. */
export type FileReadMode = 'cold' | 'unchanged' | 'warm';

export interface FileReadResult {
  /** Bytes read for pricing (the head check aside). */
  bytesPriced: number;
  mode: FileReadMode;
  /** Why a read that had a cached state started over, or null. */
  restartReason: string | null;
  state: FileCostState;
}

/** Fold one complete line into `state`. */
function foldLine(state: FileCostState, line: Buffer): void {
  state.lines += 1;
  if (!line.includes(ASSISTANT_MARKER)) return;
  let record: unknown;
  try {
    record = JSON.parse(line.toString('utf8'));
  } catch {
    state.unparseableLines += 1;
    return;
  }
  const request = requestFromRecord(record, `${state.path}:${state.lines}`);
  if (request == null) return;
  let pricedUsd = 0;
  let unpricedParts = 0;
  const usdByModel: Record<string, number> = {};
  for (const part of request.parts) {
    const price = pricePart(part);
    if (price.kind === 'known') {
      pricedUsd += price.usd;
      usdByModel[part.model] = (usdByModel[part.model] ?? 0) + price.usd;
    } else {
      unpricedParts += 1;
      if (
        state.unpricedReasons.length < MAX_REASONS &&
        !state.unpricedReasons.includes(price.reason)
      ) {
        state.unpricedReasons.push(price.reason);
      }
    }
  }
  if (
    request.atMs != null &&
    (state.latestAtMs == null || request.atMs > state.latestAtMs)
  ) {
    state.latestAtMs = request.atMs;
  }
  const next: LastRequest = {
    atMs: request.atMs,
    key: request.key,
    outputRank: request.outputRank,
    pricedUsd,
    unpricedParts,
    usdByModel,
  };
  const {last} = state;
  if (last?.key === request.key) {
    // session-cost.ts addRequest: the copy with the most output is kept.
    if (request.outputRank > last.outputRank) state.last = next;
    return;
  }
  if (last != null) {
    state.finalizedUsd += last.pricedUsd;
    addUsdByModel(state.finalizedUsdByModel, last.usdByModel);
    if (last.atMs == null) state.finalizedUndated += 1;
    else {
      const minute = String(minuteOf(last.atMs));
      state.finalizedUsdByMinute[minute] =
        (state.finalizedUsdByMinute[minute] ?? 0) + last.pricedUsd;
    }
    state.finalizedRequests += 1;
    state.finalizedUnpricedParts += last.unpricedParts;
  }
  state.last = next;
}

/**
 * Whether the file's first bytes differ from the cached head. A head shorter
 * than HEAD_BYTES (the file was small when cached) is checked on what was
 * read then, and refreshed after this read.
 */
function headChanged(fd: number, head: FileCostState['head']): boolean {
  const bytes = readAt(fd, 0, head.bytes);
  return bytes.length !== head.bytes || sha1(bytes) !== head.sha1;
}

/**
 * Price `path` from `prior` (or from byte 0). Throws when the file cannot be
 * opened or read; the caller keeps `prior` and says why.
 */
export function priceFileIncremental(
  path: string,
  prior: FileCostState | null,
): FileReadResult {
  const fd = openSync(path, 'r');
  try {
    const size = fstatSync(fd).size;
    let state: FileCostState;
    let restartReason: string | null = null;
    if (prior?.path !== path) {
      state = emptyFileState(path);
    } else if (size < prior.bytesRead) {
      restartReason = `it shrank from ${prior.bytesRead} to ${size} bytes`;
      state = emptyFileState(path);
    } else if (headChanged(fd, prior.head)) {
      restartReason = 'its first bytes changed';
      state = emptyFileState(path);
    } else {
      state = structuredClone(prior);
    }
    const start = state.bytesRead;
    if (start === size) {
      return {
        bytesPriced: 0,
        mode: restartReason == null && prior != null ? 'unchanged' : 'cold',
        restartReason,
        state,
      };
    }
    let carry: Buffer = Buffer.alloc(0);
    let offset = start;
    let consumed = start;
    while (offset < size) {
      const chunk = readAt(fd, offset, Math.min(CHUNK_BYTES, size - offset));
      if (chunk.length === 0) break;
      offset += chunk.length;
      const buffer = carry.length === 0 ? chunk : Buffer.concat([carry, chunk]);
      let lineStart = 0;
      let newline = buffer.indexOf(0x0a, lineStart);
      while (newline !== -1) {
        foldLine(state, buffer.subarray(lineStart, newline));
        consumed += newline + 1 - lineStart;
        lineStart = newline + 1;
        newline = buffer.indexOf(0x0a, lineStart);
      }
      carry = buffer.subarray(lineStart);
    }
    state.bytesRead = consumed;
    if (state.head.bytes < Math.min(HEAD_BYTES, consumed)) {
      const bytes = Math.min(HEAD_BYTES, consumed);
      state.head = {bytes, sha1: sha1(readAt(fd, 0, bytes))};
    }
    return {
      bytesPriced: offset - start,
      mode: prior != null && restartReason == null ? 'warm' : 'cold',
      restartReason,
      state,
    };
  } finally {
    closeSync(fd);
  }
}

// ---------------------------------------------------------------------------
// The cache file, one per session
// ---------------------------------------------------------------------------

/**
 * Version 2 (home-base-5pvrz.6) adds each file's dollars by model, for the
 * week share. Each version has its own file name (`cacheFileName`): an older
 * SDK, still pinned in another repo, keeps reading and writing
 * `<session id>.json` in the same folder, and a shared name would make the two
 * versions throw each other's caches away and re-read whole on every turn.
 * Version 3 (home-base-5igc3.41) adds each file's dollars by minute and its
 * undated requests, for the weekly budget.
 */
export const CACHE_VERSION = 3;

export interface SessionCostCache {
  files: Record<string, FileCostState>;
  version: number;
}

export function costCacheDir(env: EnvLike = process.env): string {
  return join(threadsStateDir(env), 'budget', 'cost-cache');
}

/**
 * Session ids are uuids; anything else is made safe for a file name. Version 1
 * used `<id>.json`, so it is never named here (CACHE_VERSION says why). The
 * price table's hash is in the name for the same reason as the version: repos
 * pin SDKs with different tables, and in one shared file each would throw the
 * other's dollars away.
 */
function cacheFileName(sessionId: string): string {
  return `${sessionId.replace(/[^A-Za-z0-9._-]/g, '_')}.v${CACHE_VERSION}.${priceTableHash()}.json`;
}

function isUsdByModel(value: unknown): value is Record<string, number> {
  return (
    value != null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.values(value).every((usd) => typeof usd === 'number')
  );
}

export function sessionCachePath(sessionId: string, dir: string): string {
  return join(dir, cacheFileName(sessionId));
}

function isFileState(value: unknown): value is FileCostState {
  if (value == null || typeof value !== 'object') return false;
  const state = value as Record<string, unknown>;
  const head = state.head as Record<string, unknown> | undefined;
  const last = state.last as Record<string, unknown> | null | undefined;
  return (
    typeof state.path === 'string' &&
    typeof state.bytesRead === 'number' &&
    typeof state.finalizedUsd === 'number' &&
    isUsdByModel(state.finalizedUsdByModel) &&
    isUsdByModel(state.finalizedUsdByMinute) &&
    typeof state.finalizedUndated === 'number' &&
    (last === null || (last != null && isUsdByModel(last.usdByModel))) &&
    typeof state.finalizedRequests === 'number' &&
    typeof state.finalizedUnpricedParts === 'number' &&
    typeof state.lines === 'number' &&
    typeof state.unparseableLines === 'number' &&
    Array.isArray(state.unpricedReasons) &&
    head != null &&
    typeof head.bytes === 'number' &&
    typeof head.sha1 === 'string'
  );
}

/**
 * A session's cache, or an empty one when it is missing, unreadable or of
 * another shape: the files are then read whole, which is always right.
 */
export function readSessionCache(
  sessionId: string,
  dir: string,
): SessionCostCache {
  let text: string;
  try {
    text = readFileSync(sessionCachePath(sessionId, dir), 'utf8');
  } catch {
    return {files: {}, version: CACHE_VERSION};
  }
  try {
    const value = JSON.parse(text) as {files?: unknown; version?: unknown};
    if (
      value.version !== CACHE_VERSION ||
      value.files == null ||
      typeof value.files !== 'object'
    ) {
      return {files: {}, version: CACHE_VERSION};
    }
    const files: Record<string, FileCostState> = {};
    for (const [path, state] of Object.entries(value.files)) {
      if (isFileState(state)) files[path] = state;
    }
    return {files, version: CACHE_VERSION};
  } catch {
    return {files: {}, version: CACHE_VERSION};
  }
}

/**
 * Write a session's cache atomically. A failure is returned, never thrown:
 * the figure is right without it, only the next read is slower.
 */
export function writeSessionCache(
  sessionId: string,
  dir: string,
  cache: SessionCostCache,
): string | null {
  const path = sessionCachePath(sessionId, dir);
  const temp = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    mkdirSync(dir, {recursive: true});
    writeFileSync(temp, JSON.stringify(cache));
    renameSync(temp, path);
    return null;
  } catch (error) {
    return `${path}: ${error instanceof Error ? error.message : String(error)}`;
  }
}
