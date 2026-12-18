/**
 * `thread item archive|unarchive <id> [--dry-run] [--json] [--confirm-blocking]
 * [--by <name>]` (home-base-qzftf.4, the SDK half of Justin's answer A5 on epic
 * home-base-qzftf: "E needs to "archive" the email, which in beads terms
 * probably means marking it as completed?"). A question bead, or one of
 * Justin's light records (home-base-qzftf.6.4): an fyi or a reply that
 * `thread fyi` / `thread reply` filed (records.ts), named by its bead id.
 *
 * A RECORD (AR-1 to AR-4) is archived and unarchived exactly as a question is:
 * the same label, the same close reason, the same refusals. It needs no
 * --confirm-blocking, since a record is filed at P4 and `blockingWhy` returns
 * null for it. Its `--json` keeps every key: `questionBead` holds the record's
 * bead id (home-base's triage reads that key, so it is not renamed) and
 * `shownId` is null. Any other bead that is not a question, a docs bead
 * without the fyi or reply label included, is refused, naming what it is.
 *
 * ARCHIVE means "archived, no answer": the question is closed at its source
 * with the close reason `archived: by <name>; no answer was given`
 * (`ARCHIVED_PREFIX`) and gets the label `archived` (`ARCHIVED_LABEL`), which
 * is what home-base's session-restart reads (its rule "archived"). It takes no
 * default and restarts nothing. A question already closed is refused, naming
 * how it was closed, so an answered question is never touched.
 *
 * A BLOCKING QUESTION (P0, P1) or one labelled `risky-default` is refused
 * unless `--confirm-blocking` is given (notes D4-6): archiving it means no
 * answer is given, its session must not do what it asked, and the session is
 * not restarted because of it.
 *
 * UNARCHIVE reopens a question that was closed as archived (its close reason
 * starts with `ARCHIVED_PREFIX`) and removes the label. A question closed any
 * other way, an answered one above all, is refused and left closed.
 *
 * THE CHAIN HEAD (home-base-qzftf.10 H2). The triage inbox lists the
 * questions of chain heads only, and a question is a session's by its `sid:`
 * label. A question archived before its chain handed off, by an SDK older
 * than handoff-pickup.ts's H1, kept only the old sessions' labels, so reopened
 * it was listed nowhere. So unarchive of a QUESTION first finds the head of
 * the chain its `sid:` labels name (chain-walk.ts: the newest session, through
 * `continued-by:`) and, when the question lacks the head's `sid:` label, adds
 * it, with an `adopted-in` line in the sessions index when the head has none
 * for the question's beads directory (as the pickup does). When the head
 * cannot be established, it still reopens, and says the question may not be
 * listed (critical rule 7: never silent). A record is left as it was.
 *
 * ORDER OF THE WRITES, so a failure in the middle leaves the cautious state:
 * archive adds the label BEFORE the close (an open question with the label is
 * one a restart leaves alone; a closed one without it is not seen as
 * archived), and unarchive adds the head's `sid:` label, then reopens, then
 * removes the label (a closed question with the head's label is listed in
 * Archived under the head, which is what a handoff does to it anyway). A
 * failure after the first write says what was written; running the same
 * command again finishes it.
 *
 * The lookup is `findArchivableAtSource` (question-label.ts), the sibling of
 * `findQuestionAtSource` that `thread label` uses: both use the relay's own
 * `locateRelaySource`, and only this one accepts a record (AR-2). A dry run
 * does every read and stops before the first write.
 *
 * Exit: 0 written, or a clean dry run · 1 refused or not written (why is
 * printed) · 2 usage.
 */

import type {EnvLike} from './paths';

import {dirname} from 'node:path';

import {brClose, brReopen, brUpdate, describeBrFailed} from '../beads/br';
import {writeStdout} from '../write-stdout';
import {
  ARCHIVED_LABEL,
  ARCHIVED_PREFIX,
  RISKY_DEFAULT_LABEL,
} from './ask-format';
import {realChainWalkReaders, sessionBeadOf, walkChain} from './chain-walk';
import {crossStoreWrite, crossStoreWriter} from './cross-store';
import {type ArchivableItem, findArchivableAtSource} from './question-label';
import {SID_LABEL_PREFIX, sidLabel, sightingIn} from './session-bead';
import {appendSessionSighting, readSessionSightings} from './session-index';

export type ItemOp = 'archive' | 'unarchive';

/** Who archived, when `--by` is not given (notes D4-6). */
export const DEFAULT_ARCHIVED_BY = 'Justin';

export interface ItemOptions {
  by: string;
  confirmBlocking: boolean;
  /** Default: the process's (home-base-5igc3.97 D10(a), cross-store.ts). */
  cwd?: string;
  dryRun: boolean;
  env: EnvLike;
  id: string;
  op: ItemOp;
  /** The writing session; absent, CLAUDE_CODE_SESSION_ID. */
  sessionId?: null | string;
}

/** `thread item --json`: always these keys; null is "not established". */
export interface ItemJson {
  /** After the write, or as it would be (dry run), or as it is (refusal). */
  closeReason: null | string;
  database: null | string;
  labels: null | string[];
  /**
   * The bead archived: a question's, or a record's (home-base-qzftf.6.4
   * AR-4). Not renamed for records: home-base's triage reads this key
   * (src/triage/bead-marks.ts).
   */
  questionBead: null | string;
  /** Why nothing (or not everything) was written; null otherwise. */
  reason: null | string;
  refused: boolean;
  repo: null | string;
  shownId: null | string;
  title: null | string;
  written: boolean;
}

export interface ItemOutcome {
  exitCode: 0 | 1 | 2;
  json: ItemJson;
  lines: string[];
}

/** The close reason archive writes: it says who and that no answer was given. */
export function archivedReason(by: string): string {
  return `${ARCHIVED_PREFIX}by ${by}; no answer was given`;
}

/** What archiving a blocking or risky question means, for its refusal. */
const BLOCKING_MEANS =
  'Archiving it gives no answer: its session must not do what it asked, and it is not restarted because of it';

function sorted(labels: readonly string[]): string[] {
  return [...labels].sort();
}

/**
 * The bead's line in what is printed: `Question:` for a question, `Record:`
 * with its kind for a record (AR-3). A reply record is shown as an answer,
 * the word Justin's triage inbox uses for it.
 */
function itemLine(item: ArchivableItem, who: string, title: string): string {
  if (item === 'question') return `  Question:     ${who} ${title}`;
  return `  Record:       ${who} (${item === 'fyi' ? 'fyi' : 'answer'}) ${title}`;
}

/** Why `archive` needs --confirm-blocking for this bead, or null. */
function blockingWhy(priority: null | number, labels: string[]): null | string {
  if (priority === 0) return 'a P0 (its session is stopped until you answer)';
  if (priority === 1) return 'a P1 (blocking: its session waits for you)';
  if (labels.includes(RISKY_DEFAULT_LABEL)) {
    return `labelled ${RISKY_DEFAULT_LABEL} (its default must never be taken without you)`;
  }
  return null;
}

/** home-base-qzftf.10 H2: the chain head an unarchived question must name. */
export type ChainHeadLookup =
  | {beadId: string; kind: 'found'; sessionId: string}
  | {kind: 'unknown'; reason: string};

/**
 * The head of the chain that the question's `sid:` labels name: from each
 * session's bead in the sessions index, the newest session of a complete
 * chain walk (chain-walk.ts, the walk `thread chain` and `thread messages`
 * take). Unknown, with why, when it carries no `sid:` label, a session has
 * no bead on record, a walk is not complete, or the labels name sessions of
 * more than one chain: never a guess (critical rule 7). Reads only.
 */
export function chainHeadOfQuestion(input: {
  cwd: string;
  env: EnvLike;
  labels: readonly string[];
}): ChainHeadLookup {
  const sessions = input.labels
    .filter((label) => label.startsWith(SID_LABEL_PREFIX))
    .map((label) => label.slice(SID_LABEL_PREFIX.length));
  if (sessions.length === 0) {
    return {
      kind: 'unknown',
      reason: `it carries no ${SID_LABEL_PREFIX} label, so it names no session`,
    };
  }
  const readers = realChainWalkReaders({cwd: input.cwd, env: input.env});
  const heads = new Map<string, string>();
  const walked = new Set<string>();
  const problems: string[] = [];
  for (const sessionId of sessions) {
    const bead = sessionBeadOf(sessionId, input.env);
    if (bead.kind !== 'found') {
      problems.push(bead.reason);
      continue;
    }
    // A session of a chain already walked adds nothing.
    if (walked.has(bead.beadId)) continue;
    const walk = walkChain(bead.beadId, readers, {
      chainNameOfRoot: () => null,
    });
    if (walk.kind === 'failed') {
      problems.push(walk.reason);
      continue;
    }
    for (const member of walk.members) walked.add(member.beadId);
    if (walk.kind === 'incomplete') {
      problems.push(
        `the chain of ${bead.beadId} could not be read whole: ${walk.problems.join('; ')}`,
      );
      continue;
    }
    const head = walk.members.at(-1);
    if (head == null) {
      problems.push(`the chain of ${bead.beadId} has no session`);
      continue;
    }
    if (head.sessionId == null) {
      problems.push(
        head.sessionIdProblem ?? `${head.beadId} names no Claude session`,
      );
      continue;
    }
    heads.set(head.beadId, head.sessionId);
  }
  if (problems.length > 0) {
    return {kind: 'unknown', reason: problems.join('; ')};
  }
  const [first, ...more] = [...heads.entries()];
  if (first == null || more.length > 0) {
    return {
      kind: 'unknown',
      reason: `its ${SID_LABEL_PREFIX} labels name the sessions of ${heads.size} chains (${[...heads.keys()].join(', ')}), so which one lists it is unknown`,
    };
  }
  return {beadId: first[0], kind: 'found', sessionId: first[1]};
}

/** One `thread item` run. Writes only what it says it wrote. */
export function itemArchive(options: ItemOptions): ItemOutcome {
  const {dryRun, env, op} = options;
  const command = `thread item ${op}`;
  const base: ItemJson = {
    closeReason: null,
    database: null,
    labels: null,
    questionBead: null,
    reason: null,
    refused: false,
    repo: null,
    shownId: null,
    title: null,
    written: false,
  };
  const by = options.by.trim();
  if (by === '' || /[\n\r]/u.test(by)) {
    const reason = '--by is one line naming who archived. Nothing was written.';
    return {
      exitCode: 2,
      json: {...base, reason, refused: true},
      lines: [`${command}: ${reason}`],
    };
  }
  const found = findArchivableAtSource(options.id, env);
  if (found.kind === 'refused') {
    const reason = `${found.reason}. Nothing was written.`;
    return {
      exitCode: found.exitCode,
      json: {...base, ...found.known, reason, refused: true},
      lines: [`${command}: ${reason}`],
    };
  }
  const {issue} = found;
  const target = {db: found.database, env};
  const who = `${issue.id}${found.known.shownId == null ? '' : ` [${found.known.shownId}]`}`;
  const json: ItemJson = {
    ...base,
    ...found.known,
    closeReason: issue.closeReason,
    labels: sorted(issue.labels),
  };
  const refuse = (why: string): ItemOutcome => {
    const reason = `${why}. Nothing was written.`;
    return {
      exitCode: 1,
      json: {...json, reason, refused: true},
      lines: [`${command}: ${reason}`],
    };
  };
  // home-base-5igc3.97 D10(a): a private session never archives or unarchives
  // a bead in another repo's store. Checked before the dry run returns, so a
  // dry run that passes is one the real run passes too.
  const gate = crossStoreWrite({
    ...crossStoreWriter({
      cwd: options.cwd ?? process.cwd(),
      env,
      sessionId: options.sessionId,
    }),
    env,
    targetDb: found.database,
    what: `the ${op} of ${who}`,
  });
  if (gate.kind === 'skipped') return refuse(gate.reason);
  const noun = found.item === 'question' ? 'question' : 'record';
  const where = [
    itemLine(found.item, who, issue.title),
    `  Repo:         ${found.repo} (${found.database})`,
  ];
  const hasLabel = issue.labels.includes(ARCHIVED_LABEL);

  if (op === 'archive') {
    if (issue.status === 'closed') {
      return refuse(
        `${who} is already closed at its source (${issue.closeReason ?? 'no reason recorded'}), so it is not archived`,
      );
    }
    const blocking = blockingWhy(issue.priority, issue.labels);
    if (blocking != null && !options.confirmBlocking) {
      return refuse(
        `${who} is ${blocking}. ${BLOCKING_MEANS}. To archive it anyway, run it again with --confirm-blocking`,
      );
    }
    const reason = archivedReason(by);
    const labelsAfter = sorted(
      hasLabel ? issue.labels : [...issue.labels, ARCHIVED_LABEL],
    );
    if (dryRun) {
      return {
        exitCode: 0,
        json: {...json, closeReason: reason, labels: labelsAfter},
        lines: [
          'Dry run: NOTHING WAS WRITTEN. Without --dry-run, this would be written:',
          ...where,
          `  Label:        ${ARCHIVED_LABEL}`,
          `  Close reason: ${reason}`,
        ],
      };
    }
    if (!hasLabel) {
      const labelled = brUpdate(target, issue.id, {
        addLabels: [ARCHIVED_LABEL],
      });
      if (labelled.kind === 'failed') {
        return refuse(
          `${who} was NOT archived in ${found.repo} (${found.database}): ${describeBrFailed(labelled)}`,
        );
      }
    }
    const closed = brClose(target, issue.id, reason);
    if (closed.kind === 'failed') {
      const why = `${who} got the label ${ARCHIVED_LABEL} but was NOT closed in ${found.repo} (${found.database}): ${describeBrFailed(closed)}. The ${noun} is still open; run the same command again to finish it`;
      return {
        exitCode: 1,
        json: {...json, labels: labelsAfter, reason: why, refused: true},
        lines: [`${command}: ${why}`],
      };
    }
    return {
      exitCode: 0,
      json: {...json, closeReason: reason, labels: labelsAfter, written: true},
      lines: [
        found.item === 'question'
          ? `✓ ${who} archived at its source: closed, no answer given`
          : `✓ ${who} archived at its source: closed`,
        ...where,
        `  Close reason: ${reason}`,
      ],
    };
  }

  // unarchive
  if (issue.status !== 'closed') {
    return refuse(
      `${who} is ${issue.status}, not closed, so there is nothing to unarchive${hasLabel ? ` (it carries the label ${ARCHIVED_LABEL}; an archive that stopped half way leaves that)` : ''}`,
    );
  }
  const closeReason = issue.closeReason ?? '';
  if (!closeReason.startsWith(ARCHIVED_PREFIX)) {
    return refuse(
      `${who} was closed another way (${issue.closeReason ?? 'no reason recorded'}), not archived, and this command never reopens it`,
    );
  }
  // home-base-qzftf.10 H2: the chain head's sid: label, questions only.
  const head =
    found.item === 'question'
      ? chainHeadOfQuestion({
          cwd: dirname(dirname(found.database)),
          env,
          labels: issue.labels,
        })
      : null;
  const headLabel = head?.kind === 'found' ? sidLabel(head.sessionId) : null;
  const addHead = headLabel != null && !issue.labels.includes(headLabel);
  const beadsDir = dirname(found.database);
  let needsSighting = false;
  if (addHead && head?.kind === 'found') {
    const known = readSessionSightings(head.sessionId, env);
    if (known.kind === 'failed') {
      return refuse(
        `the sessions index ${known.path} could not be read, so whether ${head.beadId}, the newest session of its chain, would see ${beadsDir} is unknown: ${known.error}`,
      );
    }
    needsSighting =
      known.kind === 'missing' ||
      !known.sightings.some((entry) => entry.beadsDir === beadsDir);
  }
  const unlisted =
    head?.kind === 'unknown'
      ? `its chain head could not be established, so it may not be listed in the inbox or in a session's status: ${head.reason}`
      : null;
  const labelsAfter = sorted([
    ...issue.labels.filter((label) => label !== ARCHIVED_LABEL),
    ...(addHead && headLabel != null ? [headLabel] : []),
  ]);
  const headLines = (done: boolean): string[] => {
    if (head == null) return [];
    if (head.kind === 'unknown') return [`  ⚠️ Not listed: ${unlisted ?? ''}`];
    if (!addHead) {
      return [
        `  Listed with:  ${head.beadId}, the newest session of its chain`,
      ];
    }
    return [
      `  ${done ? 'Added label: ' : 'Add label:   '} ${headLabel ?? ''} (${head.beadId}, the newest session of its chain)`,
      ...(needsSighting
        ? [
            `  Index line:   ${head.beadId}'s session sees ${beadsDir} (adopted-in)`,
          ]
        : []),
    ];
  };
  if (dryRun) {
    return {
      exitCode: 0,
      json: {...json, closeReason: null, labels: labelsAfter, reason: unlisted},
      lines: [
        'Dry run: NOTHING WAS WRITTEN. Without --dry-run, this would be written:',
        ...where,
        ...headLines(false),
        `  Reopen:       it was ${closeReason}`,
        `  Remove label: ${ARCHIVED_LABEL}`,
      ],
    };
  }
  let headWritten = false;
  if (addHead && head?.kind === 'found' && headLabel != null) {
    if (needsSighting) {
      const recorded = appendSessionSighting(
        sightingIn(
          'adopted-in',
          issue.id,
          {beadsDir, root: dirname(beadsDir)},
          head.sessionId,
          new Date(),
        ),
        env,
      );
      if (recorded.kind === 'failed') {
        return refuse(
          `${who} was NOT unarchived: the sessions index ${recorded.path} was not told that ${head.beadId}, the newest session of its chain, sees ${beadsDir}, so that session would not list it: ${recorded.error}`,
        );
      }
    }
    const labelled = brUpdate(target, issue.id, {addLabels: [headLabel]});
    if (labelled.kind === 'failed') {
      return refuse(
        `${who} was NOT unarchived: the label ${headLabel} (${head.beadId}, the newest session of its chain) was NOT added in ${found.repo} (${found.database}): ${describeBrFailed(labelled)}`,
      );
    }
    headWritten = true;
  }
  const reopened = brReopen(target, issue.id);
  if (reopened.kind === 'failed') {
    const why = `${who} was NOT reopened in ${found.repo} (${found.database}): ${describeBrFailed(reopened)}`;
    if (!headWritten || headLabel == null) return refuse(why);
    // The head's label is on it: it is listed, still archived, with the head.
    const partial = `${why}. It now carries ${headLabel}, so it is listed as archived with the newest session of its chain; run the same command again to finish it`;
    return {
      exitCode: 1,
      json: {
        ...json,
        labels: sorted([...issue.labels, headLabel]),
        reason: partial,
        refused: true,
      },
      lines: [`${command}: ${partial}`],
    };
  }
  if (hasLabel) {
    const unlabelled = brUpdate(target, issue.id, {
      removeLabels: [ARCHIVED_LABEL],
    });
    if (unlabelled.kind === 'failed') {
      const why = `${who} was reopened, but the label ${ARCHIVED_LABEL} was NOT removed in ${found.repo} (${found.database}): ${describeBrFailed(unlabelled)}. It is open again; remove the label in that repo with br update ${issue.id} --remove-label=${ARCHIVED_LABEL}`;
      return {
        exitCode: 1,
        json: {...json, closeReason: null, reason: why, refused: true},
        lines: [`${command}: ${why}`],
      };
    }
  }
  return {
    exitCode: 0,
    json: {
      ...json,
      closeReason: null,
      labels: labelsAfter,
      reason: unlisted,
      written: true,
    },
    lines: [
      `✓ ${who} unarchived at its source: open again`,
      ...where,
      ...headLines(true),
    ],
  };
}

/** The CLI half: print the lines (or one JSON object) and return the exit code. */
export async function runThreadItem(
  options: ItemOptions & {json: boolean},
): Promise<number> {
  const outcome = itemArchive(options);
  if (options.json) {
    await writeStdout(`${JSON.stringify(outcome.json, null, 2)}\n`);
  } else if (outcome.json.refused) {
    console.error(outcome.lines.join('\n'));
  } else {
    await writeStdout(`${outcome.lines.join('\n')}\n`);
  }
  return outcome.exitCode;
}
