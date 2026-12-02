/**
 * `thread default-used <Q id or bead id> [--dry-run] [--json] [--session <id>]`
 * (home-base-qzftf.34 DU1, DU2). A session runs it when a question's timer has
 * run out unanswered and it goes ahead on the question's default. In Justin's
 * words (2026-11-29): "we should probably have a way to mark that question as
 * \"unanswered - default used\" or something, and then to have it archived as
 * no longer needing my attention but still easily findable."
 *
 * THE MARK (DU1): the question is closed at its source with the close reason
 * `default used: <default> (no answer by <deadline>; <session bead> went ahead
 * at <time>)` (`defaultUsedReason`, ask-format.ts) and gets the label
 * `default-used`. Closed, it leaves the inbox, Part 1's questions and the
 * triage app, which list open questions only. `thread defaults-used` finds it.
 *
 * THE REFUSALS (DU2) are `defaultUsedCheck` (default-used-rule.ts): a closed
 * question, a P0, a P1, a P4, a do question, a risky-default one, one with no
 * readable default, and one whose timer has not run out or cannot be read.
 * Each writes nothing and says why in one line. So does a run where the
 * session that goes ahead cannot be told: its bead is part of the mark.
 *
 * THE LOOKUP is `findQuestionAtSource` (question-label.ts), the one `thread
 * label` and `thread item` use: a `Q<n>` or a bead id, in any known repo, read
 * fresh at its source last thing before the write.
 *
 * ORDER OF THE TWO WRITES, as `thread item archive` does it: the label first,
 * then the close. An open question with the label is still in his inbox, the
 * cautious state; running the same command again finishes it.
 *
 * Exit: 0 written, or a clean dry run · 1 refused or not written · 2 usage.
 */

import type {EnvLike} from './paths';

import {brClose, brUpdate, describeBrFailed} from '../beads/br';
import {writeStdout} from '../write-stdout';
import {DEFAULT_USED_LABEL, defaultUsedReason} from './ask-format';
import {defaultUsedCheck} from './default-used-rule';
import {findQuestionAtSource} from './question-label';
import {selectSession} from './session-select';

export interface DefaultUsedOptions {
  dryRun: boolean;
  env: EnvLike;
  /** The question: its Q id or bead id. */
  id: string;
  /** The time it goes ahead; tests pass one. Default: now. */
  now?: Date;
  /** `--session`, else CLAUDE_CODE_SESSION_ID: the session that goes ahead. */
  sessionId: null | string;
}

/** `thread default-used --json`: always these keys; null is "not established". */
export interface DefaultUsedJson {
  /** After the write, or as it would be (dry run), or as it is (refusal). */
  closeReason: null | string;
  database: null | string;
  /** When its timer ran out, ISO 8601. */
  deadline: null | string;
  /** The default's text. */
  defaultText: null | string;
  labels: null | string[];
  questionBead: null | string;
  /** Why nothing (or not everything) was written; null otherwise. */
  reason: null | string;
  refused: boolean;
  repo: null | string;
  /** The session bead of the session that goes ahead. */
  sessionBead: null | string;
  shownId: null | string;
  title: null | string;
  /** When it went ahead, ISO 8601. */
  usedAt: null | string;
  written: boolean;
}

export interface DefaultUsedOutcome {
  exitCode: 0 | 1 | 2;
  json: DefaultUsedJson;
  lines: string[];
}

const COMMAND = 'thread default-used';

function sorted(labels: readonly string[]): string[] {
  return [...labels].sort();
}

/** One `thread default-used` run. Writes only what it says it wrote. */
export function markDefaultUsed(
  options: DefaultUsedOptions,
): DefaultUsedOutcome {
  const {dryRun, env} = options;
  const now = options.now ?? new Date();
  const base: DefaultUsedJson = {
    closeReason: null,
    database: null,
    deadline: null,
    defaultText: null,
    labels: null,
    questionBead: null,
    reason: null,
    refused: false,
    repo: null,
    sessionBead: null,
    shownId: null,
    title: null,
    usedAt: null,
    written: false,
  };
  const found = findQuestionAtSource(options.id, env);
  if (found.kind === 'refused') {
    const reason = `${found.reason}. Nothing was written.`;
    return {
      exitCode: found.exitCode,
      json: {...base, ...found.known, reason, refused: true},
      lines: [`${COMMAND}: ${reason}`],
    };
  }
  const {issue} = found;
  const who = `${issue.id}${found.known.shownId == null ? '' : ` [${found.known.shownId}]`}`;
  const json: DefaultUsedJson = {
    ...base,
    ...found.known,
    closeReason: issue.closeReason,
    labels: sorted(issue.labels),
  };
  const refuse = (why: string): DefaultUsedOutcome => {
    const reason = `${why}. Nothing was written.`;
    return {
      exitCode: 1,
      json: {...json, reason, refused: true},
      lines: [`${COMMAND}: ${reason}`],
    };
  };

  const check = defaultUsedCheck(issue, now.getTime());
  if (check.kind === 'refused' || check.kind === 'timerUnreadable') {
    return refuse(check.reason.replace(issue.id, who));
  }
  if (check.kind === 'notYet') {
    return refuse(
      `${who}'s timer has not run out: it runs out at ${check.deadline.toISOString()}, and until then it stays open so he can still answer`,
    );
  }

  const selection = selectSession({
    env,
    selector: null,
    sessionIdOption: options.sessionId,
  });
  if (selection.kind !== 'found') {
    const why =
      selection.kind === 'checkoutMissing'
        ? `its beads live in ${selection.checkoutPath}, which no longer exists`
        : selection.reason;
    return refuse(
      `which session is going ahead could not be told (${why}), and the mark names it. Run it from that session, or pass --session <session id>`,
    );
  }

  const mark = {
    deadline: check.deadline.toISOString(),
    defaultText: check.defaultText,
    session: selection.session.bead.id,
    usedAt: now.toISOString(),
  };
  const reason = defaultUsedReason(mark);
  const hasLabel = issue.labels.includes(DEFAULT_USED_LABEL);
  const labelsAfter = sorted(
    hasLabel ? issue.labels : [...issue.labels, DEFAULT_USED_LABEL],
  );
  const marked: DefaultUsedJson = {
    ...json,
    closeReason: reason,
    deadline: mark.deadline,
    defaultText: mark.defaultText,
    labels: labelsAfter,
    sessionBead: mark.session,
    usedAt: mark.usedAt,
  };
  const where = [
    `  Question:     ${who} ${issue.title}`,
    `  Repo:         ${found.repo} (${found.database})`,
  ];
  if (dryRun) {
    return {
      exitCode: 0,
      json: marked,
      lines: [
        'Dry run: NOTHING WAS WRITTEN. Without --dry-run, this would be written:',
        ...where,
        `  Label:        ${DEFAULT_USED_LABEL}`,
        `  Close reason: ${reason}`,
      ],
    };
  }
  const target = {db: found.database, env};
  if (!hasLabel) {
    const labelled = brUpdate(target, issue.id, {
      addLabels: [DEFAULT_USED_LABEL],
    });
    if (labelled.kind === 'failed') {
      return refuse(
        `${who} was NOT marked in ${found.repo} (${found.database}): ${describeBrFailed(labelled)}`,
      );
    }
  }
  const closed = brClose(target, issue.id, reason);
  if (closed.kind === 'failed') {
    const why = `${who} got the label ${DEFAULT_USED_LABEL} but was NOT closed in ${found.repo} (${found.database}): ${describeBrFailed(closed)}. It is still open in his inbox; run the same command again to finish it`;
    return {
      exitCode: 1,
      json: {
        ...marked,
        closeReason: issue.closeReason,
        reason: why,
        refused: true,
      },
      lines: [`${COMMAND}: ${why}`],
    };
  }
  return {
    exitCode: 0,
    json: {...marked, written: true},
    lines: [
      `✓ ${who} marked: no answer, default used. It has left his inbox; thread defaults-used lists it.`,
      ...where,
      `  Close reason: ${reason}`,
    ],
  };
}

/** The CLI half: print the lines (or one JSON object) and return the exit code. */
export async function runThreadDefaultUsed(
  options: DefaultUsedOptions & {json: boolean},
): Promise<number> {
  const outcome = markDefaultUsed(options);
  if (options.json) {
    await writeStdout(`${JSON.stringify(outcome.json, null, 2)}\n`);
  } else if (outcome.json.refused) {
    console.error(outcome.lines.join('\n'));
  } else {
    await writeStdout(`${outcome.lines.join('\n')}\n`);
  }
  return outcome.exitCode;
}
