/**
 * THE ESTIMATES LEDGER (home-base-5pvrz.2, epic home-base-5pvrz D6). Observe
 * only: nothing here refuses, slows or warns any session (D8).
 *
 * `<threads state dir>/budget/estimates.jsonl`, append-only, one JSON line per
 * estimate:
 *
 *   {at, goal, repo, beadsDir, usd, sessions, basis, sessionId, sessionBeadId}
 *
 * A re-estimate is a new line; the reader shows the first and the latest. The
 * ACTUAL is never stored: `thread estimates` measures it from the transcripts
 * when it runs (estimates-view.ts).
 *
 * `thread estimate` checks that the goal bead exists in the beads EXPORTS (this
 * checkout's, then every DB the sessions index names), never through br, as
 * goal attribution reads beads (D2). It writes this one line and nothing else:
 * no bead, no label, no thread record.
 *
 * A malformed ledger line is REPORTED with its line number, never skipped
 * silently (critical rule 7), as the sessions index does (session-index.ts).
 */

import type {EnvLike} from './paths';
import type {IndexedSession, SessionIndexRead} from './session-index';
import type {ExportIndexRead} from './session-tree';

import {appendFileSync, mkdirSync, readFileSync} from 'fs';
import {basename, dirname, join} from 'path';

import {findBeadsWorkspace} from '../beads/br';
import {writeStdout} from '../write-stdout';
import {resolveThreadConfig} from './config';
import {probeErrorMessage, threadsStateDir} from './paths';
import {
  readSessionIndex,
  readSessionSightings,
  sessionBeadSighting,
} from './session-index';
import {readExportIndex} from './session-tree';

// ---------------------------------------------------------------------------
// The line
// ---------------------------------------------------------------------------

export interface EstimateLine {
  /** ISO-8601 UTC, when the estimate was recorded. */
  at: string;
  /** The reasoning behind the number: what the work is, what it resembles. */
  basis: string;
  /** The goal's `.beads/` directory, as its export was found. */
  beadsDir: string;
  /** The goal bead: a request or an epic. */
  goal: string;
  /** The repo holding the goal (its checkout's folder name), or null. */
  repo: string | null;
  /** The session that recorded it (CLAUDE_CODE_SESSION_ID), or null when unset. */
  sessionBeadId: string | null;
  sessionId: string | null;
  /** Main sessions expected, or null when the estimator gave none. */
  sessions: number | null;
  /** Dollars at list price, subagents included (D1). Always above zero. */
  usd: number;
}

/** `<threads state dir>/budget/estimates.jsonl`. */
export function estimatesLedgerPath(env: EnvLike = process.env): string {
  return join(threadsStateDir(env), 'budget', 'estimates.jsonl');
}

/** One line, keys in a fixed order. */
export function serializeEstimate(line: EstimateLine): string {
  return `${JSON.stringify({
    at: line.at,
    basis: line.basis,
    beadsDir: line.beadsDir,
    goal: line.goal,
    repo: line.repo,
    sessionBeadId: line.sessionBeadId,
    sessionId: line.sessionId,
    sessions: line.sessions,
    usd: line.usd,
  })}\n`;
}

function textOrNull(value: unknown): string | null | undefined {
  if (value === null) return null;
  if (typeof value === 'string' && value !== '') return value;
  return undefined;
}

/** One parsed line, or why it is not an estimate. */
export function parseEstimate(
  raw: string,
): {line: EstimateLine; ok: true} | {ok: false; reason: string} {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (error) {
    return {ok: false, reason: `not JSON: ${probeErrorMessage(error)}`};
  }
  if (value == null || typeof value !== 'object' || Array.isArray(value)) {
    return {ok: false, reason: 'not a JSON object'};
  }
  const record = value as Record<string, unknown>;
  const problems: string[] = [];
  const text = (key: string): string | null => {
    const read = record[key];
    if (typeof read === 'string' && read.trim() !== '') return read;
    problems.push(`${key} is ${JSON.stringify(read ?? null)}`);
    return null;
  };
  const nullable = (key: string): string | null => {
    const read = textOrNull(record[key]);
    if (read === undefined) {
      problems.push(`${key} is ${JSON.stringify(record[key] ?? 'absent')}`);
      return null;
    }
    return read;
  };
  const at = text('at');
  const goal = text('goal');
  const beadsDir = text('beadsDir');
  const basis = text('basis');
  const repo = nullable('repo');
  const sessionId = nullable('sessionId');
  const sessionBeadId = nullable('sessionBeadId');
  const {usd, sessions} = record;
  if (typeof usd !== 'number' || !Number.isFinite(usd) || usd <= 0) {
    problems.push(
      `usd is ${JSON.stringify(usd ?? null)}, not a positive number`,
    );
  }
  if (
    sessions !== null &&
    (typeof sessions !== 'number' ||
      !Number.isInteger(sessions) ||
      sessions <= 0)
  ) {
    problems.push(
      `sessions is ${JSON.stringify(sessions ?? 'absent')}, not a positive whole number or null`,
    );
  }
  if (
    problems.length > 0 ||
    at == null ||
    goal == null ||
    beadsDir == null ||
    basis == null ||
    typeof usd !== 'number'
  ) {
    return {ok: false, reason: problems.join('; ')};
  }
  return {
    line: {
      at,
      basis,
      beadsDir,
      goal,
      repo,
      sessionBeadId,
      sessionId,
      sessions: typeof sessions === 'number' ? sessions : null,
      usd,
    },
    ok: true,
  };
}

export interface LedgerEntry {
  line: EstimateLine;
  /** 1-based. */
  lineNumber: number;
}

export interface MalformedLedgerLine {
  /** 1-based. */
  lineNumber: number;
  reason: string;
  /** The line itself, cut to 200 characters. */
  text: string;
}

export type LedgerRead =
  | {
      entries: LedgerEntry[];
      kind: 'read';
      malformed: MalformedLedgerLine[];
      path: string;
    }
  | {error: string; kind: 'failed'; path: string}
  | {kind: 'missing'; path: string};

/**
 * The whole ledger in file order. `missing` (no estimate was ever recorded) is
 * a measured answer; `failed` is not, and no caller may read it as "none".
 */
export function readEstimatesLedger(env: EnvLike = process.env): LedgerRead {
  const path = estimatesLedgerPath(env);
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as {code?: string}).code === 'ENOENT') {
      return {kind: 'missing', path};
    }
    return {error: probeErrorMessage(error), kind: 'failed', path};
  }
  const entries: LedgerEntry[] = [];
  const malformed: MalformedLedgerLine[] = [];
  text.split('\n').forEach((raw, index) => {
    if (raw.trim() === '') return;
    const parsed = parseEstimate(raw);
    if (parsed.ok) entries.push({line: parsed.line, lineNumber: index + 1});
    else {
      malformed.push({
        lineNumber: index + 1,
        reason: parsed.reason,
        text: raw.slice(0, 200),
      });
    }
  });
  return {entries, kind: 'read', malformed, path};
}

export type EstimateAppend =
  | {error: string; kind: 'failed'; path: string}
  | {kind: 'appended'; path: string};

/** Append one line. O_APPEND, one small write: no read, no rewrite. */
export function appendEstimate(
  line: EstimateLine,
  env: EnvLike = process.env,
): EstimateAppend {
  const path = estimatesLedgerPath(env);
  try {
    mkdirSync(dirname(path), {recursive: true});
    appendFileSync(path, serializeEstimate(line));
  } catch (error) {
    return {error: probeErrorMessage(error), kind: 'failed', path};
  }
  return {kind: 'appended', path};
}

// ---------------------------------------------------------------------------
// The goal bead, from the exports
// ---------------------------------------------------------------------------

export interface GoalBead {
  /** The `.beads/` directory of the export it was found in. */
  beadsDir: string;
  id: string;
  labels: string[];
  /** Its parent-child parents (F2: an old-shape request's session bead). */
  parentIds: string[];
  /** The checkout folder holding that export, or null when it has none. */
  repo: string | null;
  status: string;
  title: string;
}

export type GoalLookup =
  | {bead: GoalBead; kind: 'found'}
  | {kind: 'failed'; reason: string}
  | {kind: 'notFound'; searched: string[]};

export interface GoalReaders {
  readIndex: () => SessionIndexRead;
  readIndexed: (beadsDir: string) => ExportIndexRead;
}

function indexDirs(sessions: readonly IndexedSession[]): string[] {
  return [
    ...new Set(
      sessions.flatMap((session) =>
        session.sightings.map((sighting) => sighting.beadsDir),
      ),
    ),
  ];
}

/**
 * The goal bead: in `first` (this checkout's `.beads/`, or the one a ledger
 * line recorded), then every DB the sessions index names. An export that could
 * not be read may hold it, so `notFound` is said only when every one was read.
 */
export function findGoalBead(input: {
  first: readonly string[];
  goalId: string;
  readers: GoalReaders;
}): GoalLookup {
  const {goalId, readers} = input;
  const problems: string[] = [];
  const dirs = [...input.first];
  const index = readers.readIndex();
  if (index.kind === 'read') {
    for (const dir of indexDirs(index.sessions)) {
      if (!dirs.includes(dir)) dirs.push(dir);
    }
  } else if (index.kind === 'failed') {
    problems.push(`the sessions index ${index.path}: ${index.error}`);
  }
  const searched: string[] = [];
  for (const dir of dirs) {
    const read = readers.readIndexed(dir);
    if (read.kind === 'failed') {
      problems.push(read.reason);
      continue;
    }
    if (searched.includes(read.index.path)) continue;
    searched.push(read.index.path);
    const [record] = read.index.byId.get(goalId) ?? [];
    if (record != null) {
      const beadsDir = dirname(read.index.path);
      const checkout = dirname(beadsDir);
      return {
        bead: {
          beadsDir,
          id: goalId,
          labels: record.issue.labels,
          parentIds: record.issue.parentIds,
          repo: basename(beadsDir) === '.beads' ? basename(checkout) : null,
          status: record.issue.status,
          title: record.issue.title,
        },
        kind: 'found',
      };
    }
    const unparsed = read.index.unparsed.find((line) =>
      line.raw.includes(JSON.stringify(goalId)),
    );
    if (unparsed != null) {
      problems.push(
        `line ${unparsed.lineNumber} of ${read.index.path} could not be parsed (${unparsed.reason})`,
      );
    }
  }
  if (problems.length > 0) {
    return {
      kind: 'failed',
      reason: `${goalId} was not found, and these could not be read, so it may be in one of them: ${problems.join('; ')}`,
    };
  }
  return {kind: 'notFound', searched};
}

/** Real readers: the sessions index, and each export's memoized index. */
export function realGoalReaders(env: EnvLike = process.env): GoalReaders {
  let index: SessionIndexRead | null = null;
  return {
    readIndex: () => {
      index ??= readSessionIndex(env);
      return index;
    },
    readIndexed: readExportIndex,
  };
}

// ---------------------------------------------------------------------------
// `thread estimate`
// ---------------------------------------------------------------------------

export interface EstimateArgs {
  basis: string | null;
  goal: string;
  sessions: string | null;
  usd: string | null;
}

export type EstimateOutcome =
  | {exitCode: 0; line: EstimateLine; message: string}
  | {exitCode: 1 | 2 | 3; message: string};

/** A positive finite number from `--usd`, or null. `Number('')` is 0, refused. */
function positiveUsd(raw: string | null): number | null {
  if (raw == null || raw.trim() === '') return null;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : null;
}

function money(usd: number): string {
  return `$${usd.toFixed(2)}`;
}

/**
 * Validate, find the goal, append. Exit 0 recorded · 1 the goal could not be
 * checked or the line could not be written · 2 refused (nothing written) · 3
 * the knob is off (nothing written).
 */
export function recordEstimate(input: {
  args: EstimateArgs;
  env: EnvLike;
  /** This checkout's `.beads/`, looked in first; null when it has none. */
  hereBeadsDir: string | null;
  knobOn: boolean;
  now: Date;
  readers: GoalReaders;
}): EstimateOutcome {
  const {args, env} = input;
  if (!input.knobOn) {
    return {
      exitCode: 3,
      message:
        'thread estimate: off (componentConfig.thread.budget.estimates is false); nothing was written.',
    };
  }
  const goal = args.goal.trim();
  if (goal === '') {
    return {exitCode: 2, message: 'thread estimate: name the goal bead.'};
  }
  const usd = positiveUsd(args.usd);
  if (usd == null) {
    return {
      exitCode: 2,
      message: `thread estimate: --usd must be a positive number of dollars (got ${JSON.stringify(args.usd ?? null)}); nothing was written.`,
    };
  }
  let sessions: number | null = null;
  if (args.sessions != null) {
    const value = Number(args.sessions);
    if (args.sessions.trim() === '' || !Number.isInteger(value) || value <= 0) {
      return {
        exitCode: 2,
        message: `thread estimate: --sessions must be a positive whole number (got ${JSON.stringify(args.sessions)}); nothing was written.`,
      };
    }
    sessions = value;
  }
  const basis = args.basis?.trim() ?? '';
  if (basis === '') {
    return {
      exitCode: 2,
      message:
        'thread estimate: --basis is empty; say what the work is and what it resembles. Nothing was written.',
    };
  }
  const found = findGoalBead({
    first: input.hereBeadsDir == null ? [] : [input.hereBeadsDir],
    goalId: goal,
    readers: input.readers,
  });
  if (found.kind === 'notFound') {
    return {
      exitCode: 2,
      message: `thread estimate: no bead ${goal} in ${found.searched.length > 0 ? found.searched.join(', ') : 'any beads export (none to search)'}; nothing was written.`,
    };
  }
  if (found.kind === 'failed') {
    return {
      exitCode: 1,
      message: `thread estimate: ${found.reason}. Nothing was written.`,
    };
  }
  const sessionId =
    env.CLAUDE_CODE_SESSION_ID == null || env.CLAUDE_CODE_SESSION_ID === ''
      ? null
      : env.CLAUDE_CODE_SESSION_ID;
  let sessionBeadId: string | null = null;
  if (sessionId != null) {
    const sightings = readSessionSightings(sessionId, env);
    if (sightings.kind === 'read') {
      sessionBeadId = sessionBeadSighting(sightings.sightings)?.beadId ?? null;
    }
  }
  const line: EstimateLine = {
    at: input.now.toISOString(),
    basis,
    beadsDir: found.bead.beadsDir,
    goal,
    repo: found.bead.repo,
    sessionBeadId,
    sessionId,
    sessions,
    usd,
  };
  const appended = appendEstimate(line, env);
  if (appended.kind === 'failed') {
    return {
      exitCode: 1,
      message: `thread estimate: could not write ${appended.path}: ${appended.error}`,
    };
  }
  return {
    exitCode: 0,
    line,
    message: `Recorded ${money(usd)}${sessions == null ? '' : ` over ${sessions} ${sessions === 1 ? 'session' : 'sessions'}`} for ${goal} (${found.bead.title}) in ${appended.path}. \`thread estimates --goal ${goal}\` shows it against the actual.`,
  };
}

export async function runThreadEstimate(args: EstimateArgs): Promise<number> {
  const cwd = process.cwd();
  const env = process.env;
  const config = resolveThreadConfig({cwd, env});
  const here = findBeadsWorkspace(cwd);
  const outcome = recordEstimate({
    args,
    env,
    hereBeadsDir: here.kind === 'found' ? here.beadsDir : null,
    knobOn: config.budget.estimates,
    now: new Date(),
    readers: realGoalReaders(env),
  });
  await writeStdout(`${outcome.message}\n`);
  return outcome.exitCode;
}
