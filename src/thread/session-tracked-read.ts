/**
 * The light half of "is this session fully tracked, so safe to close and
 * resume" (home-base-5igc3.80 D3): the verdict file's path, its shape and its
 * reader. The statusline imports THIS file on every redraw; session-tracked.ts,
 * the judge, loads the inbox read (46 to 61 ms to import, measured
 * 2026-12-11), which a redraw must never pay. Keep the imports here to node
 * builtins and status-file.ts, and type-only imports.
 *
 * The file is `<threads state dir>/tracked/<session id>.json`, written
 * atomically (a temporary file and a rename in the same folder) only by
 * session-tracked.ts `writeTrackedVerdict`. D6 puts the refresher's `slots/`
 * and `claims/` folders beside the files; nothing here reads them.
 */

import type {EnvLike} from './paths';

import {readFileSync} from 'fs';
import {join} from 'path';

import {resolveThreadsStateDir} from './status-file';

/** The one file version this SDK writes and reads. Any other is read as missing. */
export const TRACKED_VERDICT_VERSION = 1;

// ---------------------------------------------------------------------------
// The shape (D2)
// ---------------------------------------------------------------------------

/** D2: the session is known not to be fully tracked. */
export type NotTrackedCode = 'no-resume' | 'no-session-bead';

/** D2: whether the session is tracked could not be told. */
export type TrackingUnknownCode =
  | 'bead-not-loaded'
  | 'inbox-unreadable'
  | 'index-partial'
  | 'judge-failed'
  | 'test-session';

export type TrackingCode = NotTrackedCode | TrackingUnknownCode;

/** D2: each code's short words, for the statusline. */
export const TRACKING_CODE_WORDS: Record<TrackingCode, string> = {
  'bead-not-loaded': 'session bead not loaded',
  'inbox-unreadable': 'inbox unreadable',
  'index-partial': 'sessions index partly unreadable',
  'judge-failed': 'check failed',
  'no-resume': 'no resume command',
  'no-session-bead': 'no session bead',
  'test-session': 'test session',
};

/**
 * D2: three states, never fewer. A missing fact is `unknown`, never
 * `tracked` (critical rule 7). `reason` is the close tool's own sentence (its
 * keep reason, or its no-resume sentence), for a bug report.
 */
export type TrackedVerdict =
  | {code: NotTrackedCode; kind: 'notTracked'; reason: string}
  | {code: TrackingUnknownCode; kind: 'unknown'; reason: string}
  | {kind: 'tracked'; resumeCommand: string; sessionBeadId: string};

/** D3: the verdict file. */
export interface TrackedVerdictFile {
  /**
   * When the first of an unbroken run of verdicts that were not `tracked`
   * was judged, epoch ms; null when this verdict is `tracked` (D5's retry
   * windows count from it).
   */
  firstNotTrackedAtMs: null | number;
  judgedAtMs: number;
  /**
   * D9 (home-base-5igc3.80.4): `componentConfig.thread.sessionBeads` at the
   * session's checkout, as the judge read it; null when it could not be read.
   * Not part of the verdict: the statusline shows a "no session bead" verdict
   * in grey only when this is false (a repo where no session bead is ever
   * filed). Required: a file without it is unreadable, so it is judged again.
   */
  sessionBeadsOn: boolean | null;
  /** Lowercase. */
  sessionId: string;
  verdict: TrackedVerdict;
  version: typeof TRACKED_VERDICT_VERSION;
}

export type TrackedVerdictRead =
  | {file: TrackedVerdictFile; kind: 'ok'; path: string}
  | {kind: 'missing'; path: string}
  | {kind: 'unreadable'; path: string; reason: string};

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** <threads state dir>/tracked */
export function trackedVerdictDir(env: EnvLike): string {
  return join(resolveThreadsStateDir(env), 'tracked');
}

/**
 * The verdict file of one session, named by its lowercase id; null for an id
 * that is not a uuid, so no other name can reach the file system.
 */
export function trackedVerdictPath(
  env: EnvLike,
  sessionId: string,
): null | string {
  return UUID.test(sessionId)
    ? join(trackedVerdictDir(env), `${sessionId.toLowerCase()}.json`)
    : null;
}

// ---------------------------------------------------------------------------
// The reader
// ---------------------------------------------------------------------------

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

const NOT_TRACKED_CODES: readonly string[] = [
  'no-resume',
  'no-session-bead',
] satisfies NotTrackedCode[];

const UNKNOWN_CODES: readonly string[] = [
  'bead-not-loaded',
  'inbox-unreadable',
  'index-partial',
  'judge-failed',
  'test-session',
] satisfies TrackingUnknownCode[];

/** Why `value` is not a verdict, or null when it is one. */
function verdictProblem(value: unknown): null | string {
  if (!isRecord(value)) return 'its verdict is not an object';
  if (value.kind === 'tracked') {
    return typeof value.sessionBeadId === 'string' &&
      typeof value.resumeCommand === 'string'
      ? null
      : 'its tracked verdict has no sessionBeadId and resumeCommand';
  }
  const kind =
    value.kind === 'notTracked' || value.kind === 'unknown' ? value.kind : null;
  if (kind == null) {
    return `its verdict kind ${String(value.kind)} is not one this SDK writes`;
  }
  const codes = kind === 'notTracked' ? NOT_TRACKED_CODES : UNKNOWN_CODES;
  if (typeof value.code !== 'string' || !codes.includes(value.code)) {
    return `its ${kind} verdict has no code this SDK writes`;
  }
  return typeof value.reason === 'string'
    ? null
    : `its ${kind} verdict has no reason`;
}

/** Why a parsed file of this version is not a verdict file, or null when it is one. */
function fileProblem(value: Record<string, unknown>): null | string {
  const {firstNotTrackedAtMs, judgedAtMs, sessionBeadsOn, sessionId, verdict} =
    value;
  if (typeof sessionId !== 'string') return 'it has no sessionId';
  if (!isNumber(judgedAtMs)) return 'it has no judgedAtMs';
  if (firstNotTrackedAtMs !== null && !isNumber(firstNotTrackedAtMs)) {
    return 'its firstNotTrackedAtMs is neither a number nor null';
  }
  // D9: absent is not null. A file without the field was written before it
  // existed, and "could not be read" must be said, never assumed.
  if (sessionBeadsOn !== null && typeof sessionBeadsOn !== 'boolean') {
    return 'its sessionBeadsOn is neither true, false nor null';
  }
  const problem = verdictProblem(verdict);
  if (problem != null) return problem;
  if (isRecord(verdict) && verdict.kind === 'tracked') {
    return firstNotTrackedAtMs === null
      ? null
      : 'its verdict is tracked and its firstNotTrackedAtMs is not null';
  }
  return firstNotTrackedAtMs === null
    ? 'its verdict is not tracked and its firstNotTrackedAtMs is null'
    : null;
}

/**
 * The verdict file at `path`, for the statusline. Never throws. `missing`: no
 * file, or a file of another version (another SDK wrote it: judge again).
 * `unreadable`: a file that cannot be read or parsed, or is not a verdict
 * file of this version, with the reason. D5 judges again on either.
 */
export function readTrackedVerdict(path: string): TrackedVerdictRead {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if (isRecord(error) && error.code === 'ENOENT') {
      return {kind: 'missing', path};
    }
    return {kind: 'unreadable', path, reason: errorText(error)};
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    return {kind: 'unreadable', path, reason: `not JSON: ${errorText(error)}`};
  }
  if (!isRecord(value)) {
    return {kind: 'unreadable', path, reason: 'it is not a JSON object'};
  }
  if (!isNumber(value.version)) {
    return {kind: 'unreadable', path, reason: 'it has no version'};
  }
  if (value.version !== TRACKED_VERDICT_VERSION) return {kind: 'missing', path};
  const problem = fileProblem(value);
  return problem == null
    ? {file: value as unknown as TrackedVerdictFile, kind: 'ok', path}
    : {kind: 'unreadable', path, reason: problem};
}
