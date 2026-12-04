/**
 * The per-member cache of chain-cost.ts (home-base-6xvia D7). Measured on
 * 2026-12-03 without it, `readChainCost` took a median of 173 ms on the
 * Scorpio chain and 1,260 ms on Cecil III, the heaviest chain of the week,
 * against budgets of 150 and 300 ms; pricing the transcripts was most of it.
 *
 * KEY. Every window start measured in the one read (the week's and, after a
 * mid-week reset, the reset's; null for all time; home-base-6xvia.3), the
 * price table, this cache's version, and every file of the member (main and
 * subagent transcripts) as (path, size, mtimeMs). A file that grows or is
 * touched changes the key, so a finished session hits and a live one is read
 * again.
 *
 * VALUE. The member's MemberWeekCost for each start, in the key's order, as
 * measured from its transcripts. One JSON file per session id in the cache's
 * directory, replaced whole by a rename.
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
export const CHAIN_COST_CACHE_VERSION = 2;

/** A stat of one transcript file, as the key holds it. */
export interface FileStat {
  mtimeMs: number;
  size: number;
}

export interface MemberCostCache {
  /** The cached costs under this key, one per start, or null for any miss. Never throws. */
  read: (sessionId: string, key: string) => MemberWeekCost[] | null;
  /** Never throws: a failed write only means the next read misses. */
  write: (sessionId: string, key: string, costs: MemberWeekCost[]) => void;
}

let priceTableHash: null | string = null;

function pricesHash(): string {
  priceTableHash ??= createHash('sha256')
    .update(JSON.stringify(PRICE_TABLE))
    .digest('hex')
    .slice(0, 16);
  return priceTableHash;
}

/** The key of one member's measurement. */
export function chainCostCacheKey(
  starts: readonly (null | number)[],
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
    starts,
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

/** Cached costs read back, one per start, or null when any is not a cost. */
export function parseCachedCosts(value: unknown): MemberWeekCost[] | null {
  if (!Array.isArray(value)) return null;
  const costs = value.map(parseCachedCost);
  return costs.every((cost) => cost != null)
    ? costs.filter((cost): cost is MemberWeekCost => cost != null)
    : null;
}

/** The cache in `dir`: one JSON file per session id. */
export function fileMemberCostCache(dir: string): MemberCostCache {
  const pathOf = (sessionId: string): null | string =>
    SAFE_ID.test(sessionId) ? join(dir, `${sessionId}.json`) : null;
  return {
    read: (sessionId, key) => {
      const path = pathOf(sessionId);
      if (path == null) return null;
      try {
        const entry: unknown = JSON.parse(readFileSync(path, 'utf8'));
        if (!isRecord(entry) || entry.key !== key) return null;
        return parseCachedCosts(entry.costs);
      } catch {
        // Missing, unreadable or not JSON: a miss, and the member is read.
        return null;
      }
    },
    write: (sessionId, key, costs) => {
      const path = pathOf(sessionId);
      if (path == null) return;
      try {
        mkdirSync(dir, {recursive: true});
        const temp = `${path}.${process.pid}.tmp`;
        writeFileSync(temp, `${JSON.stringify({costs, key})}\n`);
        renameSync(temp, path);
      } catch {
        // A failed write costs the next run a read, never a wrong number.
      }
    },
  };
}
