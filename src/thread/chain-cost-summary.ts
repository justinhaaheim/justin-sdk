/**
 * The statusline's chain cost summary (home-base-z2ynt.5 E6): one small JSON
 * file per Claude session, so a statusline redraw reads one file and never
 * prices a chain. Justin, 2026-12-04: with "20-50 cc windows open, and their
 * status line refreshes multiple times a minute ... we should definitely do
 * some smart caching".
 *
 * THE FILE. <threads state dir>/chain-cost/summary/<session id>.json, written
 * whole through a temporary file and a rename, so a reader sees the old file
 * or the new one, never half of one. Its shape is ChainCostSummary, marked
 * with CHAIN_COST_SUMMARY_SCHEMA.
 *
 * ONE WRITER. Only `refreshChainCostSummary` writes it, run by home-base's
 * statusline refresher (dispatch 5, home-base-z2ynt.6). `thread status` does
 * not: it runs each repo's pinned SDK, while the statusline reads with
 * home-base's (advisor, 2026-12-04). `readChainCostSummary` treats any other
 * schema as missing, so an older or newer writer is refreshed, never misread.
 *
 * THE LOCK. `<session id>.lock` beside the summary, made by exclusive create.
 * A held lock makes a refresh return at once and write nothing; a lock older
 * than SUMMARY_LOCK_STALE_MS (2 minutes) counts as abandoned and is taken. Two
 * refreshers that both find the same abandoned lock can both run; each writes
 * a whole file, so the cost is time, never a torn summary.
 *
 * CRITICAL RULE 7. A figure that cannot be measured is `unknown` with its
 * reason, never $0, and a refresh always writes a summary for a session it can
 * name: an unknown one, or kind `untracked` when the session has no session
 * bead (yet: the bead is filed about 15 s after a session's first prompt).
 * `refreshChainCostSummary` never throws: a throw inside it writes nothing and
 * becomes `{kind: 'failed'}`.
 */

import type {
  ChainCostRead,
  ReadChainCostInput,
  WindowChainCost,
} from './chain-cost';
import type {
  ChainCostSummary,
  StampSeams,
  SummaryBase,
  SummaryFigure,
  SummaryResetFigure,
  SummaryTranscript,
} from './chain-cost-summary-read';
import type {TranscriptLookup} from './facts';
import type {EnvLike} from './paths';

import {
  closeSync,
  mkdirSync,
  openSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'fs';

import {localDayOf, readChainCost} from './chain-cost';
import {
  CHAIN_COST_SUMMARY_SCHEMA,
  chainCostSummaryDir,
  chainCostSummaryPath,
  realStat,
  SUMMARY_LOCK_STALE_MS,
  transcriptStampOf,
} from './chain-cost-summary-read';
import {sessionBeadOf} from './chain-walk';
import {findTranscript} from './facts';

// The light half (shape, path, reader, stamp) lives in
// chain-cost-summary-read.ts so the statusline can import it without the
// pricing code (home-base-z2ynt.6). Re-exported, so callers are unchanged.
export type {
  ChainCostSummary,
  ChainCostSummaryRead,
  StampSeams,
  SummaryFigure,
  SummaryResetFigure,
  SummaryTranscript,
  TranscriptStamp,
} from './chain-cost-summary-read';
export {
  CHAIN_COST_SUMMARY_SCHEMA,
  chainCostSummaryDir,
  chainCostSummaryPath,
  readChainCostSummary,
  SUMMARY_LOCK_STALE_MS,
  transcriptStampOf,
} from './chain-cost-summary-read';

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// ---------------------------------------------------------------------------
// The refresher
// ---------------------------------------------------------------------------

/** A window's figure from the engine's cost. */
export function summaryFigureOf(cost: WindowChainCost<unknown>): SummaryFigure {
  if (cost.kind === 'unknown') return {kind: 'unknown', reason: cost.reason};
  const {sessionsCounted: sessions, usd} = cost;
  if (cost.kind === 'known') return {kind: 'known', sessions, usd};
  return {
    kind: 'atLeast',
    notCounted: cost.members.filter((member) => member.cost.kind === 'unknown')
      .length,
    sessions,
    usd,
  };
}

/**
 * The since-reset figure from the engine's cost. Exported for home-base's
 * `triage chain-costs` (home-base-5igc3.76.1 B3), which prices chains with no
 * current summary and prints them in the summary's shapes: one conversion.
 */
export function resetFigureOf(
  read: ChainCostRead['sinceReset'],
): SummaryResetFigure {
  switch (read.kind) {
    case 'none':
      return {kind: 'none'};
    case 'weekUnknown':
      return {kind: 'weekUnknown'};
    case 'couldNotCheck':
      return {kind: 'couldNotCheck', reason: read.reason};
    case 'found':
      return {
        figure: summaryFigureOf(read.cost),
        kind: 'found',
        startMs: read.reset.startMs,
      };
  }
}

/** What a refresh reads; injected so tests need no real state. */
export interface RefreshSeams extends StampSeams {
  /** The session's bead, from the sessions index (chain-walk.ts sessionBeadOf). */
  findBead?: (
    sessionId: string,
    env: EnvLike,
  ) => ReturnType<typeof sessionBeadOf>;
  findTranscript?: (sessionId: string, env: EnvLike) => TranscriptLookup;
  readChainCost?: (input: ReadChainCostInput) => Promise<ChainCostRead>;
  statFile?: (path: string) => {mtimeMs: number; size: number};
  subagentPaths?: (mainPath: string) => string[];
  /** The zone whose midnight starts today; the Mac's own when absent. */
  timeZone?: string;
}

function transcriptOf(
  sessionId: string,
  env: EnvLike,
  seams: RefreshSeams,
): SummaryTranscript {
  try {
    const found = (seams.findTranscript ?? findTranscript)(sessionId, env);
    if (found.status === 'failed') {
      return {
        kind: 'unknown',
        reason: `its transcript could not be looked for: ${found.error}`,
      };
    }
    if (found.status === 'not-found') {
      return {
        kind: 'unknown',
        reason: `no transcript of session ${sessionId} under ${found.searched}`,
      };
    }
    const main = (seams.statFile ?? realStat)(found.path);
    return {
      kind: 'read',
      mtimeMs: main.mtimeMs,
      path: found.path,
      size: main.size,
      stamp: transcriptStampOf(found.path, seams),
    };
  } catch (error) {
    return {kind: 'unknown', reason: errorText(error)};
  }
}

export type RefreshResult =
  /** Something threw: nothing was written. */
  | {kind: 'failed'; reason: string}
  /** Another refresh holds the lock: nothing was written. */
  | {kind: 'locked'; path: string}
  | {kind: 'written'; path: string; summary: ChainCostSummary};

type LockTaken = {kind: 'held'} | {kind: 'taken'; release: () => void};

/** E6's lock: exclusive create; an abandoned one (older than the limit) is taken over. */
function takeLock(lockPath: string, nowMs: number): LockTaken {
  const create = (): boolean => {
    try {
      closeSync(openSync(lockPath, 'wx'));
      return true;
    } catch (error) {
      if (isRecord(error) && error.code === 'EEXIST') return false;
      throw error;
    }
  };
  const release = (): void => {
    try {
      unlinkSync(lockPath);
    } catch {
      // Already gone: an abandoned-lock takeover by another refresh.
    }
  };
  if (create()) return {kind: 'taken', release};
  let ageMs: number;
  try {
    ageMs = nowMs - statSync(lockPath).mtimeMs;
  } catch {
    // It went away between the two calls: one more try.
    return create() ? {kind: 'taken', release} : {kind: 'held'};
  }
  if (ageMs <= SUMMARY_LOCK_STALE_MS) return {kind: 'held'};
  release();
  return create() ? {kind: 'taken', release} : {kind: 'held'};
}

/** Writes `summary` to `path` through a temporary file and a rename. */
function writeAtomically(path: string, summary: ChainCostSummary): void {
  const temp = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    writeFileSync(temp, `${JSON.stringify(summary)}\n`);
    renameSync(temp, path);
  } catch (error) {
    try {
      unlinkSync(temp);
    } catch {
      // Never written, or already renamed.
    }
    throw error;
  }
}

/**
 * Computes and writes one session's summary (E6), for dispatch 5's refresher.
 * Finds the session's bead, prices its chain (readChainCost, the running
 * session's walk), and writes the file atomically while holding the lock.
 * Returns at once, writing nothing, when the lock is held. Never throws.
 */
export async function refreshChainCostSummary(input: {
  env: EnvLike;
  nowMs: number;
  /** Tests only. */
  seams?: RefreshSeams;
  sessionId: string;
}): Promise<RefreshResult> {
  const {env, nowMs, sessionId} = input;
  const seams = input.seams ?? {};
  try {
    const path = chainCostSummaryPath(env, sessionId);
    if (path == null) {
      return {
        kind: 'failed',
        reason: `the session id ${JSON.stringify(sessionId)} is not a safe file name`,
      };
    }
    mkdirSync(chainCostSummaryDir(env), {recursive: true});
    const lock = takeLock(`${path.slice(0, -'.json'.length)}.lock`, nowMs);
    if (lock.kind === 'held') return {kind: 'locked', path};
    try {
      const day = localDayOf(nowMs, seams.timeZone);
      // Taken before pricing: a change during it starts the next refresh.
      const transcript = transcriptOf(sessionId, env, seams);
      const base: SummaryBase = {
        computedAt: new Date(nowMs).toISOString(),
        computedAtMs: nowMs,
        dayKey: day.dayKey,
        dayStartMs: day.startMs,
        schema: CHAIN_COST_SUMMARY_SCHEMA,
        sessionId,
        transcript,
      };
      const bead = (seams.findBead ?? sessionBeadOf)(sessionId, env);
      let summary: ChainCostSummary;
      if (bead.kind === 'none') {
        summary = {...base, kind: 'untracked', reason: bead.reason};
      } else if (bead.kind === 'failed') {
        summary = {...base, kind: 'unknown', reason: bead.reason};
      } else {
        const read = await (seams.readChainCost ?? readChainCost)({
          beadId: bead.beadId,
          cwd: process.cwd(),
          env,
          nowMs,
          startIsRunningSession: true,
          ...(seams.timeZone == null ? {} : {timeZone: seams.timeZone}),
        });
        summary = {
          ...base,
          beadId: bead.beadId,
          chain: read.chain,
          figures: {
            sinceReset: resetFigureOf(read.sinceReset),
            sinceStart: summaryFigureOf(read.sinceStart),
            today: summaryFigureOf(read.today),
            week: summaryFigureOf(read.week),
          },
          kind: 'chain',
          week:
            read.week.kind === 'unknown'
              ? null
              : {
                  resetMs: read.week.window.resetMs,
                  startMs: read.week.window.startMs,
                },
        };
      }
      writeAtomically(path, summary);
      return {kind: 'written', path, summary};
    } finally {
      lock.release();
    }
  } catch (error) {
    return {kind: 'failed', reason: errorText(error)};
  }
}
