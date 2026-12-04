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
 * FOUR WINDOWS IN ONE READ (home-base-z2ynt.5 E1): since the chain's start
 * (each member's whole life, start null), this week, since a mid-week reset
 * (only when one was found) and today (from local midnight, localDayOf). The
 * cache holds one entry per (member, window start), so a new day or a new week
 * re-reads only the members with a file changed since that start.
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
import type {MessageLogRead} from './message-log';
import type {EnvLike} from './paths';

import {statSync} from 'fs';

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
  chainCostFilesKey,
  fileMemberCostCache,
  type FileStat,
  type MemberCostCache,
} from './chain-cost-cache';
import {chainCostCacheDir} from './chain-cost-summary-read';
import {
  realChainWalkReaders,
  registryChainNames,
  walkChain,
} from './chain-walk';
import {findTranscript} from './facts';
import {readMessageLog} from './message-log';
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

/** Today (home-base-z2ynt.5 E1): from local midnight of now. */
export interface DayWindow {
  /** The local date, YYYY-MM-DD. */
  dayKey: string;
  /** Local midnight, epoch ms. */
  startMs: number;
}

export type TodayChainCost = WindowChainCost<DayWindow>;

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
  /** A usage file exists and could not be read, or the look threw. Never "none". */
  | {kind: 'couldNotCheck'; reason: string}
  /**
   * home-base-z2ynt.5 E6b: the week is unknown, so no reset was looked for.
   * Shown nowhere: the week's own figure already says UNKNOWN, with `reason`.
   */
  | {kind: 'weekUnknown'; reason: string};

/** When the chain began (E2): the first dated line of its first session's message log. */
export type ChainStartRead =
  | {at: string; kind: 'known'}
  | {kind: 'unknown'; reason: string};

/** The running session's place in its chain, counting from 1, from the walk. */
export type ChainIndexRead =
  | {
      /** True for the chain's first session (no handoff or compaction yet). */
      first: boolean;
      index: number;
      kind: 'known';
    }
  | {kind: 'unknown'; reason: string};

/** The chain itself, from the one walk (E2, E6). */
export interface ChainFacts {
  /** The start bead's place: its handoff number plus 1. */
  index: ChainIndexRead;
  /** The chain's name (`Scorpio`), null when it has none or the walk failed. */
  name: null | string;
  start: ChainStartRead;
}

/** The four windows (E1). */
export interface ChainCostWindows {
  sinceReset: SinceResetCost;
  /** Since the chain's start: every member's whole life. */
  sinceStart: AllTimeChainCost;
  today: TodayChainCost;
  week: ChainCost;
}

/** What `readChainCost` returns: the four windows and the chain's facts. */
export interface ChainCostRead extends ChainCostWindows {
  chain: ChainFacts;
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

/**
 * The cache's directory: <threads state dir>/chain-cost (D7). Defined in
 * chain-cost-summary-read.ts, the statusline's light reader, so the two never
 * disagree (home-base-z2ynt.6).
 */
export {chainCostCacheDir};

/**
 * The real readers. One cache directory for every window: an entry per
 * (member, window start), so `--all-time` adds its entry beside the footer's
 * and never replaces them (E1).
 */
export function realChainCostReaders(env: EnvLike): ChainCostReaders {
  return {
    cache: fileMemberCostCache(chainCostCacheDir(env)),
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
const TODAY_WORDS = 'today';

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
  // D4: a record is written at or after its own timestamp, so no file
  // modified before a window's start can hold a request inside it.
  const skip = (startMs: null | number): boolean =>
    startMs != null && newestMs < startMs;
  // D7, E1: one cache entry per (member, window start). A window whose entry
  // matches the member's files is not priced again; any cache problem is a
  // miss. So a new day or week reads only a member changed since its start.
  const filesKey = chainCostFilesKey(files, stats);
  const cached =
    readers.cache?.read(
      sessionId,
      filesKey,
      windows.map((window) => window.startMs),
    ) ?? [];
  const costs: (MemberWeekCost | null)[] = windows.map((window, index) =>
    skip(window.startMs) ? nothingUnread() : (cached[index] ?? null),
  );
  const missed = windows.flatMap((window, index) =>
    costs[index] == null ? [{index, window}] : [],
  );
  if (missed.length > 0) {
    let priced: WindowedTranscriptCost[];
    try {
      priced = await readers.price(
        mainPath,
        missed.map(({window}) => window.startMs),
      );
    } catch (error) {
      const cost = unknown(
        `its transcripts could not be read: ${message(error)}`,
      );
      return windows.map(() => cost);
    }
    const written: {cost: MemberWeekCost; startMs: null | number}[] = [];
    missed.forEach(({index, window}, at) => {
      const one = priced[at];
      const cost =
        one == null
          ? unknown(`its transcripts were not priced for ${window.words}`)
          : costOfPriced(one, window.words);
      costs[index] = cost;
      if (one != null) written.push({cost, startMs: window.startMs});
    });
    readers.cache?.write(sessionId, filesKey, written);
  }
  return costs.map(
    (cost, index) =>
      cost ??
      unknown(
        `its transcripts were not priced for ${windows[index]?.words ?? 'this window'}`,
      ),
  );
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

/** Every window unknown for one reason (the reset left out: the week says it). */
function allUnknown(reason: string): ChainCostWindows {
  const cost = {kind: 'unknown' as const, reason};
  return {
    sinceReset: {kind: 'weekUnknown', reason},
    sinceStart: cost,
    today: cost,
    week: cost,
  };
}

/** Every figure and fact unknown for one reason: what a throw becomes. */
export function unknownChainCostRead(reason: string): ChainCostRead {
  return {
    ...allUnknown(reason),
    chain: {
      index: {kind: 'unknown', reason},
      name: null,
      start: {kind: 'unknown', reason},
    },
  };
}

/**
 * E1: today, from local midnight of `nowMs` in `timeZone` (the Mac's own when
 * absent). Midnight is found from the zone's own offset at that hour, so a day
 * that changes to or from daylight time starts at its real midnight.
 */
export function localDayOf(nowMs: number, timeZone?: string): DayWindow {
  const format = new Intl.DateTimeFormat('en-US', {
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23',
    minute: '2-digit',
    month: '2-digit',
    second: '2-digit',
    timeZone,
    year: 'numeric',
  });
  const partsOf = (ms: number): Record<string, number> =>
    Object.fromEntries(
      format
        .formatToParts(new Date(ms))
        .filter((part) => part.type !== 'literal')
        .map((part) => [part.type, Number(part.value)]),
    );
  /** The zone's offset from UTC at `ms`: its wall clock read as UTC, minus `ms`. */
  const offsetAt = (ms: number): number => {
    const p = partsOf(ms);
    const wall = Date.UTC(
      p.year ?? 0,
      (p.month ?? 1) - 1,
      p.day ?? 1,
      p.hour ?? 0,
      p.minute ?? 0,
      p.second ?? 0,
    );
    return wall - (ms - (((ms % 1000) + 1000) % 1000));
  };
  const today = partsOf(nowMs);
  const wallMidnight = Date.UTC(
    today.year ?? 0,
    (today.month ?? 1) - 1,
    today.day ?? 1,
  );
  // The offset at midnight can differ from the offset now (a daylight-time
  // change in between), so it is read again at the first guess.
  const guess = wallMidnight - offsetAt(nowMs);
  const startMs = wallMidnight - offsetAt(guess);
  const pad = (value: number | undefined, width: number): string =>
    String(value ?? 0).padStart(width, '0');
  return {
    dayKey: `${pad(today.year, 4)}-${pad(today.month, 2)}-${pad(today.day, 2)}`,
    startMs,
  };
}

/**
 * The walked chain's cost in the four windows (E1): since its start, this
 * week, since a mid-week reset when one was found, and today, each member's
 * files read at most once for all of them (D11). A failed week leaves the
 * week unknown and the reset not looked for (E6b); the other two are measured.
 */
export async function measureChainCosts(input: {
  day: DayWindow;
  readers: ChainCostReaders;
  reset: MidWeekResetRead;
  walk: ChainWalk;
  week: WeekRead;
}): Promise<ChainCostWindows> {
  const {day, readers, reset, walk, week} = input;
  const windows: MeasuredWindow[] = [
    {startMs: null, words: ALL_TIME_WORDS},
    {startMs: day.startMs, words: TODAY_WORDS},
  ];
  const weekIndex =
    week.kind === 'ok'
      ? windows.push({startMs: week.startMs, words: WEEK_WORDS}) - 1
      : null;
  const resetIndex =
    week.kind === 'ok' && reset.kind === 'found'
      ? windows.push({startMs: reset.reset.startMs, words: SINCE_RESET_WORDS}) -
        1
      : null;
  const measured =
    walk.kind === 'failed'
      ? null
      : await measureMembers(walk, windows, readers);
  const total = <W>(index: number, window: W): WindowChainCost<W> =>
    walk.kind === 'failed' || measured == null
      ? walkUnknown(walk.kind === 'failed' ? walk.reason : 'not walked')
      : totalOf(walk, measured, index, window);
  const weekCost: ChainCost =
    week.kind === 'failed' || weekIndex == null
      ? {
          kind: 'unknown',
          reason: week.kind === 'failed' ? week.reason : 'not measured',
        }
      : total(weekIndex, weekBoundsOf(week));
  let sinceReset: SinceResetCost;
  if (week.kind === 'failed') {
    sinceReset = {kind: 'weekUnknown', reason: week.reason};
  } else if (reset.kind === 'unknown') {
    sinceReset = {kind: 'couldNotCheck', reason: reset.reason};
  } else if (reset.kind === 'none') {
    sinceReset = {kind: 'none', missing: reset.missing, used: reset.used};
  } else {
    sinceReset = {
      cost:
        resetIndex == null
          ? {kind: 'unknown', reason: 'not measured'}
          : total(resetIndex, reset.reset),
      kind: 'found',
      missing: reset.missing,
      reset: reset.reset,
      used: reset.used,
    };
  }
  return {
    sinceReset,
    sinceStart: total(0, {kind: 'allTime'}),
    today: total(1, day),
    week: weekCost,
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
  /** Tests: a session's message log, for the chain's start (E2); the real log when absent. */
  readLog?: (sessionId: string) => MessageLogRead;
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
  /** Tests: the zone whose midnight starts today (E1); the Mac's own when absent. */
  timeZone?: string;
}

/** A member's first and newest dated message-log line, as `thread chain` prints them (E2). */
export interface MemberLogDates {
  lastActiveAt: null | string;
  /** Why the dates are unknown; null when they were read. */
  problem: null | string;
  startedAt: null | string;
}

/** The one reading of a member's log dates: `thread chain`'s Started and the chain's start. */
export function memberLogDates(
  member: Pick<ChainMember, 'sessionId' | 'sessionIdProblem'>,
  readLog: (sessionId: string) => MessageLogRead,
): MemberLogDates {
  if (member.sessionId == null) {
    return {
      lastActiveAt: null,
      problem: member.sessionIdProblem ?? 'it has no session id',
      startedAt: null,
    };
  }
  const log = readLog(member.sessionId);
  if (log.kind !== 'read') {
    return {
      lastActiveAt: null,
      problem:
        log.kind === 'missing'
          ? `no message log at ${log.path}`
          : `its message log could not be read: ${log.error}`,
      startedAt: null,
    };
  }
  const dated = log.lines
    .map((line) => line.at)
    .filter((at): at is string => at != null)
    .sort();
  return {
    lastActiveAt: dated.at(-1) ?? null,
    problem: dated.length === 0 ? 'no line of its message log is dated' : null,
    startedAt: dated[0] ?? null,
  };
}

/** The chain's name, the start bead's place and the chain's start, from the walk. */
export function chainFactsOf(
  walk: ChainWalk,
  readLog: (sessionId: string) => MessageLogRead,
): ChainFacts {
  if (walk.kind === 'failed') {
    const reason = `the chain could not be read: ${walk.reason}`;
    return {
      index: {kind: 'unknown', reason},
      name: null,
      start: {kind: 'unknown', reason},
    };
  }
  const startMember = walk.members[walk.startIndex];
  const number = startMember?.handoffNumber ?? null;
  const index: ChainIndexRead =
    number == null
      ? {kind: 'unknown', reason: 'the walk holds no start bead'}
      : number.kind === 'known'
        ? {first: number.number === 0, index: number.number + 1, kind: 'known'}
        : {kind: 'unknown', reason: number.reason};
  const first = walk.members[0];
  let start: ChainStartRead;
  if (walk.root == null || first == null) {
    start = {
      kind: 'unknown',
      reason: `the chain's first session could not be reached: ${walk.kind === 'incomplete' ? walk.problems.join('; ') : 'no members'}`,
    };
  } else {
    const dates = memberLogDates(first, readLog);
    start =
      dates.startedAt == null
        ? {
            kind: 'unknown',
            reason: `${first.name}: ${dates.problem ?? 'its start is not dated'}`,
          }
        : {at: dates.startedAt, kind: 'known'};
  }
  return {index, name: walk.chainName, start};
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
    let reset: MidWeekResetRead;
    if (week.kind === 'failed') {
      reset = {kind: 'unknown', reason: week.reason};
    } else {
      try {
        reset = (input.readReset ?? usage.readReset)(weekBoundsOf(week));
      } catch (error) {
        reset = {
          kind: 'unknown',
          reason: `looking for a mid-week reset threw: ${message(error)}`,
        };
      }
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
    const windows = await measureChainCosts({
      day: localDayOf(nowMs, input.timeZone),
      readers: input.costReaders ?? realChainCostReaders(input.env),
      reset,
      walk,
      week,
    });
    let chain: ChainFacts;
    try {
      chain = chainFactsOf(
        walk,
        input.readLog ?? ((sessionId) => readMessageLog(sessionId, input.env)),
      );
    } catch (error) {
      const reason = `reading the chain's start threw: ${message(error)}`;
      chain = {
        index: {kind: 'unknown', reason},
        name: walk.kind === 'failed' ? null : walk.chainName,
        start: {kind: 'unknown', reason},
      };
    }
    return {...windows, chain};
  } catch (error) {
    return unknownChainCostRead(
      `measuring the chain's cost threw: ${message(error)}`,
    );
  }
}
