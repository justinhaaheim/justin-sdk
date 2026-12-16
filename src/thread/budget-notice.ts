/**
 * THE BUDGET HEADS-UPS (home-base-5pvrz.4, epic home-base-5pvrz B4).
 *
 * When a session chain's spend first reaches warnPercent (75) of its budget,
 * and again when it reaches 100 %, the session gets ONE notice per threshold
 * per budget level. A grant raises the level, so both thresholds can fire
 * again. What was sent is recorded in `<threads state dir>/budget/notices/
 * <chain root>.json`, so a notice is never repeated; the brake reads the same
 * record to learn when the chain was told (budget-brake.ts, the conductor's
 * TOLD BEFORE PAUSED rule).
 *
 * Justin, 2026-12-05 (Q500): "let's make it clear that this is just a heads
 * up, not a blocker. We ran into an issue when we starting notifying claude
 * code of its token usage every 100k tokens that claude started interpreting
 * that as needing to stop right away, or needing to guess/anticipate a hard
 * token boundary that didn't exist." So the text is a FIXED template, tested
 * word for word in tests/thread-budget-brake.test.ts.
 */

import type {BudgetMode} from './defaults';
import type {EnvLike} from './paths';

import {randomBytes} from 'node:crypto';
import {mkdirSync, readFileSync, renameSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';

import {budgetDir} from './budget-ledger';

/** Minutes between the 100 % heads-up and the earliest pause (TOLD BEFORE PAUSED). */
export const TOLD_BEFORE_PAUSE_MINUTES = 15;

export type NoticeThreshold = 'full' | 'warn';

/**
 * Which budget a notice is about (home-base-5igc3.41). Weekly notices live in
 * a file of their own, `<chain root>.weekly.json`, so an older SDK pinned in
 * another repo never reads one as a lifetime notice.
 */
export type NoticeScope = 'lifetime' | 'weekly';

export interface SentNotice {
  at: string;
  /** The budget level it was sent at: default plus grants. */
  budgetUsd: number;
  /** The percent it fired at: warnPercent, or 100. */
  percent: number;
  sessionId: string;
  spentUsd: number;
  threshold: NoticeThreshold;
  /** A weekly notice's usage week, its start in ISO (home-base-5igc3.41). */
  weekStart?: string;
}

export interface NoticeRecord {
  chainRoot: string;
  sent: SentNotice[];
  version: 1;
}

export function noticesPath(
  chainRoot: string,
  env: EnvLike,
  scope: NoticeScope = 'lifetime',
): string {
  return join(
    budgetDir(env),
    'notices',
    scope === 'weekly' ? `${chainRoot}.weekly.json` : `${chainRoot}.json`,
  );
}

/**
 * The notices of one usage week (home-base-5igc3.41): a weekly notice is sent
 * once per level and week, so another week's notices do not count.
 */
export function noticesOfWeek(
  record: NoticeRecord | null,
  weekStart: string,
): NoticeRecord | null {
  if (record == null) return null;
  return {
    ...record,
    sent: record.sent.filter((one) => one.weekStart === weekStart),
  };
}

export type NoticeRecordRead =
  | {kind: 'failed'; reason: string}
  | {kind: 'none'}
  | {kind: 'read'; record: NoticeRecord};

function isSentNotice(value: unknown): value is SentNotice {
  if (value == null || typeof value !== 'object') return false;
  const one = value as Record<string, unknown>;
  return (
    typeof one.at === 'string' &&
    typeof one.budgetUsd === 'number' &&
    typeof one.percent === 'number' &&
    typeof one.sessionId === 'string' &&
    typeof one.spentUsd === 'number' &&
    (one.threshold === 'full' || one.threshold === 'warn') &&
    (one.weekStart === undefined || typeof one.weekStart === 'string')
  );
}

/** Read a chain's record. A file of the wrong shape is `failed`, never `none`. */
export function readNoticeRecord(
  chainRoot: string,
  env: EnvLike,
  scope: NoticeScope = 'lifetime',
): NoticeRecordRead {
  const path = noticesPath(chainRoot, env, scope);
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as {code?: string}).code === 'ENOENT') return {kind: 'none'};
    return {kind: 'failed', reason: `${path}: ${String(error)}`};
  }
  try {
    const parsed = JSON.parse(text) as Partial<NoticeRecord> | null;
    if (
      parsed?.version !== 1 ||
      parsed.chainRoot !== chainRoot ||
      !Array.isArray(parsed.sent) ||
      !parsed.sent.every(isSentNotice)
    ) {
      return {kind: 'failed', reason: `${path}: not a notice record`};
    }
    return {kind: 'read', record: parsed as NoticeRecord};
  } catch (error) {
    return {kind: 'failed', reason: `${path}: ${String(error)}`};
  }
}

/** Write by tmp + rename: a reader sees the old record or the new one, whole. */
export function writeNoticeRecord(
  record: NoticeRecord,
  env: EnvLike,
  scope: NoticeScope = 'lifetime',
): void {
  const path = noticesPath(record.chainRoot, env, scope);
  mkdirSync(dirname(path), {recursive: true});
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`);
  renameSync(tmp, path);
}

/** Two budget levels are the same within half a cent. */
function sameLevel(a: number, b: number): boolean {
  return Math.abs(a - b) < 0.005;
}

/** The notice of this threshold sent at this budget level, or null. */
export function sentNotice(
  record: NoticeRecord | null,
  threshold: NoticeThreshold,
  budgetUsd: number,
): SentNotice | null {
  if (record == null) return null;
  return (
    record.sent.find(
      (one) =>
        one.threshold === threshold && sameLevel(one.budgetUsd, budgetUsd),
    ) ?? null
  );
}

export interface DueNotice {
  /** Every threshold this notice settles: a chain first seen past 100 % is not told 75 % as well. */
  marks: NoticeThreshold[];
  /** The notice to send. */
  threshold: NoticeThreshold;
}

/** Which notice is due now, if any (pure). */
export function dueNotice(input: {
  budgetUsd: number;
  percent: number;
  record: NoticeRecord | null;
  warnPercent: number;
}): DueNotice | null {
  const {budgetUsd, percent, record} = input;
  const warnSent = sentNotice(record, 'warn', budgetUsd) != null;
  if (percent >= 100 && sentNotice(record, 'full', budgetUsd) == null) {
    return {marks: warnSent ? ['full'] : ['full', 'warn'], threshold: 'full'};
  }
  if (percent >= input.warnPercent && !warnSent) {
    return {marks: ['warn'], threshold: 'warn'};
  }
  return null;
}

function money(usd: number): string {
  return `$${usd.toFixed(2)}`;
}

/** The command a session runs to ask for more, as every text here spells it. */
export const BUDGET_ASK_COMMAND =
  "bun run justin-sdk thread budget ask --usd <N> --why '<what you will build, why it is worth it, how you estimated>'";

/**
 * The last line of the enforce-mode 100 % heads-up. Only mode `enforce` ever
 * pauses: the brake's PreToolUse returns at once in every other mode
 * (budget-brake.ts), and every other mode gets `betaNoticeText` instead
 * (home-base-5igc3.92 D1). The mayor is never paused.
 */
function fullThresholdLine(input: {
  graceMinutes: number;
  isMayor: boolean;
  which: string;
}): string {
  const reached = `This chain has reached its ${input.which}.`;
  if (input.isMayor) return `${reached} The mayor is never paused.`;
  return `${reached} If Justin has not typed in this chain for ${input.graceMinutes} minutes, tool calls will pause until he approves more, but not sooner than ${TOLD_BEFORE_PAUSE_MINUTES} minutes after this notice.`;
}

/**
 * The notice in every mode but `enforce` (home-base-5igc3.92): Justin's text,
 * word for word (his answer to Q683, 2026-12-16), after a session stopped and
 * filed a P0 because the old notice asked it to request more money. The same
 * text at 75 % and 100 % (D2), for the mayor too (D7). The spend is the one
 * slot (D3); the weekly budget adds "this usage week" (D4). The command is his
 * spelling, not BUDGET_ASK_COMMAND (D5).
 */
function betaNoticeText(input: {spent: string; weekly: boolean}): string {
  const used = input.weekly
    ? `This chain has used ${input.spent} of budgeted usage this usage week.`
    : `This chain has used ${input.spent} of budgeted usage.`;
  return [
    'Budget (beta): This is an experimental tool. Do NOT stop your work or ask a blocking question related to the budget.',
    '',
    `${used} At your next opportunity estimate how much additional usage will be needed to complete the open requests in this chain, and submit a request for additional budget with the command \`bun run justin-sdk thread budget ask --usd <N> --why <rationale>\`.`,
    '',
    'Budget requests are for experimentation only and should be considered strictly non-blocking until further notice.',
  ].join('\n');
}

/** The enforce-mode heads-up, unchanged since home-base-5igc3.68.2. */
function enforceNoticeText(input: {
  budgetUsd: number;
  graceMinutes: number;
  isMayor: boolean;
  percent: number;
  spent: string;
  threshold: NoticeThreshold;
  weekly: boolean;
}): string {
  const {spent, weekly} = input;
  const which = weekly ? 'weekly budget' : 'budget';
  const lines = [
    weekly
      ? `Budget heads-up: this session chain has spent ${spent} this usage week, of its ${money(input.budgetUsd)} weekly usage budget (${Math.floor(input.percent)} %).`
      : `Budget heads-up: this session chain has spent ${spent} of its ${money(input.budgetUsd)} usage budget (${Math.floor(input.percent)} %).`,
    '',
    'This is a heads-up, not a stop. Keep working on what you are doing. There is no hidden limit to anticipate.',
    '',
    `If you expect to need more, run \`${BUDGET_ASK_COMMAND}\`, send the push text it prints with your PushNotification tool, then carry on.`,
  ];
  if (input.threshold === 'full') {
    lines.push(
      '',
      fullThresholdLine({
        graceMinutes: input.graceMinutes,
        isMayor: input.isMayor,
        which,
      }),
    );
  }
  return lines.join('\n');
}

/** The heads-up, a fixed template (B4). Tested word for word. */
export function noticeText(input: {
  budgetUsd: number;
  graceMinutes: number;
  isMayor: boolean;
  /** The resolved budget mode: only `enforce` pauses (home-base-5igc3.68.2). */
  mode: BudgetMode;
  percent: number;
  /** Default lifetime; weekly names the weekly budget (home-base-5igc3.41). */
  scope?: NoticeScope;
  spentAtLeast: boolean;
  spentUsd: number;
  threshold: NoticeThreshold;
}): string {
  const spent = `${input.spentAtLeast ? 'at least ' : ''}${money(input.spentUsd)}`;
  const weekly = input.scope === 'weekly';
  // The one mode decision (home-base-5igc3.92 D1). Controls NC14 and NC15 in
  // scripts/budget-brake-controls.ts break this exact line: keep it the only
  // line in this file spelled so.
  if (input.mode === 'enforce') {
    return enforceNoticeText({...input, spent, weekly});
  }
  return betaNoticeText({spent, weekly});
}
