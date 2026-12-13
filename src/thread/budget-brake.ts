/**
 * `thread budget hook` — the chain budget's heads-ups and brake on a RUNNING
 * session (home-base-5pvrz.4, epic home-base-5pvrz B4 and B7). One handler,
 * run by the hook dispatcher on two events:
 *
 *   - PostToolBatch: the heads-ups (B4, budget-notice.ts). At warnPercent and
 *     at 100 % of the chain's budget, once per threshold per budget level,
 *     through hook output (hook-output.ts, mirrored to Justin). PostToolBatch
 *     because its `additionalContext` reaches Claude (hook-output.ts names the
 *     events that accept it, and usage-check's notices use it); PreToolUse is
 *     not among them. A subagent's batch gets no notice: the main session is
 *     the one that can ask.
 *   - PreToolUse, every tool: the brake (B7), in mode `enforce` only.
 *
 * BUILT ON THE QUOTA BRAKE'S MACHINERY (quota-brake.ts), with the budget
 * verdict in place of the quota verdict: a cached decision per session
 * (`<threads state dir>/budget/brake/<session id>.json`, tmp + rename),
 * recomputed past `quota.recheckSeconds` (60 s by default), Justin typing in
 * the session resets it, the allow-list parsed with the session guard's shell
 * scanner, and a deny is exit 2 with the reason on stderr. The spend quota's
 * own path (quota-brake.ts) is untouched.
 *
 * THE DECISION (budgetBrakeDecision, pure). Deny only when ALL hold:
 *   - mode enforce;
 *   - the chain was measured, and is not a mayor chain ("for the mayor it's
 *     non-blocking", Justin, Q500);
 *   - its spend is at or over its budget, as a whole figure or a lower bound
 *     that already reaches it, and the budget is not itself "at least";
 *   - it is unattended: no line Justin typed anywhere in the chain within
 *     `quota.attendedGraceMinutes` (30);
 *   - it got its 100 % heads-up at this budget level at least
 *     TOLD_BEFORE_PAUSE_MINUTES (15) earlier (the conductor's TOLD BEFORE
 *     PAUSED rule: chains already far past 100 % when this lands are told
 *     first, never paused without warning);
 *   - and the call is not on the allow-list: `thread budget …`, `thread
 *     status`, `thread ask`, PushNotification, ToolSearch, SubagentHandback,
 *     and `cd`.
 *
 * UNKNOWN ALLOWS. A deliberate exception to quota-brake's D10, which treats
 * unknown as over: anything this brake cannot measure (no session bead yet, a
 * chain the walk cannot settle, attendance it cannot read, a notices record it
 * cannot read, a throw) ALLOWS the call and is logged once per recompute. Do no
 * harm: a bug in a brake must not stop work.
 *
 * A GRANT LIFTS IT. The cached decision records the size of grants.jsonl; a
 * grant appended since (the ledger is append-only) forces a recompute on the
 * next call.
 *
 * MODE OFF costs one config read and returns, before any file is read.
 */

import type {WeekRead} from '../claude-usage-week';
import type {WeeklyRow} from './budget-command';
import type {BudgetMode} from './defaults';
import type {EnvLike} from './paths';

import {randomBytes} from 'node:crypto';
import {
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {basename, dirname, join} from 'node:path';
import parse from 'shell-quote/parse';

import {renderHookOutput} from '../hook-output';
import {budgetBrakeStatePath} from './budget-brake-state';
import {
  appendLine,
  budgetDir,
  grantsLedgerPath,
  weeklyGrantsLedgerPath,
  withLedgerLock,
} from './budget-ledger';
import {
  dueNotice,
  type NoticeRecord,
  type NoticeScope,
  noticesOfWeek,
  noticeText,
  readNoticeRecord,
  sentNotice,
  TOLD_BEFORE_PAUSE_MINUTES,
  writeNoticeRecord,
} from './budget-notice';
import {typedLineSince} from './quota-read';
import {
  scanShell,
  type ShellToken,
  simpleCommands,
  threadCommandIn,
  unwrapCommand,
} from './session-guard';

// ---------------------------------------------------------------------------
// The allow-list while paused
// ---------------------------------------------------------------------------

/** `thread <sub>` a paused session may still run. */
export const BUDGET_BRAKE_THREAD_COMMANDS: ReadonlySet<string> = new Set([
  'ask',
  'budget',
  'status',
]);

/**
 * Tools a paused session may still call: the push the ask prints, ToolSearch
 * to load PushNotification, and SubagentHandback so a paused subagent can
 * deliver its report (the denial tells it to).
 */
export const BUDGET_BRAKE_TOOLS: ReadonlySet<string> = new Set([
  'PushNotification',
  'SubagentHandback',
  'ToolSearch',
]);

const SDK_PROGRAMS = new Set([
  'bun',
  'bunx',
  'justin-sdk',
  'justin-sdk-latest',
]);

/**
 * A `thread <allowed sub>` call through the SDK, and nothing else before
 * `thread` but the program, `run` / `x`, options, `--cwd <dir>` and ONE word
 * that names the SDK. The same rule as quota-brake.ts's threadCall, with this
 * brake's list; kept apart so the quota's path stays untouched.
 */
function threadCall(words: readonly string[]): boolean {
  const program = basename(words[0] ?? '');
  if (!SDK_PROGRAMS.has(program)) return false;
  if (threadCommandIn(words, BUDGET_BRAKE_THREAD_COMMANDS) == null) {
    return false;
  }
  const at = words.indexOf('thread');
  const sdkWord = (w: string): boolean =>
    w.includes('justin-sdk') ||
    basename(w) === 'cli.ts' ||
    basename(w) === 'cli-main.ts';
  let sdkWords = sdkWord(words[0] ?? '') ? 1 : 0;
  for (let i = 1; i < at; i++) {
    const word = words[i] ?? '';
    if (word === '--cwd') {
      i += 1;
      continue;
    }
    if (word === 'run' || word === 'x' || word.startsWith('-')) continue;
    if (sdkWord(word)) {
      sdkWords += 1;
      continue;
    }
    return false;
  }
  return sdkWords === 1;
}

function allowedSimpleCommand(words: readonly string[]): boolean {
  const unwrapped = unwrapCommand(words);
  if (unwrapped.kind === 'none' || unwrapped.kind === 'lookup') return true;
  if (unwrapped.kind === 'split') return false;
  const rest = unwrapped.words;
  // `cd` runs nothing: a session in a worktree may need it before the ask.
  if (basename(rest[0] ?? '') === 'cd') return true;
  return threadCall(rest);
}

function bashAllowed(raw: string, depth = 0): boolean {
  if (depth > 4) return false;
  const scan = scanShell(raw);
  if (!scan.ok) return false;
  for (const inner of scan.substitutions) {
    if (!bashAllowed(inner, depth + 1)) return false;
  }
  let tokens: ShellToken[];
  try {
    tokens = parse<never>(scan.text, (key: string) => `$${key}`);
  } catch {
    return false;
  }
  const commands = simpleCommands(tokens);
  if (commands.length === 0) return false;
  return commands.every(allowedSimpleCommand);
}

/** Is this call on the allow-list while paused? Every part of a compound command must be. */
export function budgetBrakeAllows(call: {
  command: string | null;
  toolName: string | null;
}): boolean {
  if (call.toolName != null && BUDGET_BRAKE_TOOLS.has(call.toolName)) {
    return true;
  }
  if (call.toolName !== 'Bash' || call.command == null) return false;
  return bashAllowed(call.command);
}

// ---------------------------------------------------------------------------
// The verdict and the decision (pure)
// ---------------------------------------------------------------------------

export type BudgetVerdict =
  | {kind: 'unknown'; reason: string}
  | {
      /** Attended: Justin typed in the chain within the grace. Unknown: could not tell. */
      attendance: 'attended' | 'unattended' | 'unknown';
      /** Why attendance is unknown, or null. */
      attendanceReason: string | null;
      /** Reasons the budget may be higher than budgetUsd (an unreadable grant line). */
      budgetAtLeast: string[];
      budgetUsd: number;
      chainRoot: string;
      isMayor: boolean;
      kind: 'measured';
      latestTypedAt: string | null;
      /** Reasons spentUsd is a lower bound; empty when it is the whole. */
      spentAtLeast: string[];
      spentUsd: number;
      title: string | null;
      /**
       * The chain's week against its weekly budget (home-base-5igc3.41);
       * null or absent when no weekly budget is set or the week could not be
       * read (UNKNOWN ALLOWS).
       */
      weekly?: null | WeeklyVerdict;
    };

/** A chain's spend in the usage week against its weekly budget. */
export interface WeeklyVerdict {
  budgetAtLeast: string[];
  budgetUsd: number;
  spentAtLeast: string[];
  spentUsd: number;
  /** The usage week's start, ISO: the weekly notices are per week. */
  weekStart: string;
}

/** One budget's standing: over it, under it, or cannot tell. */
function standing(budget: {
  budgetAtLeast: string[];
  budgetUsd: number;
  spentAtLeast: string[];
  spentUsd: number;
}): 'over' | 'under' | 'unknown' {
  // A budget that may be higher, or a lower-bound spend still under it: the
  // brake cannot tell (UNKNOWN ALLOWS).
  if (budget.budgetAtLeast.length > 0) return 'unknown';
  if (budget.spentUsd < budget.budgetUsd) {
    return budget.spentAtLeast.length > 0 ? 'unknown' : 'under';
  }
  return 'over';
}

export type BudgetBrakeAction =
  | 'allowAttended'
  | 'allowListed'
  | 'allowMayor'
  | 'allowNotTold'
  | 'allowUnder'
  | 'allowUnknown'
  | 'deny';

export function percentOf(spentUsd: number, budgetUsd: number): number {
  return budgetUsd > 0 ? (spentUsd / budgetUsd) * 100 : Infinity;
}

/**
 * The brake's decision for one call in mode enforce (pure). The lifetime and
 * the weekly budget (home-base-5igc3.41) are treated the same way: either one
 * at or over 100 %, told at least TOLD_BEFORE_PAUSE_MINUTES earlier, pauses
 * an unattended non-mayor chain.
 */
export function budgetBrakeDecision(input: {
  call: {command: string | null; toolName: string | null};
  nowMs: number;
  /** When the 100 % heads-up at this budget level was sent; null: not sent, or unknown. */
  toldAtMs: number | null;
  verdict: BudgetVerdict;
  /** The same for the weekly budget, this week (home-base-5igc3.41). */
  weeklyToldAtMs?: number | null;
}): BudgetBrakeAction {
  const {verdict} = input;
  if (verdict.kind === 'unknown') return 'allowUnknown';
  if (verdict.isMayor) return 'allowMayor';
  const lifetime = standing(verdict);
  const weekly = verdict.weekly == null ? 'under' : standing(verdict.weekly);
  if (lifetime !== 'over' && weekly !== 'over') {
    return lifetime === 'unknown' || weekly === 'unknown'
      ? 'allowUnknown'
      : 'allowUnder';
  }
  if (verdict.attendance === 'attended') return 'allowAttended';
  if (verdict.attendance === 'unknown') return 'allowUnknown';
  const toldLongEnough = (at: number | null | undefined): boolean =>
    at != null && input.nowMs - at >= TOLD_BEFORE_PAUSE_MINUTES * 60_000;
  if (
    !(lifetime === 'over' && toldLongEnough(input.toldAtMs)) &&
    !(weekly === 'over' && toldLongEnough(input.weeklyToldAtMs))
  ) {
    return 'allowNotTold';
  }
  if (budgetBrakeAllows(input.call)) return 'allowListed';
  return 'deny';
}

/** Whether the verdict's weekly budget is at or over 100 % (home-base-5igc3.41). */
function weeklyOver(verdict: BudgetVerdict): boolean {
  return (
    verdict.kind === 'measured' &&
    verdict.weekly != null &&
    verdict.weekly.spentUsd >= verdict.weekly.budgetUsd
  );
}

function money(usd: number): string {
  return `$${usd.toFixed(2)}`;
}

/** What a denied call tells the calling Claude (and Justin, in the transcript). */
export function budgetDenialMessage(input: {
  budgetUsd: number;
  chainRoot: string;
  graceMinutes: number;
  spentAtLeast: boolean;
  spentUsd: number;
  title: string | null;
  /** The figures are the weekly budget's (home-base-5igc3.41). */
  weekly?: boolean;
}): string {
  const chain =
    input.title == null
      ? input.chainRoot
      : `"${input.title}" (${input.chainRoot})`;
  return [
    'thread budget: this session is PAUSED by its usage budget. This is a stop, not a heads-up.',
    '',
    `Its session chain ${chain} has spent ${input.spentAtLeast ? 'at least ' : ''}${money(input.spentUsd)}${input.weekly === true ? ' this usage week' : ''} of its ${money(input.budgetUsd)} ${input.weekly === true ? 'weekly budget' : 'budget'}, and Justin has not typed in the chain for ${input.graceMinutes} minutes.`,
    '',
    "Step 1: if you have not already asked since the heads-up, run `bun run justin-sdk thread budget ask --usd <N> --why '<what you will build, why it is worth it, how you estimated>'`.",
    'Step 2: send the push text it prints with your PushNotification tool.',
    'Step 3: end your turn. Justin approves more with /budget; Justin typing in this chain also lifts the pause.',
    '',
    'A subagent does not ask: it hands back its report with SubagentHandback and says the budget paused it.',
    'Do not retry this call and do not work around the pause.',
    '',
    `Still allowed: thread ${[...BUDGET_BRAKE_THREAD_COMMANDS].join('|')}, ${[...BUDGET_BRAKE_TOOLS].join(', ')}, cd.`,
  ].join('\n');
}

// ---------------------------------------------------------------------------
// The cached state
// ---------------------------------------------------------------------------

export interface BudgetBrakeState {
  computedAtMs: number;
  /** The knobs the verdict was computed under; another value recomputes. */
  defaultUsd: number;
  /** grants.jsonl's size at the recompute; a grant appended since recomputes. Null: unreadable. */
  grantsSize: number | null;
  mayorDefaultUsd: number;
  /** home-base-5igc3.41: absent in a state written before the weekly budget. */
  mayorWeeklyUsd?: null | number;
  mode: BudgetMode;
  /**
   * The session is paused (home-base-5pvrz.5): the brake's latest decision
   * was a deny, or an allow-listed call made while paused. Any other decision
   * clears it. `thread stop-check` reads it (budget-brake-state.ts
   * sessionBudgetPaused) so a paused session is let stop. A recompute keeps it.
   */
  paused: boolean;
  sessionId: string;
  transcriptPath: string | null;
  transcriptSize: number | null;
  verdict: BudgetVerdict;
  version: 1;
  /** weekly-grants.jsonl's size at the recompute, as grantsSize (home-base-5igc3.41). */
  weeklyGrantsSize?: null | number;
  weeklyUsd?: null | number;
}

function readBudgetBrakeState(
  sessionId: string,
  env: EnvLike,
): BudgetBrakeState | null {
  try {
    const parsed = JSON.parse(
      readFileSync(budgetBrakeStatePath(sessionId, env), 'utf8'),
    ) as Partial<BudgetBrakeState> | null;
    if (
      parsed?.version !== 1 ||
      typeof parsed.computedAtMs !== 'number' ||
      typeof parsed.mode !== 'string' ||
      parsed.verdict == null
    ) {
      return null;
    }
    return {...(parsed as BudgetBrakeState), paused: parsed.paused === true};
  } catch {
    // Missing or unreadable: the caller recomputes.
    return null;
  }
}

function writeBudgetBrakeState(state: BudgetBrakeState, env: EnvLike): void {
  const path = budgetBrakeStatePath(state.sessionId, env);
  mkdirSync(dirname(path), {recursive: true});
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state)}\n`);
  renameSync(tmp, path);
}

function sizeOf(path: string | null): number | null {
  if (path == null) return null;
  try {
    return statSync(path).size;
  } catch {
    return null;
  }
}

/** A ledger's size; 0 when it does not exist yet, null when it cannot be read. */
function ledgerSizeOf(path: string): number | null {
  try {
    return statSync(path).size;
  } catch (error) {
    return (error as {code?: string}).code === 'ENOENT' ? 0 : null;
  }
}

function grantsSizeOf(env: EnvLike): number | null {
  return ledgerSizeOf(grantsLedgerPath(env));
}

// ---------------------------------------------------------------------------
// The hook
// ---------------------------------------------------------------------------

export interface BudgetHookPayload {
  agentId: string | null;
  command: string | null;
  cwd: string | null;
  event: string | null;
  sessionId: string | null;
  toolName: string | null;
  transcriptPath: string | null;
}

function nonEmpty(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

export function parseBudgetHookPayload(raw: string): BudgetHookPayload | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (parsed == null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null;
  }
  const record = parsed as Record<string, unknown>;
  const input = record.tool_input;
  return {
    agentId: nonEmpty(record.agent_id),
    command:
      input != null && typeof input === 'object'
        ? nonEmpty((input as Record<string, unknown>).command)
        : null,
    cwd: nonEmpty(record.cwd),
    event: nonEmpty(record.hook_event_name),
    sessionId: nonEmpty(record.session_id),
    toolName: nonEmpty(record.tool_name),
    transcriptPath: nonEmpty(record.transcript_path),
  };
}

export interface BudgetHookKnobs {
  /** componentConfig.thread.quota.attendedGraceMinutes (the core's grace too). */
  attendedGraceMinutes: number;
  defaultUsd: number;
  mayorDefaultUsd: number;
  /** home-base-5igc3.41; absent or null: no weekly budget. */
  mayorWeeklyUsd?: null | number;
  mode: BudgetMode;
  /** componentConfig.thread.quota.recheckSeconds: how long a decision is cached. */
  recheckSeconds: number;
  warnPercent: number;
  /** home-base-5igc3.41; absent or null: no weekly budget. */
  weeklyUsd?: null | number;
}

export interface BudgetHookDeps {
  knobs: (projectRoot: string, env: EnvLike) => Promise<BudgetHookKnobs>;
  /** Append one line to `<threads state dir>/budget/brake.jsonl`; returns why it failed, or null. */
  log: (line: Record<string, unknown>, env: EnvLike) => string | null;
  /** The chain's verdict, measured. May throw (UNKNOWN ALLOWS). */
  measure: (input: {
    env: EnvLike;
    knobs: BudgetHookKnobs;
    nowMs: number;
    sessionId: string;
  }) => Promise<BudgetVerdict>;
}

async function realKnobs(
  projectRoot: string,
  env: EnvLike,
): Promise<BudgetHookKnobs> {
  const {resolveThreadConfig} = await import('./config');
  const config = resolveThreadConfig({cwd: projectRoot, env});
  return {
    attendedGraceMinutes: config.quota.attendedGraceMinutes.value,
    defaultUsd: config.budget.defaultUsd,
    mayorDefaultUsd: config.budget.mayorDefaultUsd,
    mayorWeeklyUsd: config.budget.mayorWeeklyUsd,
    mode: config.budget.mode,
    recheckSeconds: config.quota.recheckSeconds.value,
    warnPercent: config.budget.warnPercent,
    weeklyUsd: config.budget.weeklyUsd,
  };
}

/**
 * The verdict's weekly part from status's weekly row: null when no weekly
 * budget applies to the chain or the week could not be read (UNKNOWN ALLOWS).
 */
function weeklyVerdictOf(
  row: null | WeeklyRow,
  week: null | WeekRead,
): null | WeeklyVerdict {
  if (row?.kind !== 'measured' || row.budget == null || week?.kind !== 'ok') {
    return null;
  }
  return {
    budgetAtLeast: row.budget.atLeast,
    budgetUsd: row.budget.usd,
    spentAtLeast: row.spentAtLeast,
    spentUsd: row.spentUsd,
    weekStart: new Date(week.startMs).toISOString(),
  };
}

/** The core's measurement (budget-chain.ts, budget-ledger.ts), never priced again here. */
async function realMeasure(input: {
  env: EnvLike;
  knobs: BudgetHookKnobs;
  nowMs: number;
  sessionId: string;
}): Promise<BudgetVerdict> {
  const {env, knobs, nowMs} = input;
  const {measureChainSpend, realBudgetChainReaders, sessionBeadOf} =
    await import('./budget-chain');
  const {costCacheDir} = await import('./budget-cost-cache');
  const {budgetOfChain, readGrantsLedger, readWeeklyGrantsLedger} =
    await import('./budget-ledger');
  const {chainTypedReading, weeklyRowOf} = await import('./budget-command');
  const {attendanceOf} = await import('./quota-group');
  const readers = realBudgetChainReaders(env, costCacheDir(env));
  const own = sessionBeadOf(input.sessionId, readers);
  if (own.kind === 'none') return {kind: 'unknown', reason: own.reason};
  // The week is read only when a weekly budget is set (home-base-5igc3.41):
  // with none, nothing here changes.
  const weeklySet = knobs.weeklyUsd != null || knobs.mayorWeeklyUsd != null;
  const week = weeklySet
    ? (await import('./chain-cost')).readCurrentWeek(env, nowMs)
    : null;
  const chain = measureChainSpend(own.beadId, readers, {
    weekStartMs: week?.kind === 'ok' ? week.startMs : null,
  });
  if (chain.kind === 'unknown') {
    return {
      kind: 'unknown',
      reason: `the session's chain could not be walked: ${chain.reason}`,
    };
  }
  const budget = budgetOfChain({
    chainRoot: chain.root,
    defaultUsd: knobs.defaultUsd,
    grants: readGrantsLedger(env),
    isMayor: chain.isMayor,
    mayorDefaultUsd: knobs.mayorDefaultUsd,
  });
  const attendance = attendanceOf(
    chainTypedReading(chain, nowMs, knobs.attendedGraceMinutes),
    nowMs,
    knobs.attendedGraceMinutes,
  );
  return {
    attendance: attendance.kind,
    attendanceReason: attendance.kind === 'unknown' ? attendance.reason : null,
    budgetAtLeast: budget.atLeast,
    budgetUsd: budget.usd,
    chainRoot: chain.root,
    isMayor: chain.isMayor,
    kind: 'measured',
    latestTypedAt:
      attendance.kind === 'unknown' || attendance.latestTypedAtMs == null
        ? null
        : new Date(attendance.latestTypedAtMs).toISOString(),
    spentAtLeast: chain.incomplete,
    spentUsd: chain.usd,
    title: chain.title,
    weekly: weeklyVerdictOf(
      week == null
        ? null
        : weeklyRowOf({
            chain,
            config: {
              mayorWeeklyUsd: knobs.mayorWeeklyUsd ?? null,
              weeklyUsd: knobs.weeklyUsd ?? null,
            },
            grants: readWeeklyGrantsLedger(env),
            week,
          }),
      week,
    ),
  };
}

function realLog(line: Record<string, unknown>, env: EnvLike): string | null {
  try {
    mkdirSync(budgetDir(env), {recursive: true});
  } catch (error) {
    return `${budgetDir(env)}: ${String(error)}`;
  }
  return appendLine(
    join(budgetDir(env), 'brake.jsonl'),
    `${JSON.stringify(line)}\n`,
  );
}

const REAL_DEPS: BudgetHookDeps = {
  knobs: realKnobs,
  log: realLog,
  measure: realMeasure,
};

export interface BudgetHookResult {
  /** The brake's decision on PreToolUse in enforce; null otherwise. */
  action: BudgetBrakeAction | null;
  exitCode: 0 | 2;
  /** The notice sent on PostToolBatch, or null. */
  notice: 'full' | 'warn' | null;
  /** Whether this call measured the chain. */
  recomputed: boolean;
  stderr: string;
  /** The hook's JSON output (the heads-up), or ''. */
  stdout: string;
}

const NOTHING: BudgetHookResult = {
  action: null,
  exitCode: 0,
  notice: null,
  recomputed: false,
  stderr: '',
  stdout: '',
};

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Is the cached state still the answer for this call? */
function stillFresh(input: {
  grantsSize: number | null;
  knobs: BudgetHookKnobs;
  nowMs: number;
  state: BudgetBrakeState | null;
  weeklyGrantsSize: number | null;
}): BudgetBrakeState | null {
  const {knobs, nowMs, state} = input;
  if (state == null) return null;
  if (
    state.mode !== knobs.mode ||
    state.defaultUsd !== knobs.defaultUsd ||
    state.mayorDefaultUsd !== knobs.mayorDefaultUsd ||
    (state.weeklyUsd ?? null) !== (knobs.weeklyUsd ?? null) ||
    (state.mayorWeeklyUsd ?? null) !== (knobs.mayorWeeklyUsd ?? null)
  ) {
    return null;
  }
  const age = nowMs - state.computedAtMs;
  if (age < 0 || age >= knobs.recheckSeconds * 1000) return null;
  // A grant line appended since the decision (B7): recompute. A weekly grant
  // too (home-base-5igc3.41).
  if (input.grantsSize == null || input.grantsSize !== state.grantsSize) {
    return null;
  }
  if (
    input.weeklyGrantsSize == null ||
    input.weeklyGrantsSize !== (state.weeklyGrantsSize ?? null)
  ) {
    return null;
  }
  // Justin typing in this session resets a decision that could pause it.
  const {verdict} = state;
  if (
    verdict.kind === 'measured' &&
    verdict.attendance !== 'attended' &&
    (verdict.spentUsd >= verdict.budgetUsd || weeklyOver(verdict)) &&
    state.transcriptPath != null
  ) {
    const since = typedLineSince(
      state.transcriptPath,
      state.transcriptSize ?? 0,
    );
    if (since.kind !== 'none') return null;
  }
  return state;
}

function verdictSummary(verdict: BudgetVerdict): Record<string, unknown> {
  if (verdict.kind === 'unknown') {
    return {verdictKind: 'unknown', why: verdict.reason};
  }
  return {
    attendance: verdict.attendance,
    attendanceReason: verdict.attendanceReason,
    budgetAtLeast: verdict.budgetAtLeast,
    budgetUsd: verdict.budgetUsd,
    chainRoot: verdict.chainRoot,
    isMayor: verdict.isMayor,
    latestTypedAt: verdict.latestTypedAt,
    spentAtLeast: verdict.spentAtLeast.length > 0,
    spentUsd: verdict.spentUsd,
    verdictKind: 'measured',
    weekly: verdict.weekly ?? null,
  };
}

/** The cached state, or a fresh measurement written back (with one log line). */
async function stateFor(input: {
  deps: BudgetHookDeps;
  env: EnvLike;
  knobs: BudgetHookKnobs;
  nowMs: number;
  payload: BudgetHookPayload;
  problems: string[];
  sessionId: string;
}): Promise<{recomputed: boolean; state: BudgetBrakeState}> {
  const {deps, env, knobs, nowMs, payload, problems, sessionId} = input;
  const grantsSize = grantsSizeOf(env);
  const weeklyGrantsSize = ledgerSizeOf(weeklyGrantsLedgerPath(env));
  const prior = readBudgetBrakeState(sessionId, env);
  const fresh = stillFresh({
    grantsSize,
    knobs,
    nowMs,
    state: prior,
    weeklyGrantsSize,
  });
  if (fresh != null) return {recomputed: false, state: fresh};
  let verdict: BudgetVerdict;
  try {
    verdict = await deps.measure({env, knobs, nowMs, sessionId});
  } catch (error) {
    verdict = {
      kind: 'unknown',
      reason: `the measurement failed (${errorText(error)})`,
    };
  }
  const state: BudgetBrakeState = {
    computedAtMs: nowMs,
    defaultUsd: knobs.defaultUsd,
    grantsSize,
    mayorDefaultUsd: knobs.mayorDefaultUsd,
    mayorWeeklyUsd: knobs.mayorWeeklyUsd ?? null,
    mode: knobs.mode,
    // Paused until a decision says otherwise; a PostToolBatch recompute
    // decides nothing, so it keeps what the last PreToolUse decided.
    paused: prior?.paused === true,
    sessionId,
    transcriptPath: payload.transcriptPath,
    transcriptSize: sizeOf(payload.transcriptPath),
    verdict,
    version: 1,
    weeklyGrantsSize,
    weeklyUsd: knobs.weeklyUsd ?? null,
  };
  try {
    writeBudgetBrakeState(state, env);
  } catch (error) {
    problems.push(
      `the budget brake state was NOT written (${errorText(error)}); the next call measures again`,
    );
  }
  const logged = deps.log(
    {
      at: new Date(nowMs).toISOString(),
      event: payload.event,
      kind: 'recheck',
      mode: knobs.mode,
      sessionId,
      ...verdictSummary(verdict),
    },
    env,
  );
  if (logged != null)
    problems.push(`the budget log was NOT written: ${logged}`);
  return {recomputed: true, state};
}

/** One budget a heads-up can be about: the lifetime one or this week's. */
interface HeadsUpBudget {
  budgetUsd: number;
  scope: NoticeScope;
  spentAtLeast: boolean;
  spentUsd: number;
  /** The usage week's start (ISO) for the weekly budget; null for lifetime. */
  weekStart: null | string;
}

/** One budget's heads-up, recorded before it is sent; null when none is due. */
function headsUpOne(input: {
  budget: HeadsUpBudget;
  deps: BudgetHookDeps;
  env: EnvLike;
  knobs: BudgetHookKnobs;
  nowMs: number;
  problems: string[];
  sessionId: string;
  verdict: Extract<BudgetVerdict, {kind: 'measured'}>;
}): null | {text: string; threshold: 'full' | 'warn'} {
  const {budget, deps, env, knobs, nowMs, problems, sessionId, verdict} = input;
  const none = null;
  const percent = percentOf(budget.spentUsd, budget.budgetUsd);
  if (percent < knobs.warnPercent) return none;
  // Read, decide and record under the ledgers' lock, so two batches at once
  // never send the same notice twice. Recorded BEFORE it is sent: a notice
  // that cannot be recorded is not sent, or it would repeat on every batch.
  const outcome = withLedgerLock(env, () => {
    const read = readNoticeRecord(verdict.chainRoot, env, budget.scope);
    if (read.kind === 'failed') return {error: read.reason};
    const record: NoticeRecord =
      read.kind === 'read'
        ? read.record
        : {chainRoot: verdict.chainRoot, sent: [], version: 1};
    const due = dueNotice({
      budgetUsd: budget.budgetUsd,
      percent,
      // A weekly notice counts only in its own week (home-base-5igc3.41).
      record:
        budget.weekStart == null
          ? record
          : noticesOfWeek(record, budget.weekStart),
      warnPercent: knobs.warnPercent,
    });
    if (due == null) return {due: null};
    const at = new Date(nowMs).toISOString();
    const next: NoticeRecord = {
      ...record,
      sent: [
        ...record.sent,
        ...due.marks.map((threshold) => ({
          at,
          budgetUsd: budget.budgetUsd,
          percent: threshold === 'full' ? 100 : knobs.warnPercent,
          sessionId,
          spentUsd: budget.spentUsd,
          threshold,
          ...(budget.weekStart == null ? {} : {weekStart: budget.weekStart}),
        })),
      ],
    };
    try {
      writeNoticeRecord(next, env, budget.scope);
    } catch (error) {
      return {error: `the notice record was NOT written: ${errorText(error)}`};
    }
    return {due};
  });
  const failure =
    outcome.kind === 'failed'
      ? outcome.reason
      : 'error' in outcome.value
        ? outcome.value.error
        : null;
  if (failure != null) {
    problems.push(`no heads-up was sent: ${failure}`);
    return none;
  }
  const due =
    outcome.kind === 'ran' && 'due' in outcome.value ? outcome.value.due : null;
  if (due == null) return none;
  const text = noticeText({
    budgetUsd: budget.budgetUsd,
    graceMinutes: knobs.attendedGraceMinutes,
    isMayor: verdict.isMayor,
    mode: knobs.mode,
    percent,
    scope: budget.scope,
    spentAtLeast: budget.spentAtLeast,
    spentUsd: budget.spentUsd,
    threshold: due.threshold,
  });
  const logged = deps.log(
    {
      at: new Date(nowMs).toISOString(),
      chainRoot: verdict.chainRoot,
      kind: 'notice',
      marks: due.marks,
      percent,
      scope: budget.scope,
      sessionId,
      threshold: due.threshold,
      ...(budget.weekStart == null ? {} : {weekStart: budget.weekStart}),
    },
    env,
  );
  if (logged != null)
    problems.push(`the budget log was NOT written: ${logged}`);
  return {text, threshold: due.threshold};
}

/**
 * PostToolBatch: send the heads-ups that are due, once (B4), for whichever
 * budget is crossed: the lifetime one, once per level, and the weekly one
 * (home-base-5igc3.41), once per level and week. Both due at once go in one
 * output.
 */
function headsUp(input: {
  deps: BudgetHookDeps;
  env: EnvLike;
  knobs: BudgetHookKnobs;
  nowMs: number;
  problems: string[];
  sessionId: string;
  verdict: BudgetVerdict;
}): {notice: 'full' | 'warn' | null; stdout: string} {
  const {verdict} = input;
  if (verdict.kind !== 'measured') return {notice: null, stdout: ''};
  // A budget that may be higher has no level to be told about.
  const budgets: HeadsUpBudget[] = [];
  if (verdict.budgetAtLeast.length === 0) {
    budgets.push({
      budgetUsd: verdict.budgetUsd,
      scope: 'lifetime',
      spentAtLeast: verdict.spentAtLeast.length > 0,
      spentUsd: verdict.spentUsd,
      weekStart: null,
    });
  }
  if (verdict.weekly?.budgetAtLeast.length === 0) {
    budgets.push({
      budgetUsd: verdict.weekly.budgetUsd,
      scope: 'weekly',
      spentAtLeast: verdict.weekly.spentAtLeast.length > 0,
      spentUsd: verdict.weekly.spentUsd,
      weekStart: verdict.weekly.weekStart,
    });
  }
  const texts: string[] = [];
  let notice: 'full' | 'warn' | null = null;
  for (const budget of budgets) {
    const sent = headsUpOne({...input, budget, verdict});
    if (sent == null) continue;
    texts.push(sent.text);
    if (notice !== 'full') notice = sent.threshold;
  }
  if (texts.length === 0) return {notice: null, stdout: ''};
  return {
    notice,
    stdout: renderHookOutput({
      event: 'PostToolBatch',
      forClaude: texts.join('\n\n'),
    }),
  };
}

/** When the chain got its 100 % heads-up at this budget level; null when not, or unreadable. */
function toldAtMs(verdict: BudgetVerdict, env: EnvLike): number | null {
  if (verdict.kind !== 'measured') return null;
  const read = readNoticeRecord(verdict.chainRoot, env);
  if (read.kind !== 'read') return null;
  const sent = sentNotice(read.record, 'full', verdict.budgetUsd);
  if (sent == null) return null;
  const at = Date.parse(sent.at);
  return Number.isNaN(at) ? null : at;
}

/** The same for the weekly budget, this week (home-base-5igc3.41). */
function weeklyToldAtMs(verdict: BudgetVerdict, env: EnvLike): number | null {
  if (verdict.kind !== 'measured' || verdict.weekly == null) return null;
  const read = readNoticeRecord(verdict.chainRoot, env, 'weekly');
  if (read.kind !== 'read') return null;
  const sent = sentNotice(
    noticesOfWeek(read.record, verdict.weekly.weekStart),
    'full',
    verdict.weekly.budgetUsd,
  );
  if (sent == null) return null;
  const at = Date.parse(sent.at);
  return Number.isNaN(at) ? null : at;
}

async function budgetHookUnsafe(
  args: {env: EnvLike; nowMs: number; stdin: string},
  deps: BudgetHookDeps,
): Promise<BudgetHookResult> {
  const {env, nowMs} = args;
  const payload = parseBudgetHookPayload(args.stdin);
  if (payload?.sessionId == null) return NOTHING;
  const {event, sessionId} = payload;
  if (event !== 'PreToolUse' && event !== 'PostToolBatch') return NOTHING;
  const projectRoot =
    nonEmpty(env.CLAUDE_PROJECT_DIR) ?? payload.cwd ?? process.cwd();
  let knobs: BudgetHookKnobs;
  try {
    knobs = await deps.knobs(projectRoot, env);
  } catch (error) {
    return {
      ...NOTHING,
      stderr: `thread budget hook: the budget mode could not be read (${errorText(error)}); this call was not checked\n`,
    };
  }
  // Mode off: one config read, nothing else. Notify never pauses, so its
  // PreToolUse reads nothing either. A subagent's batch gets no heads-up.
  if (knobs.mode === 'off') return NOTHING;
  if (event === 'PreToolUse' && knobs.mode !== 'enforce') return NOTHING;
  if (event === 'PostToolBatch' && payload.agentId != null) return NOTHING;

  const problems: string[] = [];
  const notes = (): string =>
    problems.map((p) => `thread budget hook: ${p}\n`).join('');
  const {recomputed, state} = await stateFor({
    deps,
    env,
    knobs,
    nowMs,
    payload,
    problems,
    sessionId,
  });
  const {verdict} = state;

  if (event === 'PostToolBatch') {
    const sent = headsUp({
      deps,
      env,
      knobs,
      nowMs,
      problems,
      sessionId,
      verdict,
    });
    return {
      action: null,
      exitCode: 0,
      notice: sent.notice,
      recomputed,
      stderr: notes(),
      stdout: sent.stdout,
    };
  }

  const action = budgetBrakeDecision({
    call: {command: payload.command, toolName: payload.toolName},
    nowMs,
    // The notices record is read only when the told rule can decide the call.
    toldAtMs:
      verdict.kind === 'measured' &&
      !verdict.isMayor &&
      verdict.spentUsd >= verdict.budgetUsd
        ? toldAtMs(verdict, env)
        : null,
    verdict,
    weeklyToldAtMs:
      verdict.kind === 'measured' && !verdict.isMayor && weeklyOver(verdict)
        ? weeklyToldAtMs(verdict, env)
        : null,
  });
  // home-base-5pvrz.5: record whether the session is paused, for the Stop
  // hook. A deny pauses; an allow-listed call leaves it as it was; any other
  // decision lifts it. Written only when it changes.
  const paused =
    action === 'deny' ? true : action === 'allowListed' ? state.paused : false;
  if (paused !== state.paused) {
    try {
      writeBudgetBrakeState({...state, paused}, env);
    } catch (error) {
      problems.push(
        `the budget brake state was NOT written (${errorText(error)}); the Stop hook may not know this session is ${paused ? 'paused' : 'no longer paused'}`,
      );
    }
  }
  if (action === 'deny' && verdict.kind === 'measured') {
    const logged = deps.log(
      {
        action,
        agentId: payload.agentId,
        at: new Date(nowMs).toISOString(),
        command: payload.command == null ? null : payload.command.slice(0, 300),
        kind: 'brake',
        sessionId,
        toolName: payload.toolName,
        ...verdictSummary(verdict),
      },
      env,
    );
    if (logged != null) {
      problems.push(`the budget log was NOT written: ${logged}`);
    }
    // The message names the budget that paused it: the lifetime one when it
    // is over, else the weekly one (home-base-5igc3.41).
    const byWeek =
      verdict.spentUsd < verdict.budgetUsd && verdict.weekly != null;
    return {
      action,
      exitCode: 2,
      notice: null,
      recomputed,
      stderr: `${budgetDenialMessage({
        budgetUsd:
          byWeek && verdict.weekly != null
            ? verdict.weekly.budgetUsd
            : verdict.budgetUsd,
        chainRoot: verdict.chainRoot,
        graceMinutes: knobs.attendedGraceMinutes,
        spentAtLeast:
          byWeek && verdict.weekly != null
            ? verdict.weekly.spentAtLeast.length > 0
            : verdict.spentAtLeast.length > 0,
        spentUsd:
          byWeek && verdict.weekly != null
            ? verdict.weekly.spentUsd
            : verdict.spentUsd,
        title: verdict.title,
        weekly: byWeek,
      })}\n${notes()}`,
      stdout: '',
    };
  }
  // UNKNOWN ALLOWS, said once per recompute (the recheck line holds the why).
  if (action === 'allowUnknown' && recomputed) {
    const why =
      verdict.kind === 'unknown'
        ? verdict.reason
        : (verdict.attendanceReason ??
          [...verdict.budgetAtLeast, ...verdict.spentAtLeast].join('; '));
    problems.push(`allowed: the budget could not be measured (${why})`);
  }
  return {
    action,
    exitCode: 0,
    notice: null,
    recomputed,
    stderr: notes(),
    stdout: '',
  };
}

/** One hook run: never throws; anything unexpected allows (UNKNOWN ALLOWS). */
export async function budgetHook(
  args: {env?: EnvLike; nowMs?: number; stdin: string},
  deps: Partial<BudgetHookDeps> = {},
): Promise<BudgetHookResult> {
  try {
    return await budgetHookUnsafe(
      {
        env: args.env ?? process.env,
        nowMs: args.nowMs ?? Date.now(),
        stdin: args.stdin,
      },
      {...REAL_DEPS, ...deps},
    );
  } catch (error) {
    return {
      ...NOTHING,
      stderr: `thread budget hook: failed (${errorText(error)}); this call was not checked\n`,
    };
  }
}

/** The CLI: read stdin once, decide, print, exit. */
export async function runThreadBudgetHook(): Promise<number> {
  let stdin = '';
  try {
    stdin = readFileSync(0, 'utf8');
  } catch {
    stdin = '';
  }
  const result = await budgetHook({stdin});
  if (result.stderr !== '') process.stderr.write(result.stderr);
  if (result.stdout !== '') {
    const {writeStdout} = await import('../write-stdout');
    await writeStdout(result.stdout);
  }
  return result.exitCode;
}
