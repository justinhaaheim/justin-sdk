/**
 * Whether a session may go ahead on a question's default because Justin did
 * not answer it in time (home-base-qzftf.34 DU2, DU3). Pure, and imports only
 * the ask grammar, so `thread status`'s What to mark and `thread default-used`
 * decide with the same function.
 *
 * It refuses, with one line each: a closed question (its close reason named),
 * a P0 (no default), a P1 (never acted on without him), a P4 (no default), a
 * `do` question (his own hands), a question labelled `risky-default` or
 * `default-waits` (home-base-qzftf.34.2 F2: a default that builds nothing
 * until he answers is never used), one
 * whose description is not in the ask format or has no default, one whose
 * timer cannot be read (critical rule 7: unknown is a refusal, never "ran
 * out"), and one whose timer has not run out yet.
 */

import {
  DEFAULT_WAITS_LABEL,
  parseAsk,
  readTimeout,
  RISKY_DEFAULT_LABEL,
  timeoutDeadline,
} from './ask-format';

/** The fields of a question bead this rule reads. */
export interface DefaultUsedInput {
  closeReason: null | string;
  createdAt: null | string;
  description: null | string;
  id: string;
  labels: readonly string[];
  priority: null | number;
  status: null | string;
}

export type DefaultUsedCheck =
  /** Its timer ran out at `deadline`: a session may go ahead on `defaultText`. */
  | {deadline: Date; defaultText: string; kind: 'ranOut'}
  /** Its timer runs out at `deadline`, after now: it stays open. */
  | {deadline: Date; kind: 'notYet'}
  /** Never a session's to take: the reason says why. */
  | {kind: 'refused'; reason: string}
  /** Its timer could not be read, so whether it ran out is unknown. */
  | {kind: 'timerUnreadable'; reason: string};

/** DU2: decide for `question` at `nowMs`. Pure. */
export function defaultUsedCheck(
  question: DefaultUsedInput,
  nowMs: number,
): DefaultUsedCheck {
  const {id} = question;
  const refused = (reason: string): DefaultUsedCheck => ({
    kind: 'refused',
    reason: `${id} ${reason}`,
  });
  if (question.status === 'closed') {
    return refused(
      `is already closed (${question.closeReason ?? 'no reason recorded'})`,
    );
  }
  if (question.status === 'tombstone') return refused('is deleted');
  const {priority} = question;
  if (priority === 0) {
    return refused('is a P0: it has no default, and its session waits for him');
  }
  if (priority === 1) {
    return refused(
      'is a P1: its default is never taken without him, so its session waits for his answer',
    );
  }
  if (priority === 4) return refused('is a P4: it has no default to take');
  if (priority !== 2 && priority !== 3) {
    return refused(
      `has priority ${priority == null ? 'unknown' : `P${priority}`}; only a P2 or P3 has a default a session may take`,
    );
  }
  if (question.labels.includes(RISKY_DEFAULT_LABEL)) {
    return refused(
      `is labelled ${RISKY_DEFAULT_LABEL}: its default is never taken without him`,
    );
  }
  // home-base-qzftf.34.2 F2: marking it would take his pending decision out of
  // his inbox while the work it decides stays unbuilt.
  if (question.labels.includes(DEFAULT_WAITS_LABEL)) {
    return refused(
      `is labelled ${DEFAULT_WAITS_LABEL}: its default builds nothing until he answers, so it is never used; leave the question open`,
    );
  }
  const parsed = parseAsk(question.description);
  if (!parsed.ok) {
    return refused(
      `is not in the ask format (${parsed.reason}), so its default is unknown`,
    );
  }
  if (parsed.ask.form === 'do') {
    return refused(
      'is a do question: it asks him to do something himself, so it has no default to take',
    );
  }
  if (parsed.ask.default.kind !== 'text') {
    return refused(`has no default (${parsed.ask.default.why})`);
  }
  const timer = readTimeout(question.labels, priority);
  if (timer.kind === 'invalid') {
    return {
      kind: 'timerUnreadable',
      reason: `${id}'s timer cannot be read: ${timer.reason}`,
    };
  }
  if (timer.kind === 'none') {
    return refused('has no timer, so it never runs out');
  }
  const deadline = timeoutDeadline(question.createdAt, timer.hours);
  if (deadline == null) {
    return {
      kind: 'timerUnreadable',
      reason: `${id}'s created time ${question.createdAt == null ? 'is missing' : `(${question.createdAt}) is not an ISO 8601 time with a zone`}, so when its timer runs out is unknown`,
    };
  }
  if (deadline.getTime() > nowMs) return {deadline, kind: 'notYet'};
  return {deadline, defaultText: parsed.ask.default.text, kind: 'ranOut'};
}
