/**
 * The light half of the statusline's chain cost summary (home-base-z2ynt.6
 * S1): its shape, its path, its reader and the transcript stamp. The
 * statusline imports THIS file on every redraw; chain-cost-summary.ts, the
 * refresher, loads the pricing code and costs about 40 ms to import (measured
 * 2026-12-04), which a redraw must never pay. Keep the imports here to node
 * builtins, status-file.ts and subagent-transcripts.ts, and type-only imports.
 *
 * chain-cost-summary.ts re-exports everything here, so its callers are
 * unchanged. The rest of the contract is documented there.
 */

import type {ChainFacts} from './chain-cost';
import type {EnvLike} from './paths';

import {readFileSync, statSync} from 'fs';
import {join} from 'path';

import {subagentTranscriptPaths} from '../subagent-transcripts';
import {resolveThreadsStateDir} from './status-file';

/** The one schema this SDK writes and reads. Any other is read as missing. */
export const CHAIN_COST_SUMMARY_SCHEMA = 'justin-sdk/chain-cost-summary@1';

/** A lock older than this counts as abandoned (E6). */
export const SUMMARY_LOCK_STALE_MS = 2 * 60 * 1000;

// ---------------------------------------------------------------------------
// The shape
// ---------------------------------------------------------------------------

/** One window's figure. `sessions` counts the sessions with a request in it. */
export type SummaryFigure =
  | {kind: 'atLeast'; notCounted: number; sessions: number; usd: number}
  | {kind: 'known'; sessions: number; usd: number}
  | {kind: 'unknown'; reason: string};

/** The time since a mid-week reset (E6b: R shows only when one was found). */
export type SummaryResetFigure =
  /** A usage file exists and could not be read: show that it is unknown. */
  | {kind: 'couldNotCheck'; reason: string}
  /** A reset this week, from `startMs`. */
  | {figure: SummaryFigure; kind: 'found'; startMs: number}
  /** No reset this week. */
  | {kind: 'none'}
  /** The week is unknown, so none was looked for; the week figure says why. */
  | {kind: 'weekUnknown'};

/** The newest mtime and the total size of a main transcript and its subagent transcripts. */
export interface TranscriptStamp {
  files: number;
  newestMtimeMs: number;
  totalSize: number;
}

/** The session's own main transcript when the summary was computed (taken before pricing). */
export type SummaryTranscript =
  | {
      kind: 'read';
      mtimeMs: number;
      path: string;
      size: number;
      /** Main and subagent files together (dispatch 5's redraw stamp). */
      stamp: TranscriptStamp;
    }
  | {kind: 'unknown'; reason: string};

export interface SummaryBase {
  /** ISO time of the computation. */
  computedAt: string;
  computedAtMs: number;
  /** The local date the summary's "today" is, YYYY-MM-DD. */
  dayKey: string;
  /** Local midnight of that date, epoch ms. */
  dayStartMs: number;
  schema: typeof CHAIN_COST_SUMMARY_SCHEMA;
  sessionId: string;
  transcript: SummaryTranscript;
}

export type ChainCostSummary =
  | (SummaryBase & {
      beadId: string;
      chain: ChainFacts;
      figures: {
        sinceReset: SummaryResetFigure;
        sinceStart: SummaryFigure;
        today: SummaryFigure;
        week: SummaryFigure;
      };
      kind: 'chain';
      /** The usage week the figures used; null when it is unknown. */
      week: null | {resetMs: number; startMs: number};
    })
  /** The sessions index could not say which bead the session has. */
  | (SummaryBase & {kind: 'unknown'; reason: string})
  /** The sessions index records no session bead for the session (yet). */
  | (SummaryBase & {kind: 'untracked'; reason: string});

export type ChainCostSummaryRead =
  | {kind: 'missing'; path: string}
  | {kind: 'ok'; path: string; summary: ChainCostSummary}
  | {kind: 'unreadable'; path: string; reason: string};

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

/** A session id that is safe as a file name. */
const SAFE_ID = /^[A-Za-z0-9-]{1,100}$/u;

/** <threads state dir>/chain-cost: the per-member cache's directory (chain-cost.ts re-exports it). */
export function chainCostCacheDir(env: EnvLike): string {
  return join(resolveThreadsStateDir(env), 'chain-cost');
}

/** <threads state dir>/chain-cost/summary */
export function chainCostSummaryDir(env: EnvLike): string {
  return join(chainCostCacheDir(env), 'summary');
}

/** The summary file of one session; null for an id that is not a safe file name. */
export function chainCostSummaryPath(
  env: EnvLike,
  sessionId: string,
): null | string {
  return SAFE_ID.test(sessionId)
    ? join(chainCostSummaryDir(env), `${sessionId}.json`)
    : null;
}

// ---------------------------------------------------------------------------
// The reader
// ---------------------------------------------------------------------------

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isFigure(value: unknown): value is SummaryFigure {
  if (!isRecord(value)) return false;
  if (value.kind === 'unknown') return typeof value.reason === 'string';
  if (value.kind === 'known') {
    return isNumber(value.usd) && isNumber(value.sessions);
  }
  if (value.kind === 'atLeast') {
    return (
      isNumber(value.usd) &&
      isNumber(value.sessions) &&
      isNumber(value.notCounted)
    );
  }
  return false;
}

function isResetFigure(value: unknown): value is SummaryResetFigure {
  if (!isRecord(value)) return false;
  switch (value.kind) {
    case 'none':
    case 'weekUnknown':
      return true;
    case 'couldNotCheck':
      return typeof value.reason === 'string';
    case 'found':
      return isNumber(value.startMs) && isFigure(value.figure);
    default:
      return false;
  }
}

function isTranscript(value: unknown): value is SummaryTranscript {
  if (!isRecord(value)) return false;
  if (value.kind === 'unknown') return typeof value.reason === 'string';
  const {stamp} = value;
  return (
    value.kind === 'read' &&
    typeof value.path === 'string' &&
    isNumber(value.size) &&
    isNumber(value.mtimeMs) &&
    isRecord(stamp) &&
    isNumber(stamp.files) &&
    isNumber(stamp.newestMtimeMs) &&
    isNumber(stamp.totalSize)
  );
}

function isKnownOrReason(value: unknown, field: string): boolean {
  if (!isRecord(value)) return false;
  if (value.kind === 'unknown') return typeof value.reason === 'string';
  return value.kind === 'known' && (field === '' || field in value);
}

/** Why a parsed file is not a summary of this schema, or null when it is one. */
function summaryProblem(value: Record<string, unknown>): null | string {
  const {
    computedAt,
    computedAtMs,
    dayKey,
    dayStartMs,
    kind,
    sessionId,
    transcript,
  } = value;
  if (typeof sessionId !== 'string') return 'it has no sessionId';
  if (typeof computedAt !== 'string' || !isNumber(computedAtMs)) {
    return 'it has no computedAt';
  }
  if (typeof dayKey !== 'string' || !isNumber(dayStartMs)) {
    return 'it has no dayKey and dayStartMs';
  }
  if (!isTranscript(transcript)) return 'its transcript is not readable';
  if (kind === 'untracked' || kind === 'unknown') {
    return typeof value.reason === 'string'
      ? null
      : `its ${kind} has no reason`;
  }
  if (kind !== 'chain')
    return `its kind ${String(kind)} is not one this SDK writes`;
  const {beadId, chain, figures, week} = value;
  if (typeof beadId !== 'string') return 'it has no beadId';
  if (
    !isRecord(chain) ||
    !(chain.name === null || typeof chain.name === 'string') ||
    !isKnownOrReason(chain.index, 'index') ||
    !isKnownOrReason(chain.start, 'at')
  ) {
    return 'its chain is not readable';
  }
  if (
    !isRecord(figures) ||
    !isFigure(figures.sinceStart) ||
    !isFigure(figures.week) ||
    !isFigure(figures.today) ||
    !isResetFigure(figures.sinceReset)
  ) {
    return 'its figures are not readable';
  }
  if (
    week !== null &&
    !(isRecord(week) && isNumber(week.startMs) && isNumber(week.resetMs))
  ) {
    return 'its week is not readable';
  }
  return null;
}

/**
 * The summary at `path`, for the statusline. Never throws. `missing`: no file,
 * or a file of another schema (another SDK wrote it: refresh it). `unreadable`:
 * a file of this schema that cannot be read or parsed, with the reason.
 */
export function readChainCostSummary(path: string): ChainCostSummaryRead {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if (isRecord(error) && error.code === 'ENOENT') {
      return {kind: 'missing', path};
    }
    return {kind: 'unreadable', path, reason: errorText(error)};
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    return {kind: 'unreadable', path, reason: `not JSON: ${errorText(error)}`};
  }
  if (!isRecord(value) || value.schema !== CHAIN_COST_SUMMARY_SCHEMA) {
    return {kind: 'missing', path};
  }
  const problem = summaryProblem(value);
  return problem == null
    ? {kind: 'ok', path, summary: value as unknown as ChainCostSummary}
    : {kind: 'unreadable', path, reason: problem};
}

// ---------------------------------------------------------------------------
// The transcript stamp
// ---------------------------------------------------------------------------

/** What a stamp reads; injected so tests need no real files. */
export interface StampSeams {
  statFile?: (path: string) => {mtimeMs: number; size: number};
  subagentPaths?: (mainPath: string) => string[];
}

export function realStat(path: string): {mtimeMs: number; size: number} {
  const stat = statSync(path);
  return {mtimeMs: stat.mtimeMs, size: stat.size};
}

/**
 * The stamp of a main transcript and its subagent transcripts: the newest
 * mtime and the total size (dispatch 5's S1). Throws when a file cannot be
 * stated or the subagents folder cannot be listed.
 */
export function transcriptStampOf(
  mainPath: string,
  seams: StampSeams = {},
): TranscriptStamp {
  const stat = seams.statFile ?? realStat;
  const files = [
    mainPath,
    ...(seams.subagentPaths ?? subagentTranscriptPaths)(mainPath),
  ];
  let newestMtimeMs = Number.NEGATIVE_INFINITY;
  let totalSize = 0;
  for (const file of files) {
    const one = stat(file);
    newestMtimeMs = Math.max(newestMtimeMs, one.mtimeMs);
    totalSize += one.size;
  }
  return {files: files.length, newestMtimeMs, totalSize};
}
