/**
 * Justin's marks on a session (status report v4, epic home-base-vzwbj.4 D1
 * "JUSTIN'S MARKS"; built by home-base-vzwbj.4.2) — thin wrappers over br in
 * the beads DB that holds the session bead.
 *
 *   thread note "<text>"            appends `- <YYYY-MM-DD HH:mm>: <text>` to the
 *                                   session bead's notes (read, append, write —
 *                                   `br update --notes` replaces; never a comment)
 *   thread done [session] [--reason "<text>"]
 *                                   closes the session's open questions, then its
 *                                   open requests, then the session bead, each
 *                                   with `done: Justin — <text>` (or `done:
 *                                   Justin` with no reason). Knob on only; the
 *                                   legacy `thread done` is untouched (done.ts).
 *   thread archive [session] --reason "<why>"
 *                                   the same with `archived: <why>`, and the
 *                                   label `archived` on the session bead.
 *
 * The session's open light records (`fyi` / `reply` + `sid:<id>`,
 * home-base-qx61b.2 R2) are closed with the same reason, and on archive each
 * also gets the label `archived` (in the undo line's labelChanges). So are the
 * open records of every session BEFORE it in its handoff chain (home-base-
 * qx61b.2.3 F2): a handoff carries requests and questions but never records,
 * and the old tab is usually closed unmarked, so nothing else would close
 * them. The chain is the one walk, chain-walk.ts. What of it cannot be read
 * is printed in one line and makes the exit 1; what was found is closed.
 *
 * Requests and questions are found by label (`request` / `ask` + `sid:<id>`)
 * in EVERY beads DB the index names for the session, so a request adopted in a
 * second checkout is closed too. A DB that cannot be read stops done/archive
 * before anything is closed: closing the session over requests nobody could
 * see would hide them (rule 7).
 *
 * JUSTIN'S MARK IS THE AUTHORITY (conductor decision, 2026-10-11, on Justin's
 * 2026-10-08 words: he will "mark sessions as complete and/or archive them if
 * he deems the remaining items low priority/not needed"; he rejected gates).
 * So every close passes br's `--force`: br otherwise refuses to close a bead
 * whose children are open (exit 3, "parent issue has N open children",
 * measured 2026-10-11), and `--force` closes the parent and LEAVES the
 * children open. Nothing is hidden: the children still open afterwards are
 * read back (`br show` → `dependents`) and printed under "Left open (still in
 * the backlog):" with id and title.
 *
 * ONLY WHAT THE SESSION CREATED IS CLOSED (home-base-vzwbj.4.9 R4): a request
 * adopted with `thread request --bead` (its parent is not the session bead)
 * is RELEASED instead — its `request` and `sid:` labels removed, its status
 * untouched — and printed under "Released back to the backlog:". Archiving a
 * session that worked on an epic must not close the epic.
 *
 * WHAT ANOTHER SESSION ALSO HOLDS IS NOT THIS SESSION'S TO CLOSE (home-base-
 * npbse.1.3): since home-base-npbse.1.1 every handoff puts the successor's
 * `sid:` on the predecessor's open requests and questions, so marking the old
 * tab finished used to close or release the successor's work. A bead that
 * carries any other session's `sid:` loses only this session's `sid:`; its
 * `request` label, its status and its other labels stay. It is printed under
 * "Left with another session" with the session that holds it. The last session
 * to hold a bead closes or releases it as above.
 *
 * THE SESSIONS BEFORE IT IN ITS HANDOFF CHAIN ARE NOT "ANOTHER SESSION", WITH
 * `componentConfig.thread.doneClosesCarried` ON (default off; home-base-
 * qx61b.5). Off, everything in this paragraph is skipped. The pickup ADDS the successor's `sid:` and leaves the
 * earlier ones, so marking the newest session of a chain used to leave every
 * carried request and question open, held by its own predecessor. A request or
 * question whose other `sid:` labels are all earlier sessions of the chain is
 * this mark's: a request any of those sessions filed (its child) is closed,
 * one they adopted is released and loses their `sid:` labels too. A session
 * after this one, or outside the chain, still holds the bead. When any part of
 * the chain before it cannot be read, requests and questions are judged by the
 * rule above, so a partial read never closes more, and the problem is named.
 *
 *   thread unmark [--session <bead|sid>]
 *                                   reverses the newest done/archive not yet
 *                                   undone (for that session, or of all):
 *                                   reopens each bead it closed and puts back
 *                                   the status it had, removes the label it
 *                                   added, gives released requests their
 *                                   request and sid labels back, gives a bead
 *                                   left with another session its sid label
 *                                   back (home-base-yukaf.9, D-GMAIL-KEYS; the
 *                                   record is the one closeSession writes
 *                                   BEFORE it closes, marks-undo.ts).
 *
 * Exit: 0 written · 1 a read or write failed, or no session · 2 usage.
 * `thread unmark`: 0 restored · 1 a br call failed (named) · 2 nothing to undo.
 */

import type {BrIssue} from '../beads/br';
import type {ChainBead, ChainWalk} from './chain-walk';
import type {MarkUndoRecord} from './marks-undo';
import type {EnvLike} from './paths';
import type {FoundSession, LocatedIssue} from './session-select';
import type {StatusFileWrite} from './status-file';

import {
  brChildren,
  brClose,
  brList,
  brReopen,
  brShow,
  brUpdate,
  describeBrFailed,
  resolveRecordedBeadsDb,
} from '../beads/br';
import {
  ARCHIVED_LABEL,
  ARCHIVED_PREFIX,
  ASK_LABEL,
  DONE_PREFIX,
  FYI_LABEL,
  oneLine,
  QUESTION_BEAD_TYPE,
  REPLY_LABEL,
} from './ask-format';
import {resolveThreadConfig} from './config';
import {crossStoreGate, crossStoreWriter, storeRoot} from './cross-store';
import {
  appendMarkUndo,
  appendUndone,
  marksUndoPath,
  newestUndoable,
  readMarksUndo,
  undoableById,
  undoLine,
} from './marks-undo';
import {REQUEST_LABEL, SID_LABEL_PREFIX, sidLabel} from './session-bead';
import {readSessionSightings, sessionBeadSighting} from './session-index';
import {
  selectSession,
  sessionBeadsKnob,
  sessionBeadsLabelled,
} from './session-select';
import {
  statusAfterClose,
  writeStatusAfterClose,
  writeStatusForSession,
} from './session-status-file';
import {
  describeStop,
  realScheduleStopDeps,
  scheduleSessionStop,
  type ScheduleStopDeps,
} from './session-stop';

type Selected =
  | {kind: 'failed'; reason: string}
  | {kind: 'found'; session: FoundSession};

async function selectForMark(input: {
  cwd: string;
  env: EnvLike;
  selector: string | null;
  sessionId: string | null;
}): Promise<Selected> {
  const knob = await sessionBeadsKnob(input.cwd, input.env);
  if (!knob.ok) return {kind: 'failed', reason: knob.reason};
  const selection = selectSession({
    env: input.env,
    selector: input.selector,
    sessionIdOption: input.sessionId,
  });
  switch (selection.kind) {
    case 'found':
      return selection;
    case 'checkoutMissing':
      return {
        kind: 'failed',
        reason: `this session's beads live in ${selection.checkoutPath}, which no longer exists (or no longer holds a beads database)`,
      };
    case 'failed':
      return {kind: 'failed', reason: selection.reason};
    case 'noSession':
      return {
        kind: 'failed',
        reason:
          input.selector == null || input.selector.trim() === ''
            ? `${selection.reason}. From a plain terminal, name the session: its session bead id, or --session <claude session id>`
            : selection.reason,
      };
  }
}

// ---------------------------------------------------------------------------
// thread note
// ---------------------------------------------------------------------------

/** `YYYY-MM-DD HH:mm` in local time — the stamp Justin reads. */
export function noteStamp(now: Date): string {
  const two = (value: number): string => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())} ${two(now.getHours())}:${two(now.getMinutes())}`;
}

/** The notes after appending one dated line. */
export function appendNote(
  existing: string | null,
  text: string,
  now: Date,
): string {
  const line = `- ${noteStamp(now)}: ${text}`;
  const before = existing?.trimEnd() ?? '';
  return before === '' ? line : `${before}\n${line}`;
}

export interface ThreadNoteOptions {
  cwd?: string;
  env?: EnvLike;
  now?: Date;
  /** `--session`: a session bead id or a session id; else CLAUDE_CODE_SESSION_ID. */
  session: string | null;
  text: string | null;
}

export type ThreadNoteOutcome =
  | {beadId: string; kind: 'noted'; line: string}
  | {kind: 'failed'; reason: string}
  | {kind: 'usage'; message: string};

export async function noteSession(
  options: ThreadNoteOptions,
): Promise<ThreadNoteOutcome> {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const now = options.now ?? new Date();
  const text = options.text == null ? '' : oneLine(options.text);
  if (text === '') {
    return {kind: 'usage', message: 'give the note: thread note "<text>"'};
  }
  const selected = await selectForMark({
    cwd,
    env,
    selector: options.session,
    sessionId: null,
  });
  if (selected.kind === 'failed') return selected;
  const {session} = selected;
  // resolveSession read the bead with `br show` just now, so these notes are
  // current to within the time it took to get here.
  const notes = appendNote(session.bead.notes, text, now);
  const written = brUpdate({db: session.db, env}, session.bead.id, {notes});
  if (written.kind === 'failed') {
    return {
      kind: 'failed',
      reason: `the note was NOT written: ${describeBrFailed(written)}`,
    };
  }
  return {
    beadId: session.bead.id,
    kind: 'noted',
    line: `- ${noteStamp(now)}: ${text}`,
  };
}

export function describeNoteOutcome(outcome: ThreadNoteOutcome): {
  exitCode: 0 | 1 | 2;
  lines: string[];
} {
  switch (outcome.kind) {
    case 'noted':
      return {
        exitCode: 0,
        lines: [`session ${outcome.beadId} · note added: ${outcome.line}`],
      };
    case 'usage':
      return {exitCode: 2, lines: [`thread note: ${outcome.message}`]};
    case 'failed':
      return {exitCode: 1, lines: [`thread note: ${outcome.reason}`]};
  }
}

export async function runThreadNote(
  options: ThreadNoteOptions,
): Promise<number> {
  const {exitCode, lines} = describeNoteOutcome(await noteSession(options));
  const write = exitCode === 0 ? console.log : console.error;
  for (const line of lines) write(line);
  return exitCode;
}

// ---------------------------------------------------------------------------
// thread done / thread archive
// ---------------------------------------------------------------------------

export interface CloseSessionOptions {
  /**
   * How one bead is closed; default `brClose`. A test injects one that fails
   * for one bead (home-base-qx61b.2.3 F4), so a close that fails after its
   * label was written is proven to be reported.
   */
  closeBead?: typeof brClose;
  cwd?: string;
  env?: EnvLike;
  /**
   * How the session's beads are listed by label; default
   * `sessionBeadsLabelled`. A test injects one that fails for one label, so
   * the "nothing is closed" rule is proven for records on their own.
   */
  listLabelled?: typeof sessionBeadsLabelled;
  /** `done`: optional text after `done: Justin — `. `archive`: required. */
  reason: string | null;
  /** The positional: a session bead id or a session id. */
  selector: string | null;
  /** `--session`, else CLAUDE_CODE_SESSION_ID. */
  sessionId: string | null;
  /**
   * yukaf.22 `--stop`: after the mark is written and printed, SIGTERM the
   * session's Claude process a few seconds later (session-stop.ts). Default
   * false. The cmux workspace is never closed.
   */
  stop?: boolean;
  /**
   * How the session's handoff chain is walked (F2); default: the one walk,
   * chain-walk.ts, over the real readers. Tests may inject one.
   */
  walkChainOf?: (beadId: string) => ChainWalk;
}

export type CloseMode = 'archive' | 'done';

interface ClosedBead {
  id: string;
  title: string;
}

/** A bead left open because another session holds it too. */
export interface LeftWithOthers extends ClosedBead {
  /** How to name each session that holds it: `<session bead> (<id>)`, or the id. */
  heldBy: string[];
}

export type CloseSessionOutcome =
  | {
      alreadyClosed: boolean;
      /**
       * F2: open records of the sessions before this one in its handoff
       * chain that a session OUTSIDE the chain also holds: left exactly as
       * they are, nothing written to them.
       */
      chainLeft: LeftWithOthers[];
      /**
       * F2: what of the chain before this session could not be read, each
       * naming the bead, DB or session. Non-empty means exit 1: some of the
       * earlier sessions' records may still be open, and (qx61b.5) requests
       * and questions were judged by today's rule, so one an earlier session
       * also holds was left with it.
       */
      chainProblems: string[];
      closed: ClosedBead[];
      /**
       * qx61b.5: `componentConfig.thread.doneClosesCarried` as read for this
       * mark. Off, requests and questions were judged by the old rule.
       */
      closesCarried: boolean;
      failures: string[];
      kind: 'closed';
      /** Children of the closed beads that are still open (br --force leaves them). */
      leftOpen: ClosedBead[];
      /** Why some children could not be read back; non-empty means exit 1. */
      leftOpenProblems: string[];
      /**
       * Beads another session also holds (home-base-npbse.1.3): only this
       * session's `sid:` was removed, and they stay open with that session.
       */
      leftWithOthers: LeftWithOthers[];
      mode: CloseMode;
      reason: string;
      /**
       * R4: adopted requests (`thread request --bead`), released rather than
       * closed — labels removed, status untouched.
       */
      released: ClosedBead[];
      session: ClosedBead;
      /** True when the session bead itself is closed at the end. */
      sessionClosed: boolean;
      /** The claude session id the mark was for (yukaf.22 --stop needs it). */
      sessionId: string;
      /**
       * The status line's file, rewritten once the session bead is closed
       * (home-base-yukaf.6); null when the session bead is still open.
       */
      statusFile: StatusFileWrite | null;
      /**
       * F11: the id of the undo record this mark wrote (`thread unmark --mark
       * <id>` reverses exactly it); null when nothing changed, so no record.
       */
      undoId: string | null;
    }
  | {kind: 'failed'; reason: string}
  | {kind: 'usage'; message: string};

/** The close reason for a mode. */
export function closeReasonFor(mode: CloseMode, text: string | null): string {
  const reason = text == null ? '' : oneLine(text);
  if (mode === 'archive') return `${ARCHIVED_PREFIX}${reason}`;
  return reason === '' ? DONE_PREFIX : `${DONE_PREFIX} — ${reason}`;
}

/** Deepest first, so a child is closed before the bead it hangs under. */
function deepestFirst(entries: readonly LocatedIssue[]): LocatedIssue[] {
  const depth = (issue: BrIssue): number => issue.id.split('.').length;
  return [...entries].sort((a, b) => depth(b.issue) - depth(a.issue));
}

/** Every session id in a bead's `sid:` labels except this one. */
function otherHolders(issue: BrIssue, sessionId: string): string[] {
  const mine = sidLabel(sessionId);
  return issue.labels
    .filter((label) => label.startsWith(SID_LABEL_PREFIX) && label !== mine)
    .map((label) => label.slice(SID_LABEL_PREFIX.length));
}

/**
 * The session bead's id with the session id, for a person. The id alone names
 * the session when the index cannot say more, so a failed read changes only the
 * wording and never what is decided.
 */
function nameHolder(sessionId: string, env: EnvLike): string {
  const read = readSessionSightings(sessionId, env);
  const created =
    read.kind === 'read' ? sessionBeadSighting(read.sightings) : null;
  return created == null ? sessionId : `${created.beadId} (${sessionId})`;
}

/**
 * The real walk of a session's handoff chain (F2): chain-walk.ts over its real
 * readers, except that the marked session's own bead is the copy `br show`
 * just read. Its export can lag the database, and a stale copy without its
 * `continues:` label would end the walk at it: a chain silently shorter.
 * `await import`: chain-walk reaches session-handoff, which imports this file
 * (appendNote), and the handoff pickup, which runs in every session's capture
 * hook, imports this file too; neither should load the walk.
 */
async function realWalkChainOf(
  session: FoundSession,
  cwd: string,
  env: EnvLike,
): Promise<(beadId: string) => ChainWalk> {
  const {realChainWalkReaders, walkChain} = await import('./chain-walk');
  const readers = realChainWalkReaders({cwd, env});
  const own: ChainBead = {
    beadsDir: session.beadsDir,
    createdAt: session.bead.createdAt,
    id: session.bead.id,
    labels: session.bead.labels,
    notes: session.bead.notes,
    status: session.bead.status,
    title: session.bead.title,
  };
  return (beadId) =>
    walkChain(beadId, {
      findContinuing: readers.findContinuing,
      readBead: (id) =>
        id === own.id ? {bead: own, kind: 'found'} : readers.readBead(id),
    });
}

/** The open records of the sessions before this one in its chain (F2). */
interface EarlierRecords {
  /** Their open `fyi` and `reply` records, each with the DB it was read from. */
  issues: LocatedIssue[];
  /** What could not be read; empty when the chain before it was read whole. */
  problems: string[];
  /**
   * home-base-qx61b.5: the session beads of the sessions before this one,
   * each with the DB it lives in, for those whose DB could be found. A request
   * one of them filed is its child, and is the chain's own.
   */
  sessionBeads: {beadId: string; db: string}[];
  /** The Claude session ids of the sessions before this one. */
  sessionIds: string[];
}

/**
 * F2: walk back through the chain, then list the open `fyi` and `reply`
 * records in each earlier session's beads DB (a record is filed in its
 * session bead's DB, records.ts) and keep those carrying an earlier
 * session's `sid:`. Two `br list` calls per DB, however long the chain.
 * Rule 7: a step that cannot be read is a problem, named; what was read is
 * still returned, never a silently shorter list.
 */
function earlierRecordsOf(
  session: FoundSession,
  walkOf: (beadId: string) => ChainWalk,
  env: EnvLike,
): EarlierRecords {
  const walked = walkOf(session.bead.id);
  if (walked.kind === 'failed') {
    return {
      issues: [],
      problems: [
        `the handoff chain of ${session.bead.id} could not be read: ${walked.reason}`,
      ],
      sessionBeads: [],
      sessionIds: [],
    };
  }
  const problems: string[] = [];
  const sessionBeads: {beadId: string; db: string}[] = [];
  // The walk back reached the first session exactly when `root` is set; a
  // problem after this session (a fork among its successors) says nothing
  // about the sessions before it.
  if (walked.kind === 'incomplete' && walked.root == null) {
    problems.push(...walked.problems);
  }
  const sessionIds: string[] = [];
  const dbs: string[] = [session.db];
  for (const member of walked.members.slice(0, walked.startIndex)) {
    if (member.sessionId == null) {
      problems.push(
        member.sessionIdProblem ??
          `${member.beadId} names no session, so its records cannot be found`,
      );
      continue;
    }
    if (member.sessionId === session.sessionId) continue;
    sessionIds.push(member.sessionId);
    if (member.beadsDir == null) {
      problems.push(
        `which beads DB holds ${member.beadId} is unknown, so its records were not looked for there`,
      );
      continue;
    }
    const found = resolveRecordedBeadsDb(member.beadsDir);
    if (found.kind !== 'found') {
      problems.push(
        `could not read ${member.beadsDir}, where ${member.beadId} lives: ${found.reason}`,
      );
      continue;
    }
    sessionBeads.push({beadId: member.beadId, db: found.db});
    if (!dbs.includes(found.db)) dbs.push(found.db);
  }
  if (sessionIds.length === 0) {
    return {
      issues: [],
      problems: [...new Set(problems)],
      sessionBeads,
      sessionIds,
    };
  }
  const wanted = new Set(sessionIds.map(sidLabel));
  const issues: LocatedIssue[] = [];
  for (const db of dbs) {
    for (const label of [FYI_LABEL, REPLY_LABEL]) {
      const listed = brList({db, env}, {all: false, labels: [label]});
      if (listed.kind === 'failed') {
        problems.push(
          `could not list the open ${label} records in ${db}: ${describeBrFailed(listed)}`,
        );
        continue;
      }
      for (const issue of listed.issues) {
        if (issue.labels.some((item) => wanted.has(item))) {
          issues.push({db, issue});
        }
      }
    }
  }
  return {issues, problems: [...new Set(problems)], sessionBeads, sessionIds};
}

export async function closeSession(
  mode: CloseMode,
  options: CloseSessionOptions,
): Promise<CloseSessionOutcome> {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  if (
    mode === 'archive' &&
    (options.reason == null || oneLine(options.reason) === '')
  ) {
    return {
      kind: 'usage',
      message:
        'thread archive needs --reason "<why>" (it is written as "archived: <why>")',
    };
  }
  const selected = await selectForMark({
    cwd,
    env,
    selector: options.selector,
    sessionId: options.sessionId,
  });
  if (selected.kind === 'failed') return selected;
  const {session} = selected;
  const reason = closeReasonFor(mode, options.reason);

  const listLabelled = options.listLabelled ?? sessionBeadsLabelled;
  const questions = listLabelled(
    session,
    {
      all: false,
      label: ASK_LABEL,
      types: [QUESTION_BEAD_TYPE],
    },
    env,
  );
  const requests = listLabelled(
    session,
    {
      all: false,
      label: REQUEST_LABEL,
    },
    env,
  );
  // home-base-qx61b.2 R2: the session's light records, found by `sid:` plus
  // `fyi` or `reply`. They have no parent, so br's --force would never reach
  // them, and they are listed under the same rule: a DB that cannot be read
  // closes nothing.
  const fyis = listLabelled(session, {all: false, label: FYI_LABEL}, env);
  const replies = listLabelled(session, {all: false, label: REPLY_LABEL}, env);
  const problems = [
    ...new Set([
      ...questions.problems,
      ...requests.problems,
      ...fyis.problems,
      ...replies.problems,
    ]),
  ];
  if (problems.length > 0) {
    return {
      kind: 'failed',
      reason: `nothing was closed — some of this session's beads could not be read, and closing the session over them would hide them: ${problems.join('; ')}`,
    };
  }

  // home-base-qx61b.2.3 F2: the records of the sessions before this one in
  // its handoff chain. Unlike this session's own beads, a part of the chain
  // that cannot be read stops nothing: what was found is closed, and the rest
  // is named in one line (exit 1).
  const earlier = earlierRecordsOf(
    session,
    options.walkChainOf ?? (await realWalkChainOf(session, cwd, env)),
    env,
  );
  const inChain = new Set(earlier.sessionIds);
  /** The sessions other than this one and the ones before it that hold a bead. */
  const outsideHolders = (issue: BrIssue): string[] =>
    otherHolders(issue, session.sessionId).filter((sid) => !inChain.has(sid));

  // R4 (home-base-vzwbj.4.9): only what THIS session created is closed. A
  // request whose parent is the session bead was filed by `thread request`; one
  // adopted with `thread request --bead` keeps its own parent (or none) and is
  // RELEASED — its request and sid labels removed, its status untouched — so
  // archiving a session never closes an epic it merely worked on. The session
  // bead's children are read from br (a request in another DB is never one of
  // them); if they cannot be read, nothing is closed.
  const sessionChildren = brChildren({db: session.db, env}, session.bead.id);
  if (sessionChildren.kind !== 'ok') {
    return {
      kind: 'failed',
      reason: `nothing was closed — could not tell which requests this session created (the children of ${session.bead.id}): ${sessionChildren.kind === 'notFound' ? 'br cannot find it' : describeBrFailed(sessionChildren)}`,
    };
  }
  const createdHere = new Set(
    sessionChildren.children.map((child) => child.id),
  );
  const keyOf = (entry: LocatedIssue): string =>
    `${entry.db}\u0000${entry.issue.id}`;
  const createdByThis = (entry: LocatedIssue): boolean =>
    entry.db === session.db && createdHere.has(entry.issue.id);
  const open = (entry: LocatedIssue): boolean =>
    entry.issue.status !== 'closed' &&
    entry.issue.status !== 'tombstone' &&
    entry.issue.id !== session.bead.id;
  // home-base-5igc3.97 D10(a): a private session (the one running this, else
  // the command's working directory) never writes into another repo's store.
  // The marked session's own bead there refuses the whole mark; any other bead
  // there is left as it is, named in a failure line, and never reported closed.
  const gate = crossStoreGate(
    crossStoreWriter({cwd, env, sessionId: null}),
    env,
  );
  const sessionGate = gate(
    session.db,
    `the ${mode} mark on ${session.bead.id}`,
  );
  if (sessionGate.kind === 'skipped') {
    return {
      kind: 'failed',
      reason: `nothing was closed — ${sessionGate.reason}`,
    };
  }
  const notWritable = new Map<string, {ids: string[]; reason: string}>();
  const writable = (entry: LocatedIssue): boolean => {
    const verdict = gate(entry.db, `the ${mode} mark`);
    if (verdict.kind === 'allowed') return true;
    const root = storeRoot(entry.db);
    const held = notWritable.get(root) ?? {ids: [], reason: verdict.reason};
    if (!held.ids.includes(entry.issue.id)) held.ids.push(entry.issue.id);
    notWritable.set(root, held);
    return false;
  };
  const openQuestions = questions.issues.filter(open).filter(writable);
  const openRequests = requests.issues.filter(open).filter(writable);

  // home-base-qx61b.5: a handoff pickup ADDS the successor's `sid:` to every
  // carried request and question and leaves the earlier ones, so marking the
  // newest session of a chain judged each of them "held by another session",
  // its own predecessor, and left it open. Requests and questions now use the
  // records' rule: a session before this one in its chain is not elsewhere.
  // A request one of those sessions filed (its child) is the chain's own and
  // is closed like this session's; one the chain adopted is released (R4).
  // The children are read from br, one call per earlier session, from the one
  // walk above, and only when an open request was not filed by this session
  // (no other request depends on them). ANY part of the chain that could not
  // be read keeps today's rule for requests and questions (every other `sid:`
  // holds the bead), so a partial read never closes or releases more than
  // before; it is named in chainProblems, which makes the exit 1.
  // The knob (`componentConfig.thread.doneClosesCarried`, default false):
  // off, requests and questions take today's path below exactly, with no
  // children read and no new line printed.
  const closesCarried = resolveThreadConfig({cwd, env}).doneClosesCarried;
  const createdInChain = new Set<string>();
  const childrenProblems: string[] = [];
  const chainChildrenNeeded =
    closesCarried && openRequests.some((entry) => !createdByThis(entry));
  for (const earlierBead of chainChildrenNeeded ? earlier.sessionBeads : []) {
    const children = brChildren({db: earlierBead.db, env}, earlierBead.beadId);
    if (children.kind !== 'ok') {
      childrenProblems.push(
        `could not tell which requests ${earlierBead.beadId}, an earlier session in this chain, filed (its children): ${children.kind === 'notFound' ? 'br cannot find it' : describeBrFailed(children)}`,
      );
      continue;
    }
    for (const child of children.children) {
      createdInChain.add(`${earlierBead.db}\u0000${child.id}`);
    }
  }
  const chainProblems = [
    ...new Set([...earlier.problems, ...childrenProblems]),
  ];
  /** Knob on and the chain read whole: the chain rule; otherwise today's. */
  const judgeByChain = closesCarried && chainProblems.length === 0;
  /** The sessions that keep a request or question from being this mark's. */
  const requestHolders = (issue: BrIssue): string[] =>
    judgeByChain
      ? outsideHolders(issue)
      : otherHolders(issue, session.sessionId);
  const isCreated = (entry: LocatedIssue): boolean =>
    createdByThis(entry) || (judgeByChain && createdInChain.has(keyOf(entry)));

  const closed: ClosedBead[] = [];
  const released: ClosedBead[] = [];
  const failures: string[] = [];
  // R2: a record is one bead however many record labels it carries, and a
  // bead already listed as a question or a request is handled as that.
  const listedAlready = new Set([...openQuestions, ...openRequests].map(keyOf));
  const openRecords = [
    ...new Map(
      [...fyis.issues, ...replies.issues]
        .filter(open)
        .filter(writable)
        .filter((entry) => !listedAlready.has(keyOf(entry)))
        .map((entry) => [keyOf(entry), entry]),
    ).values(),
  ];
  // home-base-npbse.1.3: what another session also holds is that session's.
  // qx61b.5: "another" is outside this session's chain, when it was read whole.
  const heldElsewhere = (entry: LocatedIssue): boolean =>
    requestHolders(entry.issue).length > 0;
  const onlyMine = (entry: LocatedIssue): boolean => !heldElsewhere(entry);
  // F2: a record is the chain's when no session outside it holds it, so one
  // that also carries an earlier session's `sid:` is closed, not left with it.
  const recordHeldElsewhere = (entry: LocatedIssue): boolean =>
    outsideHolders(entry.issue).length > 0;
  const toLeave = [
    ...new Map(
      [
        ...[...openQuestions, ...openRequests].filter(heldElsewhere),
        ...openRecords.filter(recordHeldElsewhere),
      ].map((entry) => [keyOf(entry), entry]),
    ).values(),
  ];
  const toRelease = openRequests
    .filter(onlyMine)
    .filter((item) => !isCreated(item));
  // qx61b.5: a request the chain releases loses the earlier sessions' `sid:`
  // too, as a lone session's release leaves none: `thread holders` names every
  // `sid:`, so a label left behind would say an earlier session still holds
  // it. Only an onlyMine request is released, so its other `sid:` labels are
  // all the chain's (and none at all on a partial read). Recorded in the undo
  // line's labelChanges, which `thread unmark` gives back.
  const chainSidsOf = (entry: LocatedIssue): string[] =>
    judgeByChain
      ? otherHolders(entry.issue, session.sessionId)
          .filter((sid) => inChain.has(sid))
          .map(sidLabel)
      : [];
  const recordsToClose = openRecords.filter(
    (entry) => !recordHeldElsewhere(entry),
  );
  // F2: the earlier sessions' open records not already listed as this
  // session's. One that a session outside the chain holds is left untouched.
  const listedHere = new Set(
    [...openQuestions, ...openRequests, ...openRecords].map(keyOf),
  );
  const earlierOpen = [
    ...new Map(
      earlier.issues
        .filter(open)
        .filter(writable)
        .filter((entry) => !listedHere.has(keyOf(entry)))
        .map((entry) => [keyOf(entry), entry]),
    ).values(),
  ];
  const earlierToClose = earlierOpen.filter(
    (entry) => !recordHeldElsewhere(entry),
  );
  const chainLeft: LeftWithOthers[] = earlierOpen
    .filter(recordHeldElsewhere)
    .map((entry) => ({
      heldBy: outsideHolders(entry.issue).map((holder) =>
        nameHolder(holder, env),
      ),
      id: entry.issue.id,
      title: entry.issue.title,
    }));
  for (const held of notWritable.values()) {
    failures.push(
      `${held.ids.join(', ')} ${held.ids.length === 1 ? 'was' : 'were'} NOT changed: ${held.reason}`,
    );
  }
  const order = [
    ...deepestFirst(openQuestions.filter(onlyMine)),
    ...recordsToClose,
    ...earlierToClose,
    ...deepestFirst(openRequests.filter(onlyMine).filter(isCreated)),
  ];
  const alreadyClosed = session.bead.status === 'closed';
  const addArchivedLabel =
    mode === 'archive' && !session.bead.labels.includes(ARCHIVED_LABEL);
  // R2: on archive a closed record also carries `archived` (the triage app
  // and session-restart read the label, not the close reason). Recorded per
  // bead in the undo line's labelChanges, which `thread unmark` reverses.
  const recordsToLabel =
    mode === 'archive'
      ? [...recordsToClose, ...earlierToClose].filter(
          (entry) => !entry.issue.labels.includes(ARCHIVED_LABEL),
        )
      : [];
  const recordLabelled = new Set(recordsToLabel.map(keyOf));
  const closeBead = options.closeBead ?? brClose;

  // D-GMAIL-KEYS (home-base-yukaf.9): the undo record is written BEFORE
  // anything changes, and a mark whose record cannot be written is refused,
  // so `thread unmark` can always put back exactly what this closes.
  const undo = {
    at: new Date().toISOString(),
    closed: [
      ...order.map((entry) => ({
        db: entry.db,
        id: entry.issue.id,
        priorStatus: entry.issue.status,
      })),
      ...(alreadyClosed
        ? []
        : [
            {
              db: session.db,
              id: session.bead.id,
              priorStatus: session.bead.status,
            },
          ]),
    ],
    labelChanges: [
      ...recordsToLabel.map((entry) => ({
        added: [ARCHIVED_LABEL],
        db: entry.db,
        id: entry.issue.id,
        removed: [],
      })),
      // qx61b.5: the earlier sessions' `sid:` a release removes (this
      // session's own `sid:` and `request` are given back from `released`).
      ...toRelease
        .filter((entry) => chainSidsOf(entry).length > 0)
        .map((entry) => ({
          added: [],
          db: entry.db,
          id: entry.issue.id,
          removed: chainSidsOf(entry),
        })),
    ],
    labelsAdded: addArchivedLabel ? [ARCHIVED_LABEL] : [],
    leftWithOthers: toLeave.map((entry) => ({
      db: entry.db,
      id: entry.issue.id,
    })),
    mode,
    released: toRelease.map((entry) => ({db: entry.db, id: entry.issue.id})),
    sessionBeadId: session.bead.id,
    sessionDb: session.db,
    sessionId: session.sessionId,
  };
  // F11 (home-base-yukaf.14): the record's id goes back to the caller and is
  // printed, so the TUI's `u` reverses THIS record. Nothing to change → no
  // record → null, and the TUI pushes nothing to undo.
  let undoId: string | null = null;
  if (
    undo.closed.length > 0 ||
    undo.released.length > 0 ||
    undo.leftWithOthers.length > 0 ||
    undo.labelsAdded.length > 0 ||
    undo.labelChanges.length > 0
  ) {
    const recorded = appendMarkUndo(undo, env);
    if (recorded.kind === 'failed') {
      return {
        kind: 'failed',
        reason: `nothing was closed — the undo record could not be written, and a mark that \`thread unmark\` could not reverse is refused: ${recorded.error}`,
      };
    }
    undoId = recorded.id;
  }

  if (addArchivedLabel) {
    const labelled = brUpdate({db: session.db, env}, session.bead.id, {
      addLabels: [ARCHIVED_LABEL],
    });
    if (labelled.kind === 'failed') {
      return {
        kind: 'failed',
        reason: `nothing was closed — the label "${ARCHIVED_LABEL}" could not be added to ${session.bead.id}: ${describeBrFailed(labelled)}`,
      };
    }
  }

  for (const entry of toRelease) {
    const result = brUpdate({db: entry.db, env}, entry.issue.id, {
      removeLabels: [
        REQUEST_LABEL,
        sidLabel(session.sessionId),
        ...chainSidsOf(entry),
      ],
    });
    if (result.kind === 'failed') {
      failures.push(
        `${entry.issue.id} (${entry.issue.title}) was NOT released (it still carries the request label): ${describeBrFailed(result)}`,
      );
    } else {
      released.push({id: entry.issue.id, title: entry.issue.title});
    }
  }
  const leftWithOthers: LeftWithOthers[] = [];
  for (const entry of toLeave) {
    const result = brUpdate({db: entry.db, env}, entry.issue.id, {
      removeLabels: [sidLabel(session.sessionId)],
    });
    if (result.kind === 'failed') {
      failures.push(
        `${entry.issue.id} (${entry.issue.title}) still carries this session's label, though another session holds it: ${describeBrFailed(result)}`,
      );
    } else {
      leftWithOthers.push({
        heldBy: otherHolders(entry.issue, session.sessionId).map((holder) =>
          nameHolder(holder, env),
        ),
        id: entry.issue.id,
        title: entry.issue.title,
      });
    }
  }
  for (const entry of order) {
    if (recordLabelled.has(keyOf(entry))) {
      // R2: label first, so an archived record is never closed without the
      // label its readers go by; one that cannot be labelled stays open.
      const labelled = brUpdate({db: entry.db, env}, entry.issue.id, {
        addLabels: [ARCHIVED_LABEL],
      });
      if (labelled.kind === 'failed') {
        failures.push(
          `${entry.issue.id} (${entry.issue.title}) was NOT closed: the label "${ARCHIVED_LABEL}" could not be added: ${describeBrFailed(labelled)}`,
        );
        continue;
      }
    }
    const result = closeBead({db: entry.db, env}, entry.issue.id, reason, {
      force: true,
    });
    if (result.kind === 'failed') {
      failures.push(
        recordLabelled.has(keyOf(entry))
          ? `${entry.issue.id} (${entry.issue.title}) was NOT closed, though it now carries the label "${ARCHIVED_LABEL}": ${describeBrFailed(result)}`
          : `${entry.issue.id} (${entry.issue.title}) was NOT closed: ${describeBrFailed(result)}`,
      );
    } else {
      closed.push({id: entry.issue.id, title: entry.issue.title});
    }
  }

  let sessionClosed = alreadyClosed;
  if (!alreadyClosed) {
    const result = closeBead({db: session.db, env}, session.bead.id, reason, {
      force: true,
    });
    if (result.kind === 'failed') {
      failures.push(
        `the session bead ${session.bead.id} was NOT closed: ${describeBrFailed(result)}`,
      );
    } else {
      sessionClosed = true;
    }
  }

  // What --force left open: the open children of the session bead and of every
  // request, read back AFTER the closes so the states are current.
  // Released requests are not closed, so their children are not listed here.
  // Nor are the beads left with another session: they have their own heading.
  const leftIds = new Set(toLeave.map((entry) => entry.issue.id));
  const parents = [
    {db: session.db, id: session.bead.id},
    ...requests.issues
      .filter((entry) => entry.issue.id !== session.bead.id)
      .filter((entry) => !leftIds.has(entry.issue.id))
      .filter(
        (entry) =>
          isCreated(entry) ||
          entry.issue.status === 'closed' ||
          entry.issue.status === 'tombstone',
      )
      .map((entry) => ({db: entry.db, id: entry.issue.id})),
  ];
  const leftOpen: ClosedBead[] = [];
  const leftOpenProblems: string[] = [];
  const seen = new Set<string>(leftIds);
  for (const parent of parents) {
    const children = brChildren({db: parent.db, env}, parent.id);
    if (children.kind !== 'ok') {
      leftOpenProblems.push(
        `could not list the children of ${parent.id}: ${children.kind === 'notFound' ? 'br cannot find it' : describeBrFailed(children)}`,
      );
      continue;
    }
    for (const child of children.children) {
      if (child.status === 'closed' || child.status === 'tombstone') continue;
      if (seen.has(child.id)) continue;
      seen.add(child.id);
      leftOpen.push({id: child.id, title: child.title});
    }
  }
  // D-STATUSLINE (home-base-yukaf.6): the mark shows on the next status-line
  // render, from what was just closed, without waiting for a capture. Only
  // when the session bead really is closed: an open one is not marked.
  const statusFile = sessionClosed
    ? writeStatusAfterClose(
        env,
        session.sessionId,
        statusAfterClose({
          closedIds: new Set(closed.map((bead) => bead.id)),
          mode,
          now: new Date(),
          questions: questions.issues,
          releasedIds: new Set(
            [...released, ...leftWithOthers].map((bead) => bead.id),
          ),
          requests: requests.issues,
          sessionBeadId: session.bead.id,
          sessionLabels: session.bead.labels,
        }),
      )
    : null;
  return {
    alreadyClosed,
    chainLeft,
    chainProblems,
    closed,
    closesCarried,
    failures,
    kind: 'closed',
    leftOpen,
    leftOpenProblems,
    leftWithOthers,
    mode,
    reason,
    released,
    session: {id: session.bead.id, title: session.bead.title},
    sessionClosed,
    sessionId: session.sessionId,
    statusFile,
    undoId,
  };
}

export function describeCloseOutcome(
  command: string,
  outcome: CloseSessionOutcome,
): {exitCode: 0 | 1 | 2; lines: string[]} {
  switch (outcome.kind) {
    case 'closed': {
      const lines = [
        outcome.alreadyClosed
          ? `session ${outcome.session.id} "${outcome.session.title}" was already closed`
          : outcome.sessionClosed
            ? `session ${outcome.session.id} "${outcome.session.title}" closed · ${outcome.reason}`
            : `session ${outcome.session.id} "${outcome.session.title}" is STILL OPEN`,
      ];
      if (outcome.closed.length > 0) {
        lines.push('', `Closed with it (${outcome.closed.length}):`, '');
        for (const bead of outcome.closed)
          lines.push(`  - ${bead.id} · ${bead.title}`, '');
      }
      if (outcome.released.length > 0) {
        lines.push(
          '',
          `Released back to the backlog (adopted, not created here — left open, request label removed): ${outcome.released.length}`,
          '',
        );
        for (const bead of outcome.released)
          lines.push(`  - ${bead.id} · ${bead.title}`, '');
      }
      if (outcome.leftWithOthers.length > 0) {
        lines.push(
          '',
          `Left with another session (it still holds them, so they stay open and only this session's label was removed): ${outcome.leftWithOthers.length}`,
          '',
        );
        for (const bead of outcome.leftWithOthers) {
          lines.push(
            `  - ${bead.id} · ${bead.title} · held by ${bead.heldBy.join(', ')}`,
            '',
          );
        }
      }
      if (outcome.chainLeft.length > 0) {
        lines.push(
          '',
          `Records of earlier sessions in this chain left open (a session outside the chain also holds them, so nothing was changed on them): ${outcome.chainLeft.length}`,
          '',
        );
        for (const bead of outcome.chainLeft) {
          lines.push(
            `  - ${bead.id} · ${bead.title} · held by ${bead.heldBy.join(', ')}`,
            '',
          );
        }
      }
      if (outcome.leftOpen.length > 0) {
        lines.push(
          '',
          `Left open (still in the backlog): ${outcome.leftOpen.length}`,
          '',
        );
        for (const bead of outcome.leftOpen)
          lines.push(`  - ${bead.id} · ${bead.title}`, '');
      }
      // F2, rule 7: one line, never a silently shorter list.
      if (outcome.chainProblems.length > 0) {
        lines.push(
          '',
          `⚠️ The records of the earlier sessions in this chain could not all be found, so some may still be open: ${outcome.chainProblems.join('; ')}`,
        );
        // qx61b.5: on a partial read the old rule judged them, so say so.
        if (outcome.closesCarried && outcome.leftWithOthers.length > 0) {
          lines.push(
            '',
            '⚠️ Because the chain could not be read whole, each request and question above that another session also holds was left with it, even if that session is an earlier one in this chain.',
          );
        }
      }
      if (outcome.leftOpenProblems.length > 0) {
        lines.push('', '⚠️ What was left open could not all be read:', '');
        for (const problem of outcome.leftOpenProblems)
          lines.push(`  - ${problem}`, '');
      }
      if (outcome.failures.length > 0) {
        lines.push('', '⚠️ Not closed:', '');
        for (const failure of outcome.failures)
          lines.push(`  - ${failure}`, '');
      }
      // The mark itself succeeded; only the status line will lag, so this is
      // said but does not change the exit code.
      if (outcome.statusFile?.kind === 'failed') {
        lines.push(
          '',
          `⚠️ The status line will not show this until the next prompt: ${outcome.statusFile.path} could not be written: ${outcome.statusFile.error}`,
        );
      }
      // F11: printed on success AND on a partial failure, since the record was
      // written before the first br call either way.
      if (outcome.undoId != null) lines.push('', undoLine(outcome.undoId));
      const failed =
        outcome.failures.length > 0 ||
        outcome.leftOpenProblems.length > 0 ||
        outcome.chainProblems.length > 0;
      return {exitCode: failed ? 1 : 0, lines};
    }
    case 'usage':
      return {exitCode: 2, lines: [`${command}: ${outcome.message}`]};
    case 'failed':
      return {exitCode: 1, lines: [`${command}: ${outcome.reason}`]};
  }
}

/**
 * yukaf.22 `--stop`, after the mark's own lines: only when the mark left the
 * session bead closed (now or already), so a failed or partial mark never
 * ends the session. Returns the extra lines and the exit code they add.
 */
export async function stopAfterMark(
  outcome: CloseSessionOutcome,
  deps: ScheduleStopDeps,
): Promise<{exitCode: 0 | 1; lines: string[]}> {
  if (outcome.kind !== 'closed') {
    return {
      exitCode: 0,
      lines: [
        'Not stopped: the mark was not made, so the session keeps running.',
      ],
    };
  }
  if (!outcome.sessionClosed && !outcome.alreadyClosed) {
    return {
      exitCode: 0,
      lines: [
        'Not stopped: the session bead is still open, so the session keeps running.',
      ],
    };
  }
  return describeStop(
    await scheduleSessionStop(outcome.sessionId, deps),
    outcome.sessionId,
  );
}

/** What runSessionClose uses; each is injectable for tests (G10, home-base-yukaf.25). */
export interface RunSessionCloseDeps {
  close?: (
    mode: CloseMode,
    options: CloseSessionOptions,
  ) => Promise<CloseSessionOutcome>;
  stop?: ScheduleStopDeps;
  /** One printed line; default console.log for out, console.error for err. */
  write?: (line: string, stream: 'err' | 'out') => void;
}

export async function runSessionClose(
  mode: CloseMode,
  options: CloseSessionOptions,
  deps: RunSessionCloseDeps = {},
): Promise<number> {
  const command = mode === 'done' ? 'thread done' : 'thread archive';
  const print =
    deps.write ??
    ((line: string, stream: 'err' | 'out'): void => {
      (stream === 'out' ? console.log : console.error)(line);
    });
  const outcome = await (deps.close ?? closeSession)(mode, options);
  const {exitCode, lines} = describeCloseOutcome(command, outcome);
  for (const line of lines) print(line, exitCode === 0 ? 'out' : 'err');
  if (options.stop !== true) return exitCode;
  // The mark is written and printed; only now is the stop looked at.
  const stop = await stopAfterMark(
    outcome,
    deps.stop ?? realScheduleStopDeps(options.env ?? process.env),
  );
  for (const line of ['', ...stop.lines]) {
    print(line, stop.exitCode === 0 ? 'out' : 'err');
  }
  // A failed mark keeps its own exit code; else the stop's decides.
  return exitCode === 0 ? stop.exitCode : exitCode;
}

// ---------------------------------------------------------------------------
// thread unmark
// ---------------------------------------------------------------------------

export interface UnmarkOptions {
  cwd?: string;
  env?: EnvLike;
  /**
   * `--mark`: the id of one undo record (`thread done`/`archive` print it,
   * F11). That record and no other is reversed; null = pick by --session.
   */
  mark?: string | null;
  now?: Date;
  /** `--session`: a session bead id or a claude session id; null = the newest mark of all. */
  session: string | null;
}

export type UnmarkOutcome =
  | {
      failures: string[];
      /** Session beads whose flags a flag mark changed, put back (home-base-kwand.5). */
      flagsRestored: string[];
      /** Beads left with another session that got this session's label back. */
      heldAgain: string[];
      kind: 'unmarked';
      labelsRemoved: string[];
      /** What the reversed label changes did, such as `archived removed` (F12). */
      labelsUndone: string[];
      mode: MarkUndoRecord['mode'];
      relabelled: string[];
      /** Each bead put back, with the status it has again. */
      reopened: {id: string; status: string}[];
      sessionBeadId: string;
      /** How the status line's file went after a full restore; null otherwise. */
      statusFile: string | null;
    }
  | {kind: 'failed'; reason: string}
  | {kind: 'nothing'; reason: string};

/**
 * D-GMAIL-KEYS (home-base-yukaf.9). Reverses the newest undoable mark: the
 * beads are reopened in the REVERSE of the order they were closed (the session
 * bead first, so a request is never reopened under a closed parent), each one
 * read first so a bead that is already open is only given its status back.
 * Any failure leaves the record undoable, so running it again retries what is
 * left; only a full restore appends the `undone` line.
 */
export async function unmarkSession(
  options: UnmarkOptions,
): Promise<UnmarkOutcome> {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const now = options.now ?? new Date();
  const read = readMarksUndo(env);
  if (read.kind === 'failed') return {kind: 'failed', reason: read.reason};
  const markId = options.mark?.trim() ?? '';
  let record: MarkUndoRecord | null;
  if (markId === '') {
    record = newestUndoable(read.records, options.session);
  } else {
    const byId = undoableById(read.records, markId);
    if (byId.kind !== 'found') {
      return {
        kind: 'nothing',
        reason:
          byId.kind === 'alreadyUndone'
            ? `nothing to undo: the mark ${markId} in ${marksUndoPath(env)} is already undone`
            : `nothing to undo: ${marksUndoPath(env)} holds no mark with the id ${markId}`,
      };
    }
    record = byId.record;
  }
  if (record == null) {
    const scope =
      options.session == null || options.session.trim() === ''
        ? 'no done, archive or flag mark'
        : `no done, archive or flag mark for ${options.session.trim()}`;
    return {
      kind: 'nothing',
      reason: `nothing to undo: ${marksUndoPath(env)} holds ${scope} that is not already undone`,
    };
  }

  const failures: string[] = [];
  // home-base-kwand.5: a flag mark's label changes, each reversed on its own
  // bead (the labels it added removed, the ones it removed given back). A done
  // or archive mark has them too: the `archived` label an archive put on the
  // session's records (home-base-qx61b.2 R2), said as such (qx61b.2.3 F12).
  const flagsRestored: string[] = [];
  const labelsUndone: string[] = [];
  for (const change of record.labelChanges) {
    if (change.added.length === 0 && change.removed.length === 0) continue;
    const undoing = [
      ...change.added.map((label) => `${label} removed`),
      ...change.removed.map((label) => `${label} put back`),
    ].join(', ');
    const result = brUpdate({db: change.db, env}, change.id, {
      ...(change.removed.length > 0 ? {addLabels: change.removed} : {}),
      ...(change.added.length > 0 ? {removeLabels: change.added} : {}),
    });
    if (result.kind === 'failed') {
      failures.push(
        record.mode === 'flag'
          ? `${change.id} did NOT get its flags back: ${describeBrFailed(result)}`
          : `${change.id}: its label change was NOT undone (${undoing}): ${describeBrFailed(result)}`,
      );
    } else {
      flagsRestored.push(change.id);
      if (!labelsUndone.includes(undoing)) labelsUndone.push(undoing);
    }
  }
  const reopened: {id: string; status: string}[] = [];
  for (const bead of [...record.closed].reverse()) {
    const target = {db: bead.db, env};
    const shown = brShow(target, bead.id);
    if (shown.kind === 'failed') {
      failures.push(
        `${bead.id} was NOT reopened: it could not be read: ${describeBrFailed(shown)}`,
      );
      continue;
    }
    if (shown.kind === 'notFound') {
      failures.push(
        `${bead.id} was NOT reopened: br cannot find it in ${bead.db}`,
      );
      continue;
    }
    let status = shown.issue.status;
    if (status === 'closed') {
      const result = brReopen(target, bead.id);
      if (result.kind === 'failed') {
        failures.push(
          `${bead.id} was NOT reopened: ${describeBrFailed(result)}`,
        );
        continue;
      }
      status = 'open';
    }
    if (status !== bead.priorStatus) {
      // force: a bead left with another session stays open under the session
      // bead, and br refuses in_progress on a bead with open children.
      const result = brUpdate(target, bead.id, {
        force: true,
        status: bead.priorStatus,
      });
      if (result.kind === 'failed') {
        failures.push(
          `${bead.id} was reopened but its status is NOT back to ${bead.priorStatus}: ${describeBrFailed(result)}`,
        );
        continue;
      }
    }
    reopened.push({id: bead.id, status: bead.priorStatus});
  }

  const labelsRemoved: string[] = [];
  if (record.labelsAdded.length > 0) {
    const result = brUpdate({db: record.sessionDb, env}, record.sessionBeadId, {
      removeLabels: record.labelsAdded,
    });
    if (result.kind === 'failed') {
      failures.push(
        `the label ${record.labelsAdded.join(', ')} was NOT removed from ${record.sessionBeadId}: ${describeBrFailed(result)}`,
      );
    } else {
      labelsRemoved.push(...record.labelsAdded);
    }
  }

  const relabelled: string[] = [];
  for (const bead of record.released) {
    const result = brUpdate({db: bead.db, env}, bead.id, {
      addLabels: [REQUEST_LABEL, sidLabel(record.sessionId)],
    });
    if (result.kind === 'failed') {
      failures.push(
        `${bead.id} did NOT get its request labels back: ${describeBrFailed(result)}`,
      );
    } else {
      relabelled.push(bead.id);
    }
  }

  // home-base-npbse.1.3: the mark removed only this session's `sid:` from these.
  const heldAgain: string[] = [];
  for (const bead of record.leftWithOthers) {
    const result = brUpdate({db: bead.db, env}, bead.id, {
      addLabels: [sidLabel(record.sessionId)],
    });
    if (result.kind === 'failed') {
      failures.push(
        `${bead.id} did NOT get this session's label back: ${describeBrFailed(result)}`,
      );
    } else {
      heldAgain.push(bead.id);
    }
  }

  let statusFile: string | null = null;
  if (failures.length === 0) {
    const done = appendUndone(record.id, now.toISOString(), env);
    if (done.kind === 'failed') {
      failures.push(
        `everything was put back, but the record could not be marked undone (running \`thread unmark\` again only re-checks the same beads): ${done.error}`,
      );
    }
    // D-STATUSLINE: the status line stops saying done or archived now, not at
    // the next capture. A failure here only delays that, so it is said, not fatal.
    // A flag mark never changed what the status line shows.
    if (record.mode !== 'flag') {
      const written = await writeStatusForSession({
        cwd,
        env,
        keepNewer: false,
        now,
        sessionId: record.sessionId,
      });
      statusFile =
        written.kind === 'failed'
          ? `not rewritten: ${written.error}`
          : written.kind === 'skipped'
            ? `not rewritten: ${written.reason}`
            : 'rewritten';
    }
  }
  return {
    failures,
    flagsRestored,
    heldAgain,
    kind: 'unmarked',
    labelsRemoved,
    labelsUndone,
    mode: record.mode,
    relabelled,
    reopened,
    sessionBeadId: record.sessionBeadId,
    statusFile,
  };
}

export function describeUnmarkOutcome(outcome: UnmarkOutcome): {
  exitCode: 0 | 1 | 2;
  lines: string[];
} {
  switch (outcome.kind) {
    case 'nothing':
      return {exitCode: 2, lines: [`thread unmark: ${outcome.reason}`]};
    case 'failed':
      return {exitCode: 1, lines: [`thread unmark: ${outcome.reason}`]};
    case 'unmarked': {
      const lines = [
        outcome.failures.length === 0
          ? `session ${outcome.sessionBeadId}: the ${outcome.mode} mark is undone`
          : `session ${outcome.sessionBeadId}: the ${outcome.mode} mark is only PARTLY undone`,
      ];
      if (outcome.reopened.length > 0) {
        lines.push('', `Reopened (${outcome.reopened.length}):`, '');
        for (const bead of outcome.reopened)
          lines.push(`  - ${bead.id} · ${bead.status}`, '');
      }
      if (outcome.flagsRestored.length > 0) {
        // A flag mark's labels, or (home-base-qx61b.2 R2) the `archived`
        // label an archive put on the session's records, which undoing
        // REMOVES: said as what was done (qx61b.2.3 F12).
        lines.push(
          '',
          outcome.mode === 'flag'
            ? `Flags put back: ${outcome.flagsRestored.join(', ')}`
            : `Label changes undone (${outcome.labelsUndone.join('; ')}): ${outcome.flagsRestored.join(', ')}`,
        );
      }
      if (outcome.labelsRemoved.length > 0) {
        lines.push('', `Label removed: ${outcome.labelsRemoved.join(', ')}`);
      }
      if (outcome.relabelled.length > 0) {
        lines.push(
          '',
          `Request labels given back: ${outcome.relabelled.join(', ')}`,
        );
      }
      if (outcome.heldAgain.length > 0) {
        lines.push(
          '',
          `Held by this session again: ${outcome.heldAgain.join(', ')}`,
        );
      }
      if (outcome.failures.length > 0) {
        lines.push(
          '',
          '⚠️ Not put back (run `thread unmark` again to retry; the record is kept):',
          '',
        );
        for (const failure of outcome.failures)
          lines.push(`  - ${failure}`, '');
      }
      if (outcome.statusFile != null && outcome.statusFile !== 'rewritten') {
        lines.push('', `⚠️ The status line file was ${outcome.statusFile}`);
      }
      return {exitCode: outcome.failures.length > 0 ? 1 : 0, lines};
    }
  }
}

export async function runThreadUnmark(options: UnmarkOptions): Promise<number> {
  const {exitCode, lines} = describeUnmarkOutcome(await unmarkSession(options));
  const write = exitCode === 0 ? console.log : console.error;
  for (const line of lines) write(line);
  return exitCode;
}
