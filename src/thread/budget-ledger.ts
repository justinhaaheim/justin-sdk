/**
 * THE BUDGET LEDGERS (home-base-5pvrz.3, epic home-base-5pvrz B3, B5, B6).
 * Append-only jsonl beside the estimates ledger, in `<threads state
 * dir>/budget/`:
 *
 *   asks.jsonl   {kind: 'ask', id, at, chainRoot, sessionId, sessionBeadId,
 *                 usd, why, spentUsd, spentAtLeast, budgetUsd}
 *                then {kind: 'approved' | 'denied', id, at, usd, bySessionId}
 *   grants.jsonl {at, chainRoot, usd, askId, bySessionId, note}
 *
 * An ask id is `B<n>`, from B101 up (B5: unmistakable beside Q ids), taken
 * under a lock (an exclusive create, as question-counter.ts takes its lock),
 * so two sessions never take the same id. A decision is checked and written
 * under the same lock, so an ask is never decided twice.
 *
 * A malformed line is REPORTED with its line number, never skipped silently
 * (critical rule 7). A budget read from a grants ledger with a malformed line
 * is "at least": that line may be a grant for the chain.
 */

import type {EnvLike} from './paths';

import {
  appendFileSync,
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {join} from 'node:path';

import {probeErrorMessage, threadsStateDir} from './paths';

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

export function budgetDir(env: EnvLike = process.env): string {
  return join(threadsStateDir(env), 'budget');
}

export function asksLedgerPath(env: EnvLike = process.env): string {
  return join(budgetDir(env), 'asks.jsonl');
}

export function grantsLedgerPath(env: EnvLike = process.env): string {
  return join(budgetDir(env), 'grants.jsonl');
}

/**
 * Grants made with --weekly (home-base-5igc3.41): the same line shape as
 * grants.jsonl, in a file of their own, so an older SDK still pinned in
 * another repo never reads a weekly grant as a lifetime one.
 */
export function weeklyGrantsLedgerPath(env: EnvLike = process.env): string {
  return join(budgetDir(env), 'weekly-grants.jsonl');
}

function lockPath(env: EnvLike): string {
  return join(budgetDir(env), 'ledger.lock');
}

// ---------------------------------------------------------------------------
// Lines
// ---------------------------------------------------------------------------

export interface AskLine {
  at: string;
  /** The chain's budget when asked: default plus grants. */
  budgetUsd: number;
  chainRoot: string;
  id: string;
  kind: 'ask';
  sessionBeadId: string | null;
  sessionId: string | null;
  /** True when `spentUsd` is a lower bound (critical rule 7). */
  spentAtLeast: boolean;
  spentUsd: number;
  /** Dollars asked for, above zero. */
  usd: number;
  why: string;
}

export interface DecisionLine {
  at: string;
  bySessionId: string | null;
  id: string;
  kind: 'approved' | 'denied';
  /** The amount approved; null for a denial. */
  usd: number | null;
}

export type AskLedgerLine = AskLine | DecisionLine;

export interface GrantLine {
  askId: string | null;
  at: string;
  bySessionId: string | null;
  chainRoot: string;
  note: string | null;
  usd: number;
}

export const ASK_ID_PATTERN = /^B[1-9][0-9]{2,}$/;

function isObject(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

/** Field checks that collect every problem of one line. */
function checker(record: Record<string, unknown>) {
  const problems: string[] = [];
  const shown = (key: string): string =>
    JSON.stringify(record[key] ?? (key in record ? null : 'absent'));
  return {
    nullableText(key: string): string | null {
      const value = record[key];
      if (value === null) return null;
      if (typeof value === 'string' && value.trim() !== '') return value;
      problems.push(`${key} is ${shown(key)}`);
      return null;
    },
    number(key: string, options: {positive: boolean}): number {
      const value = record[key];
      if (
        typeof value === 'number' &&
        Number.isFinite(value) &&
        (options.positive ? value > 0 : value >= 0)
      ) {
        return value;
      }
      problems.push(
        `${key} is ${shown(key)}, not a ${options.positive ? 'positive' : 'non-negative'} number`,
      );
      return 0;
    },
    problems,
    text(key: string): string {
      const value = record[key];
      if (typeof value === 'string' && value.trim() !== '') return value;
      problems.push(`${key} is ${shown(key)}`);
      return '';
    },
  };
}

function parseJson(
  raw: string,
): {ok: false; reason: string} | {ok: true; record: Record<string, unknown>} {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (error) {
    return {ok: false, reason: `not JSON: ${probeErrorMessage(error)}`};
  }
  if (!isObject(value)) return {ok: false, reason: 'not a JSON object'};
  return {ok: true, record: value};
}

export function parseAskLedgerLine(
  raw: string,
): {line: AskLedgerLine; ok: true} | {ok: false; reason: string} {
  const parsed = parseJson(raw);
  if (!parsed.ok) return parsed;
  const {record} = parsed;
  const check = checker(record);
  const id = check.text('id');
  if (id !== '' && !ASK_ID_PATTERN.test(id)) {
    check.problems.push(
      `id ${JSON.stringify(id)} is not B followed by 101 or more`,
    );
  }
  const at = check.text('at');
  if (record.kind === 'ask') {
    const chainRoot = check.text('chainRoot');
    const sessionId = check.nullableText('sessionId');
    const sessionBeadId = check.nullableText('sessionBeadId');
    const usd = check.number('usd', {positive: true});
    const why = check.text('why');
    const spentUsd = check.number('spentUsd', {positive: false});
    const budgetUsd = check.number('budgetUsd', {positive: true});
    if (typeof record.spentAtLeast !== 'boolean') {
      check.problems.push(
        `spentAtLeast is ${JSON.stringify(record.spentAtLeast ?? 'absent')}`,
      );
    }
    if (check.problems.length > 0) {
      return {ok: false, reason: check.problems.join('; ')};
    }
    return {
      line: {
        at,
        budgetUsd,
        chainRoot,
        id,
        kind: 'ask',
        sessionBeadId,
        sessionId,
        spentAtLeast: record.spentAtLeast === true,
        spentUsd,
        usd,
        why,
      },
      ok: true,
    };
  }
  if (record.kind === 'approved' || record.kind === 'denied') {
    const bySessionId = check.nullableText('bySessionId');
    let usd: number | null = null;
    if (record.kind === 'approved') usd = check.number('usd', {positive: true});
    else if (record.usd !== null && record.usd !== undefined) {
      check.problems.push(
        `usd of a denial is ${JSON.stringify(record.usd)}, not null`,
      );
    }
    if (check.problems.length > 0) {
      return {ok: false, reason: check.problems.join('; ')};
    }
    return {line: {at, bySessionId, id, kind: record.kind, usd}, ok: true};
  }
  return {
    ok: false,
    reason: `kind is ${JSON.stringify(record.kind ?? 'absent')}, not ask, approved or denied`,
  };
}

export function parseGrantLine(
  raw: string,
): {line: GrantLine; ok: true} | {ok: false; reason: string} {
  const parsed = parseJson(raw);
  if (!parsed.ok) return parsed;
  const check = checker(parsed.record);
  const at = check.text('at');
  const chainRoot = check.text('chainRoot');
  const usd = check.number('usd', {positive: true});
  const askId = check.nullableText('askId');
  const bySessionId = check.nullableText('bySessionId');
  const note = check.nullableText('note');
  if (check.problems.length > 0) {
    return {ok: false, reason: check.problems.join('; ')};
  }
  return {line: {askId, at, bySessionId, chainRoot, note, usd}, ok: true};
}

/** Keys in a fixed order, one line. */
export function serializeAskLedgerLine(line: AskLedgerLine): string {
  if (line.kind === 'ask') {
    return `${JSON.stringify({
      at: line.at,
      budgetUsd: line.budgetUsd,
      chainRoot: line.chainRoot,
      id: line.id,
      kind: line.kind,
      sessionBeadId: line.sessionBeadId,
      sessionId: line.sessionId,
      spentAtLeast: line.spentAtLeast,
      spentUsd: line.spentUsd,
      usd: line.usd,
      why: line.why,
    })}\n`;
  }
  return `${JSON.stringify({
    at: line.at,
    bySessionId: line.bySessionId,
    id: line.id,
    kind: line.kind,
    usd: line.usd,
  })}\n`;
}

export function serializeGrantLine(line: GrantLine): string {
  return `${JSON.stringify({
    askId: line.askId,
    at: line.at,
    bySessionId: line.bySessionId,
    chainRoot: line.chainRoot,
    note: line.note,
    usd: line.usd,
  })}\n`;
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

export interface MalformedLine {
  /** 1-based. */
  lineNumber: number;
  reason: string;
  /** The line itself, cut to 200 characters. */
  text: string;
}

export type JsonlRead<T> =
  | {
      entries: {line: T; lineNumber: number}[];
      kind: 'read';
      malformed: MalformedLine[];
      path: string;
      /** The whole text, for the id scan. */
      text: string;
    }
  | {error: string; kind: 'failed'; path: string}
  | {kind: 'missing'; path: string};

function readJsonl<T>(
  path: string,
  parse: (raw: string) => {line: T; ok: true} | {ok: false; reason: string},
): JsonlRead<T> {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as {code?: string}).code === 'ENOENT') {
      return {kind: 'missing', path};
    }
    return {error: probeErrorMessage(error), kind: 'failed', path};
  }
  const entries: {line: T; lineNumber: number}[] = [];
  const malformed: MalformedLine[] = [];
  text.split('\n').forEach((raw, index) => {
    if (raw.trim() === '') return;
    const parsed = parse(raw);
    if (parsed.ok) entries.push({line: parsed.line, lineNumber: index + 1});
    else {
      malformed.push({
        lineNumber: index + 1,
        reason: parsed.reason,
        text: raw.slice(0, 200),
      });
    }
  });
  return {entries, kind: 'read', malformed, path, text};
}

export function readAsksLedger(
  env: EnvLike = process.env,
): JsonlRead<AskLedgerLine> {
  return readJsonl(asksLedgerPath(env), parseAskLedgerLine);
}

export function readGrantsLedger(
  env: EnvLike = process.env,
): JsonlRead<GrantLine> {
  return readJsonl(grantsLedgerPath(env), parseGrantLine);
}

export function readWeeklyGrantsLedger(
  env: EnvLike = process.env,
): JsonlRead<GrantLine> {
  return readJsonl(weeklyGrantsLedgerPath(env), parseGrantLine);
}

/** One ask and what became of it. */
export interface AskState {
  ask: AskLine;
  decision: DecisionLine | null;
}

export interface AsksView {
  byId: Map<string, AskState>;
  /** Lines that parse but do not fit: a second ask with one id, a decision of no ask. */
  problems: string[];
}

export function asksView(
  entries: readonly {line: AskLedgerLine; lineNumber: number}[],
): AsksView {
  const byId = new Map<string, AskState>();
  const problems: string[] = [];
  for (const {line, lineNumber} of entries) {
    const state = byId.get(line.id);
    if (line.kind === 'ask') {
      if (state != null) {
        problems.push(
          `line ${lineNumber}: a second ask with id ${line.id}; the first is kept`,
        );
        continue;
      }
      byId.set(line.id, {ask: line, decision: null});
      continue;
    }
    if (state == null) {
      problems.push(
        `line ${lineNumber}: a decision on ${line.id}, which no ask has`,
      );
      continue;
    }
    if (state.decision != null) {
      problems.push(
        `line ${lineNumber}: a second decision on ${line.id}; the first is kept`,
      );
      continue;
    }
    state.decision = line;
  }
  return {byId, problems};
}

/**
 * The next ask id from a ledger's whole text: one more than the highest B id
 * anywhere in it, malformed lines included, and never below B101.
 */
export function nextAskId(text: string): string {
  let highest = 100;
  for (const match of text.matchAll(/"id"\s*:\s*"B([0-9]+)"/g)) {
    const value = Number(match[1]);
    if (Number.isSafeInteger(value) && value > highest) highest = value;
  }
  return `B${highest + 1}`;
}

// ---------------------------------------------------------------------------
// The budget of a chain (B3)
// ---------------------------------------------------------------------------

export interface ChainBudget {
  /** Reasons the budget may be higher than `usd` (an unreadable grant line). */
  atLeast: string[];
  defaultUsd: number;
  grants: GrantLine[];
  grantsUsd: number;
  usd: number;
}

/** Default (or mayor default) plus every grant for the chain root (B3). */
export function budgetOfChain(input: {
  chainRoot: string;
  defaultUsd: number;
  grants: JsonlRead<GrantLine>;
  isMayor: boolean;
  mayorDefaultUsd: number;
}): ChainBudget {
  const defaultUsd = input.isMayor ? input.mayorDefaultUsd : input.defaultUsd;
  const atLeast: string[] = [];
  const grants: GrantLine[] = [];
  const {grants: read} = input;
  if (read.kind === 'failed') {
    atLeast.push(
      `the grants ledger ${read.path} could not be read: ${read.error}`,
    );
  } else if (read.kind === 'read') {
    for (const entry of read.entries) {
      if (entry.line.chainRoot === input.chainRoot) grants.push(entry.line);
    }
    const mentioning = read.malformed.filter((line) =>
      line.text.includes(input.chainRoot),
    );
    if (read.malformed.length > 0) {
      atLeast.push(
        `${read.malformed.length} line(s) of ${read.path} could not be read (${mentioning.length > 0 ? `line ${mentioning.map((line) => line.lineNumber).join(', ')} names this chain` : 'any could be a grant for this chain'})`,
      );
    }
  }
  const grantsUsd = grants.reduce((sum, grant) => sum + grant.usd, 0);
  return {atLeast, defaultUsd, grants, grantsUsd, usd: defaultUsd + grantsUsd};
}

/**
 * A chain's WEEKLY budget (home-base-5igc3.41): weeklyUsd (or mayorWeeklyUsd)
 * plus every weekly grant for the chain root made inside this week, at or
 * after its start and before its reset. A weekly grant applies to the week it
 * was made in only. Null when the knob sets no weekly budget for the chain.
 */
export function weeklyBudgetOfChain(input: {
  chainRoot: string;
  grants: JsonlRead<GrantLine>;
  isMayor: boolean;
  mayorWeeklyUsd: null | number;
  week: {resetMs: number; startMs: number};
  weeklyUsd: null | number;
}): ChainBudget | null {
  const weeklyUsd = input.isMayor ? input.mayorWeeklyUsd : input.weeklyUsd;
  if (weeklyUsd == null) return null;
  const all = budgetOfChain({
    chainRoot: input.chainRoot,
    defaultUsd: weeklyUsd,
    grants: input.grants,
    isMayor: false,
    mayorDefaultUsd: weeklyUsd,
  });
  const grants = all.grants.filter((grant) => {
    const at = Date.parse(grant.at);
    return at >= input.week.startMs && at < input.week.resetMs;
  });
  const grantsUsd = grants.reduce((sum, grant) => sum + grant.usd, 0);
  return {
    atLeast: all.atLeast,
    defaultUsd: weeklyUsd,
    grants,
    grantsUsd,
    usd: weeklyUsd + grantsUsd,
  };
}

// ---------------------------------------------------------------------------
// Writing, under the lock
// ---------------------------------------------------------------------------

const LOCK_ATTEMPTS = 60;
const LOCK_SLEEP_MS = 50;
const STALE_LOCK_MS = 30_000;

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as {code?: string}).code === 'EPERM';
  }
}

function lockIsStale(path: string): boolean {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8').trim();
  } catch {
    return false;
  }
  if (/^[0-9]+$/.test(raw)) {
    const owner = Number(raw);
    if (owner !== process.pid && !pidAlive(owner)) return true;
  }
  try {
    return Date.now() - statSync(path).mtimeMs > STALE_LOCK_MS;
  } catch {
    return false;
  }
}

export type LockOutcome<T> =
  | {kind: 'failed'; reason: string}
  | {kind: 'ran'; value: T};

/**
 * Run `body` holding the ledgers' lock (an exclusive create), waiting up to
 * about 3 s. The lock is removed when `body` returns or throws.
 */
export function withLedgerLock<T>(env: EnvLike, body: () => T): LockOutcome<T> {
  const path = lockPath(env);
  try {
    mkdirSync(budgetDir(env), {recursive: true});
  } catch (error) {
    return {
      kind: 'failed',
      reason: `${budgetDir(env)} could not be created: ${probeErrorMessage(error)}`,
    };
  }
  let lastError: unknown = null;
  let held = false;
  for (let attempt = 0; attempt < LOCK_ATTEMPTS && !held; attempt += 1) {
    try {
      const fd = openSync(path, 'wx');
      try {
        writeFileSync(fd, String(process.pid));
      } finally {
        closeSync(fd);
      }
      held = true;
    } catch (error) {
      lastError = error;
      if ((error as {code?: string}).code !== 'EEXIST') break;
      if (lockIsStale(path)) {
        try {
          rmSync(path, {force: true});
          continue;
        } catch {
          // Another waiter took it first; wait like everyone else.
        }
      }
      sleepSync(LOCK_SLEEP_MS);
    }
  }
  if (!held) {
    return {
      kind: 'failed',
      reason:
        (lastError as {code?: string} | null)?.code === 'EEXIST'
          ? `the lock ${path} stayed held for ${(LOCK_ATTEMPTS * LOCK_SLEEP_MS) / 1000} s`
          : `the lock ${path} could not be taken: ${probeErrorMessage(lastError)}`,
    };
  }
  try {
    return {kind: 'ran', value: body()};
  } finally {
    rmSync(path, {force: true});
  }
}

/** Append one line; O_APPEND, one small write. Returns why it failed, or null. */
export function appendLine(path: string, text: string): string | null {
  try {
    appendFileSync(path, text);
    return null;
  } catch (error) {
    return `${path}: ${probeErrorMessage(error)}`;
  }
}
