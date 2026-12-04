/**
 * What one handoff chain has cost since the current weekly usage window
 * began, at API list price, subagents included (home-base-6xvia.1). Justin,
 * 2026-12-03: "a utility that calculates what the cost has been of all the
 * sessions in this chain since ... the Claude usage reset moment", in dollars,
 * with the reset found "programmatically" rather than hard-coded.
 *
 * Also (home-base-6xvia.3): the chain's dollars since a mid-week usage reset,
 * when the week had one (D11), and across all time (D10). Justin, the same
 * day: "if there was a reset, how much usage has been used since the reset",
 * and "the total cost of the chain".
 *
 * Read by `thread chain --cost` (chain-command.ts) and by the status block's
 * footer (home-base-6xvia.2), through `readChainCost`.
 *
 * THE WEEK (D2) is claude-usage-week.ts's resolveWeek over live.json and
 * samples.jsonl: the same week `claude-usage projects` reports. THE RESET
 * (D11) is that file's findMidWeekReset over samples.jsonl and the
 * statusline history; samples.jsonl is read once for both.
 *
 * THE CHAIN (D3) is chain-walk.ts's walkChain from a session bead: handoff
 * links both ways, compactions inside one session, never spawn links.
 *
 * THE DOLLARS (D4), per member, for every window at once (D11: one read of
 * its files prices the week and the time since the reset):
 *   - no usable `sid:` label: unknown, with chain-walk's reason;
 *   - its transcript not found or not readable: unknown, with the reason;
 *   - no file of it (main or subagent transcript) modified at or after a
 *     window's start: nothing in that window. When that holds for every
 *     window, its files are not read. A record is written at or after its own
 *     timestamp, so such a file holds no request in the window (claude-usage
 *     projects' onlyChangedSince rule);
 *   - otherwise session-cost.ts's estimateTranscriptCostWindows: each request
 *     once across main and subagents, priced per model, input, output, cache
 *     reads and both cache-write lifetimes apart, for each window's start.
 * A model with no list price, an undated request, a member that could not be
 * measured and an incomplete walk each make the total "at least", with the
 * reason named. All time (D10) has no start: every request counts, dated or
 * not, and no week is read.
 *
 * CRITICAL RULE 7. A week or chain that cannot be read is `unknown` with the
 * reason, never $0; a reset that could not be looked for is `couldNotCheck`,
 * never "no reset". `readChainCost` never throws: anything thrown becomes
 * `unknown` with the error's message.
 */

import type {WindowedTranscriptCost} from '../session-cost';
import type {
  ChainBeadLookup,
  ChainMember,
  ChainWalk,
  ChainWalkReaders,
} from './chain-walk';
import type {TranscriptLookup} from './facts';
import type {EnvLike} from './paths';

import {statSync} from 'fs';
import {join} from 'path';

import {
  readLive,
  readStatuslineHistory,
  storePaths,
} from '../claude-usage-live';
import {
  readSamples,
  samplesPath,
  type SamplesRead,
} from '../claude-usage-samples';
import {
  findMidWeekReset,
  type MidWeekReset,
  type MidWeekResetRead,
  type ResetSourcesChecked,
  resolveWeek,
  type WeekBounds,
  type WeekRead,
} from '../claude-usage-week';
import {
  estimateTranscriptCostWindows,
  subagentTranscriptPaths,
} from '../session-cost';
import {
  chainCostCacheKey,
  fileMemberCostCache,
  type FileStat,
  type MemberCostCache,
} from './chain-cost-cache';
import {
  realChainWalkReaders,
  registryChainNames,
  walkChain,
} from './chain-walk';
import {findTranscript} from './facts';
import {threadsStateDir} from './paths';
import {handedOffByLabels} from './session-bead';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** One model's share, inside the window. */
export interface ModelWeekCost {
  model: string;
  /** The dollars of every part of this model that has a price. */
  pricedUsd: number;
  /** Requests with a part on this model (an advisor call counts on both of its models). */
  requests: number;
  /** Why some of it has no price; null when all of it has one. */
  unknownReason: null | string;
  /** Null when some part of it has no list price; `pricedUsd` is then a lower bound. */
  usd: null | number;
}

/** One member of the chain, inside one window (the week, the time since a reset, or all time). */
export type MemberWeekCost =
  | {
      byModel: ModelWeekCost[];
      /** Its transcript files: the main one and each subagent's. */
      files: number;
      kind: 'counted';
      /** Why `usd` is only a lower bound; empty when it is the whole figure. */
      lowerBoundReasons: string[];
      /** Requests in the window, each once across its files. */
      requests: number;
      undatedRequests: number;
      /** Lines that looked like a request but were not JSON (a live session's torn last line). */
      unparseableLines: number;
      /** The dollars of its priced requests in the window. */
      usd: number;
    }
  /** `read: false` when no file of it changed since the start, so none was read. */
  | {kind: 'nothing'; read: boolean}
  | {kind: 'unknown'; reason: string};

export interface ChainMemberCost {
  beadId: string;
  cost: MemberWeekCost;
  /** Its mark, `[Scorpio-12]` (chain-walk.ts). */
  name: string;
  sessionId: null | string;
}

interface ChainCostParts<W> {
  /** Highest dollars first. */
  byModel: ModelWeekCost[];
  chainName: null | string;
  /** Oldest first, one per member of the walk. */
  members: ChainMemberCost[];
  /** Members with at least one request in the window. */
  sessionsCounted: number;
  /** Members the walk read. */
  sessionsInChain: number;
  /** The priced dollars of every counted member: a lower bound when `kind` is `atLeast`. */
  usd: number;
  /** The window measured. */
  window: W;
}

/** A chain's cost in one window, whose description is `W`. */
export type WindowChainCost<W> =
  | ({kind: 'known'} & ChainCostParts<W>)
  | ({
      kind: 'atLeast';
      /** Each in words, naming the member or the walk problem. */
      reasons: string[];
    } & ChainCostParts<W>)
  | {kind: 'unknown'; reason: string};

/** This usage week: the window is the week, and which file named its reset. */
export type ChainCost = WindowChainCost<WeekBounds>;

/** Since a mid-week reset: the window is the reset's bracket, from its earlier end. */
export type SinceResetChainCost = WindowChainCost<MidWeekReset>;

export interface AllTimeWindow {
  kind: 'allTime';
}

/** Across all time (D10): every request of every member, whatever its date. */
export type AllTimeChainCost = WindowChainCost<AllTimeWindow>;

/** The time since a mid-week reset (D11). */
export type SinceResetCost =
  /** A reset was found: the chain's cost from its bracket's earlier end. */
  | ({
      cost: SinceResetChainCost;
      kind: 'found';
      reset: MidWeekReset;
    } & ResetSourcesChecked)
  /** The readings were checked and hold no mid-week reset. */
  | ({kind: 'none'} & ResetSourcesChecked)
  /** The reset could not be looked for: a source could not be read, or the week is unknown. Never "none". */
  | {kind: 'couldNotCheck'; reason: string};

/** What `readChainCost` returns: this week, and the time since a mid-week reset. */
export interface ChainCostRead {
  sinceReset: SinceResetCost;
  week: ChainCost;
}

/** What the measurement reads; injected, so tests need no real state. */
export interface ChainCostReaders {
  /** D7's per-member cache (chain-cost-cache.ts); null: every member is read. */
  cache: MemberCostCache | null;
  findTranscript: (sessionId: string) => TranscriptLookup;
  /**
   * session-cost.ts's estimateTranscriptCostWindows: ONE read of a member's
   * files, priced for each start in order (null: all time). Throws when a file
   * cannot be read.
   */
  price: (
    mainPath: string,
    starts: readonly (null | number)[],
  ) => Promise<WindowedTranscriptCost[]>;
  /** A file's size and modification time; throws when it cannot be read. */
  statFile: (path: string) => FileStat;
  /** The subagent transcripts beside a main transcript; throws when they cannot be listed. */
  subagentPaths: (mainPath: string) => string[];
}

/** The cache's directory: <threads state dir>/chain-cost (D7). */
export function chainCostCacheDir(env: EnvLike): string {
  return join(threadsStateDir(env), 'chain-cost');
}

/**
 * The real readers. All time keeps its own cache directory, so running
 * `--all-time` never replaces the entries the status block's footer reads.
 */
export function realChainCostReaders(
  env: EnvLike,
  options: {allTime?: boolean} = {},
): ChainCostReaders {
  const dir = chainCostCacheDir(env);
  return {
    cache: fileMemberCostCache(
      options.allTime === true ? join(dir, 'all-time') : dir,
    ),
    findTranscript: (sessionId) => findTranscript(sessionId, env),
    price: (mainPath, starts) =>
      estimateTranscriptCostWindows(mainPath, starts),
    statFile: (path) => {
      const stat = statSync(path);
      return {mtimeMs: stat.mtimeMs, size: stat.size};
    },
    subagentPaths: subagentTranscriptPaths,
  };
}

// ---------------------------------------------------------------------------
// The measurement
// ---------------------------------------------------------------------------

/** A window measured in the one read of each member. */
interface MeasuredWindow {
  /** Null: all time. */
  startMs: null | number;
  /** The window as a noun phrase, for a reason: "this week". */
  words: string;
}

const WEEK_WORDS = 'this week';
const SINCE_RESET_WORDS = 'the time since the mid-week reset';
const ALL_TIME_WORDS = 'all time';

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** `$12.34`: the one spelling of a chain cost, for the command and the footer. */
export function chainCostUsdText(usd: number): string {
  return `$${usd.toFixed(2)}`;
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

function unknown(reason: string): MemberWeekCost {
  return {kind: 'unknown', reason};
}

function nothingUnread(): MemberWeekCost {
  return {kind: 'nothing', read: false};
}

/** A member's cost in one window from its priced transcripts. */
function costOfPriced(
  priced: WindowedTranscriptCost,
  words: string,
): MemberWeekCost {
  const {estimate, undatedRequests} = priced;
  if (estimate.requests === 0) {
    return undatedRequests > 0
      ? unknown(
          `${plural(undatedRequests, 'request carries', 'requests carry')} no timestamp, so whether any is in ${words} is unknown`,
        )
      : {kind: 'nothing', read: true};
  }
  const byModel = Object.entries(estimate.byModel).map(
    ([model, cost]): ModelWeekCost => ({
      model,
      // estimateCost drops a model's dollars once any part of it has no
      // price, keeping only the session's priced total: a model with no list
      // price has no priced part, and one that ran partly in an unpriced fast
      // mode shows 0 here, a lower bound (the total keeps its priced part).
      pricedUsd: cost.usd ?? 0,
      requests: priced.requestsByModel[model] ?? 0,
      unknownReason: cost.unknownReason,
      usd: cost.usd,
    }),
  );
  const lowerBoundReasons: string[] = [];
  if (estimate.usd == null) {
    const why = byModel
      .filter((row) => row.usd == null)
      .map((row) => row.unknownReason ?? `no list price for ${row.model}`);
    lowerBoundReasons.push(
      `${plural(estimate.unpricedParts, 'part has', 'parts have')} no list price (${why.join('; ')}), so only the priced part, ${chainCostUsdText(estimate.pricedUsd)}, is counted`,
    );
  }
  if (undatedRequests > 0) {
    lowerBoundReasons.push(
      `${plural(undatedRequests, 'request carries', 'requests carry')} no timestamp and could not be placed in or out of ${words}, so none is counted`,
    );
  }
  return {
    byModel,
    files: priced.files.length,
    kind: 'counted',
    lowerBoundReasons,
    requests: estimate.requests,
    undatedRequests,
    unparseableLines: priced.unparseableLines,
    usd: estimate.pricedUsd,
  };
}

interface MemberFiles {
  files: string[];
  mainPath: string;
  sessionId: string;
  stats: FileStat[];
}

/** A member's transcript files and their stats, or why it cannot be measured. */
function memberFiles(
  member: ChainMember,
  readers: ChainCostReaders,
): MemberFiles | MemberWeekCost {
  const {sessionId} = member;
  if (sessionId == null) {
    return unknown(
      member.sessionIdProblem ?? `${member.beadId} has no session id`,
    );
  }
  const found = readers.findTranscript(sessionId);
  if (found.status === 'failed') {
    return unknown(`its transcript could not be looked for: ${found.error}`);
  }
  if (found.status === 'not-found') {
    return unknown(
      `no transcript of session ${sessionId} under ${found.searched}`,
    );
  }
  let files: string[];
  try {
    files = [found.path, ...readers.subagentPaths(found.path)];
  } catch (error) {
    return unknown(
      `its subagent transcripts could not be listed: ${message(error)}`,
    );
  }
  const stats: FileStat[] = [];
  for (const file of files) {
    try {
      stats.push(readers.statFile(file));
    } catch (error) {
      return unknown(`${file} could not be read: ${message(error)}`);
    }
  }
  return {files, mainPath: found.path, sessionId, stats};
}

/** One member's cost in each window, in order, from at most one read of its files. */
async function measureMember(
  member: ChainMember,
  windows: readonly MeasuredWindow[],
  readers: ChainCostReaders,
): Promise<MemberWeekCost[]> {
  const located = memberFiles(member, readers);
  if ('kind' in located) return windows.map(() => located);
  const {files, mainPath, sessionId, stats} = located;
  const newestMs = Math.max(
    Number.NEGATIVE_INFINITY,
    ...stats.map((stat) => stat.mtimeMs),
  );
  const starts = windows.map((window) => window.startMs);
  // D4: a record is written at or after its own timestamp, so no file
  // modified before a window's start can hold a request inside it.
  const skip = (startMs: null | number): boolean =>
    startMs != null && newestMs < startMs;
  if (starts.every(skip)) return starts.map(nothingUnread);

  // D7: a member none of whose files changed since its last measurement of
  // these windows is not read again. Any cache problem is a miss.
  const key = chainCostCacheKey(starts, files, stats);
  const cached = readers.cache?.read(sessionId, key) ?? null;
  if (cached?.length === windows.length) return cached;
  let priced: WindowedTranscriptCost[];
  try {
    priced = await readers.price(mainPath, starts);
  } catch (error) {
    const cost = unknown(
      `its transcripts could not be read: ${message(error)}`,
    );
    return windows.map(() => cost);
  }
  const costs = windows.map((window, index): MemberWeekCost => {
    if (skip(window.startMs)) return nothingUnread();
    const one = priced[index];
    return one == null
      ? unknown(`its transcripts were not priced for ${window.words}`)
      : costOfPriced(one, window.words);
  });
  readers.cache?.write(sessionId, key, costs);
  return costs;
}

interface MeasuredMember {
  /** One per window, in order. */
  costs: MemberWeekCost[];
  member: ChainMember;
}

/** Every member of the walk, measured in every window, one read each. */
async function measureMembers(
  walk: Exclude<ChainWalk, {kind: 'failed'}>,
  windows: readonly MeasuredWindow[],
  readers: ChainCostReaders,
): Promise<MeasuredMember[]> {
  return await Promise.all(
    walk.members.map(async (member): Promise<MeasuredMember> => {
      try {
        return {costs: await measureMember(member, windows, readers), member};
      } catch (error) {
        const cost = unknown(`measuring it threw: ${message(error)}`);
        return {costs: windows.map(() => cost), member};
      }
    }),
  );
}

function addModelRows(
  into: Map<string, ModelWeekCost>,
  rows: readonly ModelWeekCost[],
): void {
  for (const row of rows) {
    const seen = into.get(row.model);
    if (seen == null) {
      into.set(row.model, {...row});
      continue;
    }
    seen.pricedUsd += row.pricedUsd;
    seen.requests += row.requests;
    seen.usd = seen.usd == null || row.usd == null ? null : seen.usd + row.usd;
    seen.unknownReason ??= row.unknownReason;
  }
}

/** The chain's total in the window at `index`. */
function totalOf<W>(
  walk: Exclude<ChainWalk, {kind: 'failed'}>,
  measured: readonly MeasuredMember[],
  index: number,
  window: W,
): WindowChainCost<W> {
  const members = measured.map(
    ({costs, member}): ChainMemberCost => ({
      beadId: member.beadId,
      cost: costs[index] ?? unknown('this window was not measured'),
      name: member.name,
      sessionId: member.sessionId,
    }),
  );
  const reasons: string[] = [];
  if (walk.kind === 'incomplete') {
    for (const problem of walk.problems) {
      reasons.push(`the chain is incomplete: ${problem}`);
    }
  }
  const models = new Map<string, ModelWeekCost>();
  let usd = 0;
  let sessionsCounted = 0;
  for (const {cost, name} of members) {
    if (cost.kind === 'unknown') {
      reasons.push(`${name} is not counted: ${cost.reason}`);
      continue;
    }
    if (cost.kind !== 'counted') continue;
    sessionsCounted += 1;
    usd += cost.usd;
    addModelRows(models, cost.byModel);
    for (const reason of cost.lowerBoundReasons) {
      reasons.push(`${name}: ${reason}`);
    }
  }
  const byModel = [...models.values()].sort((a, b) =>
    b.pricedUsd === a.pricedUsd
      ? a.model.localeCompare(b.model)
      : b.pricedUsd - a.pricedUsd,
  );
  const parts: ChainCostParts<W> = {
    byModel,
    chainName: walk.chainName,
    members,
    sessionsCounted,
    sessionsInChain: walk.members.length,
    usd,
    window,
  };
  return reasons.length === 0
    ? {kind: 'known', ...parts}
    : {kind: 'atLeast', reasons, ...parts};
}

function weekBoundsOf(week: WeekRead & {kind: 'ok'}): WeekBounds {
  const {kind: _ok, ...bounds} = week;
  return bounds;
}

function walkUnknown(reason: string): {kind: 'unknown'; reason: string} {
  return {kind: 'unknown', reason: `the chain could not be read: ${reason}`};
}

/**
 * The cost of the walked chain inside `week`. Pure over its readers; a reader
 * that throws makes that member unknown, never the whole figure.
 */
export async function measureChainCost(input: {
  readers: ChainCostReaders;
  walk: ChainWalk;
  week: WeekRead;
}): Promise<ChainCost> {
  const {readers, walk, week} = input;
  if (week.kind === 'failed') return {kind: 'unknown', reason: week.reason};
  if (walk.kind === 'failed') return walkUnknown(walk.reason);
  const measured = await measureMembers(
    walk,
    [{startMs: week.startMs, words: WEEK_WORDS}],
    readers,
  );
  return totalOf(walk, measured, 0, weekBoundsOf(week));
}

function unknownWeek(reason: string): ChainCostRead {
  return {
    sinceReset: {
      kind: 'couldNotCheck',
      reason: `the week is unknown, so a mid-week reset cannot be looked for: ${reason}`,
    },
    week: {kind: 'unknown', reason},
  };
}

/**
 * The walked chain's cost this week and, when the week had a mid-week reset,
 * since that reset: each member's files read once for both (D11).
 */
export async function measureChainCosts(input: {
  readers: ChainCostReaders;
  reset: MidWeekResetRead;
  walk: ChainWalk;
  week: WeekRead;
}): Promise<ChainCostRead> {
  const {readers, reset, walk, week} = input;
  if (week.kind === 'failed') return unknownWeek(week.reason);
  if (reset.kind === 'unknown') {
    return {
      sinceReset: {kind: 'couldNotCheck', reason: reset.reason},
      week: await measureChainCost({readers, walk, week}),
    };
  }
  if (reset.kind === 'none') {
    return {
      sinceReset: {kind: 'none', missing: reset.missing, used: reset.used},
      week: await measureChainCost({readers, walk, week}),
    };
  }
  const found = {
    kind: 'found' as const,
    missing: reset.missing,
    reset: reset.reset,
    used: reset.used,
  };
  if (walk.kind === 'failed') {
    const cost = walkUnknown(walk.reason);
    return {sinceReset: {...found, cost}, week: cost};
  }
  const measured = await measureMembers(
    walk,
    [
      {startMs: week.startMs, words: WEEK_WORDS},
      {startMs: reset.reset.startMs, words: SINCE_RESET_WORDS},
    ],
    readers,
  );
  return {
    sinceReset: {...found, cost: totalOf(walk, measured, 1, reset.reset)},
    week: totalOf(walk, measured, 0, weekBoundsOf(week)),
  };
}

/** The walked chain's cost across all time (D10): every request, no week read. */
export async function measureChainCostAllTime(input: {
  readers: ChainCostReaders;
  walk: ChainWalk;
}): Promise<AllTimeChainCost> {
  const {readers, walk} = input;
  if (walk.kind === 'failed') return walkUnknown(walk.reason);
  const measured = await measureMembers(
    walk,
    [{startMs: null, words: ALL_TIME_WORDS}],
    readers,
  );
  return totalOf(walk, measured, 0, {kind: 'allTime'});
}

// ---------------------------------------------------------------------------
// The entry point
// ---------------------------------------------------------------------------

/**
 * The week and the mid-week reset, from live.json, samples.jsonl and the
 * statusline history. Nothing is read until asked, and samples.jsonl is read
 * at most once for both.
 */
export function realUsageReaders(
  env: EnvLike,
  nowMs: number,
): {
  readReset: (week: WeekBounds) => MidWeekResetRead;
  readWeek: () => WeekRead;
} {
  let samples: null | SamplesRead = null;
  const samplesOnce = (): SamplesRead => {
    samples ??= readSamples(samplesPath(env));
    return samples;
  };
  return {
    readReset: (week) =>
      findMidWeekReset({
        history: readStatuslineHistory(storePaths(env).history),
        samples: samplesOnce(),
        week,
      }),
    readWeek: () =>
      resolveWeek(readLive(storePaths(env).live), samplesOnce(), nowMs),
  };
}

/** The current week, from the statusline store's live.json and the hourly samples.jsonl (D2). */
export function readCurrentWeek(env: EnvLike, nowMs: number): WeekRead {
  return realUsageReaders(env, nowMs).readWeek();
}

export interface ReadChainCostInput {
  /** Any session bead of the chain: the walk goes both ways from it. */
  beadId: string;
  /** Tests: the chain names, root to name; the registry when absent. */
  chainNameOfRoot?: (root: string) => null | string;
  /** Tests: the walk's readers; realChainWalkReaders when absent. */
  chainReaders?: ChainWalkReaders;
  /** Tests: the transcript readers; realChainCostReaders when absent. */
  costReaders?: ChainCostReaders;
  /** The directory whose beads workspace the walk falls back to. */
  cwd: string;
  env: EnvLike;
  /** Default: now. */
  nowMs?: number;
  /** Tests: the mid-week reset; samples.jsonl and the statusline history when absent. */
  readReset?: (week: WeekBounds) => MidWeekResetRead;
  /** Tests: the week; live.json and samples.jsonl when absent. */
  readWeek?: (nowMs: number) => WeekRead;
  /**
   * D7: `beadId` is the session running this command (the status block's
   * footer passes true). When that bead also carries no handoff mark
   * (session-bead.ts handedOffByLabels), the walk skips the reverse search
   * from it: a running session that has not handed off has no successor.
   */
  startIsRunningSession?: boolean;
}

/** The walk's readers with each bead read at most once, so the start's own read is reused. */
function readEachBeadOnce(readers: ChainWalkReaders): ChainWalkReaders {
  const reads = new Map<string, ChainBeadLookup>();
  return {
    findContinuing: readers.findContinuing,
    readBead: (beadId) => {
      const known = reads.get(beadId);
      if (known != null) return known;
      const read = readers.readBead(beadId);
      reads.set(beadId, read);
      return read;
    },
  };
}

/** Whether the start bead was read and carries no handoff mark (D7). */
function startHasNoHandoffMark(
  readers: ChainWalkReaders,
  beadId: string,
): boolean {
  try {
    const start = readers.readBead(beadId);
    return start.kind === 'found' && !handedOffByLabels(start.bead.labels);
  } catch {
    // Not knowing is no reason to skip: the walk searches as it always has.
    return false;
  }
}

/**
 * The whole read for one session bead: the week, the mid-week reset, the
 * chain walked from the bead, and each member's dollars this week and since
 * the reset, one read of its files for both. The one function the status
 * block's footer calls (home-base-6xvia.2). Never throws: anything thrown is
 * `unknown` with the error's message, and the reset `couldNotCheck`.
 */
export async function readChainCost(
  input: ReadChainCostInput,
): Promise<ChainCostRead> {
  try {
    const nowMs = input.nowMs ?? Date.now();
    const usage = realUsageReaders(input.env, nowMs);
    const week = input.readWeek?.(nowMs) ?? usage.readWeek();
    if (week.kind === 'failed') return unknownWeek(week.reason);
    let reset: MidWeekResetRead;
    try {
      reset = (input.readReset ?? usage.readReset)(weekBoundsOf(week));
    } catch (error) {
      reset = {
        kind: 'unknown',
        reason: `looking for a mid-week reset threw: ${message(error)}`,
      };
    }
    const baseReaders =
      input.chainReaders ??
      realChainWalkReaders({cwd: input.cwd, env: input.env});
    const running = input.startIsRunningSession === true;
    const readers = running ? readEachBeadOnce(baseReaders) : baseReaders;
    const walk = walkChain(input.beadId, readers, {
      chainNameOfRoot: input.chainNameOfRoot ?? registryChainNames(input.env),
      skipReverseSearchFromStart:
        running && startHasNoHandoffMark(readers, input.beadId),
    });
    return await measureChainCosts({
      readers: input.costReaders ?? realChainCostReaders(input.env),
      reset,
      walk,
      week,
    });
  } catch (error) {
    const reason = `measuring the chain's cost threw: ${message(error)}`;
    return {
      sinceReset: {kind: 'couldNotCheck', reason},
      week: {kind: 'unknown', reason},
    };
  }
}
