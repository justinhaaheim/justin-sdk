/**
 * Picking up a handoff, as ONE repeatable operation (home-base-npbse.1.1; P2, P4
 * and P6 in the design field of home-base-npbse.1).
 *
 * Until 2026-11-06 `thread request --continues <predecessor>` only linked two
 * sessions. The successor then showed "No requests filed", each open request
 * had to be adopted by hand, and the predecessor's unanswered questions
 * disappeared from view. Twice a successor took on too few requests.
 *
 * pickUpHandoff prints nothing and never exits. It does not take the per-session
 * lock either: `thread request --continues` takes it around this call
 * (request.ts), and the capture child (home-base-npbse.1.2) already holds it.
 * It runs, in order:
 *
 *   0. One predecessor per successor (home-base-npbse.1.4): a session that
 *      already continues another session is refused, naming it, and nothing is
 *      written. This is the successor's side of the rule in step a, and it comes
 *      first so that a refused session is never labelled `not-a-successor`, which
 *      is final. Justin's question on this is open; refusing is its stated
 *      default. Two `continues:` labels make the handoff gate refuse this
 *      session's next handoff (chainUnknown, handoff-chain.ts).
 *   a. One successor per handoff (P4, as revised by home-base-1vcgs D1): the
 *      link is made when the predecessor has no `continued-by:` yet, already
 *      names this session, or handed off again after every successor it names
 *      was created (a session resumed after its successor stopped, then handed
 *      off again: replacementVerdict). Otherwise it writes nothing except, once,
 *      `not-a-successor` and one note line on this session. That label is
 *      terminal. A /clear inside the successor, or a second session started
 *      from the same kickoff, is still refused: the predecessor has not handed
 *      off since that successor was created. When the times cannot be read the
 *      pickup fails and retries, writing nothing.
 *   b. The link, with linkContinuation, when either half is missing.
 *   c. Every open request OF THE PREDECESSOR is adopted (request-writes.ts).
 *      "Of the predecessor" means readSessionTree, the query that decides what a
 *      session shows, and NOT the predecessor bead's children: most requests in
 *      a long chain were adopted from an earlier session and are not its
 *      children.
 *   d. Every unanswered question of the predecessor is carried over by adding
 *      this session's `sid:` label. A question is selected by `ask` + `sid:`
 *      (session-tree.ts, session-select.ts), which is why it vanished from a
 *      successor; the label is the whole fix and no selector changed. Its
 *      parent, its `to:` labels and its older `sid:` labels stay.
 *      A question Justin ARCHIVED (closed with the `archived` label and an
 *      `archived: ` close reason, item-archive.ts) gets the same label in the
 *      same way (home-base-qzftf.10 H1), and stays closed: the triage inbox
 *      reads chain heads only, so without it the question left his Archived
 *      mailbox at the handoff, and an unarchive of it was listed nowhere.
 *      These are counted apart from the open questions (`archived`), never in
 *      the record line, and a failure to carry one is a `carry-questions`
 *      failure like any other.
 *   e. The predecessor's title, when this session still has `auto-title`, then
 *      the workspace name and tab title. A failed name sync stays soft.
 *   f. `picked-up` on this session once a to d hold, and the line "picked up by
 *      <successor>: N requests, M questions carried over" on both beads. N and M
 *      count what the successor now holds, hand adoptions included.
 *
 * REPEATABLE. Every write is decided from the current state, so a run after a
 * failure finishes the rest, and a run that finds it all done writes nothing.
 * The predecessor's line is written before the successor's label, so `picked-up`
 * means both lines exist.
 *
 * A FAILURE IS NEVER A NORMAL VALUE (critical rule 7). A DB that cannot be read
 * may hold requests nobody can see, so a run that hit one carries what it can
 * see and returns `failed`, never `picked-up`.
 */

import type {EnvLike} from './paths';
import type {BeadLocation} from './session-handoff';
import type {TreeIssue} from './session-tree';

import {dirname} from 'node:path';

import {
  brShow,
  brUpdate,
  describeBrFailed,
  findBeadsWorkspace,
  resolveRecordedBeadsDb,
} from '../beads/br';
import {sdkRun} from '../sdk-invocation';
import {ARCHIVED_LABEL, ARCHIVED_PREFIX} from './ask-format';
import {crossStoreWrite} from './cross-store';
import {continuedByOf, continuesOf, handedOffAtOf} from './handoff-view';
import {adoptBead, titleSetEdit} from './request-writes';
import {
  AUTO_TITLE_LABEL,
  CONTINUED_BY_LABEL_PREFIX,
  CONTINUES_LABEL_PREFIX,
  HANDED_OFF_LABEL,
  labelValue,
  NOT_A_SUCCESSOR_LABEL,
  PICKED_UP_LABEL,
  REQUEST_LABEL,
  SESSION_LABEL,
  SID_LABEL_PREFIX,
  sidLabel,
  sightingIn,
} from './session-bead';
import {linkContinuation, locateSessionBead} from './session-handoff';
import {
  appendSessionSighting,
  corruptSightingsNote,
  readSessionSightings,
  sessionBeadSighting,
} from './session-index';
import {appendNote} from './session-marks';
import {sessionIdForSelector} from './session-select';
import {isOpen} from './session-status';
import {readSessionTree} from './session-tree';
import {workspaceNameFollowUp} from './workspace-name-session';

export interface PickedItem {
  id: string;
  title: string;
}

export interface PickedItems {
  questions: PickedItem[];
  requests: PickedItem[];
}

/**
 * home-base-qzftf.10 H1: the predecessor's archived questions, closed, now
 * also labelled with this session's `sid:` (carried this run) or found
 * already labelled. Never counted as open questions.
 */
export interface ArchivedCarry {
  alreadyHeld: PickedItem[];
  carried: PickedItem[];
}

/**
 * Closed as archived: the SDK's archived state, the `archived` label AND a
 * close reason that starts `archived: ` (item-archive.ts, and `thread
 * archive` of a session, session-marks.ts). An archive that stopped after its
 * label is still open, so it is carried as an open question.
 */
export function isArchivedQuestion(issue: {
  closeReason: null | string;
  labels: readonly string[];
  status: string;
}): boolean {
  return (
    issue.status === 'closed' &&
    issue.labels.includes(ARCHIVED_LABEL) &&
    (issue.closeReason ?? '').startsWith(ARCHIVED_PREFIX)
  );
}

/** Where a pickup stopped. `lock` comes only from a caller that takes the lock. */
export type PickUpStep =
  | 'adopt-requests'
  | 'carry-questions'
  /** home-base-1vcgs D1: whether this is a newer handoff's successor. */
  | 'check-replacement'
  /** home-base-5igc3.97 D10(a): a private successor, a predecessor in another repo. */
  | 'cross-store'
  | 'find-predecessor'
  | 'link'
  | 'lock'
  | 'mark-not-a-successor'
  | 'read-predecessor'
  | 'read-successor'
  | 'record'
  | 'title';

/** What this run did, and what the successor held already. */
export interface PickUpProgress {
  alreadyHeld: PickedItems;
  /**
   * home-base-qzftf.10 H1: the archived questions, apart from `questions`;
   * absent before the carry step (request.ts's lock failure builds one).
   */
  archived?: ArchivedCarry;
  carried: PickedItems;
  /** The two sessions are linked; null when they are not (yet). */
  link: {oldBeadId: string; oldTitle: string} | null;
  /** `picked-up` is on the successor: a to d held and both lines are written. */
  pickedUpLabelled: boolean;
  renamedSession: {beadId: string; title: string} | null;
  /** The workspace-name follow-up: one soft line, or null. */
  workspaceNote: string | null;
}

export type PickUpOutcome =
  | {
      alreadyHeld: PickedItems;
      /**
       * home-base-qzftf.10 H1: present only when the predecessor had archived
       * questions, so a pickup without any keeps the shape it had.
       */
      archived?: ArchivedCarry;
      carried: PickedItems;
      kind: 'picked-up';
      newBeadId: string;
      oldBeadId: string;
      oldTitle: string;
      renamedSession: {beadId: string; title: string} | null;
      /**
       * home-base-1vcgs D1: the successors the predecessor named before this
       * one, which this session now follows as the newest; absent or empty
       * when it named none.
       */
      replaces?: string[];
      workspaceNote: string | null;
      /** False on a run that found it all done: no bead or index line changed. */
      wrote: boolean;
    }
  | {
      /** Every predecessor this session already continues, from its labels. */
      alreadyContinues: string[];
      kind: 'already-continues';
      newBeadId: string;
      oldBeadId: string;
      reason: string;
    }
  | {
      /** The other session, from the label; null when no record names it. */
      continuedBy: string | null;
      kind: 'not-a-successor';
      newBeadId: string;
      oldBeadId: string;
      reason: string;
      /** True on the one run that wrote the label and the note. */
      recordedNow: boolean;
    }
  | {
      done: PickUpProgress;
      kind: 'failed';
      reason: string;
      step: PickUpStep;
    };

/** home-base-ttztr: the running holder `--continues` waited for, before it took the lock. */
export interface PickUpLockWait {
  holderPid: number;
  /** `picked-up` was on this session's bead when the wait began; null = not read. */
  pickedUpBefore: boolean | null;
  waitedMs: number;
}

export interface PickUpInput {
  cwd: string;
  env: EnvLike;
  now?: Date;
  predecessorBeadId: string;
  successor: {
    beadId: string;
    db: string;
    sessionId: string;
  };
}

/** What the pickup calls outside itself; tests and the capture child inject. */
export interface PickUpDeps {
  link: typeof linkContinuation;
  readTree: typeof readSessionTree;
  /** Sets the workspace name and tab title. Soft: one line, or null. */
  syncNames: (input: {
    cwd: string;
    env: EnvLike;
    sessionId: string;
  }) => Promise<string | null>;
  update: typeof brUpdate;
}

/**
 * What stops a session with these labels from continuing `oldBeadId`: the
 * predecessors it already continues, or nothing when it continues no session or
 * already continues `oldBeadId` itself. A session already holding two labels
 * can still finish the pickup of either one, because that adds no label.
 */
export function predecessorsInTheWay(
  labels: readonly string[],
  oldBeadId: string,
): string[] {
  const continuing = continuesOf(labels);
  return continuing.includes(oldBeadId) ? [] : continuing;
}

/** Why step 0 refused: the wording both callers record and print. */
export function alreadyContinuesReason(
  continuing: readonly string[],
  oldBeadId: string,
): string {
  return `this session already continues ${continuing.join(' and ')}, and a session continues only one predecessor, so it cannot also continue ${oldBeadId}`;
}

/** The note line that records a refusal; `continuedByInRecord` reads it back. */
function notLinkedRecord(oldBeadId: string, continuedBy: string): string {
  return `not linked: ${oldBeadId} is already continued by ${continuedBy}`;
}

const NOT_LINKED_RECORD = /not linked: \S+ is already continued by (\S+)/;

/** D1's answer for a predecessor that already names other successors. */
export type ReplacementVerdict =
  /** The predecessor handed off again after every one of them was created. */
  | {kind: 'accept'}
  /** Measured: it has not handed off since `other` was created. */
  | {kind: 'refuse'; other: string; reason: string}
  /** A time could not be read: nothing is decided, the pickup retries. */
  | {kind: 'unknown'; reason: string};

/** One successor the predecessor already names, as read for D1. */
export type NamedSuccessor =
  | {createdAt: null | string; id: string; kind: 'read'}
  | {id: string; kind: 'unreadable'; reason: string};

/**
 * home-base-1vcgs D1, pure. The evidence of the predecessor's newest handoff
 * is its newest dated "handed off" note line (handedOffAtOf): handOff() writes
 * it on every path of `thread handoff`, with the knob on or off, gate refused
 * or not, while the launch record is written only when a tab opens. The line's
 * stamp is local time to the minute (noteStamp), read back on the same machine
 * as local time. A handoff counts as newer than a successor only when its
 * whole minute starts after the successor's bead was created, so a successor
 * created in the minute of the handoff it picked up (the usual case, 15 s or
 * so after the kickoff) keeps refusing a /clear of itself.
 */
export function replacementVerdict(input: {
  others: readonly NamedSuccessor[];
  predecessor: {id: string; labels: readonly string[]; notes: null | string};
}): ReplacementVerdict {
  const {predecessor} = input;
  const [first] = input.others;
  if (first == null) return {kind: 'accept'};
  const stamp = handedOffAtOf(predecessor.labels, predecessor.notes);
  if (stamp == null) {
    return {
      kind: 'refuse',
      other: first.id,
      reason: `${predecessor.id} is already continued by ${first.id} and has not handed off since (it carries no ${HANDED_OFF_LABEL} label)`,
    };
  }
  const handedAt = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/u.test(stamp)
    ? new Date(stamp.replace(' ', 'T')).getTime()
    : Number.NaN;
  if (Number.isNaN(handedAt)) {
    return {
      kind: 'unknown',
      reason: `when ${predecessor.id} last handed off could not be read: ${stamp}`,
    };
  }
  let unknown: null | string = null;
  for (const other of input.others) {
    if (other.kind === 'unreadable') {
      unknown ??= `${other.id}, which already continues ${predecessor.id}, could not be read: ${other.reason}`;
      continue;
    }
    const createdAt =
      other.createdAt == null ? Number.NaN : Date.parse(other.createdAt);
    if (Number.isNaN(createdAt)) {
      unknown ??= `${other.id}, which already continues ${predecessor.id}, carries no readable creation time (${other.createdAt ?? 'none'})`;
      continue;
    }
    if (handedAt <= createdAt) {
      return {
        kind: 'refuse',
        other: other.id,
        reason: `${predecessor.id} is already continued by ${other.id}, and its newest handoff (${stamp}) is not newer than ${other.id} (created ${other.createdAt ?? '?'})`,
      };
    }
  }
  return unknown == null
    ? {kind: 'accept'}
    : {kind: 'unknown', reason: unknown};
}

function continuedByInRecord(notes: string | null): string | null {
  return NOT_LINKED_RECORD.exec(notes ?? '')?.[1] ?? null;
}

function counted(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** The start of the record line, which marks it as already written. */
function recordMarker(newBeadId: string): string {
  return `picked up by ${newBeadId}:`;
}

function recordLine(
  newBeadId: string,
  requests: number,
  questions: number,
): string {
  return `${recordMarker(newBeadId)} ${counted(requests, 'request', 'requests')}, ${counted(questions, 'question', 'questions')} carried over`;
}

/** One `sid:` from the index, else from the bead's own labels; never a guess. */
function predecessorSessionId(
  old: Extract<BeadLocation, {kind: 'found'}>,
  oldBeadId: string,
  env: EnvLike,
): {id: string; ok: true} | {ok: false; reason: string} {
  if (!old.labels.includes(SESSION_LABEL)) {
    return {
      ok: false,
      reason: `${oldBeadId} is not a session bead: it has no "${SESSION_LABEL}" label. Give the bead the handoff block names.`,
    };
  }
  const indexed = sessionIdForSelector(oldBeadId, env);
  if (indexed.kind === 'failed') return {ok: false, reason: indexed.reason};
  if (indexed.kind === 'found') return {id: indexed.sessionId, ok: true};
  const fromLabel = labelValue(old.labels, SID_LABEL_PREFIX);
  if (fromLabel != null) return {id: fromLabel, ok: true};
  return {
    ok: false,
    reason: `${indexed.reason}, and ${oldBeadId} carries no ${SID_LABEL_PREFIX} label, so its requests cannot be found`,
  };
}

/**
 * What the predecessor shows, from the query that decides it. Each entry of
 * `problems` is something that could not be read, so it may hide more.
 * Exported for the records no-change test (home-base-qx61b.2 R1), which
 * checks that a light record is in neither carry list.
 */
export function predecessorWork(input: {
  env: EnvLike;
  oldBeadId: string;
  oldDb: string;
  readTree: typeof readSessionTree;
  sessionId: string;
}):
  | {kind: 'failed'; reason: string}
  | {
      /** home-base-qzftf.10 H1: questions closed as archived (isArchivedQuestion). */
      archivedQuestions: TreeIssue[];
      kind: 'read';
      problems: string[];
      questions: TreeIssue[];
      requests: TreeIssue[];
    } {
  const read = readSessionSightings(input.sessionId, input.env);
  if (read.kind === 'failed') {
    return {
      kind: 'failed',
      reason: `the sessions index is unreadable: ${read.path}: ${read.error}`,
    };
  }
  const sightings = read.kind === 'read' ? read.sightings : [];
  const created = sessionBeadSighting(sightings);
  const beadsDirs = [
    created?.beadsDir ?? dirname(input.oldDb),
    ...sightings.map((entry) => entry.beadsDir),
  ];
  const tree = input.readTree({
    beadsDirs,
    sessionBeadId: input.oldBeadId,
    sessionId: input.sessionId,
  });
  const corruptNote = corruptSightingsNote(read);
  return {
    archivedQuestions: tree.questions.filter(isArchivedQuestion),
    kind: 'read',
    problems: [
      ...tree.problems,
      ...(tree.sessionMissing != null ? [tree.sessionMissing] : []),
      ...(corruptNote != null ? [corruptNote] : []),
    ],
    questions: tree.questions.filter(isOpen),
    requests: tree.requests.map((node) => node.request).filter(isOpen),
  };
}

/**
 * Move each open bead over, keeping going past a failure so one bad bead does
 * not leave the rest behind. The index line comes first and is checked for held
 * beads too, so a line a failed run did not write is written by the next one.
 */
function carryAll(input: {
  env: EnvLike;
  isHeld: (issue: TreeIssue) => boolean;
  issues: readonly TreeIssue[];
  knownDirs: Set<string>;
  now: Date;
  sessionId: string;
  write: (issue: TreeIssue, db: string) => string | null;
}): {
  alreadyHeld: PickedItem[];
  carried: PickedItem[];
  failures: string[];
  wroteSighting: boolean;
} {
  const alreadyHeld: PickedItem[] = [];
  const carried: PickedItem[] = [];
  const failures: string[] = [];
  let wroteSighting = false;
  for (const issue of input.issues) {
    const item = {id: issue.id, title: issue.title};
    const place = resolveRecordedBeadsDb(issue.beadsDir);
    if (place.kind !== 'found') {
      failures.push(
        `${issue.id} (${issue.title}): its beads DB (${issue.beadsDir}) could not be found: ${place.reason}`,
      );
      continue;
    }
    if (!input.knownDirs.has(place.beadsDir)) {
      const recorded = appendSessionSighting(
        sightingIn(
          'adopted-in',
          issue.id,
          {beadsDir: place.beadsDir, root: dirname(place.beadsDir)},
          input.sessionId,
          input.now,
        ),
        input.env,
      );
      if (recorded.kind === 'failed') {
        failures.push(
          `${issue.id} (${issue.title}): the sessions index was NOT told about ${place.beadsDir}, so this session would not see it: ${recorded.error}`,
        );
        continue;
      }
      input.knownDirs.add(place.beadsDir);
      wroteSighting = true;
    }
    if (input.isHeld(issue)) {
      alreadyHeld.push(item);
      continue;
    }
    const failure = input.write(issue, place.db);
    if (failure != null) {
      failures.push(`${issue.id} (${issue.title}): ${failure}`);
      continue;
    }
    carried.push(item);
  }
  return {alreadyHeld, carried, failures, wroteSighting};
}

/**
 * The record on both beads (step f). A bead's line is written when this run
 * carried something, or when it has none yet, so a run that finds it all done
 * writes nothing. The successor's write holds `picked-up` and its line together.
 */
function recordPickup(input: {
  carriedAny: boolean;
  env: EnvLike;
  labelled: boolean;
  line: string;
  newBeadId: string;
  newDb: string;
  now: Date;
  oldBeadId: string;
  oldDb: string;
  update: typeof brUpdate;
}): {kind: 'failed'; reason: string} | {kind: 'recorded'; wrote: boolean} {
  const {env, line, now, update} = input;
  const marker = recordMarker(input.newBeadId);
  let wrote = false;
  const oldShown = brShow({db: input.oldDb, env}, input.oldBeadId);
  if (oldShown.kind !== 'ok') {
    return {
      kind: 'failed',
      reason: `${input.oldBeadId} could not be read back to record the pickup: ${oldShown.kind === 'notFound' ? 'not found' : describeBrFailed(oldShown)}`,
    };
  }
  if (input.carriedAny || !(oldShown.issue.notes ?? '').includes(marker)) {
    const written = update({db: input.oldDb, env}, input.oldBeadId, {
      notes: appendNote(oldShown.issue.notes, line, now),
    });
    if (written.kind === 'failed') {
      return {
        kind: 'failed',
        reason: `${input.oldBeadId} did not get its record line: ${describeBrFailed(written)}`,
      };
    }
    wrote = true;
  }
  if (input.carriedAny || !input.labelled) {
    const newShown = brShow({db: input.newDb, env}, input.newBeadId);
    if (newShown.kind !== 'ok') {
      return {
        kind: 'failed',
        reason: `${input.newBeadId} could not be read back to record the pickup: ${newShown.kind === 'notFound' ? 'not found' : describeBrFailed(newShown)}`,
      };
    }
    const written = update({db: input.newDb, env}, input.newBeadId, {
      addLabels: input.labelled ? [] : [PICKED_UP_LABEL],
      notes: appendNote(newShown.issue.notes, line, now),
    });
    if (written.kind === 'failed') {
      return {
        kind: 'failed',
        reason: `${input.newBeadId} was NOT labelled ${PICKED_UP_LABEL}: ${describeBrFailed(written)}`,
      };
    }
    wrote = true;
  }
  return {kind: 'recorded', wrote};
}

/** The whole operation. See the header. Prints nothing and never exits. */
export async function pickUpHandoff(
  input: PickUpInput,
  deps: Partial<PickUpDeps> = {},
): Promise<PickUpOutcome> {
  const {cwd, env, predecessorBeadId: oldBeadId, successor} = input;
  const {beadId: newBeadId, db: newDb, sessionId} = successor;
  const now = input.now ?? new Date();
  const update = deps.update ?? brUpdate;
  const link = deps.link ?? linkContinuation;
  const readTree = deps.readTree ?? readSessionTree;
  const syncNames = deps.syncNames ?? workspaceNameFollowUp;

  const progress: PickUpProgress = {
    alreadyHeld: {questions: [], requests: []},
    archived: {alreadyHeld: [], carried: []},
    carried: {questions: [], requests: []},
    link: null,
    pickedUpLabelled: false,
    renamedSession: null,
    workspaceNote: null,
  };
  const failed = (step: PickUpStep, reason: string): PickUpOutcome => ({
    done: progress,
    kind: 'failed',
    reason,
    step,
  });

  // ---- both beads, read now: an earlier run or the other caller may have moved
  if (oldBeadId === newBeadId) {
    return failed(
      'find-predecessor',
      `${oldBeadId} is this session's own bead`,
    );
  }
  const mine = brShow({db: newDb, env}, newBeadId);
  if (mine.kind !== 'ok') {
    return failed(
      'read-successor',
      `this session's bead ${newBeadId} could not be read: ${mine.kind === 'notFound' ? `it is not in ${newDb}` : describeBrFailed(mine)}`,
    );
  }
  const myLabels = mine.issue.labels;
  if (myLabels.includes(NOT_A_SUCCESSOR_LABEL)) {
    const continuedBy = continuedByInRecord(mine.issue.notes);
    return {
      continuedBy,
      kind: 'not-a-successor',
      newBeadId,
      oldBeadId,
      reason: `this session is already labelled ${NOT_A_SUCCESSOR_LABEL}, which is final${continuedBy != null ? `: its record names ${continuedBy} as the session that continues the predecessor` : ''}`,
      recordedNow: false,
    };
  }

  // ---- 0. one predecessor per successor (home-base-npbse.1.4) ----
  const inTheWay = predecessorsInTheWay(myLabels, oldBeadId);
  if (inTheWay.length > 0) {
    return {
      alreadyContinues: inTheWay,
      kind: 'already-continues',
      newBeadId,
      oldBeadId,
      reason: alreadyContinuesReason(inTheWay, oldBeadId),
    };
  }

  const fallbacks = [newDb];
  const space = findBeadsWorkspace(cwd);
  if (space.kind === 'found') fallbacks.push(space.db);
  const old = locateSessionBead(
    oldBeadId,
    env,
    fallbacks,
    space.kind === 'failed' ? [`${cwd}: ${space.reason}`] : [],
  );
  if (old.kind === 'failed') return failed('find-predecessor', old.reason);
  if (old.kind === 'notFound') {
    return failed(
      'find-predecessor',
      `${oldBeadId} was not found in ${old.searched.length > 0 ? old.searched.join(' or ') : 'any beads DB'}`,
    );
  }
  // home-base-5igc3.97 D10(a): every step below writes into the predecessor's
  // store (its continued-by: label, the carried beads' sid: labels, the record
  // line). A private successor never writes into another repo's store, so a
  // predecessor there is not picked up at all, and nothing is written.
  const gate = crossStoreWrite({
    cwds: [cwd],
    env,
    ownDbs: [newDb],
    sessionId,
    targetDb: old.db,
    what: `the pickup of ${oldBeadId}`,
  });
  if (gate.kind === 'skipped') return failed('cross-store', gate.reason);

  // ---- a. one successor per handoff (P4, home-base-1vcgs D1) ----
  const successors = continuedByOf(old.labels);
  const namesMe = successors.includes(newBeadId);
  const others = successors.filter((id) => id !== newBeadId);
  let replaces: string[] = [];
  if (others.length > 0 && !namesMe) {
    const verdict = replacementVerdict({
      others: others.map((id): NamedSuccessor => {
        const read = locateSessionBead(id, env, fallbacks);
        if (read.kind === 'found') {
          return {createdAt: read.createdAt ?? null, id, kind: 'read'};
        }
        return {
          id,
          kind: 'unreadable',
          reason:
            read.kind === 'failed'
              ? read.reason
              : `not found in ${read.searched.length > 0 ? read.searched.join(' or ') : 'any beads DB'}`,
        };
      }),
      predecessor: {id: oldBeadId, labels: old.labels, notes: old.notes},
    });
    if (verdict.kind === 'unknown') {
      return failed(
        'check-replacement',
        `${oldBeadId} is already continued by ${others.join(' and ')}, and whether this session continues a newer handoff could not be established, so nothing was written: ${verdict.reason}`,
      );
    }
    if (verdict.kind === 'refuse') {
      const other = verdict.other;
      const written = update({db: newDb, env}, newBeadId, {
        addLabels: [NOT_A_SUCCESSOR_LABEL],
        notes: appendNote(
          mine.issue.notes,
          notLinkedRecord(oldBeadId, other),
          now,
        ),
      });
      if (written.kind === 'failed') {
        return failed(
          'mark-not-a-successor',
          `${oldBeadId} is already continued by ${other}, but this session could not be labelled ${NOT_A_SUCCESSOR_LABEL}: ${describeBrFailed(written)}`,
        );
      }
      return {
        continuedBy: other,
        kind: 'not-a-successor',
        newBeadId,
        oldBeadId,
        reason: `${oldBeadId} is already continued by ${other}`,
        recordedNow: true,
      };
    }
    replaces = others;
  } else if (namesMe) {
    replaces = others;
  }
  const oldSession = predecessorSessionId(old, oldBeadId, env);
  if (!oldSession.ok) return failed('find-predecessor', oldSession.reason);

  // ---- b. the link ----
  let wrote = false;
  const linkedBefore =
    namesMe && myLabels.includes(`${CONTINUES_LABEL_PREFIX}${oldBeadId}`);
  if (!linkedBefore) {
    const linked = link({
      cwd,
      env,
      // home-base-eq5oy C4: read above, so a conductor link needs no second read.
      newSession: {beadId: newBeadId, db: newDb, labels: myLabels},
      oldBeadId,
    });
    if (linked.kind === 'failed') return failed('link', linked.reason);
    wrote = true;
  }
  progress.link = {oldBeadId, oldTitle: old.title};

  // ---- c, d. every open request and unanswered question ----
  const work = predecessorWork({
    env,
    oldBeadId,
    oldDb: old.db,
    readTree,
    sessionId: oldSession.id,
  });
  if (work.kind === 'failed') return failed('read-predecessor', work.reason);
  const known = readSessionSightings(sessionId, env);
  if (known.kind === 'failed') {
    return failed(
      'read-successor',
      `the sessions index is unreadable: ${known.path}: ${known.error}`,
    );
  }
  const knownDirs = new Set(
    known.kind === 'read' ? known.sightings.map((entry) => entry.beadsDir) : [],
  );
  const mySid = sidLabel(sessionId);
  const carrying = {env, knownDirs, now, sessionId};
  const requests = carryAll({
    ...carrying,
    isHeld: (issue) =>
      issue.labels.includes(REQUEST_LABEL) && issue.labels.includes(mySid),
    issues: work.requests,
    write: (issue, db) => {
      const adopted = adoptBead({
        db,
        env,
        id: issue.id,
        sessionId,
        status: issue.status,
        update,
      });
      return adopted.kind === 'failed' ? adopted.reason : null;
    },
  });
  const labelQuestion = (issue: TreeIssue, db: string): null | string => {
    const labelled = update({db, env}, issue.id, {addLabels: [mySid]});
    return labelled.kind === 'failed'
      ? `br update failed: ${describeBrFailed(labelled)}`
      : null;
  };
  const questions = carryAll({
    ...carrying,
    isHeld: (issue) => issue.labels.includes(mySid),
    issues: work.questions,
    write: labelQuestion,
  });
  // home-base-qzftf.10 H1: the archived ones, exactly as the open ones.
  const archived = carryAll({
    ...carrying,
    isHeld: (issue) => issue.labels.includes(mySid),
    issues: work.archivedQuestions,
    write: labelQuestion,
  });
  progress.carried = {
    questions: questions.carried,
    requests: requests.carried,
  };
  progress.alreadyHeld = {
    questions: questions.alreadyHeld,
    requests: requests.alreadyHeld,
  };
  progress.archived = {
    alreadyHeld: archived.alreadyHeld,
    carried: archived.carried,
  };
  wrote ||=
    requests.wroteSighting ||
    questions.wroteSighting ||
    archived.wroteSighting ||
    archived.carried.length > 0;
  // The record line counts open work only, so an archived question alone
  // does not rewrite it.
  const carriedAny =
    requests.carried.length > 0 || questions.carried.length > 0;
  wrote ||= carriedAny;
  const questionFailures = [...questions.failures, ...archived.failures];

  // ---- e. the title and the names ----
  let titleFailure: string | null = null;
  const autoTitled = myLabels.includes(AUTO_TITLE_LABEL);
  if (autoTitled && !old.labels.includes(AUTO_TITLE_LABEL)) {
    const stamp = await titleSetEdit({
      cwd,
      env,
      labels: myLabels,
      now: input.now,
    });
    const renamed = update({db: newDb, env}, newBeadId, {
      addLabels: stamp.addLabels,
      removeLabels: [AUTO_TITLE_LABEL, ...stamp.removeLabels],
      title: old.title,
    });
    if (renamed.kind === 'failed') {
      titleFailure = `the session bead ${newBeadId} was NOT titled after ${oldBeadId}: ${describeBrFailed(renamed)}`;
    } else {
      progress.renamedSession = {beadId: newBeadId, title: old.title};
      wrote = true;
    }
  }
  if (!autoTitled || progress.renamedSession != null) {
    progress.workspaceNote = await syncNames({cwd, env, sessionId});
  }

  // ---- what stops `picked-up`: c or d did not all hold ----
  if (work.problems.length > 0) {
    return failed(
      'read-predecessor',
      `not everything of ${oldBeadId} could be read, so requests or questions may be missing here: ${work.problems.join('; ')}`,
    );
  }
  if (requests.failures.length > 0) {
    return failed(
      'adopt-requests',
      [...requests.failures, ...questionFailures].join('; '),
    );
  }
  if (questionFailures.length > 0) {
    return failed('carry-questions', questionFailures.join('; '));
  }

  // ---- f. the record ----
  const recorded = recordPickup({
    carriedAny,
    env,
    labelled: myLabels.includes(PICKED_UP_LABEL),
    line: recordLine(
      newBeadId,
      requests.carried.length + requests.alreadyHeld.length,
      questions.carried.length + questions.alreadyHeld.length,
    ),
    newBeadId,
    newDb,
    now,
    oldBeadId,
    oldDb: old.db,
    update,
  });
  if (recorded.kind === 'failed') return failed('record', recorded.reason);
  wrote ||= recorded.wrote;
  progress.pickedUpLabelled = true;

  if (titleFailure != null) return failed('title', titleFailure);
  const hadArchived =
    archived.carried.length > 0 || archived.alreadyHeld.length > 0;
  return {
    alreadyHeld: progress.alreadyHeld,
    ...(hadArchived
      ? {
          archived: {
            alreadyHeld: archived.alreadyHeld,
            carried: archived.carried,
          },
        }
      : {}),
    carried: progress.carried,
    kind: 'picked-up',
    newBeadId,
    oldBeadId,
    oldTitle: old.title,
    renamedSession: progress.renamedSession,
    // Only when it replaced one: a pickup that succeeds today keeps its shape.
    ...(replaces.length > 0 ? {replaces} : {}),
    workspaceNote: progress.workspaceNote,
    wrote,
  };
}

// ---------------------------------------------------------------------------
// Words: `thread request --continues` prints these
// ---------------------------------------------------------------------------

function itemLines(items: PickedItems): string[] {
  return [
    ...items.requests.map((item) => `  request ${item.id} · ${item.title}`),
    ...items.questions.map((item) => `  question ${item.id} · ${item.title}`),
  ].flatMap((line) => ['', line]);
}

function itemCount(items: PickedItems): string {
  return `${counted(items.requests.length, 'request', 'requests')}, ${counted(items.questions.length, 'question', 'questions')}`;
}

function hasItems(items: PickedItems): boolean {
  return items.requests.length > 0 || items.questions.length > 0;
}

/** What moved and what was already here, for a person. */
export function carriedLines(
  outcome:
    | {alreadyHeld: PickedItems; archived?: ArchivedCarry; carried: PickedItems}
    | Extract<
        PickUpOutcome,
        | {kind: 'already-continues'}
        | {kind: 'failed'}
        | {kind: 'not-a-successor'}
      >,
): string[] {
  if (
    'kind' in outcome &&
    (outcome.kind === 'not-a-successor' || outcome.kind === 'already-continues')
  ) {
    return [];
  }
  const done = 'done' in outcome ? outcome.done : outcome;
  const lines: string[] = [];
  if (hasItems(done.carried)) {
    lines.push(
      '',
      `Carried over to this session (${itemCount(done.carried)}):`,
      ...itemLines(done.carried),
    );
  }
  if (hasItems(done.alreadyHeld)) {
    lines.push(
      '',
      `Already here (${itemCount(done.alreadyHeld)}):`,
      ...itemLines(done.alreadyHeld),
    );
  }
  // home-base-qzftf.10 H1: named apart, so no session takes them for work.
  const archived = done.archived?.carried ?? [];
  if (archived.length > 0) {
    lines.push(
      '',
      `Archived by Justin, now listed with this session too (${counted(archived.length, 'question', 'questions')}; closed, nothing to answer):`,
      ...archived.flatMap((item) => [
        '',
        `  question ${item.id} · ${item.title}`,
      ]),
    );
  }
  return lines;
}

/**
 * The lines `--continues` prints. Exit 0 done or nothing to do, 1 a step failed,
 * 2 not-a-successor or already-continues.
 */
export function describePickUp(
  outcome: PickUpOutcome,
  retryCommand: string,
  lockWait: null | PickUpLockWait = null,
): {exitCode: 0 | 1 | 2; lines: string[]} {
  switch (outcome.kind) {
    case 'picked-up': {
      const {newBeadId, oldBeadId, oldTitle} = outcome;
      const waited =
        lockWait == null ? null : (lockWait.waitedMs / 1000).toFixed(1);
      // home-base-ttztr: not picked up when the wait began, nothing left to
      // write after it, so the process that held the lock did it.
      const byHolder = !outcome.wrote && lockWait?.pickedUpBefore === false;
      const lines = outcome.wrote
        ? [
            `session ${newBeadId} continues ${oldBeadId} ("${oldTitle}")`,
            `  labels: ${CONTINUES_LABEL_PREFIX}${oldBeadId} here, ${CONTINUED_BY_LABEL_PREFIX}${newBeadId} there`,
          ]
        : byHolder
          ? [
              `Nothing to do: the background attempt already picked up ${oldBeadId} ("${oldTitle}") for session ${newBeadId}, with ${itemCount(outcome.alreadyHeld)}. Nothing was written.`,
            ]
          : [
              `Nothing to do: session ${newBeadId} has already picked up ${oldBeadId} ("${oldTitle}"). Nothing was written.`,
            ];
      if (lockWait != null) {
        lines.push(
          byHolder
            ? `  This command waited ${waited} s for process ${lockWait.holderPid}, which held this session's lock; the pickup was not done when the wait began.`
            : `  This command first waited ${waited} s for process ${lockWait.holderPid}, which held this session's lock.`,
        );
      }
      // home-base-1vcgs D1: the predecessor handed off again after these.
      if ((outcome.replaces ?? []).length > 0) {
        lines.push(
          `  ${oldBeadId} was already continued by ${(outcome.replaces ?? []).join(' and ')}, then handed off again; this session is now its newest successor.`,
        );
      }
      lines.push(...carriedLines(outcome));
      if (
        outcome.wrote &&
        !hasItems(outcome.carried) &&
        !hasItems(outcome.alreadyHeld)
      ) {
        lines.push('', `${oldBeadId} had no open requests or questions.`);
      }
      if (outcome.renamedSession != null) {
        lines.push(
          '',
          `session ${outcome.renamedSession.beadId} titled after it: "${outcome.renamedSession.title}"`,
        );
      }
      if (outcome.workspaceNote != null) {
        lines.push(`  ${outcome.workspaceNote}`);
      }
      return {exitCode: 0, lines};
    }
    case 'already-continues': {
      const [only, ...more] = outcome.alreadyContinues;
      return {
        exitCode: 2,
        lines: [
          `thread request: refused: ${outcome.reason}.`,
          `  No link was made, nothing was carried over, and nothing was written.`,
          only != null && more.length === 0
            ? `  To finish or check the pickup this session already has, run: ${sdkRun(`thread request --continues ${only}`)}`
            : `  This session already has ${outcome.alreadyContinues.length} ${CONTINUES_LABEL_PREFIX} labels, so the handoff gate refuses its next handoff until only one is left.`,
        ],
      };
    }
    case 'not-a-successor':
      return {
        exitCode: 2,
        lines: [
          `thread request: this session is not the successor of ${outcome.oldBeadId}: ${outcome.reason}.`,
          `  No link was made and nothing was carried over. ${outcome.recordedNow ? `This session is now labelled ${NOT_A_SUCCESSOR_LABEL}, which is final.` : 'Nothing more was written.'}`,
        ],
      };
    case 'failed': {
      const {done} = outcome;
      const lines = [
        `thread request: the handoff pickup stopped at step "${outcome.step}": ${outcome.reason}`,
      ];
      if (done.link != null) {
        lines.push(
          '',
          `The two sessions are linked: this one continues ${done.link.oldBeadId} ("${done.link.oldTitle}").`,
        );
      }
      lines.push(...carriedLines(done));
      if (done.renamedSession != null) {
        lines.push(
          '',
          `session ${done.renamedSession.beadId} titled after it: "${done.renamedSession.title}"`,
        );
      }
      if (done.workspaceNote != null) {
        lines.push(`  ${done.workspaceNote}`);
      }
      lines.push(
        '',
        `Nothing done so far is lost. Running the same command again finishes it: ${retryCommand}`,
      );
      return {exitCode: 1, lines};
    }
  }
}
