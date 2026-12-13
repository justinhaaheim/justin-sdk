/**
 * Every question blocking a piece of work, in one list per unit, and whether
 * that list is whole (home-base-5igc3.75, step S1 of its design; Justin,
 * 2026-12-11: "See together in one place all the questions/asks I need to
 * handle in order to unblock some work ... If the UI only shows me one of two
 * blocking questions for something and then we try and kick off the work from
 * that point, it's not clear to me what the model will do, and I want to avoid
 * that.").
 *
 * Pure: the sessions of one inbox load in, plain data out. Nothing here reads
 * a file, br or the clock.
 *
 * - The unit is the session chain (design section 1): the caller's chain key
 *   for a chain its `chains` list holds (an unfinished chain), and for any
 *   other unfinished chain head, a unit of its own session, keyed by its
 *   session bead id, else its session id. Members are every session of the
 *   chain, not only the head: a question left on an earlier member is listed
 *   and marked so (J3 a).
 * - The blocking rule is `blockingOf`, B1 to B4, written once here (moved from
 *   continue-request.ts, which imports it). Its verdicts fall into two
 *   labelled groups (J1 a): "blocking", open at P0 or P1 (B1), and "its
 *   default cannot be taken", the session rule's other cases (B2, B3, B4).
 * - A unit's list is whole only when W1 to W5 all pass (design section 3B). A
 *   check that cannot run fails with its reason (critical rule 7): unknown is
 *   never whole.
 * - Every open question of the load, and every one archived without an
 *   answer, is placed exactly once (design section 3C): in one unit, or in
 *   `notPlaced` with its cause. The three counts say so, and a sum that does
 *   not balance is named as a bug.
 */

import type {ChainLinks} from './chain-fold';

import {answerFrom} from './answer-store';
import {
  ARCHIVED_LABEL,
  ARCHIVED_PREFIX,
  type AskForm,
  DEFAULT_JUDGED_LABEL,
  DEFAULT_WAITS_LABEL,
  parseAsk,
  RISKY_DEFAULT_LABEL,
} from './ask-format';
import {chainGroups, handedOffToOf, isUnfinishedHeadOf} from './chain-fold';
import {questionIdOf, shortIdText} from './question-ids';
import {TO_LABEL_PREFIX} from './session-bead';
import {isOpen} from './session-status';

// ---------------------------------------------------------------------------
// The blocking rule (design section 3 of home-base-qzftf.42), written once
// ---------------------------------------------------------------------------

/** One question as the blocking rule reads it. */
export interface ChainQuestion {
  /** His recorded answer (`answer: …` close reason); null when not answered. */
  answer: null | string;
  beadId: string;
  /** The ask's default: none, a text, or null when the ask does not parse. */
  defaultKind: 'none' | 'text' | null;
  /** The ask's form; null when the ask does not parse. */
  form: AskForm | null;
  /** What he reads and types: `Q<n>`, or the bead id. */
  id: string;
  labels: readonly string[];
  priority: null | number;
  state: 'answered' | 'archivedUnanswered' | 'closedOther' | 'open';
  title: string;
}

export type BlockingRule = 'B1' | 'B2' | 'B3' | 'B4';

export interface Blocking {
  rule: BlockingRule;
  why: string;
}

/** True with the risky label, false with default-judged and no risky label, else unknown. */
export function riskyOf(labels: readonly string[]): boolean | null {
  if (labels.includes(RISKY_DEFAULT_LABEL)) return true;
  if (labels.includes(DEFAULT_JUDGED_LABEL)) return false;
  return null;
}

/**
 * Whether a question holds the session back, and by which rule. Null: not
 * blocking. Only open questions and those archived without an answer can
 * block; an answered or otherwise closed question never does.
 *
 * - B1: open at P0 or P1.
 * - B2: open with a priority that is not known.
 * - B3: open with a default marked risky; or, on a P2 or P3, riskiness not
 *   known with a text default, or with an ask that does not parse (its
 *   default is then not known either). A `do` question and a
 *   `default-waits` question are exempt from the unknown case only: no
 *   session takes their default (section 3 lists both as not blocking).
 * - B4: archived without an answer at P0, P1, an unknown priority, or with a
 *   risky default.
 */
export function blockingOf(question: ChainQuestion): Blocking | null {
  const risky = riskyOf(question.labels);
  if (question.state === 'archivedUnanswered') {
    if (question.priority == null) {
      return {
        rule: 'B4',
        why: 'archived without an answer, priority not known',
      };
    }
    if (question.priority <= 1) {
      return {
        rule: 'B4',
        why: `archived without an answer at P${question.priority}`,
      };
    }
    if (risky === true) {
      return {
        rule: 'B4',
        why: 'archived without an answer, with a risky default',
      };
    }
    return null;
  }
  if (question.state !== 'open') return null;
  if (question.priority == null) {
    return {rule: 'B2', why: 'its priority is not known'};
  }
  if (question.priority <= 1) {
    return {rule: 'B1', why: `open at P${question.priority}`};
  }
  if (risky === true) {
    return {rule: 'B3', why: 'its default is marked risky'};
  }
  const exempt =
    question.form === 'do' || question.labels.includes(DEFAULT_WAITS_LABEL);
  if (
    risky == null &&
    !exempt &&
    (question.priority === 2 || question.priority === 3) &&
    question.defaultKind !== 'none'
  ) {
    return {
      rule: 'B3',
      why:
        question.defaultKind === 'text'
          ? 'whether its default is risky is not known'
          : 'its ask could not be read, so its default is not known',
    };
  }
  return null;
}

/**
 * J1 a (the default of the question filed to Justin on 2026-12-11): the two
 * labelled groups. "blocking" is open at P0 or P1 (B1); every other verdict of
 * the session rule (an unknown priority, a risky or unknown-risk default, an
 * archived question without an answer) is "its default cannot be taken".
 */
export type BlockingGroup = 'blocking' | 'defaultCannotBeTaken';

export function blockingGroupOf(rule: BlockingRule): BlockingGroup {
  return rule === 'B1' ? 'blocking' : 'defaultCannotBeTaken';
}

/** A verdict with its group: what a unit, and each triage item, carries. */
export interface BlockingVerdict extends Blocking {
  group: BlockingGroup;
}

// ---------------------------------------------------------------------------
// The input: one load's sessions
// ---------------------------------------------------------------------------

/** One question bead as the inbox prints it (the fields read here). */
export interface UnitQuestionInput {
  closeReason: null | string;
  description: null | string;
  /** The bead id. */
  id: string;
  /** Null when the inbox carries no labels for it: unknown, never none. */
  labels: readonly string[] | null;
  priority: null | number;
  status: string;
  title: string;
}

/** The handoff pickup's fact for a session (the card's `questionsIncomplete`). */
export type PickupRead =
  | {kind: 'read'; words: null | string}
  | {kind: 'unknown'; reason: string};

/** One session of the load. `beadId` and `labels` are its chain links. */
export interface UnitSessionInput extends ChainLinks {
  lastActivityAt: null | string;
  /** Null when the inbox carries no model for it. */
  model: null | {
    /** The beads export problems; null when the inbox does not carry them. */
    beadsProblems: readonly string[] | null;
    /** Whether the export is behind its database; null when not carried. */
    exportBehind: boolean | null;
    questions: readonly UnitQuestionInput[];
    /** Whether its session bead was found; null when not carried. */
    sessionBeadFound: boolean | null;
    /** Why its session bead is missing, as the inbox says; null when it says nothing. */
    sessionMissing: null | string;
  };
  /** The card's handoff pickup fact (W3 reads the head's). */
  pickup: PickupRead;
  section: string;
  sessionId: string;
  tracked: boolean;
  /** Why the model did not load, as the inbox says; null when it says nothing. */
  unreadable: null | string;
}

/** The sessions index as the load read it (W1). */
export type IndexRead =
  | {corruptLines: number; kind: 'read'; missing: boolean}
  | {kind: 'unknown'; reason: string};

// ---------------------------------------------------------------------------
// The output
// ---------------------------------------------------------------------------

export type QuestionState = ChainQuestion['state'];

/** A question that can block: open, or archived without an answer. */
export type ListedState = Extract<QuestionState, 'archivedUnanswered' | 'open'>;

/** One question of a unit, or of the not-placed list. */
export interface ListedQuestion {
  beadId: string;
  /** Its verdict and group; null when it does not block. */
  blocking: BlockingVerdict | null;
  /** What he reads and types: `Q<n>`, or the bead id. */
  id: string;
  priority: null | number;
  /** The requests its `to:` labels name; null when its labels are unknown. */
  requestIds: string[] | null;
  /** The session it sits on. */
  sessionBeadId: null | string;
  sessionId: string;
  state: ListedState;
  title: string;
}

export interface UnitQuestion extends ListedQuestion {
  /** J3 a: it sits on a session of the chain other than the head. */
  leftOnEarlierSession: boolean;
}

export type WholeCheckId = 'W1' | 'W2' | 'W3' | 'W4' | 'W5';

/** One check of a unit's list; `reasons` is empty when it passed. */
export interface WholeCheck {
  id: WholeCheckId;
  ok: boolean;
  reasons: string[];
}

export interface BlockingUnit {
  /** W1 to W5, in that order. */
  checks: WholeCheck[];
  counts: {
    blocking: number;
    defaultCannotBeTaken: number;
    questions: number;
  };
  /** The session to tell: the chain's newest session. */
  head: {sessionBeadId: null | string; sessionId: string};
  /** The caller's chain key, or the lone session's bead id, else its id. */
  key: string;
  kind: 'chain' | 'session';
  /** Every session of the unit, the head first. */
  memberSessionIds: string[];
  /** Blocking first, then the rest; each in the order they were read. */
  questions: UnitQuestion[];
  /** True only when every check passed. */
  whole: boolean;
}

/** Why a question is in no unit. */
export type NotPlacedCause =
  | 'handedOffNoSuccessor'
  | 'handoffLoop'
  | 'sessionArchived'
  | 'sessionDone'
  | 'successorNotInLoad';

export interface NotPlacedQuestion extends ListedQuestion {
  cause: NotPlacedCause;
  why: string;
}

/** A session whose questions could not be read at all (no model). */
export interface SessionNotRead {
  reason: string;
  sessionBeadId: null | string;
  sessionId: string;
  /** The unit it belongs to; null when it is in none. */
  unitKey: null | string;
}

export interface BlockingUnits {
  /** placed + notPlaced = inLoad, with no question in both; else the bug, named. */
  accounting: {ok: false; reason: string} | {ok: true};
  /**
   * Over the questions the load read (open, or archived without an answer),
   * each counted once by bead id. The sessions in `sessionsNotRead` add
   * questions nobody could count.
   */
  counts: {inLoad: number; notPlaced: number; placed: number};
  notPlaced: NotPlacedQuestion[];
  sessionsNotRead: SessionNotRead[];
  units: BlockingUnit[];
}

// ---------------------------------------------------------------------------
// Reading one question
// ---------------------------------------------------------------------------

/**
 * Its state from the fields the inbox prints. Open is the fold's rule
 * (`isOpen`: not closed, not a tombstone). A closed question with an
 * `answer:` close reason is answered; one with the archived label or close
 * reason is archived without an answer; any other closed one is closed
 * another way. (continue-request.ts's `chainQuestionOf` reads a full br issue
 * and also checks its type and ask label; the inbox lists question beads
 * only.)
 */
export function questionStateOf(question: UnitQuestionInput): QuestionState {
  if (isOpen(question)) return 'open';
  if (question.status !== 'closed') return 'closedOther';
  if (answerFrom(question.closeReason) != null) return 'answered';
  const archived =
    (question.labels ?? []).includes(ARCHIVED_LABEL) ||
    (question.closeReason ?? '').startsWith(ARCHIVED_PREFIX);
  return archived ? 'archivedUnanswered' : 'closedOther';
}

/** `Q<n>` when its labels hold exactly one id; else the bead id. */
export function shownIdOf(question: UnitQuestionInput): string {
  if (question.labels == null) return question.id;
  const read = questionIdOf(question.labels);
  return read.kind === 'one' ? shortIdText(read.number) : question.id;
}

/**
 * The request ids its `to:` labels name (`to:home-base-9ihcl:1` is
 * home-base-9ihcl.1), or null when its labels are unknown. The dashboard's
 * `requestIdsOf` (src/threads-dash/questions.ts) is this rule.
 */
export function requestIdsOfLabels(
  labels: readonly string[] | null,
): string[] | null {
  if (labels == null) return null;
  return labels
    .filter((label) => label.startsWith(TO_LABEL_PREFIX))
    .map((label) => label.slice(TO_LABEL_PREFIX.length).replaceAll(':', '.'));
}

/** The question as the blocking rule reads it. Unknown labels read as none, which only ever adds a verdict (riskiness unknown, no exemption). */
export function chainQuestionOfInput(
  question: UnitQuestionInput,
): ChainQuestion {
  const parsed = parseAsk(question.description);
  const state = questionStateOf(question);
  return {
    answer: state === 'answered' ? answerFrom(question.closeReason) : null,
    beadId: question.id,
    defaultKind: parsed.ok ? parsed.ask.default.kind : null,
    form: parsed.ok ? parsed.ask.form : null,
    id: shownIdOf(question),
    labels: question.labels ?? [],
    priority: question.priority,
    state,
    title: question.title,
  };
}

/** Its verdict with its group, or null when it does not block. */
export function verdictOf(question: UnitQuestionInput): BlockingVerdict | null {
  const verdict = blockingOf(chainQuestionOfInput(question));
  return verdict == null
    ? null
    : {...verdict, group: blockingGroupOf(verdict.rule)};
}

function isListedState(state: QuestionState): state is ListedState {
  return state === 'open' || state === 'archivedUnanswered';
}

// ---------------------------------------------------------------------------
// The checks
// ---------------------------------------------------------------------------

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** W1: the sessions index exists and every line of it parsed. */
export function indexCheck(index: IndexRead): WholeCheck {
  const reasons: string[] = [];
  if (index.kind === 'unknown') {
    reasons.push(
      `whether the sessions index was read whole is not known: ${index.reason}`,
    );
  } else {
    if (index.missing) {
      reasons.push('the sessions index does not exist, so no session was read');
    }
    if (index.corruptLines > 0) {
      reasons.push(
        `${plural(index.corruptLines, 'line', 'lines')} of the sessions index could not be parsed, so ${index.corruptLines === 1 ? 'its session is' : 'their sessions are'} not in this load`,
      );
    }
  }
  return {id: 'W1', ok: reasons.length === 0, reasons};
}

/**
 * W2's facts for one member: a model, its session bead found, no beads
 * problems, the export not behind its database. An untracked session has no
 * session bead, so no question bead can belong to it: it is read as holding
 * none, the rule of the dashboard's `sessionChainFacts`.
 */
export function memberProblems(session: UnitSessionInput): string[] {
  const name = `session ${session.sessionId}`;
  const {model} = session;
  if (model == null) {
    if (!session.tracked) return [];
    return [
      `the questions of ${name} were not loaded${session.unreadable == null ? '' : `: ${session.unreadable}`}`,
    ];
  }
  const out: string[] = [];
  if (model.exportBehind == null) {
    out.push(
      `whether the beads export of ${name} is behind its database is not known: the inbox does not say`,
    );
  } else if (model.exportBehind) {
    out.push(
      `the beads export of ${name} is behind its database, so its questions are not known`,
    );
  }
  if (model.beadsProblems == null) {
    out.push(
      `whether the beads export of ${name} was read without problems is not known: the inbox does not say`,
    );
  } else if (model.beadsProblems.length > 0) {
    out.push(
      `a beads export of ${name} could not be read: ${model.beadsProblems.join('; ')}`,
    );
  }
  if (session.tracked) {
    if (model.sessionBeadFound == null) {
      out.push(
        `whether the session bead of ${name} was found is not known: the inbox does not say`,
      );
    } else if (!model.sessionBeadFound) {
      out.push(
        `the session bead of ${name} was not found${model.sessionMissing == null ? '' : `: ${model.sessionMissing}`}`,
      );
    }
  }
  return out;
}

function memberCheck(members: readonly UnitSessionInput[]): WholeCheck {
  const reasons = members.flatMap(memberProblems);
  return {id: 'W2', ok: reasons.length === 0, reasons};
}

/** W3: the head's handoff pickup has carried every question of the session before. */
export function pickupCheck(head: UnitSessionInput): WholeCheck {
  // An untracked session has no session bead, so no handoff links it and no
  // pickup can run for it; it holds no question bead (W2's rule). Measured
  // 2026-12-11: 16 live units failed here on that alone.
  if (!head.tracked && head.beadId == null) {
    return {id: 'W3', ok: true, reasons: []};
  }
  const {pickup} = head;
  const reasons =
    pickup.kind === 'unknown'
      ? [pickup.reason]
      : pickup.words == null
        ? []
        : [
            `the handoff pickup of the head session has not carried every question of the session before: ${pickup.words}`,
          ];
  return {id: 'W3', ok: reasons.length === 0, reasons};
}

/** W4: the chain links to no session the load does not hold. */
export function outsideCheck(outside: readonly string[]): WholeCheck {
  const reasons =
    outside.length === 0
      ? []
      : [
          `the chain links to ${plural(outside.length, 'session', 'sessions')} this load does not hold (${outside.join(', ')}), older than the inbox window or not in the sessions index, so ${outside.length === 1 ? 'its questions were' : 'their questions were'} not read`,
        ];
  return {id: 'W4', ok: reasons.length === 0, reasons};
}

/**
 * W5: the questions counted from the members, by bead id, in a pass of their
 * own, equal what was placed. Each counted question is listed by this unit or
 * placed by another (`placedElsewhere`), and each listed question was counted
 * and listed once. A mismatch is a bug in the placing, and is named as one.
 */
export function countCheck(input: {
  listed: readonly {beadId: string}[];
  members: readonly UnitSessionInput[];
  placedElsewhere: ReadonlySet<string>;
}): WholeCheck {
  const counted = new Set<string>();
  for (const member of input.members) {
    for (const question of member.model?.questions ?? []) {
      if (isListedState(questionStateOf(question))) counted.add(question.id);
    }
  }
  const listed = input.listed.map((question) => question.beadId);
  const listedSet = new Set(listed);
  const reasons: string[] = [];
  const twice = listed.length - listedSet.size;
  if (twice > 0) {
    reasons.push(
      `a bug: ${plural(twice, 'question is', 'questions are')} listed twice`,
    );
  }
  const dropped = [...counted].filter(
    (id) => !listedSet.has(id) && !input.placedElsewhere.has(id),
  );
  if (dropped.length > 0) {
    reasons.push(
      `a bug: ${plural(dropped.length, 'question', 'questions')} read from this work's sessions ${dropped.length === 1 ? 'is' : 'are'} in no list (${dropped.join(', ')})`,
    );
  }
  const unread = [...listedSet].filter((id) => !counted.has(id));
  if (unread.length > 0) {
    reasons.push(
      `a bug: ${plural(unread.length, 'listed question was', 'listed questions were')} not read from this work's sessions (${unread.join(', ')})`,
    );
  }
  return {id: 'W5', ok: reasons.length === 0, reasons};
}

// ---------------------------------------------------------------------------
// Placing every question
// ---------------------------------------------------------------------------

/** Why a group whose head is not an unfinished chain head holds no unit. */
function notPlacedCauseOf(head: UnitSessionInput): {
  cause: NotPlacedCause;
  why: string;
} {
  const successors = handedOffToOf(head.labels);
  if (successors.length > 0) {
    return {
      cause: 'successorNotInLoad',
      why: `its session handed off to ${successors.join(', ')}, which this load does not hold, so no unfinished chain holds it`,
    };
  }
  if (head.section === 'done') {
    return {cause: 'sessionDone', why: 'its session is marked Done'};
  }
  if (head.section === 'archived') {
    return {cause: 'sessionArchived', why: 'its session is marked Archived'};
  }
  return {
    cause: 'handedOffNoSuccessor',
    why: 'its session is marked handed off and names no session it handed off to',
  };
}

const HANDOFF_LOOP: {cause: NotPlacedCause; why: string} = {
  cause: 'handoffLoop',
  why: 'its session is in a handoff loop that the chain fold could not place under any chain head',
};

function timeOf(iso: null | string): number {
  if (iso == null) return Number.NEGATIVE_INFINITY;
  const at = Date.parse(iso);
  return Number.isNaN(at) ? Number.NEGATIVE_INFINITY : at;
}

/** A group of the fold, as this file places it. */
type Placement =
  | {
      group: {
        head: UnitSessionInput;
        members: UnitSessionInput[];
        outside: string[];
      };
      key: string;
      kind: 'chain' | 'session';
      type: 'unit';
    }
  | {
      cause: NotPlacedCause;
      members: UnitSessionInput[];
      type: 'none';
      why: string;
    };

/** One bead as one session holds it. */
interface Occurrence {
  placement: Placement;
  question: UnitQuestionInput;
  session: UnitSessionInput;
  state: ListedState;
}

function listedOf(occurrence: Occurrence): ListedQuestion {
  const {question, session, state} = occurrence;
  return {
    beadId: question.id,
    blocking: verdictOf(question),
    id: shownIdOf(question),
    priority: question.priority,
    requestIds: requestIdsOfLabels(question.labels),
    sessionBeadId: session.beadId,
    sessionId: session.sessionId,
    state,
    title: question.title,
  };
}

/**
 * Where a bead goes, among the sessions that hold it. First a unit whose head
 * holds it, the head with the newer activity (strictly; else the first in the
 * load's order), as `rankedQuestions` lists a carried question once; then the
 * first unit with any member holding it (an earlier session, J3 a); else the
 * first not-placed group that holds it.
 */
function chooseOccurrence(occurrences: readonly Occurrence[]): Occurrence {
  let chosen: Occurrence | null = null;
  for (const occurrence of occurrences) {
    const {placement} = occurrence;
    if (
      placement.type !== 'unit' ||
      placement.group.head !== occurrence.session
    ) {
      continue;
    }
    if (
      chosen == null ||
      timeOf(occurrence.session.lastActivityAt) >
        timeOf(chosen.session.lastActivityAt)
    ) {
      chosen = occurrence;
    }
  }
  if (chosen != null) return chosen;
  const inUnit = occurrences.find(
    (occurrence) => occurrence.placement.type === 'unit',
  );
  if (inUnit != null) return inUnit;
  const [first] = occurrences;
  // Every bead has at least one occurrence: it was read from one.
  if (first == null) throw new Error('a bead with no occurrence');
  return first;
}

function byBlockingFirst(a: UnitQuestion, b: UnitQuestion): number {
  const rank = (question: UnitQuestion): number =>
    question.blocking == null
      ? 2
      : question.blocking.group === 'blocking'
        ? 0
        : 1;
  return rank(a) - rank(b);
}

/**
 * Every unit of one load, the questions in no unit, and the counts.
 *
 * `chainKeyOf` names the chain key of an unfinished chain by its head's
 * session id (the triage CLI's `chains[].key`), and null for any other head:
 * the fold here is the same `chainGroups` over the same rows, so its groups
 * are the chains the caller listed.
 */
export function blockingUnits(input: {
  chainKeyOf: (headSessionId: string) => null | string;
  index: IndexRead;
  sessions: readonly UnitSessionInput[];
}): BlockingUnits {
  const {groups, unplaced} = chainGroups(input.sessions, (session) => session);
  const placements: Placement[] = groups.map((group): Placement => {
    const {head} = group;
    if (!isUnfinishedHeadOf({labels: head.labels, section: head.section})) {
      return {...notPlacedCauseOf(head), members: group.members, type: 'none'};
    }
    const chainKey = input.chainKeyOf(head.sessionId);
    return chainKey == null
      ? {
          group,
          key: head.beadId ?? head.sessionId,
          kind: 'session',
          type: 'unit',
        }
      : {group, key: chainKey, kind: 'chain', type: 'unit'};
  });
  for (const session of unplaced) {
    placements.push({...HANDOFF_LOOP, members: [session], type: 'none'});
  }

  // Every listed-state question, by bead, in the load's order.
  const occurrences = new Map<string, Occurrence[]>();
  const sessionsNotRead: SessionNotRead[] = [];
  for (const placement of placements) {
    const members =
      placement.type === 'unit' ? placement.group.members : placement.members;
    for (const session of members) {
      if (session.model == null) {
        if (session.tracked) {
          sessionsNotRead.push({
            reason: memberProblems(session).join('; '),
            sessionBeadId: session.beadId,
            sessionId: session.sessionId,
            unitKey: placement.type === 'unit' ? placement.key : null,
          });
        }
        continue;
      }
      for (const question of session.model.questions) {
        const state = questionStateOf(question);
        if (!isListedState(state)) continue;
        const list = occurrences.get(question.id) ?? [];
        list.push({placement, question, session, state});
        occurrences.set(question.id, list);
      }
    }
  }

  const unitQuestions = new Map<Placement, UnitQuestion[]>();
  const placedIn = new Map<string, Placement>();
  const notPlaced: NotPlacedQuestion[] = [];
  for (const [beadId, list] of occurrences) {
    const chosen = chooseOccurrence(list);
    const {placement} = chosen;
    if (placement.type === 'unit') {
      const listed = unitQuestions.get(placement) ?? [];
      listed.push({
        ...listedOf(chosen),
        leftOnEarlierSession: chosen.session !== placement.group.head,
      });
      unitQuestions.set(placement, listed);
      placedIn.set(beadId, placement);
    } else {
      notPlaced.push({
        ...listedOf(chosen),
        cause: placement.cause,
        why: placement.why,
      });
    }
  }

  const indexChecked = indexCheck(input.index);
  const units = placements.flatMap((placement): BlockingUnit[] => {
    if (placement.type !== 'unit') return [];
    const {head, members, outside} = placement.group;
    const questions = [...(unitQuestions.get(placement) ?? [])].sort(
      byBlockingFirst,
    );
    const placedElsewhere = new Set(
      [...placedIn].flatMap(([beadId, where]) =>
        where !== placement ? [beadId] : [],
      ),
    );
    const checks = [
      indexChecked,
      memberCheck(members),
      pickupCheck(head),
      outsideCheck(outside),
      countCheck({listed: questions, members, placedElsewhere}),
    ];
    const count = (group: BlockingGroup): number =>
      questions.filter((question) => question.blocking?.group === group).length;
    return [
      {
        checks,
        counts: {
          blocking: count('blocking'),
          defaultCannotBeTaken: count('defaultCannotBeTaken'),
          questions: questions.length,
        },
        head: {sessionBeadId: head.beadId, sessionId: head.sessionId},
        key: placement.key,
        kind: placement.kind,
        memberSessionIds: members.map((member) => member.sessionId),
        questions,
        whole: checks.every((check) => check.ok),
      },
    ];
  });

  const inLoad = occurrences.size;
  const placed = units.reduce((sum, unit) => sum + unit.questions.length, 0);
  const placedIds = new Set(
    units.flatMap((unit) => unit.questions.map((question) => question.beadId)),
  );
  const both = notPlaced.filter((question) => placedIds.has(question.beadId));
  const balanced = placed + notPlaced.length === inLoad && both.length === 0;
  return {
    accounting: balanced
      ? {ok: true}
      : {
          ok: false,
          reason: `a bug: ${inLoad} questions were read, ${placed} placed in a unit and ${notPlaced.length} in no unit${both.length > 0 ? `, ${plural(both.length, 'of them', 'of them')} in both` : ''}`,
        },
    counts: {inLoad, notPlaced: notPlaced.length, placed},
    notPlaced,
    sessionsNotRead,
    units,
  };
}
