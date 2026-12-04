/**
 * The current weekly usage window: when it began and when it resets, read
 * from the statusline store's live.json or the hourly samples.jsonl, never
 * hard-coded (home-base-6xvia D2).
 *
 * Moved here unchanged from home-base `src/claude-usage/projects.ts`
 * (home-base-jm5kg.15) by home-base-6xvia.1, so the SDK's `thread chain
 * --cost` and the status block's footer read the same week as `claude-usage
 * projects`. One rule, one copy.
 *
 * Critical rule 7: a week with no known reset is a named failure, never a
 * week that starts at some default.
 */
import {
  type LiveRead,
  RESETS_AHEAD_SLACK_MS,
  SAME_WINDOW_TOLERANCE_MS,
  type StatuslineHistoryRead,
  WINDOW_LENGTH_MS,
} from './claude-usage-live';
import {type SamplesRead} from './claude-usage-samples';

export interface WeekBounds {
  /** When the newest usable reading was taken. */
  readingAt: string;
  /** The weekly percent that reading showed: the panel's figure, every device included. */
  readingPct: number;
  resetMs: number;
  /** Where the reading came from. */
  source: 'live.json' | 'samples.jsonl';
  startMs: number;
}

export type WeekRead =
  | ({kind: 'ok'} & WeekBounds)
  | {kind: 'failed'; reason: string};

interface Reading {
  at: string;
  pct: number;
  resetMs: number;
  source: WeekBounds['source'];
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function fromLive(read: LiveRead): Reading | string {
  if (read.kind === 'missing') return 'live.json does not exist';
  if (read.kind === 'failed') return read.reason;
  const window = read.state.seven_day;
  if (window == null) return 'live.json has no weekly reading';
  return {
    at: window.at,
    pct: window.pct,
    resetMs: window.resetsAt * 1000,
    source: 'live.json',
  };
}

function fromSamples(read: SamplesRead): Reading | string {
  if (read.kind === 'missing') return `${read.path} does not exist`;
  if (read.kind === 'failed') return read.reason;
  for (const sample of [...read.samples].reverse()) {
    if (!sample.ok || sample.week.resetsAt == null) continue;
    const resetMs = Date.parse(sample.week.resetsAt);
    if (Number.isNaN(resetMs)) continue;
    return {
      at: sample.sampledAt,
      pct: sample.week.pct,
      resetMs,
      source: 'samples.jsonl',
    };
  }
  return 'samples.jsonl has no successful reading with a reset';
}

/** Why this reading cannot name the current week, or null when it can. */
function unusable(reading: Reading, nowMs: number): string | null {
  if (reading.resetMs <= nowMs) {
    return `${reading.source}: its weekly reset, ${iso(reading.resetMs)}, has passed and nothing since names the next one`;
  }
  if (
    reading.resetMs - nowMs >
    WINDOW_LENGTH_MS.seven_day + RESETS_AHEAD_SLACK_MS
  ) {
    return `${reading.source}: its weekly reset, ${iso(reading.resetMs)}, is more than a week away`;
  }
  return null;
}

/**
 * The week now running, from the freshest reading whose reset is still ahead
 * and at most a week away. A week is exactly 7 days of elapsed time: the reset
 * moves an hour on the local clock across a time-zone change, not in UTC.
 */
export function resolveWeek(
  live: LiveRead,
  samples: SamplesRead,
  nowMs: number,
): WeekRead {
  const reasons: string[] = [];
  const usable: Reading[] = [];
  for (const reading of [fromLive(live), fromSamples(samples)]) {
    if (typeof reading === 'string') {
      reasons.push(reading);
      continue;
    }
    const problem = unusable(reading, nowMs);
    if (problem == null) usable.push(reading);
    else reasons.push(problem);
  }
  const [freshest] = usable.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  if (freshest == null) {
    return {
      kind: 'failed',
      reason: `the current week's reset is unknown, so no report: ${reasons.join('; ')}. \`claude-usage sample\` reads it from /usage`,
    };
  }
  return {
    kind: 'ok',
    readingAt: freshest.at,
    readingPct: freshest.pct,
    resetMs: freshest.resetMs,
    source: freshest.source,
    startMs: freshest.resetMs - WINDOW_LENGTH_MS.seven_day,
  };
}

// ---------------------------------------------------------------------------
// A mid-week usage reset (home-base-6xvia D11)
// ---------------------------------------------------------------------------

/** The files a weekly reading comes from. */
export type UsageReadingSource = 'samples.jsonl' | 'statusline.jsonl';

/** One weekly reading: the percent and the reset it named, at a moment. */
export interface WeeklyUsageReading {
  at: string;
  atMs: number;
  pct: number;
  /** The reset this reading named, in epoch ms. */
  resetMs: number;
  source: UsageReadingSource;
}

/**
 * A mid-week reset: the last reading before the drop and the first after it.
 * The reset happened between them, and the time since it is counted from
 * `startMs`, the earlier end (D11): that side can hold up to the gap's worth
 * of spend from before the reset, never miss any from after it.
 */
export interface MidWeekReset {
  after: WeeklyUsageReading;
  before: WeeklyUsageReading;
  startMs: number;
}

/** Which sources were read, and which did not exist (and so were not). */
export interface ResetSourcesChecked {
  /** The paths of the sources that do not exist. */
  missing: string[];
  used: UsageReadingSource[];
}

export type MidWeekResetRead =
  | ({kind: 'found'; reset: MidWeekReset} & ResetSourcesChecked)
  | ({kind: 'none'} & ResetSourcesChecked)
  | {kind: 'unknown'; reason: string};

/** A drop of at least this many points, with the reset unchanged, is a mid-week reset (D11). */
export const MID_WEEK_RESET_MIN_DROP = 10;

function samplesReadings(
  read: SamplesRead & {kind: 'ok'},
): WeeklyUsageReading[] {
  const readings: WeeklyUsageReading[] = [];
  for (const sample of read.samples) {
    if (!sample.ok || sample.week.resetsAt == null) continue;
    const atMs = Date.parse(sample.sampledAt);
    const resetMs = Date.parse(sample.week.resetsAt);
    if (Number.isNaN(atMs) || Number.isNaN(resetMs)) continue;
    readings.push({
      at: sample.sampledAt,
      atMs,
      pct: sample.week.pct,
      resetMs,
      source: 'samples.jsonl',
    });
  }
  return readings;
}

function historyReadings(
  read: StatuslineHistoryRead & {kind: 'ok'},
): WeeklyUsageReading[] {
  return read.readings
    .filter((reading) => reading.window === 'seven_day')
    .map((reading) => ({
      at: reading.at,
      atMs: Date.parse(reading.at),
      pct: reading.pct,
      resetMs: reading.resetsAt * 1000,
      source: 'statusline.jsonl' as const,
    }));
}

/**
 * Whether the current week had a mid-week usage reset, and when (D11).
 *
 * THE RULE. The weekly readings of samples.jsonl (each successful sample's
 * week.pct and week.resetsAt) and of the statusline history (the seven_day
 * lines), merged and sorted by time. Of the readings inside the week, two
 * consecutive ones where the percent falls by at least
 * MID_WEEK_RESET_MIN_DROP points and the reset stays within
 * SAME_WINDOW_TOLERANCE_MS are a mid-week reset; the latest such pair counts.
 * A scheduled reset moves the reset by a week, so it is the week's start,
 * never a mid-week reset. Known limit: a reset made while the week reads
 * under 10 % is not found.
 *
 * CRITICAL RULE 7. A source that exists and cannot be read makes the answer
 * unknown, with its reason. A missing source is skipped and named, when the
 * other was read. Neither read, or no reading of either inside the week, is
 * unknown: "none" always means readings were checked and held no drop.
 */
export function findMidWeekReset(input: {
  history: StatuslineHistoryRead;
  samples: SamplesRead;
  week: Pick<WeekBounds, 'resetMs' | 'startMs'>;
}): MidWeekResetRead {
  const {history, samples, week} = input;
  if (samples.kind === 'failed')
    return {kind: 'unknown', reason: samples.reason};
  if (history.kind === 'failed')
    return {kind: 'unknown', reason: history.reason};
  const missing: string[] = [];
  const used: UsageReadingSource[] = [];
  const readings: WeeklyUsageReading[] = [];
  if (samples.kind === 'missing') missing.push(samples.path);
  else {
    used.push('samples.jsonl');
    readings.push(...samplesReadings(samples));
  }
  if (history.kind === 'missing') missing.push(history.path);
  else {
    used.push('statusline.jsonl');
    readings.push(...historyReadings(history));
  }
  if (used.length === 0) {
    return {
      kind: 'unknown',
      reason: `neither ${missing.join(' nor ')} exists, so a mid-week reset cannot be looked for`,
    };
  }
  const inWeek = readings
    .filter(
      (reading) =>
        !Number.isNaN(reading.atMs) &&
        reading.atMs >= week.startMs &&
        reading.atMs < week.resetMs,
    )
    .sort((a, b) =>
      a.atMs === b.atMs ? a.source.localeCompare(b.source) : a.atMs - b.atMs,
    );
  if (inWeek.length === 0) {
    return {
      kind: 'unknown',
      reason: `${used.join(' and ')} ${used.length === 1 ? 'holds' : 'hold'} no weekly reading since the week began, ${iso(week.startMs)}, so a mid-week reset cannot be looked for`,
    };
  }
  let found: MidWeekReset | null = null;
  for (let index = 1; index < inWeek.length; index += 1) {
    const before = inWeek[index - 1];
    const after = inWeek[index];
    if (before == null || after == null) continue;
    if (
      before.pct - after.pct >= MID_WEEK_RESET_MIN_DROP &&
      Math.abs(before.resetMs - after.resetMs) <= SAME_WINDOW_TOLERANCE_MS
    ) {
      found = {after, before, startMs: before.atMs};
    }
  }
  return found == null
    ? {kind: 'none', missing, used}
    : {kind: 'found', missing, reset: found, used};
}
