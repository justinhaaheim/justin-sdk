/**
 * `thread inbox --json`'s per-session `records` field (home-base-qx61b.2.2):
 * the session's OPEN light records, the ones `thread fyi` and `thread reply`
 * file (design R1 and R6 of home-base-qx61b.2). The triage app reads only
 * `thread inbox --json --all`, so this is how its records reach it.
 *
 * The records come from the session tree's `records` list (session-tree.ts,
 * pass 1: `fyi` or `reply` plus the session's `sid:` label; a record has no
 * parent). The printed inbox does not show them: only the JSON changes.
 *
 * Critical rule 7: "no open records" is said only by a read that found none.
 * A session that did not load is `unknown` with the reason, never an empty
 * list; a session whose tree was read with problems (an export that could not
 * be read, a session bead missing from the export, an export behind its
 * database) lists what was read and names each problem, so `open` may be
 * missing records exactly when `problems` is not empty.
 */

import type {RecordKind} from './records';
import type {InboxRow} from './session-inbox';
import type {TreeIssue} from './session-tree';

import {REPLY_LABEL} from './ask-format';
import {requestIdOfToLabel, TO_LABEL_PREFIX} from './session-bead';
import {isOpen} from './session-status';

/**
 * One open record, as `thread inbox --json` lists it. The bead's description
 * is a reply's `answer` or an fyi's `detail`, never both (`validateRecord` in
 * records.ts writes the answer, or the `--context` lines joined by newlines).
 */
export interface InboxRecordJson {
  /** A reply's answer (the bead's description); null for an fyi. */
  answer: string | null;
  /** When it was filed (br's `created_at`); null when br gave none. */
  createdAt: string | null;
  /**
   * An fyi's detail: its `--context` lines (the bead's description), trimmed.
   * Null when blank, and always null for a reply, whose description is its
   * `answer` (home-base-qzftf.6.1 R-4).
   */
  detail: string | null;
  id: string;
  kind: RecordKind;
  /** The bead its `to:` label links (a request, usually); null for none. */
  request: string | null;
  /** An fyi's one line, or a reply's question in his words. */
  title: string;
}

/** The session's open records, or why they are not known. */
export type InboxRecordsJson =
  | {kind: 'read'; open: InboxRecordJson[]; problems: string[]}
  | {kind: 'unknown'; reason: string};

/** One record, shaped for the JSON. Null, never '', for an absent value. */
export function recordJson(issue: TreeIssue): InboxRecordJson {
  // A bead carrying both labels is never filed by the commands; `reply` wins
  // so its answer is not dropped.
  const kind: RecordKind = issue.labels.includes(REPLY_LABEL) ? 'reply' : 'fyi';
  // fileRecord writes at most one `to:` label; of several (written by hand),
  // the first br lists.
  const link =
    issue.labels.find((label) => label.startsWith(TO_LABEL_PREFIX)) ?? null;
  const description = issue.description ?? '';
  const trimmed = description.trim();
  return {
    answer: kind === 'reply' && trimmed !== '' ? description : null,
    createdAt: issue.createdAt,
    detail: kind === 'fyi' && trimmed !== '' ? trimmed : null,
    id: issue.id,
    kind,
    request: link == null ? null : requestIdOfToLabel(link),
    title: issue.title,
  };
}

/** The row's `records` field: its open records, oldest first, or unknown. */
export function sessionRecordsJson(
  row: Pick<InboxRow, 'loaded' | 'tracked' | 'unreadable'>,
): InboxRecordsJson {
  if (row.loaded == null) {
    return {
      kind: 'unknown',
      reason: row.tracked
        ? `the session did not load, so its records were not read: ${row.unreadable ?? 'no reason was recorded'}`
        : 'the session has no session bead, so no records were read for it',
    };
  }
  const {model} = row.loaded;
  const problems = [...model.beads.problems];
  if (model.beads.sessionMissing != null) {
    problems.push(model.beads.sessionMissing);
  }
  if (model.exportBehind != null) {
    problems.push(
      `the session bead ${model.exportBehind.beadId} is in the database and not in the export, so the export may lack the session's newest records`,
    );
  }
  return {
    kind: 'read',
    open: model.beads.records.filter(isOpen).map(recordJson),
    problems: [...new Set(problems)],
  };
}
