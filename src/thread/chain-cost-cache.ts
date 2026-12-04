/**
 * The per-member cache of chain-cost.ts (home-base-6xvia D7). Measured on
 * 2026-12-03 without it, `readChainCost` took a median of 173 ms on the
 * Scorpio chain and 1,260 ms on Cecil III, the heaviest chain of the week,
 * against budgets of 150 and 300 ms; pricing the transcripts was most of it.
 *
 * ONE ENTRY PER (MEMBER, WINDOW START) (home-base-z2ynt.5 E1). An entry
 * counts when its start equals the window's (null: the whole life) and its
 * files key equals the member's now: the price table, this cache's version,
 * and every file of the member (main and subagent transcripts) as (path,
 * size, mtimeMs). A file that grows or is touched changes the files key, so a
 * finished session hits and a live one is read again. A new day or week adds
 * an entry for its start beside the others, so a member whose files did not
 * change is not read again for the windows it already has.
 *
 * FILE. One JSON file per session id AND cache version in the cache's
 * directory, `<session id>.v<version>.json`, replaced whole by a rename:
 * {v, filesKey, windows: [{startMs, cost}]}. The version is in the name
 * (home-base-z2ynt.8) because repos pin different SDKs: v0.85.0 wrote version
 * 2 to `<session id>.json`, and while two versions shared one file each read
 * the other's as a miss and replaced it, so every run re-priced the members
 * the other had touched. Old files are left alone, never deleted. A write for the same
 * files key keeps the other starts' entries (at most MAX_ENTRIES, newest
 * first); a write for another files key drops them, since they can never
 * match again.
 *
 * CRITICAL RULE 7. A missing entry, an unreadable one, one for another key or
 * one that is not a cost is a miss: the member is read again. A failed write
 * is ignored. A cache problem can cost time, never give a wrong number.
 */

import type {MemberWeekCost, ModelWeekCost} from './chain-cost';

import {createHash} from 'crypto';
import {mkdirSync, readFileSync, renameSync, writeFileSync} from 'fs';
import {join} from 'path';

import {PRICE_TABLE} from '../session-cost';

/** Raise when the meaning of a cached value changes. */
export const CHAIN_COST_CACHE_VERSION = 3;

/** The most window entries one member's file keeps. */
const MAX_ENTRIES = 8;

/** A stat of one transcript file, as the key holds it. */
export interface FileStat {
  mtimeMs: number;
  size: number;
}

export interface MemberCostCache {
  /**
   * The cached cost of each window start under this files key, in order, null
   * for each miss: one read of the member's file. Never throws.
   */
  read: (
    sessionId: string,
    filesKey: string,
    starts: readonly (null | number)[],
  ) => (MemberWeekCost | null)[];
  /** Never throws: a failed write only means the next read misses. */
  write: (
    sessionId: string,
    filesKey: string,
    entries: readonly CachedWindow[],
  ) => void;
}

/** One window's cost, under its start. */
export interface CachedWindow {
  cost: MemberWeekCost;
  startMs: null | number;
}

let priceTableHash: null | string = null;

function pricesHash(): string {
  priceTableHash ??= createHash('sha256')
    .update(JSON.stringify(PRICE_TABLE))
    .digest('hex')
    .slice(0, 16);
  return priceTableHash;
}

/** A member's files key: its files as they are now, the prices and the version. */
export function chainCostFilesKey(
  files: readonly string[],
  stats: readonly FileStat[],
): string {
  return JSON.stringify({
    files: files.map((path, index) => [
      path,
      stats[index]?.size ?? null,
      stats[index]?.mtimeMs ?? null,
    ]),
    prices: pricesHash(),
    v: CHAIN_COST_CACHE_VERSION,
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function modelRow(value: unknown): ModelWeekCost | null {
  if (!isRecord(value)) return null;
  const {model, pricedUsd, requests, unknownReason, usd} = value;
  if (typeof model !== 'string' || !isNumber(pricedUsd) || !isNumber(requests))
    return null;
  if (unknownReason !== null && typeof unknownReason !== 'string') return null;
  if (usd !== null && !isNumber(usd)) return null;
  return {model, pricedUsd, requests, unknownReason, usd};
}

/** A cached value read back as a cost, or null when it is not one. */
export function parseCachedCost(value: unknown): MemberWeekCost | null {
  if (!isRecord(value)) return null;
  if (value.kind === 'nothing') {
    return typeof value.read === 'boolean'
      ? {kind: 'nothing', read: value.read}
      : null;
  }
  if (value.kind === 'unknown') {
    return typeof value.reason === 'string'
      ? {kind: 'unknown', reason: value.reason}
      : null;
  }
  if (value.kind !== 'counted') return null;
  const {byModel, files, lowerBoundReasons, requests, undatedRequests} = value;
  const {unparseableLines, usd} = value;
  if (
    !Array.isArray(byModel) ||
    !Array.isArray(lowerBoundReasons) ||
    !lowerBoundReasons.every((reason) => typeof reason === 'string') ||
    ![files, requests, undatedRequests, unparseableLines, usd].every(isNumber)
  ) {
    return null;
  }
  const rows = byModel.map(modelRow);
  if (rows.some((row) => row == null)) return null;
  return {
    byModel: rows.filter((row): row is ModelWeekCost => row != null),
    files: files as number,
    kind: 'counted',
    lowerBoundReasons: lowerBoundReasons,
    requests: requests as number,
    undatedRequests: undatedRequests as number,
    unparseableLines: unparseableLines as number,
    usd: usd as number,
  };
}

/** A session id that is safe as a file name; anything else is not cached. */
const SAFE_ID = /^[A-Za-z0-9-]{1,100}$/u;

interface MemberFile {
  filesKey: string;
  windows: CachedWindow[];
}

/** A member's file read back, or null when it is not one of `version`. */
export function parseMemberFile(
  value: unknown,
  version: number = CHAIN_COST_CACHE_VERSION,
): MemberFile | null {
  if (!isRecord(value) || value.v !== version) return null;
  const {filesKey, windows} = value;
  if (typeof filesKey !== 'string' || !Array.isArray(windows)) return null;
  const parsed: CachedWindow[] = [];
  for (const window of windows) {
    if (!isRecord(window)) return null;
    const {startMs} = window;
    if (startMs !== null && !isNumber(startMs)) return null;
    const cost = parseCachedCost(window.cost);
    if (cost == null) return null;
    parsed.push({cost, startMs});
  }
  return {filesKey, windows: parsed};
}

/** One member's cache file for one cache version (home-base-z2ynt.8). */
export function memberCacheFileName(
  sessionId: string,
  version: number,
): string {
  return `${sessionId}.v${version}.json`;
}

/**
 * The cache in `dir`: one JSON file per session id and cache version.
 * `version` is for tests that stand in for another SDK; it is this SDK's
 * CHAIN_COST_CACHE_VERSION everywhere else.
 */
export function fileMemberCostCache(
  dir: string,
  options: {version?: number} = {},
): MemberCostCache {
  const version = options.version ?? CHAIN_COST_CACHE_VERSION;
  const pathOf = (sessionId: string): null | string =>
    SAFE_ID.test(sessionId)
      ? join(dir, memberCacheFileName(sessionId, version))
      : null;
  const fileOf = (path: string): MemberFile | null => {
    try {
      return parseMemberFile(JSON.parse(readFileSync(path, 'utf8')), version);
    } catch {
      // Missing, unreadable or not JSON: a miss, and the member is read.
      return null;
    }
  };
  return {
    read: (sessionId, filesKey, starts) => {
      const path = pathOf(sessionId);
      const file = path == null ? null : fileOf(path);
      return starts.map((startMs) =>
        file?.filesKey === filesKey
          ? (file.windows.find((window) => window.startMs === startMs)?.cost ??
            null)
          : null,
      );
    },
    write: (sessionId, filesKey, entries) => {
      const path = pathOf(sessionId);
      if (path == null || entries.length === 0) return;
      try {
        const old = fileOf(path);
        const starts = new Set(entries.map((entry) => entry.startMs));
        const kept =
          old?.filesKey === filesKey
            ? old.windows.filter((window) => !starts.has(window.startMs))
            : [];
        const windows = [...entries, ...kept].slice(0, MAX_ENTRIES);
        mkdirSync(dir, {recursive: true});
        const temp = `${path}.${process.pid}.tmp`;
        writeFileSync(
          temp,
          `${JSON.stringify({filesKey, v: version, windows})}\n`,
        );
        renameSync(temp, path);
      } catch {
        // A failed write costs the next run a read, never a wrong number.
      }
    },
  };
}
