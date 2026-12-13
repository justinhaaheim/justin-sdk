/**
 * Each compaction counts as the next iteration of a session
 * (home-base-ej8ag.5). A compaction keeps the session and its bead, so the
 * `handoff-number:` label, which every name reads, goes up by one for each.
 *
 * - I2: the count comes from the hook FIRING, never from the transcript.
 *   session-start, on source `compact`, appends one line `{"at": …}` to
 *   `<threads state dir>/compactions/<session id>.starts.jsonl`. Counting
 *   `compact_boundary` records was REJECTED: the hook runs before the record
 *   is in the transcript (live run 56bf6df5, 2026-12-02), and it would count
 *   every compaction from before this feature existed.
 * - I9 (home-base-ej8ag.5.2): a compaction counts only when the session's own
 *   MAIN transcript shows it. A subagent shares its parent's session id, so
 *   its compaction appends to the parent's starts file too; its
 *   `compact_boundary` record is in its own file under `subagents/`, never in
 *   the main transcript. The starts file stays the trigger and the baseline;
 *   the effective count E is min(L, C), where C is the number of main
 *   boundaries at or after the first starts line's `at` minus 60 seconds
 *   (effectiveCompactionCount, mainCompactionsSince).
 * - I3: the bead's `compactions:<K>` label says how many main compactions its
 *   number already counts. When E > K, one br write moves the number to
 *   own + E − K and the count to E (iterationLabelChange). The values are
 *   absolute, so two writers that race write the same labels.
 *
 * No zod and no br: node builtins, status-file.ts (a leaf) and the label
 * names in session-bead.ts. The br write is reconcileCompactionIteration in
 * session-handoff.ts, beside healHandoffNumber, which also finds the main
 * transcript (effectiveCompactions).
 */

import {appendFileSync, mkdirSync, readFileSync} from 'fs';
import {dirname, join} from 'path';

import {HANDOFF_NUMBER_LABEL_PREFIX} from './session-bead';
import {resolveThreadsStateDir} from './status-file';

/**
 * A forked compaction trial copy (home-base-13h2s.7 D2) carries this; it never
 * counts and writes nothing (I1). compact.ts's COMPACT_TRIAL_ENV is this name.
 */
export const COMPACT_TRIAL_ENV_NAME = 'JUSTIN_SDK_COMPACT_TRIAL';

/** The bead label that says how many compactions its number already counts. */
export const COMPACTIONS_LABEL_PREFIX = 'compactions:';

type EnvLike = Record<string, string | undefined>;

/** `<threads state dir>/compactions/<session id>.starts.jsonl` (I2). */
export function compactionStartsPath(env: EnvLike, sessionId: string): string {
  return join(
    resolveThreadsStateDir(env),
    'compactions',
    `${sessionId}.starts.jsonl`,
  );
}

/** A session id that is safe as a file name, or null. */
export function usableSessionId(value: unknown): null | string {
  if (typeof value !== 'string') return null;
  return /^[A-Za-z0-9._-]{1,200}$/u.test(value) && !value.startsWith('.')
    ? value
    : null;
}

export type StartsRead =
  /**
   * `firstAt` and `lastAt` are the first and the newest line's `at`, both
   * null exactly when `count` is 0 (I9).
   */
  | {count: number; firstAt: null | string; kind: 'read'; lastAt: null | string}
  | {kind: 'unreadable'; reason: string};

/**
 * L, the number of compactions session-start has seen, and when the first of
 * them was (I9's baseline). A missing file is 0 (no compaction since this
 * feature). A line that is not a JSON object with an `at` text makes the
 * count unknown, never a smaller number (critical rule 7).
 */
export function readCompactionStarts(path: string): StartsRead {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return {count: 0, firstAt: null, kind: 'read', lastAt: null};
    }
    return {kind: 'unreadable', reason: `${path}: ${String(error)}`};
  }
  let count = 0;
  let firstAt: null | string = null;
  let lastAt: null | string = null;
  for (const [index, line] of text.split('\n').entries()) {
    if (line.trim() === '') continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line) as unknown;
    } catch {
      parsed = null;
    }
    if (
      parsed == null ||
      typeof parsed !== 'object' ||
      typeof (parsed as {at?: unknown}).at !== 'string'
    ) {
      return {
        kind: 'unreadable',
        reason: `${path} line ${index + 1} is not a compaction record`,
      };
    }
    lastAt = (parsed as {at: string}).at;
    firstAt ??= lastAt;
    count += 1;
  }
  return {count, firstAt, kind: 'read', lastAt};
}

/**
 * home-base-5igc3.68.5: the starts lines after `sinceMs` (all of them when it
 * is null), as readCompactionStarts reads the whole file: the unattended
 * count of a handoff by compaction counts only the compactions since Justin
 * last typed. A line whose `at` is not a time makes the count unknown, never
 * a smaller one (rule 7).
 */
export function readCompactionStartsSince(
  path: string,
  sinceMs: null | number,
): StartsRead {
  if (sinceMs == null) return readCompactionStarts(path);
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return {count: 0, firstAt: null, kind: 'read', lastAt: null};
    }
    return {kind: 'unreadable', reason: `${path}: ${String(error)}`};
  }
  let count = 0;
  let firstAt: null | string = null;
  let lastAt: null | string = null;
  for (const [index, line] of text.split('\n').entries()) {
    if (line.trim() === '') continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line) as unknown;
    } catch {
      parsed = null;
    }
    if (
      parsed == null ||
      typeof parsed !== 'object' ||
      typeof (parsed as {at?: unknown}).at !== 'string'
    ) {
      return {
        kind: 'unreadable',
        reason: `${path} line ${index + 1} is not a compaction record`,
      };
    }
    const at = (parsed as {at: string}).at;
    const ms = Date.parse(at);
    if (Number.isNaN(ms)) {
      return {
        kind: 'unreadable',
        reason: `${path} line ${index + 1}: ${JSON.stringify(at)} is not a time`,
      };
    }
    if (ms <= sinceMs) continue;
    firstAt ??= at;
    lastAt = at;
    count += 1;
  }
  return {count, firstAt, kind: 'read', lastAt};
}

/**
 * How long after a starts line a compaction it does not back still counts as
 * possibly late, rather than a subagent's (home-base-ej8ag.5.2). Live run
 * 20261203T081026Z: the boundary was stamped at 08:11:29.446Z, session-start
 * read the transcript about 1.6 s later and found no boundary in it, and the
 * continue prompt's hooks ran about 60 ms after that. Claude Code writes the
 * transcript in batches, so the record can reach the file after the next
 * prompt's hook has read it.
 */
export const UNBACKED_RETRY_MS = 60_000;

/**
 * Whether the newest starts line is younger than UNBACKED_RETRY_MS at `now`:
 * while it is, a line that no main boundary backs may only be waiting for
 * Claude Code to write the boundary, so the session name reads again on the
 * next prompt. A time that is not a time is not recent: the line is recorded
 * as seen, as before this check.
 */
export function newestStartIsRecent(lastAt: null | string, now: Date): boolean {
  if (lastAt == null) return false;
  const at = Date.parse(lastAt);
  if (Number.isNaN(at)) return false;
  const age = now.getTime() - at;
  return age > -UNBACKED_RETRY_MS && age < UNBACKED_RETRY_MS;
}

/**
 * What a session-start payload said about who compacted (I9's cheap first
 * line). Recorded beside each compaction, so the next real subagent compaction
 * shows which field, if any, identifies it: the repo has measured `agent_id`
 * only for tool-call hooks. Each field is present only when the payload
 * carried it as text.
 */
export interface CompactionSeen {
  agentId?: string;
  agentType?: string;
  /** The payload's keys, sorted: what a SessionStart payload carries at all. */
  payloadKeys?: string[];
  transcriptPath?: string;
}

/** Append one compaction (I2). Throws on failure: the caller fences it. */
export function appendCompactionStart(
  path: string,
  now: Date,
  seen: CompactionSeen = {},
): void {
  mkdirSync(dirname(path), {recursive: true});
  appendFileSync(path, `${JSON.stringify({at: now.toISOString(), ...seen})}\n`);
}

/**
 * `<threads state dir>/compactions/<session id>.starts-skipped.jsonl`: the
 * compactions session-start did not count because the payload names a
 * subagent (I9's cheap first line). Never read by the count: a record only.
 */
export function compactionSkippedPath(env: EnvLike, sessionId: string): string {
  return join(
    resolveThreadsStateDir(env),
    'compactions',
    `${sessionId}.starts-skipped.jsonl`,
  );
}

/** Why a payload names a subagent, or null when nothing in it does. */
export function subagentCompactionReason(seen: CompactionSeen): null | string {
  if (seen.agentId != null && seen.agentId.trim() !== '') {
    return `the payload carries agent_id ${seen.agentId}`;
  }
  if (seen.transcriptPath?.includes('/subagents/') === true) {
    return `the payload's transcript is a subagent's (${seen.transcriptPath})`;
  }
  return null;
}

// ---------------------------------------------------------------------------
// The main transcript's compactions (I9)
// ---------------------------------------------------------------------------

/**
 * How far before the first starts line a main `compact_boundary` still counts.
 * Claude Code stamps the boundary just before the hook runs (live run
 * 56bf6df5: boundary 07:42:14.967Z, hook 07:42:15 to 16Z).
 */
export const BOUNDARY_LEEWAY_MS = 60_000;

export interface CompactBoundary {
  /** The record's timestamp, or null when it has none. */
  at: null | string;
  /** compactMetadata.trigger: manual or auto, or null when absent. */
  trigger: null | string;
}

export type CompactionsRead =
  | {boundaries: CompactBoundary[]; kind: 'read'}
  | {kind: 'unreadable'; reason: string};

/**
 * Every `compact_boundary` record in a transcript, oldest first. A compaction
 * writes one into the transcript of whoever compacted: a session's into its
 * main file (home-base-13h2s.7 F1), a subagent's into its own file under
 * `subagents/` (I9). Moved here from compact.ts, which must be loaded lazily,
 * so the reconcile and the capture hook can read it too: still the one parser.
 */
export function readCompactBoundaries(path: string): CompactionsRead {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    return {
      kind: 'unreadable',
      reason: `${path}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  const boundaries: CompactBoundary[] = [];
  for (const line of text.split('\n')) {
    // Cheap filter first: a transcript can be hundreds of MB of other records.
    if (!line.includes('compact_boundary')) continue;
    try {
      const record = JSON.parse(line) as {
        compactMetadata?: {trigger?: unknown};
        subtype?: unknown;
        timestamp?: unknown;
        type?: unknown;
      };
      if (record.type !== 'system' || record.subtype !== 'compact_boundary') {
        continue;
      }
      const trigger = record.compactMetadata?.trigger;
      boundaries.push({
        at: typeof record.timestamp === 'string' ? record.timestamp : null,
        trigger: typeof trigger === 'string' ? trigger : null,
      });
    } catch {
      // A line that merely mentions the word (a message about compaction) is
      // not a record of one.
    }
  }
  return {boundaries, kind: 'read'};
}

export type MainCompactions =
  | {count: number; kind: 'read'}
  | {kind: 'unreadable'; reason: string};

/**
 * I9: C, the main transcript's boundaries at or after `firstAt` minus 60
 * seconds. Earlier ones predate the first starts line, so they stay uncounted.
 * A boundary with no readable time, or a `firstAt` that is not a time, makes C
 * unknown, never a smaller number (rule 7).
 */
export function mainCompactionsSince(
  boundaries: readonly CompactBoundary[],
  firstAt: string,
): MainCompactions {
  const since = Date.parse(firstAt);
  if (Number.isNaN(since)) {
    return {
      kind: 'unreadable',
      reason: `the first compaction line's time ${JSON.stringify(firstAt)} is not a time`,
    };
  }
  let count = 0;
  for (const boundary of boundaries) {
    const at = boundary.at == null ? Number.NaN : Date.parse(boundary.at);
    if (Number.isNaN(at)) {
      return {
        kind: 'unreadable',
        reason: `a compact_boundary record has no readable time (${JSON.stringify(boundary.at)})`,
      };
    }
    if (at >= since - BOUNDARY_LEEWAY_MS) count += 1;
  }
  return {count, kind: 'read'};
}

/** I9: E = min(L, C), and how many starts lines no main compaction backs. */
export function effectiveCompactionCount(input: {
  main: number;
  starts: number;
}): {count: number; unbacked: number} {
  const count = Math.min(input.starts, input.main);
  return {count, unbacked: input.starts - count};
}

/** What a bead's `compactions:` labels say. */
export type CountedCompactions =
  | {count: number; kind: 'read'}
  | {kind: 'unreadable'; reason: string};

/** K: absent is 0; two labels, or one that is not a whole number, is unknown. */
export function countedCompactions(
  labels: readonly string[],
): CountedCompactions {
  const stamps = labels.filter((label) =>
    label.startsWith(COMPACTIONS_LABEL_PREFIX),
  );
  const [only] = stamps;
  if (only == null) return {count: 0, kind: 'read'};
  if (stamps.length > 1) {
    return {
      kind: 'unreadable',
      reason: `the bead has ${stamps.length} ${COMPACTIONS_LABEL_PREFIX} labels (${stamps.join(', ')})`,
    };
  }
  const text = only.slice(COMPACTIONS_LABEL_PREFIX.length);
  // Number('') is 0, so the shape is checked before the value (rule 7).
  if (!/^[1-9]\d*$/u.test(text)) {
    return {kind: 'unreadable', reason: `the label ${only} is not a number`};
  }
  return {count: Number(text), kind: 'read'};
}

/** I5: whether the bead's number already counts at least one compaction. */
export function hasCountedCompaction(labels: readonly string[]): boolean {
  const counted = countedCompactions(labels);
  return counted.kind === 'read' && counted.count >= 1;
}

/** The one br write of I3, and the number it gives. */
export interface IterationLabelChange {
  add: string[];
  /** The number the session has after the write. */
  number: number;
  remove: string[];
}

/**
 * I3: the labels that move a bead from (own, K) to (own + L − K, L), or null
 * when L ≤ K (nothing to count). `own` is the bead's number as it stands,
 * which already counts K compactions.
 *
 * The removal covers every value between the old and the new, not just the old
 * one: a second writer that read the bead before a first one wrote it still
 * takes the first one's labels away, so the bead never holds two numbers
 * (two `handoff-number:` labels read as `[#?]`). br accepts removing a label
 * the bead does not carry (exit 0, measured on br 0.7.6).
 */
export function iterationLabelChange(input: {
  counted: number;
  own: number;
  starts: number;
}): IterationLabelChange | null {
  const {counted, own, starts} = input;
  if (starts <= counted) return null;
  const number = own + starts - counted;
  const remove: string[] = [];
  for (let value = Math.max(own, 1); value < number; value += 1) {
    remove.push(`${HANDOFF_NUMBER_LABEL_PREFIX}${value}`);
  }
  for (let value = Math.max(counted, 1); value < starts; value += 1) {
    remove.push(`${COMPACTIONS_LABEL_PREFIX}${value}`);
  }
  return {
    add: [
      `${HANDOFF_NUMBER_LABEL_PREFIX}${number}`,
      `${COMPACTIONS_LABEL_PREFIX}${starts}`,
    ],
    number,
    remove,
  };
}

/** The labels as they are after the change. */
export function labelsAfterChange(
  labels: readonly string[],
  change: IterationLabelChange,
): string[] {
  const removed = new Set(change.remove);
  return [
    ...labels.filter(
      (label) => !removed.has(label) && !change.add.includes(label),
    ),
    ...change.add,
  ];
}
