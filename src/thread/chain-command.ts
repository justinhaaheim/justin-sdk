/**
 * `thread chain [member]` (home-base-lasun L3): one handoff chain's sessions
 * in order, oldest first, from the one chain walk (chain-walk.ts). Justin,
 * 2026-11-15: "to me the term "thread" encompasses potentially multiple
 * sessions".
 *
 * Each session prints its display name (`[Scorpio-12]`), its Claude session
 * id, its session bead, when it started and when it was last active (the
 * first and newest dated line of its message log), its session bead's status,
 * and how it ended: handed off, done, archived or open.
 *
 * Also here: `chainTargetOf`, the chain-name argument `thread show` and
 * `thread focus` accept (L5).
 *
 * EXIT 0 listed · 2 could not read: the member, the chain (an incomplete
 * chain still prints what was read, under a line that says what is missing).
 */

import type {
  MidWeekResetRead,
  WeekBounds,
  WeeklyUsageReading,
  WeekRead,
} from '../claude-usage-week';
import type {Field} from '../cli-style';
import type {ChainMember, ChainWalk, ChainWalkReaders} from './chain-walk';
import type {MessageLogRead} from './message-log';
import type {EnvLike} from './paths';

import {
  BODY_COLUMN,
  displayWidth,
  fieldLabelWidth,
  fieldLines,
  HEADER_COLUMN,
  padEndWidth,
  paint,
  shouldStyle,
  terminalWidth,
  wrapHanging,
} from '../cli-style';
import {formatLocalDate, formatLocalTime} from '../date';
import {writeStdout} from '../write-stdout';
import {
  type AllTimeChainCost,
  type AllTimeWindow,
  type ChainCost,
  type ChainCostReaders,
  chainCostUsdText,
  localDayOf,
  measureChainCostAllTime,
  measureChainCosts,
  memberLogDates,
  type MemberWeekCost,
  realChainCostReaders,
  realUsageReaders,
  type SinceResetCost,
  type TodayChainCost,
} from './chain-cost';
import {chainNameText} from './chain-name';
import {chainEntryNamed, readChainNames} from './chain-names';
import {
  realChainWalkReaders,
  registryChainNames,
  resolveChainStart,
  sessionBeadOf,
  walkChain,
} from './chain-walk';
import {readMessageLog} from './message-log';
import {handedOffByLabels} from './session-bead';

/** How a session of the chain ended. */
export type ChainEnding =
  | {at: null | string; kind: 'handedOff'}
  | {kind: 'archived'}
  | {kind: 'done'}
  | {kind: 'open'};

/** One session of the listing. */
export interface ChainListingEntry {
  ending: ChainEnding;
  /** Newest dated line of its message log; null when none is dated. */
  lastActiveAt: null | string;
  /** Why the dates are unknown (no session id, no log, an unreadable log); null when they were read. */
  logProblem: null | string;
  member: ChainMember;
  /** First dated line of its message log; null when none is dated. */
  startedAt: null | string;
}

/**
 * A session that is not the chain's last handed off by definition; the last
 * one by its own records, read through session-bead.ts's handedOffByLabels
 * (home-base-dfilh.10), the reading the derived status uses. A last session
 * whose handoff the gate refused or deferred, with no successor, is still the
 * live one: it ends open, done or archived, never handed off. Its labels say
 * `handed-off` (and so `member.handedOffAt` is set) because `thread handoff`
 * writes that before the gate's verdict.
 */
export function chainEnding(member: ChainMember, isLast: boolean): ChainEnding {
  if (!isLast || handedOffByLabels(member.labels)) {
    return {at: member.handedOffAt, kind: 'handedOff'};
  }
  if (member.status === 'closed') {
    return member.labels.includes('archived')
      ? {kind: 'archived'}
      : {kind: 'done'};
  }
  return {kind: 'open'};
}

/** The listing of a walk's members, each with its log's first and newest date. */
export function chainListing(
  walk: Exclude<ChainWalk, {kind: 'failed'}>,
  readLog: (sessionId: string) => MessageLogRead,
): ChainListingEntry[] {
  // home-base-z2ynt.5 E2: the same reading gives the status block the chain's start.
  return walk.members.map((member, index) => {
    const dates = memberLogDates(member, readLog);
    return {
      ending: chainEnding(member, index === walk.members.length - 1),
      lastActiveAt: dates.lastActiveAt,
      logProblem: dates.problem,
      member,
      startedAt: dates.startedAt,
    };
  });
}

function whenText(at: null | string): null | string {
  if (at == null) return null;
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return at;
  return `${formatLocalDate(date)} ${formatLocalTime(date).slice(0, 5)}`;
}

export function endingText(ending: ChainEnding): string {
  switch (ending.kind) {
    case 'handedOff':
      return ending.at == null
        ? 'handed off'
        : `handed off ${whenText(ending.at) ?? ending.at}`;
    case 'archived':
      return 'archived';
    case 'done':
      return 'done';
    case 'open':
      return 'open';
  }
}

const LABELS = [
  'Session',
  'Bead',
  'Started',
  'Last active',
  'Status',
  'Ended',
] as const;
const LABEL_WIDTH = fieldLabelWidth(
  LABELS.map((label) => ({label, value: ''})),
);

/** One session's line under `--cost` (home-base-6xvia.1); under `--all-time`, "no requests" for nothing. */
export function memberCostText(
  cost: MemberWeekCost,
  nothing = 'nothing this week',
): string {
  switch (cost.kind) {
    case 'counted':
      return cost.lowerBoundReasons.length === 0
        ? chainCostUsdText(cost.usd)
        : `at least ${chainCostUsdText(cost.usd)} (${cost.lowerBoundReasons.join('; ')})`;
    case 'nothing':
      return nothing;
    case 'unknown':
      return `UNKNOWN: ${cost.reason}`;
  }
}

/** A chain cost of this week or of all time (home-base-6xvia.3 D10). */
type ListedChainCost = AllTimeChainCost | ChainCost;

function isAllTime(
  window: AllTimeWindow | WeekBounds,
): window is AllTimeWindow {
  return 'kind' in window;
}

/** `--cost`'s line for one session: its own figure, or why there is none. */
function costField(
  cost: ListedChainCost | TodayChainCost,
  beadId: string,
  words: {label: string; nothing: string},
): Field {
  const {label, nothing} = words;
  if (cost.kind === 'unknown') {
    return {
      label,
      value:
        'UNKNOWN: the cost could not be measured (the reason is at the end)',
    };
  }
  const member = cost.members.find((entry) => entry.beadId === beadId);
  return {
    label,
    value:
      member == null
        ? 'UNKNOWN: this session was not measured'
        : memberCostText(member.cost, nothing),
  };
}

/** home-base-z2ynt.5 E5: the chain's dollars today, from local midnight, as the summary prints them. */
function todayField(today: TodayChainCost): Field {
  if (today.kind === 'unknown') {
    return {label: 'Today', value: `UNKNOWN: ${today.reason}`};
  }
  return {
    label: 'Today',
    value: `${today.kind === 'known' ? '' : 'at least '}${chainCostUsdText(today.usd)}, ${today.sessionsCounted} of ${today.sessionsInChain} sessions counted, since ${whenText(new Date(today.window.startMs).toISOString()) ?? today.window.dayKey}, local time${today.kind === 'atLeast' ? ` (${today.reasons.join('; ')})` : ''}`,
  };
}

function readingText(reading: WeeklyUsageReading): string {
  return `${reading.pct} % at ${whenText(reading.at) ?? reading.at} (${reading.source})`;
}

/** The figure since a mid-week reset, as the summary prints it (D11). */
function sinceResetFields(sinceReset: SinceResetCost): Field[] {
  switch (sinceReset.kind) {
    case 'weekUnknown':
      return [
        {
          label: 'Since reset',
          value: `not looked for: the week is unknown (${sinceReset.reason})`,
        },
      ];
    case 'couldNotCheck':
      return [
        {
          label: 'Since reset',
          value: `UNKNOWN whether this week had a mid-week reset: ${sinceReset.reason}`,
        },
      ];
    case 'none':
      return [
        {
          label: 'Since reset',
          value: `no mid-week reset this week (read ${sinceReset.used.join(' and ')}${sinceReset.missing.length === 0 ? '' : `; ${sinceReset.missing.join(' and ')} does not exist`})`,
        },
      ];
    case 'found': {
      const {cost, reset} = sinceReset;
      const total =
        cost.kind === 'unknown'
          ? `UNKNOWN: ${cost.reason}`
          : `${cost.kind === 'known' ? '' : 'at least '}${chainCostUsdText(cost.usd)}, ${cost.sessionsCounted} of ${cost.sessionsInChain} sessions counted`;
      const fields: Field[] = [
        {
          label: 'Since reset',
          value: `${total}, since ${whenText(reset.before.at) ?? reset.before.at}, local time. The weekly percent fell from ${readingText(reset.before)} to ${readingText(reset.after)}, with the same reset ahead; the window starts at the earlier reading${sinceReset.missing.length === 0 ? '' : ` (${sinceReset.missing.join(' and ')} does not exist)`}`,
        },
      ];
      if (cost.kind === 'atLeast') {
        fields.push({
          label: 'Why at least',
          value: cost.reasons.join('\n'),
        });
      }
      return fields;
    }
  }
}

/**
 * The summary `--cost` prints after the listing: window, total, models,
 * sessions, reasons, and the time since a mid-week reset when `sinceReset`
 * is given (this week only; null under `--all-time`).
 */
export function renderChainCostSummary(
  cost: ListedChainCost,
  style: {color: boolean; width: null | number},
  options: {
    allTime?: boolean;
    sinceReset?: null | SinceResetCost;
    today?: null | TodayChainCost;
  } = {},
): string {
  const {color, width} = style;
  const allTime = options.allTime === true;
  const sinceReset = allTime ? null : (options.sinceReset ?? null);
  const today = allTime ? null : (options.today ?? null);
  const header = wrapHanging(
    paint(
      allTime
        ? '💵 Cost across all time, at API list price, subagents included'
        : '💵 Cost this week, at API list price, subagents included',
      ['bold'],
      color,
    ),
    {hang: BODY_COLUMN, indent: HEADER_COLUMN, width},
  );
  if (cost.kind === 'unknown') {
    const fields: Field[] = [
      {label: 'Total', value: `UNKNOWN: ${cost.reason}`},
      ...(sinceReset == null ? [] : sinceResetFields(sinceReset)),
      ...(today == null ? [] : [todayField(today)]),
    ];
    return `\n${header}\n${fieldLines(fields, {color, indent: BODY_COLUMN, width})}\n`;
  }
  const {window} = cost;
  const modelWidth = Math.max(
    0,
    ...cost.byModel.map((row) => displayWidth(row.model)),
  );
  const money = cost.byModel.map((row) =>
    row.usd == null
      ? `at least ${chainCostUsdText(row.pricedUsd)}`
      : chainCostUsdText(row.usd),
  );
  const moneyWidth = Math.max(0, ...money.map((text) => displayWidth(text)));
  const models = cost.byModel.map(
    (row, index) =>
      `${padEndWidth(row.model, modelWidth)}  ${padEndWidth(money[index] ?? '', moneyWidth)}  ${row.requests} request${row.requests === 1 ? '' : 's'}${row.unknownReason == null ? '' : ` (${row.unknownReason})`}`,
  );
  const fields: Field[] = [
    {
      label: 'Window',
      value: isAllTime(window)
        ? 'all time: every request of every session, whatever its date; no week is read'
        : `${whenText(new Date(window.startMs).toISOString())} to ${whenText(new Date(window.resetMs).toISOString())}, local time (the reset named by ${window.source}, read ${whenText(window.readingAt) ?? window.readingAt})`,
    },
    {
      label: 'Total',
      value:
        cost.kind === 'known'
          ? chainCostUsdText(cost.usd)
          : `at least ${chainCostUsdText(cost.usd)}`,
    },
    {
      label: 'Sessions',
      value: `${cost.sessionsCounted} of ${cost.sessionsInChain} counted (${isAllTime(window) ? 'a request at any time' : 'a request since the window began'})`,
    },
    {label: 'By model', value: models.length > 0 ? models.join('\n') : 'none'},
  ];
  if (cost.kind === 'atLeast') {
    fields.push({label: 'Why at least', value: cost.reasons.join('\n')});
  }
  if (sinceReset != null) fields.push(...sinceResetFields(sinceReset));
  if (today != null) fields.push(todayField(today));
  return `\n${header}\n${fieldLines(fields, {color, indent: BODY_COLUMN, width})}\n`;
}

/**
 * The listing as the terminal shows it (man-page style, one record per
 * session). With `cost` (`--cost`), each session gains a "This week" line;
 * without it the text is exactly what it was before --cost existed.
 */
export function renderChainListing(
  walk: Exclude<ChainWalk, {kind: 'failed'}>,
  entries: readonly ChainListingEntry[],
  style: {color: boolean; width: null | number},
  cost: ListedChainCost | null = null,
  options: {allTime?: boolean; today?: null | TodayChainCost} = {},
): string {
  const {color, width} = style;
  const allTime = options.allTime === true;
  const missing = (text: string): string => paint(text, ['dim'], color);
  const name =
    walk.chainName == null
      ? `Chain of ${walk.root ?? 'an unknown first session'}`
      : `Chain ${walk.chainName}`;
  const lines: string[] = [
    '',
    wrapHanging(
      paint(
        `⛓️ ${name}: ${entries.length} session${entries.length === 1 ? '' : 's'}, oldest first`,
        ['bold'],
        color,
      ),
      {hang: BODY_COLUMN, indent: HEADER_COLUMN, width},
    ),
  ];
  if (walk.kind === 'incomplete') {
    for (const problem of walk.problems) {
      lines.push(
        '',
        wrapHanging(`⚠️ The chain is incomplete: ${problem}`, {
          hang: BODY_COLUMN,
          indent: HEADER_COLUMN,
          width,
        }),
      );
    }
  }
  entries.forEach((entry, index) => {
    const {member} = entry;
    const here = index === walk.startIndex ? ' (the session you named)' : '';
    const unknownWhen = missing(
      `unknown${entry.logProblem == null ? '' : ` (${entry.logProblem})`}`,
    );
    const fields: Field[] = [
      {
        label: 'Session',
        value:
          member.sessionId ??
          missing(member.sessionIdProblem ?? 'no session id'),
      },
      {label: 'Bead', value: member.beadId},
      {label: 'Started', value: whenText(entry.startedAt) ?? unknownWhen},
      {
        label: 'Last active',
        value: whenText(entry.lastActiveAt) ?? unknownWhen,
      },
      {label: 'Status', value: member.status ?? missing('unknown')},
      {label: 'Ended', value: endingText(entry.ending)},
    ];
    if (cost != null) {
      fields.push(
        costField(
          cost,
          member.beadId,
          allTime
            ? {label: 'All time', nothing: 'no requests'}
            : {label: 'This week', nothing: 'nothing this week'},
        ),
      );
    }
    // home-base-z2ynt.5 E5: each session's dollars today, under --cost.
    if (options.today != null && !allTime) {
      fields.push(
        costField(options.today, member.beadId, {
          label: 'Today',
          nothing: 'nothing today',
        }),
      );
    }
    lines.push(
      '',
      wrapHanging(
        paint(`${member.name} ${member.title}${here}`, ['bold'], color),
        {
          hang: BODY_COLUMN,
          indent: HEADER_COLUMN,
          width,
        },
      ),
      fieldLines(fields, {
        color,
        indent: BODY_COLUMN,
        labelWidth: LABEL_WIDTH,
        width,
      }),
    );
  });
  return `${lines.join('\n')}\n`;
}

export interface ThreadChainOptions {
  /** `--all-time`: each session's whole-life dollars instead of this week's; implies `cost` (home-base-6xvia.3 D10). */
  allTime?: boolean;
  color?: boolean;
  /** `--cost`: each session's list-price dollars this usage week, and a summary (home-base-6xvia.1). */
  cost?: boolean;
  /** Tests: the transcript readers for `--cost`. */
  costReaders?: ChainCostReaders;
  cwd?: string;
  env?: EnvLike;
  json?: boolean;
  /** A chain name, a session bead, or a Claude session id; null: the current session. */
  member: null | string;
  /** Tests: now, for the week `--cost` reads. */
  nowMs?: number;
  readLog?: (sessionId: string) => MessageLogRead;
  /** Tests: the mid-week reset `--cost` looks for; samples.jsonl and the statusline history when absent. */
  readReset?: (week: WeekBounds) => MidWeekResetRead;
  /** Tests: the week `--cost` reads; live.json and samples.jsonl when absent. */
  readWeek?: (nowMs: number) => WeekRead;
  readers?: ChainWalkReaders;
  /** Tests: the zone whose midnight starts Today; the Mac's own when absent. */
  timeZone?: string;
  width?: null | number;
}

interface ListedCost {
  cost: ListedChainCost;
  /** Null under `--all-time`. */
  sinceReset: null | SinceResetCost;
  /** Null under `--all-time` (home-base-z2ynt.5 E5). */
  today: null | TodayChainCost;
}

/** `--cost`'s measurement of the chain already walked; never throws. */
async function chainCostOf(
  walk: Exclude<ChainWalk, {kind: 'failed'}>,
  options: ThreadChainOptions,
): Promise<ListedCost> {
  const env = options.env ?? process.env;
  try {
    if (options.allTime === true) {
      return {
        cost: await measureChainCostAllTime({
          readers: options.costReaders ?? realChainCostReaders(env),
          walk,
        }),
        sinceReset: null,
        today: null,
      };
    }
    const nowMs = options.nowMs ?? Date.now();
    const usage = realUsageReaders(env, nowMs);
    const week = options.readWeek?.(nowMs) ?? usage.readWeek();
    const read = await measureChainCosts({
      day: localDayOf(nowMs, options.timeZone),
      readers: options.costReaders ?? realChainCostReaders(env),
      reset:
        week.kind === 'failed'
          ? {kind: 'unknown', reason: week.reason}
          : (options.readReset ?? usage.readReset)(week),
      walk,
      week,
    });
    return {cost: read.week, sinceReset: read.sinceReset, today: read.today};
  } catch (error) {
    const reason = `measuring the chain's cost threw: ${error instanceof Error ? error.message : String(error)}`;
    return {
      cost: {kind: 'unknown', reason},
      sinceReset:
        options.allTime === true ? null : {kind: 'couldNotCheck', reason},
      today: options.allTime === true ? null : {kind: 'unknown', reason},
    };
  }
}

/** `thread chain [member]`. */
export async function runThreadChain(
  options: ThreadChainOptions,
): Promise<number> {
  const env = options.env ?? process.env;
  const json = options.json === true;
  const color = options.color ?? (json ? false : shouldStyle());
  const width =
    options.width !== undefined
      ? options.width
      : options.color === undefined
        ? terminalWidth()
        : null;
  const readers =
    options.readers ??
    realChainWalkReaders({cwd: options.cwd ?? process.cwd(), env});
  const fail = async (reason: string): Promise<number> => {
    const text = `thread chain: ${reason}`;
    if (json) {
      await writeStdout(
        `${JSON.stringify({error: text, ok: false}, null, 2)}\n`,
      );
    } else console.error(text);
    return 2;
  };

  let startBead: string;
  const named = options.member?.trim() ?? '';
  if (named === '') {
    const sessionId = env.CLAUDE_CODE_SESSION_ID?.trim() ?? '';
    if (sessionId === '') {
      return await fail(
        'no current session (CLAUDE_CODE_SESSION_ID is not set): name a chain, a session bead or a session id',
      );
    }
    const bead = sessionBeadOf(sessionId, env);
    if (bead.kind !== 'found') {
      return await fail(`this session's chain is unknown: ${bead.reason}`);
    }
    startBead = bead.beadId;
  } else {
    const start = resolveChainStart({env, readers, value: named});
    if (start.kind === 'failed') return await fail(start.reason);
    startBead = start.beadId;
  }
  const walk = walkChain(startBead, readers, {
    chainNameOfRoot: registryChainNames(env),
  });
  if (walk.kind === 'failed') {
    return await fail(`the chain could not be read: ${walk.reason}`);
  }
  const entries = chainListing(
    walk,
    options.readLog ?? ((sessionId) => readMessageLog(sessionId, env)),
  );
  const allTime = options.allTime === true;
  const listed =
    options.cost === true || allTime ? await chainCostOf(walk, options) : null;
  const cost = listed?.cost ?? null;
  if (json) {
    await writeStdout(
      `${JSON.stringify(
        {
          complete: walk.kind === 'complete',
          name: walk.chainName,
          ok: true,
          problems: walk.kind === 'incomplete' ? walk.problems : [],
          root: walk.root,
          sessions: entries.map((entry) => ({
            beadId: entry.member.beadId,
            ended: entry.ending,
            handoffNumber: entry.member.handoffNumber,
            lastActiveAt: entry.lastActiveAt,
            logProblem: entry.logProblem,
            name: entry.member.name,
            sessionId: entry.member.sessionId,
            startedAt: entry.startedAt,
            status: entry.member.status,
            title: entry.member.title,
          })),
          startIndex: walk.startIndex,
          ...(listed == null ? {} : {cost: listed.cost}),
          ...(listed?.sinceReset == null
            ? {}
            : {sinceReset: listed.sinceReset}),
          ...(listed?.today == null ? {} : {today: listed.today}),
        },
        null,
        2,
      )}\n`,
    );
  } else if (listed == null) {
    await writeStdout(renderChainListing(walk, entries, {color, width}));
  } else {
    await writeStdout(
      `${renderChainListing(walk, entries, {color, width}, cost, {allTime, today: listed.today})}${renderChainCostSummary(listed.cost, {color, width}, {allTime, sinceReset: listed.sinceReset, today: listed.today})}`,
    );
  }
  return walk.kind === 'complete' ? 0 : 2;
}

// ---------------------------------------------------------------------------
// A chain name where a session is taken (L5: thread show, thread focus)
// ---------------------------------------------------------------------------

export type ChainTarget =
  | {kind: 'chain'; name: string; root: string}
  | {kind: 'failed'; reason: string}
  | {kind: 'notAName'};

/**
 * Whether `value` is a chain name in the registry (`Scorpio`, `scorpio_ii`,
 * any case), and its first session bead. `notAName` for anything else, so a
 * bead id or session id passes through unchanged. Only a name the registry
 * holds is a chain: never a guess.
 */
export function chainTargetOf(value: string, env: EnvLike): ChainTarget {
  const trimmed = value.trim();
  if (!/^[a-z]+(?:[ _]+[ivxlcdm]+)?$/iu.test(trimmed)) {
    return {kind: 'notAName'};
  }
  const registry = readChainNames(env);
  if (registry.kind === 'failed') {
    return {
      kind: 'failed',
      reason: `${trimmed} could be a chain name, but the chain-name registry could not be read: ${registry.reason}`,
    };
  }
  // home-base-9fp8c.2: never a reservation line, whose root is no bead.
  const entry = chainEntryNamed(registry.entries, trimmed);
  return entry == null
    ? {kind: 'notAName'}
    : {kind: 'chain', name: chainNameText(entry.name), root: entry.root};
}

/**
 * The newest session bead of the chain `value` names, for `thread show`:
 * null when `value` is not a chain name. A chain whose newest session cannot
 * be established (the walk forward stopped short) is refused with why.
 */
export function newestOfChainName(input: {
  cwd: string;
  env: EnvLike;
  readers?: ChainWalkReaders;
  value: string;
}):
  | {beadId: string; kind: 'newest'; name: string}
  | {kind: 'failed'; reason: string}
  | {kind: 'notAName'} {
  const target = chainTargetOf(input.value, input.env);
  if (target.kind !== 'chain') return target;
  const readers =
    input.readers ?? realChainWalkReaders({cwd: input.cwd, env: input.env});
  const walk = walkChain(target.root, readers, {
    chainNameOfRoot: registryChainNames(input.env),
  });
  if (walk.kind === 'failed') {
    return {
      kind: 'failed',
      reason: `chain ${target.name}: ${walk.reason}`,
    };
  }
  if (walk.kind === 'incomplete') {
    return {
      kind: 'failed',
      reason: `chain ${target.name} could not be read to its newest session: ${walk.problems.join('; ')}`,
    };
  }
  const newest = walk.members.at(-1);
  return newest == null
    ? {kind: 'failed', reason: `chain ${target.name} has no sessions`}
    : {beadId: newest.beadId, kind: 'newest', name: newest.name};
}
