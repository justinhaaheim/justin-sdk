/**
 * An answer from Justin to a question whose default a session already used
 * (home-base-qzftf.34 DU5). `thread answer`, one-shot or relayed, calls this
 * for a question closed by `thread default-used` (DU1) instead of refusing it
 * as closed.
 *
 * The close reason becomes `answer after default used: <his text> (earlier:
 * <the default-used reason>)` and the question gets the label
 * `answered-after-default`, keeping `default-used`. The session's next
 * `thread answers` lists it with the default that was used, and the rule
 * tells the session to compare the two.
 *
 * br cannot change a closed bead's close reason (measured 2026-12-02 on br
 * 0.7.6: `br close` on a closed bead is skipped as "already closed", and `br
 * reopen` clears the reason), so the write is three steps: add the label,
 * reopen, close with the new reason. The label goes first so a failure there
 * changes nothing. A failure after the reopen leaves the question OPEN, in his
 * inbox again, without its default-used reason: the failure says so and gives
 * the exact close reason, so nothing is lost.
 */

import type {BrFailed, BrIssue, BrTarget} from '../beads/br';

import {brClose, brReopen, brUpdate, describeBrFailed} from '../beads/br';
import {
  answerAfterDefaultReason,
  ANSWERED_AFTER_DEFAULT_LABEL,
  parseDefaultUsedReason,
} from './ask-format';

/** Closed by `thread default-used` (DU1): closed, with a mark that reads back. */
export function closedByDefaultUsed(
  issue: Pick<BrIssue, 'closeReason' | 'status'>,
): boolean {
  return (
    issue.status === 'closed' &&
    parseDefaultUsedReason(issue.closeReason) != null
  );
}

export type AnswerAfterDefaultWrite =
  | {kind: 'written'; reason: string}
  | {
      /** The close itself failed; br may have written when it was stopped. */
      closeFailure: BrFailed | null;
      kind: 'failed';
      reason: string;
    };

/** The close reason DU5 writes for `text` on `issue`. */
export function answerAfterDefaultFor(
  issue: Pick<BrIssue, 'closeReason'>,
  text: string,
): string {
  return answerAfterDefaultReason(text, issue.closeReason ?? '');
}

/** DU5's three writes on `issue` (closed by DU1), in order. */
export function writeAnswerAfterDefault(
  target: BrTarget,
  issue: Pick<BrIssue, 'closeReason' | 'id' | 'labels'>,
  text: string,
): AnswerAfterDefaultWrite {
  const reason = answerAfterDefaultFor(issue, text);
  const {id} = issue;
  if (!issue.labels.includes(ANSWERED_AFTER_DEFAULT_LABEL)) {
    const labelled = brUpdate(target, id, {
      addLabels: [ANSWERED_AFTER_DEFAULT_LABEL],
    });
    if (labelled.kind === 'failed') {
      return {
        closeFailure: null,
        kind: 'failed',
        reason: `${id} was NOT recorded (the label ${ANSWERED_AFTER_DEFAULT_LABEL} could not be added): ${describeBrFailed(labelled)}. It is unchanged; run the same command again`,
      };
    }
  }
  const reopened = brReopen(target, id);
  if (reopened.kind === 'failed') {
    return {
      closeFailure: null,
      kind: 'failed',
      reason: `${id} was NOT recorded (it could not be reopened to change its close reason): ${describeBrFailed(reopened)}. It is still closed as default used, now with the label ${ANSWERED_AFTER_DEFAULT_LABEL}; run the same command again`,
    };
  }
  const closed = brClose(target, id, reason);
  if (closed.kind === 'failed') {
    return {
      closeFailure: closed,
      kind: 'failed',
      reason: `${id} was reopened but NOT closed again: ${describeBrFailed(closed)}. It is OPEN in his inbox and its default-used reason is gone from the bead. Close it with this exact reason: ${reason}`,
    };
  }
  return {kind: 'written', reason};
}
