/**
 * The system does the handoff pickup by itself (home-base-npbse.1.2; P1, P3, P5
 * and P7 in the design field of home-base-npbse.1), behind
 * componentConfig.thread.handoff.autoPickup, default false.
 *
 * A session is a successor only when it is MARKED, by one of two routes (P1):
 *
 *   1. The launch: `thread handoff` and `thread spawn --continues` type
 *      JUSTIN_SDK_CONTINUES=<predecessor bead> before `claude`.
 *   2. The first user line, for a successor started by hand from a pasted block
 *      or from a mayor kickoff written before the variable existed. It counts
 *      ONLY when the line starts with the kickoff's own opening, or is the exact
 *      mayor form. A message that merely mentions `--continues <id>` or a bead id
 *      does not count: a session discussing the flag would otherwise take over
 *      another session's requests.
 *
 * A FAILURE IS NAMED (P5). The capture child (handoff-auto-pickup-run.ts) records
 * why the last attempt failed in a small file per session, so the prompt-time
 * [thread] line and `thread status` can say so without a br read. A retry writes
 * that file again and nothing else: the bead's notes do not grow.
 *
 * A REFUSAL IS NOT RETRIED (home-base-npbse.1.4). A marked session that already
 * continues another session is refused at every attempt, so the child stops
 * attempting. It records why once, in the same file with step
 * `already-continues`, and each later pass does one read of its own labels. Its
 * labels are what is checked, so removing the label ends the refusal.
 *
 * This file holds what the prompt-time line needs, and stays light on purpose:
 * the attempt itself lives in handoff-auto-pickup-run.ts, which the capture child
 * imports only with the knob on.
 */

import type {CaptureLockHolder} from './capture-lock';
import type {PickUpStep} from './handoff-pickup';
import type {EnvLike} from './paths';

import {mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';

import {sdkRun} from '../sdk-invocation';
import {readMessageLog} from './message-log';
import {threadsStateDir} from './paths';
import {KICKOFF_OPENING} from './respawn';
import {
  CONTINUES_ENV,
  NOT_A_SUCCESSOR_LABEL,
  PICKED_UP_LABEL,
} from './session-bead';

export interface SuccessorMark {
  predecessorBeadId: string;
  via: 'env' | 'first-line';
}

const MAYOR_FORM = /^\/conductor You continue session bead (\S+)\.(?:\s|$)/u;
const KICKOFF_COMMAND = /--continues\s+(\S*\w)/u;

/**
 * The predecessor a first user line names, or null. Only the kickoff's opening
 * or the exact mayor form, at the start of the line (the block's scope rule).
 */
export function predecessorInFirstLine(text: string): string | null {
  const line = text.trimStart();
  if (line.startsWith(KICKOFF_OPENING)) {
    return KICKOFF_COMMAND.exec(line)?.[1] ?? null;
  }
  return MAYOR_FORM.exec(line)?.[1] ?? null;
}

/** The launch variable first, then the first user line; null is not a successor. */
export function successorMark(input: {
  env: EnvLike;
  firstUserText: string | null;
}): SuccessorMark | null {
  const typed = input.env[CONTINUES_ENV]?.trim() ?? '';
  if (typed !== '') return {predecessorBeadId: typed, via: 'env'};
  if (input.firstUserText == null) return null;
  const named = predecessorInFirstLine(input.firstUserText);
  return named == null ? null : {predecessorBeadId: named, via: 'first-line'};
}

/** The session's own first user line, or null when the log holds none. */
export function firstUserTextOf(
  sessionId: string,
  env: EnvLike,
): string | null {
  const log = readMessageLog(sessionId, env);
  if (log.kind !== 'read') return null;
  return log.lines.find((line) => line.role === 'user')?.text ?? null;
}

// ---------------------------------------------------------------------------
// Why the last attempt failed
// ---------------------------------------------------------------------------

/** The recorded step of a refusal, which nothing retries. */
export const PICKUP_REFUSED_STEP = 'already-continues' as const;

/**
 * The recorded step of the other final refusal (home-base-5igc3.97.4 F5): a
 * private successor whose predecessor is in another repo's store is never
 * picked up (home-base-5igc3.97 D10(a)), so the pickup is not tried again.
 * Unlike `already-continues`, no label of its own ends it: the record stands
 * until a pickup of another predecessor, or a pass that finds the session
 * `picked-up` or `not-a-successor`, clears it.
 */
export const PICKUP_CROSS_STORE_STEP = 'cross-store' as const;

/** Is this recorded step a refusal that nothing retries? */
export function isFinalPickupRefusal(step: PickupFailure['step']): boolean {
  return step === PICKUP_REFUSED_STEP || step === PICKUP_CROSS_STORE_STEP;
}

export interface PickupFailure {
  at: string;
  predecessorBeadId: string;
  reason: string;
  step: PickUpStep | typeof PICKUP_REFUSED_STEP | 'threw';
}

function failurePath(sessionId: string, env: EnvLike): string {
  return join(threadsStateDir(env), 'handoff-pickup', `${sessionId}.json`);
}

export function writePickupFailure(
  sessionId: string,
  failure: PickupFailure,
  env: EnvLike,
): void {
  const path = failurePath(sessionId, env);
  mkdirSync(dirname(path), {recursive: true});
  writeFileSync(path, `${JSON.stringify(failure)}\n`);
}

export function clearPickupFailure(sessionId: string, env: EnvLike): void {
  rmSync(failurePath(sessionId, env), {force: true});
}

/** The last failure; null when none is recorded. A file that cannot be parsed says so. */
export function readPickupFailure(
  sessionId: string,
  env: EnvLike,
): null | PickupFailure | {reason: string; unreadable: true} {
  const path = failurePath(sessionId, env);
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    return {
      reason: `${path} could not be read: ${String(error)}`,
      unreadable: true,
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return {reason: `${path} is not JSON: ${String(error)}`, unreadable: true};
  }
  const record = (parsed ?? {}) as Partial<PickupFailure>;
  if (
    typeof record.reason !== 'string' ||
    typeof record.predecessorBeadId !== 'string'
  ) {
    return {reason: `${path} is not a failure record`, unreadable: true};
  }
  return record as PickupFailure;
}

// ---------------------------------------------------------------------------
// What one attempt did
// ---------------------------------------------------------------------------

/** The `pickup` field of a capture.jsonl record. */
export type CapturePickupOutcome =
  /** Marked and already settled: one label read and nothing else. */
  | {kind: 'held'; label: typeof NOT_A_SUCCESSOR_LABEL | typeof PICKED_UP_LABEL}
  | {
      carriedQuestions: number;
      carriedRequests: number;
      kind: 'picked-up';
      predecessorBeadId: string;
      wrote: boolean;
    }
  | {kind: 'failed'; reason: string; step: PickUpStep | 'threw'}
  | {kind: 'not-a-successor'; predecessorBeadId: string; reason: string}
  /** This session already continues another one: not attempted, not retried. */
  | {kind: 'refused'; predecessorBeadId: string; reason: string};

export interface AutoPickupInput {
  cwd: string;
  env: EnvLike;
  now: Date;
  sessionId: string;
}

// ---------------------------------------------------------------------------
// Saying it is not done
// ---------------------------------------------------------------------------

export interface PickupNotDone {
  /** The command that retries it now. */
  command: string;
  reason: string;
}

/** The fixed wording, without the command. */
export function pickupNotDoneWords(reason: string): string {
  return `handoff pickup not done: ${reason}; it retries at the next prompt or turn end; to retry now:`;
}

/** The whole sentence: the [thread] line prints this. */
export function pickupNotDoneText(notice: PickupNotDone): string {
  return `${pickupNotDoneWords(notice.reason)} ${notice.command}`;
}

/**
 * home-base-ttztr: what `thread status` says in place of the command while an
 * attempt holds the lock, so a successor does not race it.
 */
export function pickupRunningWords(pid: number): string {
  return `handoff pickup running in the background (process ${pid} holds this session's lock); run thread status again in a minute:`;
}

/** The one line that says the pickup could not be checked. */
export function pickupUncheckedText(reason: string): string {
  return `handoff pickup: could not check: ${reason}`;
}

/** The [thread] line and `thread status` say this for a recorded refusal. */
export function pickupRefusedText(reason: string): string {
  return `handoff pickup refused, and it does not retry: ${reason}`;
}

/** The line `thread status` prints when only the database shows the pickup. */
export const PICKUP_DONE_LINE =
  'Handoff pickup: done. The database has it; the bead export has not caught up.';

/**
 * home-base-5erbf: the line at the top of Questions for you when the list may
 * lack questions the handoff pickup carries to this session. The list is read
 * from the bead export; the pickup writes the database, one question at a
 * time, and the export holds each write only once br has flushed it. Null: the
 * pickup is settled in the export, or none is owed, so the list is whole.
 *
 * Measured 2026-11-30 (home-base-a9dip): `thread status` read the export while
 * the capture child was carrying 10 questions, saw the 4 written by then, and
 * later read `picked-up` from the database, so it said "done" over 4 of 10.
 *
 * `rerun`: the command the words tell him to run again (home-base-j2k6m: the
 * inbox card says `thread inbox`).
 */
export function pickupQuestionsWords(
  state: PickupState,
  rerun = 'thread status',
): string | null {
  const prefix = '⚠️ This list may be incomplete:';
  switch (state.kind) {
    case 'done':
      return state.via === 'export'
        ? null
        : `${prefix} the handoff pickup is done in the beads database, but the bead export this list is read from does not show it yet, so questions it carried over from the session before may be missing here. Run ${rerun} again after the next bead write.`;
    case 'running':
      return `${prefix} the handoff pickup is still running (process ${state.pid}), and the questions it has not carried over from the session before yet are not in it. Run ${rerun} again in a minute.`;
    case 'notDone':
      return `${prefix} the handoff pickup has not finished (${state.reason}), so questions of the session before that it has not carried over yet are not in it.`;
    case 'couldNotCheck':
      return `${prefix} whether the handoff pickup finished could not be checked (${state.reason}), so questions it carries over from the session before may be missing here.`;
    case 'notOwed':
    case 'refused':
      return null;
  }
}

/** The session bead's labels in the database, as `pickupState` needs them. */
export type PickupLabelsRead =
  | {kind: 'absent'; reason: string}
  | {kind: 'failed'; reason: string}
  | {kind: 'read'; labels: readonly string[]};

/**
 * home-base-jm5kg.11.2. Four answers and "nothing owed", never a guess:
 * a read that failed is `couldNotCheck`, not `notDone` and not `done` (rule 7).
 */
export type PickupState =
  /** Knob off, not marked, or `not-a-successor`, which gets no nagging. */
  | {kind: 'notOwed'}
  /** `picked-up` holds. `via`: which source showed it. */
  | {kind: 'done'; via: 'database' | 'export'}
  | ({kind: 'notDone'} & PickupNotDone)
  /**
   * home-base-ttztr: not done, and a running process holds this session's
   * capture lock, so an attempt is in flight. Only a caller that passes
   * `lockHolder` gets it; a holder that cannot be checked leaves `notDone`.
   */
  | {kind: 'running'; pid: number}
  /** home-base-npbse.1.4: it already continues another session; no retry. */
  | {kind: 'refused'; reason: string}
  | {kind: 'couldNotCheck'; reason: string};

/**
 * Where the handoff pickup stands.
 *
 * `exportLabels`: the bead's labels in the export, null when the export does not
 * hold it. The export can lag the database, so its silence settles nothing: a
 * marked session asks the database through `readLabels`. An unmarked session, or
 * one whose export already shows the label, makes no br call, which keeps this
 * cheap enough for the prompt-time [thread] line.
 *
 * `ownSession`: whether `env` is this session's own. It decides whether the
 * launch variable counts, because `thread status --session <other>` runs in the
 * caller's environment.
 */
export function pickupState(input: {
  autoPickup: boolean;
  env: EnvLike;
  exportLabels: readonly string[] | null;
  /**
   * home-base-ttztr: who holds the session's capture lock, asked only once the
   * answer is otherwise `notDone`. Absent: never `running` (the [thread] line).
   */
  lockHolder?: () => CaptureLockHolder;
  ownSession: boolean;
  readLabels: () => PickupLabelsRead;
  sessionId: string;
}): PickupState {
  const {autoPickup, env, exportLabels, ownSession, sessionId} = input;
  if (!autoPickup) return {kind: 'notOwed'};
  const failure = readPickupFailure(sessionId, env);
  const unreadable =
    failure != null && 'unreadable' in failure ? failure.reason : null;
  const recorded =
    failure != null && !('unreadable' in failure) ? failure : null;
  // Ahead of `picked-up`: that label may be the pickup of the predecessor this
  // session already continues, which says nothing about the one it was marked
  // for. The capture pass removes this record once the labels no longer refuse.
  if (recorded != null && isFinalPickupRefusal(recorded.step)) {
    return {kind: 'refused', reason: recorded.reason};
  }
  if (exportLabels?.includes(PICKED_UP_LABEL) === true) {
    return {kind: 'done', via: 'export'};
  }
  if (exportLabels?.includes(NOT_A_SUCCESSOR_LABEL) === true) {
    return {kind: 'notOwed'};
  }
  const log = readMessageLog(sessionId, env);
  const mark = successorMark({
    env: ownSession ? env : {},
    firstUserText:
      log.kind === 'read'
        ? (log.lines.find((line) => line.role === 'user')?.text ?? null)
        : null,
  });
  const predecessor = recorded?.predecessorBeadId ?? mark?.predecessorBeadId;
  const logProblem =
    log.kind === 'failed'
      ? `the message log could not be read: ${log.path}: ${log.error}`
      : null;
  if (predecessor == null && unreadable == null && logProblem == null) {
    return {kind: 'notOwed'};
  }

  const db = input.readLabels();
  if (db.kind !== 'read') return {kind: 'couldNotCheck', reason: db.reason};
  if (db.labels.includes(PICKED_UP_LABEL)) {
    return {kind: 'done', via: 'database'};
  }
  if (db.labels.includes(NOT_A_SUCCESSOR_LABEL)) return {kind: 'notOwed'};
  if (unreadable != null) return {kind: 'couldNotCheck', reason: unreadable};
  if (predecessor == null) {
    return {
      kind: 'couldNotCheck',
      reason: logProblem ?? 'whether this session is a successor is not known',
    };
  }
  const holder = input.lockHolder?.();
  if (holder?.kind === 'alive') return {kind: 'running', pid: holder.pid};
  return {
    command: sdkRun(`thread request --continues ${predecessor}`),
    kind: 'notDone',
    reason: recorded?.reason ?? 'the first attempt has not finished',
  };
}
