/**
 * `thread budget` (home-base-5pvrz.3, epic home-base-5pvrz B3, B5, B6, B8):
 * each session chain's spend against its budget, the ask for more, and
 * Justin's approve, deny and grant.
 *
 * - `status` (B8): every chain with a request dated in the last N days.
 * - `ask` (B5): files an ask for the current session's chain and prints the
 *   push text. It never stops the session.
 * - `approve`, `deny`, `grant` (B6): Justin's, through his /budget command;
 *   each refuses (exit 3, nothing written) unless the running session's
 *   latest typed line is /budget (budget-guard.ts).
 *
 * The knob is componentConfig.thread.budget (budget-knob.ts). Mode off: `ask`
 * exits 3; everything else works. Nothing here refuses, slows or warns any
 * session: the heads-ups and the brake are dispatch 4 (home-base-5pvrz.4).
 */

import type {ResolvedBudgetConfig} from './budget-knob';
import type {QuotaRateFamily} from './defaults';
import type {EnvLike} from './paths';
import type {IndexedSession} from './session-index';

import {readdirSync, statSync} from 'node:fs';

import {
  fieldLines,
  type OutputStyle,
  outputStyle,
  sectionHeader,
  spacedList,
  stepColumn,
  wrapHanging,
} from '../cli-style';
import {writeStdout} from '../write-stdout';
import {
  type BudgetChainReaders,
  type ChainSpend,
  measureChainSpend,
  realBudgetChainReaders,
  recentSessions,
  sessionBeadOf,
} from './budget-chain';
import {costCacheDir} from './budget-cost-cache';
import {BUDGET_COMMAND, latestTypedLine} from './budget-guard';
import {
  appendLine,
  ASK_ID_PATTERN,
  type AskLine,
  asksLedgerPath,
  type AskState,
  asksView,
  budgetOfChain,
  type ChainBudget,
  type DecisionLine,
  type GrantLine,
  grantsLedgerPath,
  type MalformedLine,
  nextAskId,
  readAsksLedger,
  readGrantsLedger,
  serializeAskLedgerLine,
  serializeGrantLine,
  withLedgerLock,
} from './budget-ledger';
import {resolveThreadConfig} from './config';
import {QUOTA_RATE_FAMILIES} from './defaults';
import {transcriptsRoot} from './facts';
import {chainOf} from './goal-attribution';
import {type Attendance, attendanceOf, type TypedReading} from './quota-group';
import {quotaLimitsOf} from './quota-knob';
import {readTypedTail} from './quota-read';
import {type FamilySpend, weekSpendOf} from './quota-spend';

// ---------------------------------------------------------------------------
// Shared
// ---------------------------------------------------------------------------

export interface BudgetContext {
  config: ResolvedBudgetConfig;
  /**
   * List-price dollars per 1 % of Justin's week, per model family: the spend
   * quota's weights, componentConfig.thread.quota.dollarsPerWeekPercent
   * (home-base-5pvrz.6: the week share; no weights of its own).
   */
  dollarsPerWeekPercent: Readonly<Record<QuotaRateFamily, number>>;
  env: EnvLike;
  /** Minutes since Justin's latest typed line that still count as attended. */
  graceMinutes: number;
  nowMs: number;
  readers: BudgetChainReaders;
}

export interface CommandOutcome {
  exitCode: 0 | 1 | 2 | 3;
  text: string;
}

function money(usd: number): string {
  return `$${usd.toFixed(2)}`;
}

function sessionIdOf(env: EnvLike): string | null {
  const id = env.CLAUDE_CODE_SESSION_ID;
  return id == null || id === '' ? null : id;
}

/** A positive finite number, or null. `Number('')` is 0, refused. */
function positiveUsd(raw: string | null): number | null {
  if (raw == null || raw.trim() === '') return null;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : null;
}

function percentOf(spent: number, budget: number): number {
  return budget > 0 ? (spent / budget) * 100 : Infinity;
}

// ---------------------------------------------------------------------------
// Attendance: a line Justin typed in the chain within the grace
// ---------------------------------------------------------------------------

/**
 * The chain's typed reading over the members whose main transcript changed
 * within the grace (an older file holds no line typed since). quota-read's
 * tail reader, so a long transcript is read back only to the grace's start.
 */
export function chainTypedReading(
  chain: ChainSpend,
  nowMs: number,
  graceMinutes: number,
): TypedReading {
  const sinceMs = nowMs - graceMinutes * 60_000;
  let latest: number | null = null;
  const problems: string[] = [];
  for (const member of chain.members) {
    const path = member.spend.mainPath;
    if (path == null) {
      problems.push(`${member.sessionId} has no transcript to read`);
      continue;
    }
    let mtimeMs: number;
    try {
      mtimeMs = statSync(path).mtimeMs;
    } catch (error) {
      problems.push(
        `${path}: ${error instanceof Error ? error.message : String(error)}`,
      );
      continue;
    }
    if (mtimeMs < sinceMs) continue;
    const tail = readTypedTail(path, {
      dropFirstPrompt: member.spawnKickoff,
      sinceMs,
    });
    if (tail.kind === 'failed') {
      problems.push(`${path}: ${tail.reason}`);
      continue;
    }
    if (
      tail.latestTypedAtMs != null &&
      (latest == null || tail.latestTypedAtMs > latest)
    ) {
      latest = tail.latestTypedAtMs;
    }
  }
  return problems.length > 0
    ? {kind: 'partial', latestTypedAtMs: latest, reason: problems.join('; ')}
    : {kind: 'complete', latestTypedAtMs: latest};
}

// ---------------------------------------------------------------------------
// Week share (home-base-5pvrz.6)
// ---------------------------------------------------------------------------

/** Said once in each view's header: the share is an estimate. */
export const WEEK_SHARE_LABEL = '% of week, estimated at list price';

export type WeekShare =
  | {
      byFamily: Record<QuotaRateFamily, FamilySpend>;
      kind: 'atLeast';
      /** Why the chain's dollars, so its share, are a lower bound. */
      reasons: string[];
      weekPercent: number;
    }
  | {
      byFamily: Record<QuotaRateFamily, FamilySpend>;
      kind: 'known';
      weekPercent: number;
    }
  | {kind: 'unknown'; reason: string};

/**
 * A chain's spend as an estimated share of Justin's week (home-base-5pvrz.6):
 * its dollars by model through the spend quota's own conversion (quota-spend.ts
 * `weekSpendOf`; home-base-ys9t7.5 D1: list-price dollars per 1 % of the week,
 * per model family, haiku and any other family at the `other` rate). No
 * weights of its own.
 *
 * CRITICAL RULE 7. A chain whose dollars are "at least" has a share that is
 * "at least", with the same reasons. A share that cannot be converted is
 * `unknown` with the reason, shown as "?", never as 0: the dollars by model do
 * not add up to the chain's dollars, the conversion is not a finite number, or
 * nothing the chain spent could be priced.
 */
export function weekShareOf(
  chain: Pick<ChainSpend, 'incomplete' | 'usd' | 'usdByModel'>,
  dollarsPerWeekPercent: Readonly<Record<QuotaRateFamily, number>>,
): WeekShare {
  const splitUsd = Object.values(chain.usdByModel).reduce(
    (sum, usd) => sum + usd,
    0,
  );
  if (Math.abs(splitUsd - chain.usd) > 1e-6 * Math.max(1, chain.usd)) {
    return {
      kind: 'unknown',
      reason: `its dollars by model add up to ${money(splitUsd)}, not to its ${money(chain.usd)}, so they cannot be converted`,
    };
  }
  const spend = weekSpendOf(
    {
      byModel: Object.fromEntries(
        Object.entries(chain.usdByModel).map(([model, usd]) => [
          model,
          {unknownReason: null, usd},
        ]),
      ),
    },
    dollarsPerWeekPercent,
  );
  if (spend.kind === 'unknown') return {kind: 'unknown', reason: spend.reason};
  if (!Number.isFinite(spend.weekPercent)) {
    return {
      kind: 'unknown',
      reason: `the conversion gave ${String(spend.weekPercent)} with dollars per 1 % of the week ${JSON.stringify(dollarsPerWeekPercent)}`,
    };
  }
  if (chain.incomplete.length === 0) {
    return {
      byFamily: spend.byFamily,
      kind: 'known',
      weekPercent: spend.weekPercent,
    };
  }
  if (spend.weekPercent > 0) {
    return {
      byFamily: spend.byFamily,
      kind: 'atLeast',
      reasons: [...chain.incomplete],
      weekPercent: spend.weekPercent,
    };
  }
  return {
    kind: 'unknown',
    reason: `nothing it spent could be priced: ${chain.incomplete.join('; ')}`,
  };
}

function sharePercentText(percent: number): string {
  if (percent === 0) return '0%';
  if (percent < 0.01) return '<0.01%';
  return `${percent < 1 ? percent.toFixed(2) : percent.toFixed(1)}%`;
}

/** "2.6%", "≥2.6%", or "?" for a share that cannot be converted. */
export function weekShareText(share: WeekShare): string {
  if (share.kind === 'unknown') return '?';
  const text = sharePercentText(share.weekPercent);
  if (share.kind === 'known') return text;
  return text.startsWith('<') ? '>0%' : `≥${text}`;
}

// ---------------------------------------------------------------------------
// Status (B8)
// ---------------------------------------------------------------------------

export interface ChainRow {
  attendance: Attendance;
  budget: ChainBudget;
  chain: ChainSpend;
  /** True for the chain of the session running the command. */
  current: boolean;
  pendingAsks: AskLine[];
  /** Spent over budget, in percent. */
  percent: number;
  /** Spent as an estimated share of Justin's week (home-base-5pvrz.6). */
  weekShare: WeekShare;
}

export interface UnsettledGroup {
  reason: string;
  sessionIds: string[];
}

export type CurrentChain =
  | {kind: 'none'; reason: string}
  | {kind: 'row'; root: string}
  | {kind: 'unknown'; reason: string};

export interface StatusReport {
  asks: {
    kind: 'failed' | 'missing' | 'read';
    malformed: MalformedLine[];
    path: string;
    /** Lines that parse but do not fit, and a read failure's reason. */
    problems: string[];
  };
  chains: ChainRow[];
  current: CurrentChain;
  days: number;
  grants: {
    kind: 'failed' | 'missing' | 'read';
    malformed: MalformedLine[];
    path: string;
  };
  knob: {
    defaultUsd: number;
    mayorDefaultUsd: number;
    mode: string;
    warnPercent: number;
  };
  /** Sessions active in the window that are in no chain, by reason. */
  notInChain: UnsettledGroup[];
  nowMs: number;
  read: {
    bytesPriced: number;
    files: {cold: number; unchanged: number; warm: number};
    ms: number;
  };
  sinceMs: number;
  /** Active sessions whose chain could not be walked, by reason. */
  unknownChains: UnsettledGroup[];
  /** What each row's week share was converted with (home-base-5pvrz.6). */
  weekShare: {
    dollarsPerWeekPercent: Readonly<Record<QuotaRateFamily, number>>;
    label: string;
  };
}

function addTo(groups: UnsettledGroup[], reason: string, id: string): void {
  const group = groups.find((one) => one.reason === reason);
  if (group == null) groups.push({reason, sessionIds: [id]});
  else group.sessionIds.push(id);
}

/** Gather every chain active in the window (B8). */
export function gatherBudgetStatus(
  context: BudgetContext,
  input: {
    days: number;
    listDir?: (dir: string) => string[];
    root?: string;
  },
): StatusReport {
  const started = Date.now();
  const {config, env, nowMs, readers} = context;
  const sinceMs = nowMs - input.days * 24 * 60 * 60_000;
  const asksRead = readAsksLedger(env);
  const grantsRead = readGrantsLedger(env);
  const view =
    asksRead.kind === 'read'
      ? asksView(asksRead.entries)
      : {byId: new Map<string, AskState>(), problems: []};
  const index = readers.readIndex();
  const indexed = new Map<string, IndexedSession>(
    index.kind === 'read'
      ? index.sessions.map((session) => [session.sessionId, session])
      : [],
  );
  const candidates = recentSessions(
    input.root ?? transcriptsRoot(env),
    sinceMs,
    input.listDir ?? ((dir) => readdirSync(dir)),
  );
  const notInChain: UnsettledGroup[] = [];
  const unknownChains: UnsettledGroup[] = [];
  const chainsByRoot = new Map<string, ChainSpend>();
  const seenBeads = new Set<string>();
  const totals = {bytesPriced: 0, cold: 0, unchanged: 0, warm: 0};
  const measure = (beadId: string, sessionId: string): ChainSpend | null => {
    const read = measureChainSpend(beadId, readers, {indexed});
    if (read.kind === 'unknown') {
      addTo(unknownChains, read.reason, sessionId);
      return null;
    }
    for (const member of read.members) {
      seenBeads.add(member.beadId);
      totals.bytesPriced += member.spend.bytesPriced;
      totals.cold += member.spend.modes.cold;
      totals.warm += member.spend.modes.warm;
      totals.unchanged += member.spend.modes.unchanged;
    }
    chainsByRoot.set(read.root, read);
    return read;
  };
  for (const candidate of candidates) {
    const lookup = sessionBeadOf(candidate.sessionId, {
      readIndex: () => index,
    });
    if (lookup.kind === 'none') {
      addTo(
        notInChain,
        lookup.reason
          .replace(`session ${candidate.sessionId}`, 'the session')
          .replace(candidate.sessionId, 'the session'),
        candidate.sessionId,
      );
      continue;
    }
    if (seenBeads.has(lookup.beadId)) continue;
    measure(lookup.beadId, candidate.sessionId);
  }
  // The current session's own chain, active in the window or not.
  let current: CurrentChain;
  const own = sessionBeadOf(sessionIdOf(env), {readIndex: () => index});
  if (own.kind === 'none') current = {kind: 'none', reason: own.reason};
  else {
    let chain = [...chainsByRoot.values()].find((one) =>
      one.members.some((member) => member.beadId === own.beadId),
    );
    if (chain == null) {
      const read = measureChainSpend(own.beadId, readers, {indexed});
      if (read.kind === 'chain') {
        chain = read;
        chainsByRoot.set(read.root, read);
      }
      current =
        read.kind === 'chain'
          ? {kind: 'row', root: read.root}
          : {kind: 'unknown', reason: read.reason};
    } else {
      current = {kind: 'row', root: chain.root};
    }
  }
  const rows: ChainRow[] = [];
  for (const chain of chainsByRoot.values()) {
    const isCurrent = current.kind === 'row' && current.root === chain.root;
    if (
      !isCurrent &&
      (chain.latestAtMs == null || chain.latestAtMs < sinceMs)
    ) {
      continue;
    }
    const budget = budgetOfChain({
      chainRoot: chain.root,
      defaultUsd: config.defaultUsd,
      grants: grantsRead,
      isMayor: chain.isMayor,
      mayorDefaultUsd: config.mayorDefaultUsd,
    });
    const pendingAsks = [...view.byId.values()]
      .filter(
        (state) => state.decision == null && state.ask.chainRoot === chain.root,
      )
      .map((state) => state.ask);
    rows.push({
      attendance: attendanceOf(
        chainTypedReading(chain, nowMs, context.graceMinutes),
        nowMs,
        context.graceMinutes,
      ),
      budget,
      chain,
      current: isCurrent,
      pendingAsks,
      percent: percentOf(chain.usd, budget.usd),
      weekShare: weekShareOf(chain, context.dollarsPerWeekPercent),
    });
  }
  rows.sort((a, b) =>
    b.percent === a.percent ? b.chain.usd - a.chain.usd : b.percent - a.percent,
  );
  return {
    asks: {
      kind: asksRead.kind,
      malformed: asksRead.kind === 'read' ? asksRead.malformed : [],
      path: asksRead.path,
      problems: [
        ...view.problems,
        ...(asksRead.kind === 'failed' ? [asksRead.error] : []),
      ],
    },
    chains: rows,
    current,
    days: input.days,
    grants: {
      kind: grantsRead.kind,
      malformed: grantsRead.kind === 'read' ? grantsRead.malformed : [],
      path: grantsRead.path,
    },
    knob: {
      defaultUsd: config.defaultUsd,
      mayorDefaultUsd: config.mayorDefaultUsd,
      mode: config.mode,
      warnPercent: config.warnPercent,
    },
    notInChain,
    nowMs,
    read: {
      bytesPriced: totals.bytesPriced,
      files: {
        cold: totals.cold,
        unchanged: totals.unchanged,
        warm: totals.warm,
      },
      ms: Date.now() - started,
    },
    sinceMs,
    unknownChains,
    weekShare: {
      dollarsPerWeekPercent: context.dollarsPerWeekPercent,
      label: WEEK_SHARE_LABEL,
    },
  };
}

function spentText(row: ChainRow): string {
  const atLeast = row.chain.incomplete.length > 0;
  const budgetAtLeast = row.budget.atLeast.length > 0;
  return `${atLeast ? 'at least ' : ''}${money(row.chain.usd)} of ${budgetAtLeast ? 'at least ' : ''}${money(row.budget.usd)} (${atLeast ? '≥' : ''}${Math.round(row.percent)}%)`;
}

function attendedText(attendance: Attendance, nowMs: number): string {
  if (attendance.kind === 'attended') {
    const minutes = Math.max(
      0,
      Math.round((nowMs - attendance.latestTypedAtMs) / 60_000),
    );
    return `yes (Justin typed ${minutes} min ago)`;
  }
  if (attendance.kind === 'unattended') return 'no';
  return `unknown (${attendance.reason})`;
}

function chainTitle(chain: ChainSpend): string {
  return `${chain.repo ?? '(repo unknown)'} · ${chain.title ?? `(title of ${chain.root} unknown)`}`;
}

function rowBlock(
  row: ChainRow,
  report: StatusReport,
  style: OutputStyle,
): string {
  const {chain} = row;
  const header = wrapHanging(
    `${row.current ? '▶ ' : ''}${chainTitle(chain)}`,
    {hang: stepColumn(1), indent: stepColumn(0), width: style.width},
  );
  const budgetParts = [
    `${money(row.budget.defaultUsd)} ${chain.isMayor ? 'mayor default' : 'default'}`,
    ...(row.budget.grants.length > 0
      ? [
          `${money(row.budget.grantsUsd)} in ${row.budget.grants.length} grant(s)`,
        ]
      : []),
  ];
  const fields = [
    {
      label: 'chain',
      value: `${chain.root} (${chain.members.length} ${chain.members.length === 1 ? 'session' : 'sessions'})${row.current ? ', this session’s chain' : ''}`,
    },
    {label: 'spent', value: spentText(row)},
    {
      label: 'week share',
      value:
        row.weekShare.kind === 'unknown'
          ? `? (${row.weekShare.reason})`
          : weekShareText(row.weekShare),
    },
    {label: 'budget', value: budgetParts.join(' + ')},
    {label: 'mayor', value: chain.isMayor ? 'yes' : 'no'},
    {label: 'attended', value: attendedText(row.attendance, report.nowMs)},
    {
      label: 'asks',
      value:
        row.pendingAsks.length === 0
          ? 'none pending'
          : row.pendingAsks
              .map(
                (ask) =>
                  `${ask.id}: ${money(ask.usd)} pending, asked ${ask.at}`,
              )
              .join('\n'),
    },
  ];
  if (row.percent >= report.knob.warnPercent) {
    fields.push({
      label: 'note',
      value: `at or past ${report.knob.warnPercent}% of its budget`,
    });
  }
  const why = [...chain.incomplete, ...row.budget.atLeast];
  if (why.length > 0)
    fields.push({label: 'why at least', value: why.join('\n')});
  return `${header}\n${fieldLines(fields, {color: style.color, indent: stepColumn(1), width: style.width})}`;
}

/** The full view, and its exit code. */
export function renderBudgetStatus(
  report: StatusReport,
  style: OutputStyle,
): CommandOutcome {
  const body = (text: string): string =>
    wrapHanging(text, {
      hang: stepColumn(0),
      indent: stepColumn(0),
      width: style.width,
    });
  const blocks = [
    sectionHeader('Session chain budgets', {color: style.color, emoji: '💰'}),
    body(
      `${report.chains.length} ${report.chains.length === 1 ? 'chain' : 'chains'} with a request in the last ${report.days} ${report.days === 1 ? 'day' : 'days'}, highest share first. A chain's spend is its whole life, every session and subagent, at list price.`,
    ),
    body(
      `Defaults: ${money(report.knob.defaultUsd)} a chain, ${money(report.knob.mayorDefaultUsd)} a mayor chain. Mode: ${report.knob.mode}.`,
    ),
    body(
      `Week share: ${report.weekShare.label}. Each model's dollars are converted with the spend quota's dollars per 1% of the week: ${QUOTA_RATE_FAMILIES.map((family) => `${family} ${money(report.weekShare.dollarsPerWeekPercent[family])}`).join(', ')} (componentConfig.thread.quota.dollarsPerWeekPercent).`,
    ),
  ];
  for (const row of report.chains) blocks.push(rowBlock(row, report, style));
  blocks.push(
    body(
      report.current.kind === 'row'
        ? `This session's chain: ${report.current.root}, marked ▶ above.`
        : report.current.kind === 'unknown'
          ? `This session's chain could not be walked: ${report.current.reason}.`
          : `This session is in no chain: ${report.current.reason}.`,
    ),
  );
  const problems: string[] = [];
  for (const group of report.unknownChains) {
    problems.push(
      `${group.sessionIds.length} active session(s) whose chain could not be walked: ${group.reason}`,
    );
  }
  for (const group of report.notInChain) {
    problems.push(
      `${group.sessionIds.length} active session(s) in no chain, not shown: ${group.reason}`,
    );
  }
  let exitCode: 0 | 1 = 0;
  if (report.asks.kind === 'failed' || report.grants.kind === 'failed') {
    exitCode = 1;
  }
  for (const line of report.asks.malformed) {
    exitCode = 1;
    problems.push(
      `${report.asks.path} line ${line.lineNumber}: ${line.reason}`,
    );
  }
  for (const line of report.grants.malformed) {
    exitCode = 1;
    problems.push(
      `${report.grants.path} line ${line.lineNumber}: ${line.reason}`,
    );
  }
  problems.push(...report.asks.problems);
  if (problems.length > 0) {
    blocks.push(
      sectionHeader('Not shown, or not read', {
        color: style.color,
        emoji: '⚠️',
      }),
      body(problems.join('\n\n')),
    );
  }
  const {files} = report.read;
  blocks.push(
    body(
      `Read in ${(report.read.ms / 1000).toFixed(1)} s: ${files.cold + files.warm + files.unchanged} transcript files, ${files.cold} read whole, ${files.warm} read past their cache, ${files.unchanged} unchanged (${(report.read.bytesPriced / 1_048_576).toFixed(1)} MB priced).`,
    ),
  );
  return {exitCode, text: `${spacedList(blocks)}\n`};
}

/** At most 6 lines, for the mayor (B8). */
export function renderBudgetBrief(report: StatusReport): string {
  const warn = report.chains.filter(
    (row) => row.percent >= report.knob.warnPercent,
  ).length;
  const pending = report.chains.reduce(
    (sum, row) => sum + row.pendingAsks.length,
    0,
  );
  const lines = [
    `💰 Budgets, last ${report.days} ${report.days === 1 ? 'day' : 'days'}: ${report.chains.length} ${report.chains.length === 1 ? 'chain' : 'chains'}, ${warn} at or past ${report.knob.warnPercent}%, ${pending} pending ${pending === 1 ? 'ask' : 'asks'}; wk = ${report.weekShare.label}`,
  ];
  const shown =
    report.chains.length <= 5 ? report.chains : report.chains.slice(0, 4);
  for (const row of shown) {
    const atLeast = row.chain.incomplete.length > 0 ? '≥' : '';
    const marks = [
      ...(row.chain.isMayor ? ['mayor'] : []),
      ...(row.attendance.kind === 'attended' ? ['attended'] : []),
      ...(row.pendingAsks.length > 0
        ? [row.pendingAsks.map((ask) => ask.id).join(' ')]
        : []),
    ];
    const title = (row.chain.title ?? row.chain.root).slice(0, 48);
    lines.push(
      `  ${atLeast}${Math.round(row.percent)}%  ${atLeast}${money(row.chain.usd)}/${money(row.budget.usd)}  ${weekShareText(row.weekShare)} wk  ${row.chain.repo ?? '?'}  ${title}${marks.length > 0 ? ` (${marks.join(', ')})` : ''}`,
    );
  }
  if (shown.length < report.chains.length) {
    lines.push(
      `  +${report.chains.length - shown.length} more: bun run justin-sdk thread budget status`,
    );
  }
  return `${lines.join('\n')}\n`;
}

/** The report as JSON (`--json`): the same rows the views print. */
export function budgetStatusJson(report: StatusReport): unknown {
  return {
    asks: report.asks,
    chains: report.chains.map((row) => ({
      attendance: row.attendance,
      budget: row.budget,
      current: row.current,
      incomplete: row.chain.incomplete,
      isMayor: row.chain.isMayor,
      latestAtMs: row.chain.latestAtMs,
      members: row.chain.members.map((member) => ({
        beadId: member.beadId,
        files: member.spend.files,
        incomplete: member.spend.incomplete,
        repo: member.repo,
        requests: member.spend.requests,
        sessionId: member.sessionId,
        usd: member.spend.usd,
      })),
      pendingAsks: row.pendingAsks,
      percent: row.percent,
      repo: row.chain.repo,
      root: row.chain.root,
      spentAtLeast: row.chain.incomplete.length > 0,
      spentUsd: row.chain.usd,
      spentUsdByModel: row.chain.usdByModel,
      title: row.chain.title,
      weekShare: row.weekShare,
    })),
    current: report.current,
    days: report.days,
    grants: report.grants,
    knob: report.knob,
    notInChain: report.notInChain,
    nowMs: report.nowMs,
    read: report.read,
    sinceMs: report.sinceMs,
    unknownChains: report.unknownChains,
    weekShare: report.weekShare,
  };
}

// ---------------------------------------------------------------------------
// Ask (B5)
// ---------------------------------------------------------------------------

/** The push text: one paragraph that stands alone (B5). */
export function pushText(input: {
  ask: AskLine;
  repo: string | null;
  title: string | null;
}): string {
  const {ask} = input;
  const where = `${input.repo ?? 'a'} session chain "${input.title ?? ask.chainRoot}" (${ask.chainRoot})`;
  return `Budget ask ${ask.id}: the ${where} has spent ${ask.spentAtLeast ? 'at least ' : ''}${money(ask.spentUsd)} of its ${money(ask.budgetUsd)} budget and asks for ${money(ask.usd)} more. Why: ${ask.why.trim()} Answer with /budget approve ${ask.id} or /budget deny ${ask.id}.`;
}

export function runBudgetAsk(
  context: BudgetContext,
  args: {usd: string | null; why: string | null},
): CommandOutcome {
  const {config, env, readers} = context;
  if (config.mode === 'off') {
    return {
      exitCode: 3,
      text: 'thread budget ask: off (componentConfig.thread.budget.mode is "off"); nothing was written.\n',
    };
  }
  const usd = positiveUsd(args.usd);
  if (usd == null) {
    return {
      exitCode: 2,
      text: `thread budget ask: --usd must be a positive number of dollars (got ${JSON.stringify(args.usd ?? null)}); nothing was written.\n`,
    };
  }
  const why = args.why?.trim() ?? '';
  if (why === '') {
    return {
      exitCode: 2,
      text: 'thread budget ask: --why is empty; say what it will build, why it is worth it and how the estimate was made. Nothing was written.\n',
    };
  }
  const sessionId = sessionIdOf(env);
  const own = sessionBeadOf(sessionId, readers);
  if (own.kind === 'none') {
    return {
      exitCode: 1,
      text: `thread budget ask: this session is in no chain: ${own.reason}. Nothing was written.\n`,
    };
  }
  const chain = measureChainSpend(own.beadId, readers);
  if (chain.kind === 'unknown') {
    return {
      exitCode: 1,
      text: `thread budget ask: this session's chain could not be walked: ${chain.reason}. Nothing was written.\n`,
    };
  }
  const budget = budgetOfChain({
    chainRoot: chain.root,
    defaultUsd: config.defaultUsd,
    grants: readGrantsLedger(env),
    isMayor: chain.isMayor,
    mayorDefaultUsd: config.mayorDefaultUsd,
  });
  const written = withLedgerLock(env, () => {
    const ledger = readAsksLedger(env);
    if (ledger.kind === 'failed') {
      return {error: `${ledger.path} could not be read: ${ledger.error}`};
    }
    const ask: AskLine = {
      at: new Date(context.nowMs).toISOString(),
      budgetUsd: budget.usd,
      chainRoot: chain.root,
      id: nextAskId(ledger.kind === 'read' ? ledger.text : ''),
      kind: 'ask',
      sessionBeadId: own.beadId,
      sessionId,
      spentAtLeast: chain.incomplete.length > 0,
      spentUsd: chain.usd,
      usd,
      why,
    };
    const failure = appendLine(
      asksLedgerPath(env),
      serializeAskLedgerLine(ask),
    );
    return failure == null ? {ask} : {error: failure};
  });
  if (written.kind === 'failed') {
    return {
      exitCode: 1,
      text: `thread budget ask: ${written.reason}; nothing was written.\n`,
    };
  }
  if ('error' in written.value) {
    return {
      exitCode: 1,
      text: `thread budget ask: ${written.value.error}; nothing was written.\n`,
    };
  }
  const {ask} = written.value;
  const push = pushText({ask, repo: chain.repo, title: chain.title});
  return {
    exitCode: 0,
    text: [
      `Filed budget ask ${ask.id} for chain ${chain.root}.`,
      `Spent: ${ask.spentAtLeast ? 'at least ' : ''}${money(ask.spentUsd)} of ${money(ask.budgetUsd)}. Asked: ${money(ask.usd)} more.`,
      '',
      'Push text:',
      '',
      push,
      '',
      `Send the push text above with your PushNotification tool now, then keep working: the ask does not stop this session. Justin answers with /budget approve ${ask.id} or /budget deny ${ask.id}.`,
      '',
    ].join('\n'),
  };
}

// ---------------------------------------------------------------------------
// Approve, deny, grant (B6)
// ---------------------------------------------------------------------------

export type GuardVerdict = {kind: 'pass'} | {kind: 'refuse'; reason: string};

/** B6: the running session's latest typed line must be a /budget command. */
export function budgetGuard(context: BudgetContext): GuardVerdict {
  const sessionId = sessionIdOf(context.env);
  if (sessionId == null) {
    return {
      kind: 'refuse',
      reason:
        'CLAUDE_CODE_SESSION_ID is not set, so no typed /budget can be checked',
    };
  }
  const found = context.readers.findTranscript(sessionId);
  if (found.status !== 'found') {
    return {
      kind: 'refuse',
      reason:
        found.status === 'failed'
          ? `this session's transcript could not be looked for: ${found.error}`
          : `this session's transcript is not under ${found.searched}`,
    };
  }
  const latest = latestTypedLine(found.path);
  if (latest.kind === 'budget') return {kind: 'pass'};
  return {
    kind: 'refuse',
    reason:
      latest.kind === 'failed'
        ? `this session's transcript could not be read: ${latest.reason}`
        : latest.kind === 'none'
          ? 'Justin has typed nothing in this session'
          : `the latest line Justin typed in this session is not /${BUDGET_COMMAND} (it is "${latest.text}")`,
  };
}

function refused(command: string, verdict: {reason: string}): CommandOutcome {
  return {
    exitCode: 3,
    text: `thread budget ${command}: refused, nothing written: ${verdict.reason}. Only Justin's /budget command may run it.\n`,
  };
}

function decide(
  context: BudgetContext,
  args: {id: string; kind: 'approved' | 'denied'; usd: string | null},
): CommandOutcome {
  const command = args.kind === 'approved' ? 'approve' : 'deny';
  const verdict = budgetGuard(context);
  if (verdict.kind === 'refuse') return refused(command, verdict);
  const id = args.id.trim();
  if (!ASK_ID_PATTERN.test(id)) {
    return {
      exitCode: 2,
      text: `thread budget ${command}: ${JSON.stringify(id)} is not an ask id (B101, B102, …); nothing was written.\n`,
    };
  }
  let override: number | null = null;
  if (args.usd != null) {
    override = positiveUsd(args.usd);
    if (override == null || args.kind === 'denied') {
      return {
        exitCode: 2,
        text: `thread budget ${command}: --usd must be a positive number of dollars, and only with approve (got ${JSON.stringify(args.usd)}); nothing was written.\n`,
      };
    }
  }
  const {env} = context;
  const bySessionId = sessionIdOf(env);
  const outcome = withLedgerLock(env, (): CommandOutcome => {
    const ledger = readAsksLedger(env);
    if (ledger.kind === 'failed') {
      return {
        exitCode: 1,
        text: `thread budget ${command}: ${ledger.path} could not be read: ${ledger.error}; nothing was written.\n`,
      };
    }
    const view = asksView(ledger.kind === 'read' ? ledger.entries : []);
    const state = view.byId.get(id);
    if (state == null) {
      return {
        exitCode: 2,
        text: `thread budget ${command}: no ask ${id} in ${ledger.path}; nothing was written.\n`,
      };
    }
    if (state.decision != null) {
      return {
        exitCode: 2,
        text: `thread budget ${command}: ${id} was already ${state.decision.kind} at ${state.decision.at}; nothing was written.\n`,
      };
    }
    const at = new Date(context.nowMs).toISOString();
    const usd = args.kind === 'approved' ? (override ?? state.ask.usd) : null;
    const decision: DecisionLine = {at, bySessionId, id, kind: args.kind, usd};
    const failure = appendLine(
      asksLedgerPath(env),
      serializeAskLedgerLine(decision),
    );
    if (failure != null) {
      return {
        exitCode: 1,
        text: `thread budget ${command}: could not write ${failure}; nothing was written.\n`,
      };
    }
    if (usd == null) {
      return {
        exitCode: 0,
        text: `Denied ${id} (${money(state.ask.usd)} for chain ${state.ask.chainRoot}).\n`,
      };
    }
    const grant: GrantLine = {
      askId: id,
      at,
      bySessionId,
      chainRoot: state.ask.chainRoot,
      note: null,
      usd,
    };
    const grantFailure = appendLine(
      grantsLedgerPath(env),
      serializeGrantLine(grant),
    );
    if (grantFailure != null) {
      return {
        exitCode: 1,
        text: `thread budget approve: ${id} is recorded as approved, but its grant could not be written: ${grantFailure}. Run \`thread budget grant ${state.ask.chainRoot} --usd ${usd}\` from /budget to add it.\n`,
      };
    }
    return {
      exitCode: 0,
      text: `Approved ${id}: ${money(usd)} more for chain ${state.ask.chainRoot} (its budget was ${money(state.ask.budgetUsd)} when asked). \`thread budget status\` shows it.\n`,
    };
  });
  if (outcome.kind === 'failed') {
    return {
      exitCode: 1,
      text: `thread budget ${command}: ${outcome.reason}; nothing was written.\n`,
    };
  }
  return outcome.value;
}

export function runBudgetApprove(
  context: BudgetContext,
  args: {id: string; usd: string | null},
): CommandOutcome {
  return decide(context, {...args, kind: 'approved'});
}

export function runBudgetDeny(
  context: BudgetContext,
  args: {id: string},
): CommandOutcome {
  return decide(context, {id: args.id, kind: 'denied', usd: null});
}

/** A session id, a session bead or a chain root, to its chain's root. */
export function resolveGrantTarget(
  target: string,
  readers: BudgetChainReaders,
):
  | {kind: 'found'; root: string}
  | {exitCode: 1 | 2; kind: 'failed'; reason: string} {
  let beadId = target;
  const index = readers.readIndex();
  if (index.kind === 'read') {
    const session = index.sessions.find((one) => one.sessionId === target);
    if (session != null) {
      const own = sessionBeadOf(target, {readIndex: () => index});
      if (own.kind === 'none') {
        return {exitCode: 1, kind: 'failed', reason: own.reason};
      }
      beadId = own.beadId;
    }
  }
  const shown = readers.showBead(beadId);
  if (shown.kind === 'notFound') {
    return {
      exitCode: 2,
      kind: 'failed',
      reason: `${target} is neither a session in the sessions index nor a bead the exports hold (${shown.reason})`,
    };
  }
  // The walk only: a grant needs the root, not the dollars.
  const chain = chainOf(beadId, readers.showBead);
  return chain.kind === 'chain'
    ? {kind: 'found', root: chain.root}
    : {exitCode: 1, kind: 'failed', reason: chain.reason};
}

export function runBudgetGrant(
  context: BudgetContext,
  args: {note: string | null; target: string; usd: string | null},
): CommandOutcome {
  const verdict = budgetGuard(context);
  if (verdict.kind === 'refuse') return refused('grant', verdict);
  const usd = positiveUsd(args.usd);
  if (usd == null) {
    return {
      exitCode: 2,
      text: `thread budget grant: --usd must be a positive number of dollars (got ${JSON.stringify(args.usd ?? null)}); nothing was written.\n`,
    };
  }
  const target = args.target.trim();
  if (target === '') {
    return {
      exitCode: 2,
      text: 'thread budget grant: name a session id, a session bead or a chain root; nothing was written.\n',
    };
  }
  const resolved = resolveGrantTarget(target, context.readers);
  if (resolved.kind === 'failed') {
    return {
      exitCode: resolved.exitCode,
      text: `thread budget grant: ${resolved.reason}; nothing was written.\n`,
    };
  }
  const note = args.note?.trim() ?? '';
  const grant: GrantLine = {
    askId: null,
    at: new Date(context.nowMs).toISOString(),
    bySessionId: sessionIdOf(context.env),
    chainRoot: resolved.root,
    note: note === '' ? null : note,
    usd,
  };
  const outcome = withLedgerLock(context.env, () =>
    appendLine(grantsLedgerPath(context.env), serializeGrantLine(grant)),
  );
  const failure = outcome.kind === 'failed' ? outcome.reason : outcome.value;
  if (failure != null) {
    return {
      exitCode: 1,
      text: `thread budget grant: could not write ${failure}; nothing was written.\n`,
    };
  }
  return {
    exitCode: 0,
    text: `Granted ${money(usd)} to chain ${resolved.root}. \`thread budget status\` shows its new budget.\n`,
  };
}

// ---------------------------------------------------------------------------
// The real runners
// ---------------------------------------------------------------------------

export function realBudgetContext(env: EnvLike = process.env): BudgetContext {
  const config = resolveThreadConfig({cwd: process.cwd(), env});
  return {
    config: config.budget,
    dollarsPerWeekPercent: quotaLimitsOf(config.quota).dollarsPerWeekPercent,
    env,
    graceMinutes: config.quota.attendedGraceMinutes.value,
    nowMs: Date.now(),
    readers: realBudgetChainReaders(env, costCacheDir(env)),
  };
}

export async function runThreadBudgetStatus(input: {
  brief: boolean;
  days: number | null;
  json: boolean;
}): Promise<number> {
  const days = input.days ?? 1;
  if (!Number.isFinite(days) || days <= 0) {
    await writeStdout(
      `thread budget status: --days must be a positive number (got ${String(input.days)}).\n`,
    );
    return 2;
  }
  const context = realBudgetContext();
  const report = gatherBudgetStatus(context, {days});
  const rendered = renderBudgetStatus(
    report,
    outputStyle(process.stdout, context.env),
  );
  await writeStdout(
    input.json
      ? `${JSON.stringify(budgetStatusJson(report), null, 2)}\n`
      : input.brief
        ? renderBudgetBrief(report)
        : rendered.text,
  );
  return rendered.exitCode;
}

export async function runThreadBudgetCommand(
  run: (context: BudgetContext) => CommandOutcome,
): Promise<number> {
  const outcome = run(realBudgetContext());
  await writeStdout(outcome.text);
  return outcome.exitCode;
}
