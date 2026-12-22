/**
 * The DASHBOARD CARD of one session (epic home-base-j8q3e.1 design D2, D3, D4,
 * D5; built by home-base-j8q3e.1.1). It answers Justin's three questions
 * without him opening the session (his words, 2026-10-15, in home-base-vzwbj
 * under THE REQUEST IS THE UNIT): what was I working on (You asked), where is
 * it now (Where it is), and what do I need to do to land it (You need to).
 *
 * TWO PURE FUNCTIONS, NOTHING ELSE COMPUTES:
 *  - `deriveAction` is D3: ONE "You need to" line per session, first matching
 *    rule wins, rules 1 to 10. It reads the session model and the status
 *    `deriveStatus` already derived; it never changes that status (v4 D2,
 *    home-base-vzwbj.4) — it only adds the action and, through `sectionFor`,
 *    the section (D5).
 *  - `buildCard` is D2: the card's fields, as data. The inbox renders it as
 *    markdown (piped) or ANSI (TTY), and `thread inbox --json` emits it whole,
 *    so the TUI (child .3) reads the same model (D1).
 *
 * CRITICAL RULE 7. A fact that could not be measured never yields a
 * reassuring line: an unknown status is rule 10 ("Check it by hand: <why>"),
 * and so is a session the inbox could not load at all (`unreadableAction`).
 * A count that could not be taken is said as unknown, never as 0.
 */

import type {FocusCommand} from './focus-command';
import type {InputDraft} from './input-drafts';
import type {LiveSurface, PaneLookup, PaneNames} from './pane-join';
import type {RequestStateLine} from './request-state';
import type {MergeState, SessionModel} from './session-model';
import type {SessionStatus, StatusCounts} from './session-status';
import type {TreeIssue} from './session-tree';

import {sdkRun} from '../sdk-invocation';
import {ARCHIVED_PREFIX, oneLine, parseAsk} from './ask-format';
import {sortAsks} from './ask-render';
import {exportBehindWords} from './export-behind';
import {
  continuedByOf,
  continuesOf,
  HANDOFF_DEFERRED_WORDS,
  handoffRefusalOf,
  handoffStopLine,
  handoffStopOf,
} from './handoff-view';
import {
  paneNamesBySurfaceId,
  SHARED_PANE_REASON,
  SHARED_TTY_REASON,
} from './pane-join';
import {FIRST_MESSAGE_CUT, firstLineOf, tildeText} from './part-one';
import {popUpWords} from './pop-up';
import {landingActionText, landingStages} from './request-state';
import {
  CONTINUED_BY_LABEL_PREFIX,
  CONTINUES_LABEL_PREFIX,
} from './session-bead';
import {firstUserLine} from './session-model';
import {NO_MARKS, type SessionMarks, sessionMarksOf} from './session-name';
import {
  isOpen,
  openQuestions,
  stageReached,
  statusCounts,
} from './session-status';

// ---------------------------------------------------------------------------
// Sections (D5)
// ---------------------------------------------------------------------------

export type InboxSection =
  | 'answered'
  | 'archived'
  | 'checkByHand'
  | 'done'
  | 'doneQuestions'
  | 'handedOff'
  | 'needsYou'
  | 'notTracked'
  | 'stoppedOpen'
  | 'toLand'
  | 'unsentDraft'
  | 'working';

/**
 * D5's sections, in the `--by-status` order. `checkByHand` (D3 rule 10) is NOT
 * in D5's list: D5 names no section for an unknown status, and putting it under
 * "Stopped with work open" would claim work is open when nothing is known — a
 * deviation recorded on home-base-j8q3e.1.1. "❔ Not tracked" is D6
 * (home-base-j8q3e.1.2): every session with no session bead, whatever its
 * facts say, so it never claims a status it cannot know.
 */
export const INBOX_SECTIONS: readonly {
  emoji: string;
  key: InboxSection;
  onlyWithAll: boolean;
  title: string;
}[] = [
  // D-DRAFTS (epic home-base-yukaf, home-base-yukaf.4): text Justin typed
  // into the input box and never sent comes before everything else. Justin,
  // 2026-10-17: "that's like probably a session or a thread to kind of
  // surface to like highlight right to the top".
  {
    emoji: '✍️',
    key: 'unsentDraft',
    onlyWithAll: false,
    title: 'Unsent text in the input box',
  },
  {emoji: '🛑', key: 'needsYou', onlyWithAll: false, title: 'Needs you'},
  {emoji: '🛬', key: 'toLand', onlyWithAll: false, title: 'To land'},
  {
    emoji: '⚠️',
    key: 'stoppedOpen',
    onlyWithAll: false,
    title: 'Stopped with work open',
  },
  {emoji: '❔', key: 'checkByHand', onlyWithAll: false, title: 'Check by hand'},
  {emoji: '🏃', key: 'working', onlyWithAll: false, title: 'Working'},
  {
    emoji: '🤝',
    key: 'handedOff',
    onlyWithAll: false,
    title: 'Handed off or past wind-down notice',
  },
  {emoji: '💬', key: 'answered', onlyWithAll: false, title: 'Answered'},
  // home-base-vzwbj.4.16 G4: a Done session with an open P1 or P2 question
  // stays in the default view — he has something to decide, optionally.
  {
    emoji: '✅',
    key: 'doneQuestions',
    onlyWithAll: false,
    title: 'Done, with questions for you',
  },
  {emoji: '❔', key: 'notTracked', onlyWithAll: false, title: 'Not tracked'},
  {emoji: '✅', key: 'done', onlyWithAll: true, title: 'Done'},
  {emoji: '🗄️', key: 'archived', onlyWithAll: true, title: 'Archived'},
];

export function sectionInfo(
  key: InboxSection,
): (typeof INBOX_SECTIONS)[number] {
  const found = INBOX_SECTIONS.find((section) => section.key === key);
  if (found == null) throw new Error(`no inbox section ${key}`);
  return found;
}

// ---------------------------------------------------------------------------
// D3: the "You need to" line
// ---------------------------------------------------------------------------

/** D3's rule numbers; the JSON record carries the one that fired. */
export type ActionRule = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10;

export interface ActionLine {
  /** A command to copy, printed after the text; null when the text is all. */
  command: string | null;
  rule: ActionRule;
  /** The words, as D3 gives them (the player's small changes are reported). */
  text: string;
}

/**
 * A card's "You need to" line. A tracked session's is always a D3 rule; an
 * untracked session's (D6, home-base-j8q3e.1.2) is rule 2, 4, 6 or 10 when one
 * applies, else D6's own "Read Claude's last reply", which is no D3 rule
 * (`rule: null`).
 */
export interface CardAction {
  command: string | null;
  rule: ActionRule | null;
  text: string;
}

/** D3 rule 2's words; F10: helper agents in flight say so. */
export function workingText(helpers: number): string {
  return helpers > 0
    ? "Nothing yet. Claude's helper agents are still working."
    : 'Nothing yet. Claude is working.';
}

/**
 * D3 rule 7: the first landing stage that a CLOSED request has not reached,
 * taken over every closed request (the least-landed one decides), with that
 * request. D4 (amended 2026-10-15): only a request with at least one stage of
 * its ladder marked counts — a closed request with none (an investigation,
 * say) is not a build and is never nagged. Null when the ladder has no
 * landing stages, or no closed request with a stage is short of the last one.
 */
export function unlandedStage(
  model: Pick<SessionModel, 'beads' | 'stages'>,
): {request: TreeIssue; stage: string} | null {
  const ladder = model.stages;
  const landing = landingStages(ladder);
  if (landing.length === 0) return null;
  const firstLanding = ladder.length - landing.length;
  let least: {index: number; request: TreeIssue} | null = null;
  for (const node of model.beads.requests) {
    if (isOpen(node.request)) continue;
    const reached = stageReached(node.request.labels, model.stages);
    if (reached == null) continue;
    const reachedIndex = ladder.indexOf(reached.reached);
    const next = Math.max(reachedIndex + 1, firstLanding);
    if (next >= ladder.length) continue;
    if (least == null || next < least.index) {
      least = {index: next, request: node.request};
    }
  }
  if (least == null) return null;
  const stage = ladder[least.index];
  return stage == null ? null : {request: least.request, stage};
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** A session bead's notes say `thread handoff` ran (session-marks appendNote). */
export function hasHandoffNote(notes: string | null): boolean {
  return notes != null && /^- [^\n]*: handed off(?: —|$)/mu.test(notes);
}

/**
 * Rule 5's words about questions (home-base-tg45h): rule 5 means no P0 is
 * open, but optional questions may be. "No question for you" is said only
 * when none is open; otherwise the count, so the line stays true. On
 * 2026-10-19 it said "no question for you" beside 11 open questions. Counted
 * as the card's own "Optional" line counts them (`optionalLine`: P1–P4).
 */
function noBlockingQuestionWords(
  counts: Pick<StatusCounts, 'fyi' | 'optional'>,
): string {
  const count = counts.optional + counts.fyi;
  return count === 0
    ? 'no question for you'
    : `nothing that needs your answer first (${plural(count, 'optional question', 'optional questions')})`;
}

/** Rule 5's words when no request was filed: what work Claude left. */
function workWithoutRequest(model: SessionModel): string[] {
  const parts: string[] = [];
  const commits = model.git.commits;
  if (commits.ok && commits.value.count > 0) {
    parts.push(plural(commits.value.count, 'commit', 'commits'));
  }
  if (
    commits.ok &&
    commits.value.source === 'transcript' &&
    commits.value.unmatchedCalls.length > 0
  ) {
    parts.push('commits made in another checkout');
  }
  const uncommitted = model.git.uncommitted;
  if (uncommitted.ok && uncommitted.value.length > 0) {
    parts.push(
      plural(uncommitted.value.length, 'uncommitted file', 'uncommitted files'),
    );
  }
  return parts;
}

/**
 * The checkout's git facts a card reads: every measurement of GitMeasurements
 * except the session's own commits, so an untracked session's checkout
 * (home-base-j8q3e.1.2) feeds the same words as a tracked one's.
 */
export type CardGitInput = Pick<
  SessionModel['git'],
  | 'aheadOfDefault'
  | 'branch'
  | 'defaultBranch'
  | 'localDefaultBehind'
  | 'merged'
  | 'uncommitted'
  | 'unpushed'
>;

/** D3 rule 6's words: what landing the work takes. */
export function landItText(
  git: CardGitInput,
  landing: {notMerged: boolean; uncommitted: number},
): string {
  const branch = git.branch.ok ? git.branch.value : 'its branch';
  const target = git.defaultBranch.ok
    ? git.defaultBranch.value
    : 'the default branch';
  const files = plural(
    landing.uncommitted,
    'uncommitted file',
    'uncommitted files',
  );
  const ahead = git.aheadOfDefault.ok
    ? ` (${plural(git.aheadOfDefault.value, 'commit', 'commits')})`
    : '';
  if (landing.notMerged && landing.uncommitted > 0) {
    return `Land it: commit the ${files} on ${branch}, then merge it into ${target}${ahead}`;
  }
  if (landing.notMerged)
    return `Land it: merge ${branch} into ${target}${ahead}`;
  return `Land it: commit the ${files} on ${branch}`;
}

export interface ActionInput {
  model: SessionModel;
  status: SessionStatus;
  /**
   * The successor's Claude session id (`continued-by:` resolved through the
   * sessions index); null when no successor is known or it has no index line.
   */
  successorSessionId: string | null;
}

/**
 * D3: the ONE thing Justin does, first matching rule wins. Pure: the same
 * model, status and successor give the same line.
 */
export function deriveAction(input: ActionInput): ActionLine {
  const {model, status, successorSessionId} = input;
  const showCommand = sdkRun(`thread show ${model.sessionBeadId}`);
  switch (status.kind) {
    // Rule 1: an open P0. The first (P0s keep their filing order), and how
    // many more; "Do:" for a --do ask, which is his to carry out.
    case 'waiting': {
      // home-base-5igc3.123.1 A5: a pop-up in its tab is answered there.
      if (status.popUp != null) {
        return {
          command: showCommand,
          rule: 1,
          text: `Answer ${popUpWords(status.popUp, new Date())}`,
        };
      }
      const blocking = sortAsks(
        openQuestions(model).filter((question) => question.priority === 0),
      );
      const [first] = blocking;
      const parsed = first == null ? null : parseAsk(first.description);
      const verb =
        parsed?.ok === true && parsed.ask.form === 'do' ? 'Do' : 'Answer';
      const more =
        blocking.length > 1 ? ` (and ${blocking.length - 1} more)` : '';
      return {
        command: sdkRun(`thread answer ${model.sessionBeadId}`),
        rule: 1,
        text:
          first == null
            ? `Answer the ${plural(status.openP0, 'blocking question', 'blocking questions')}`
            : `${verb}: ${oneLine(first.title)}${more}`,
      };
    }
    case 'working':
      return {command: null, rule: 2, text: workingText(status.helpers)};
    case 'handedOff':
      return successorSessionId != null
        ? {
            command: `claude --resume ${successorSessionId}`,
            rule: 3,
            text: 'Continue in the next session:',
          }
        : {
            command: showCommand,
            rule: 3,
            text: "Continue in a new session. Claude's handoff is in its last message:",
          };
    case 'outOfContext':
      // A successor already exists only when a new session ran `thread
      // request --continues` without the old one being labelled handed off.
      if (successorSessionId != null) {
        return {
          command: `claude --resume ${successorSessionId}`,
          rule: 4,
          text: 'Continue in the next session:',
        };
      }
      return hasHandoffNote(model.beads.session?.notes ?? null)
        ? {
            command: showCommand,
            rule: 4,
            text: "Start a fresh session from its handoff. The handoff is in Claude's last message:",
          }
        : {
            command: null,
            rule: 4,
            text: 'Resume it and ask Claude for a handoff.',
          };
    case 'openWork': {
      const questions = noBlockingQuestionWords(statusCounts(model));
      const requests = model.beads.requests.map((node) => node.request);
      if (requests.length > 0) {
        const open = requests.filter(isOpen).length;
        return {
          command: null,
          rule: 5,
          text: `Claude stopped with ${open} of ${plural(requests.length, 'request', 'requests')} unfinished and ${questions}. Resume it and say continue.`,
        };
      }
      const work = workWithoutRequest(model);
      return {
        command: null,
        rule: 5,
        text:
          work.length > 0
            ? `Claude stopped with ${work.join(' and ')}, no request filed, and ${questions}. Resume it and say continue.`
            : `Claude stopped before answering your last message, and has ${questions}. Resume it and say continue.`,
      };
    }
    case 'doneUnmerged':
      return {
        command: null,
        rule: 6,
        text: landItText(model.git, {
          notMerged: status.notMerged,
          uncommitted: status.uncommitted,
        }),
      };
    case 'done': {
      // Rule 7 is for the requests' own done; Justin's `thread done` /
      // `thread archive` is his decision and is not second-guessed.
      if (status.by === 'requests') {
        const unlanded = unlandedStage(model);
        if (unlanded != null) {
          return {
            command: sdkRun(
              `thread stage ${unlanded.request.id} ${unlanded.stage} --session ${model.sessionId}`,
            ),
            rule: 7,
            text: landingActionText(unlanded.stage),
          };
        }
      }
      return {command: null, rule: 9, text: 'Nothing. You can close its pane.'};
    }
    case 'answered':
      return {
        command: showCommand,
        rule: 8,
        text: 'Nothing. Read the answer if you have not:',
      };
    case 'unknown':
      return {
        command: null,
        rule: 10,
        text: `Check it by hand: ${tildeText(status.reasons.join('; '))}`,
      };
    case 'exportBehind':
      return {
        command: null,
        rule: 10,
        text: `Nothing yet: ${tildeText(exportBehindWords(status.behind))}.`,
      };
  }
}

/** Rule 10 for a session the inbox could not load at all. */
export function unreadableAction(detail: string): ActionLine {
  return {
    command: null,
    rule: 10,
    text: `Check it by hand: ${tildeText(detail)}`,
  };
}

/** D5: the section a card goes in, from the rule that fired. */
export function sectionFor(
  rule: ActionRule,
  status: SessionStatus | null,
  counts: Pick<StatusCounts, 'optionalByPriority'> | null,
): InboxSection {
  switch (rule) {
    case 1:
      return 'needsYou';
    case 2:
      return 'working';
    case 3:
    case 4:
      return 'handedOff';
    case 5:
      return 'stoppedOpen';
    case 6:
    case 7:
      return 'toLand';
    case 8:
      return 'answered';
    case 10:
      return 'checkByHand';
    case 9:
      if (
        status?.kind === 'done' &&
        status.by === 'justin' &&
        status.reason?.startsWith(ARCHIVED_PREFIX) === true
      ) {
        return 'archived';
      }
      return counts != null &&
        counts.optionalByPriority.p1 + counts.optionalByPriority.p2 > 0
        ? 'doneQuestions'
        : 'done';
  }
}

// ---------------------------------------------------------------------------
// D2: the card
// ---------------------------------------------------------------------------

/** D2: "At most 5, then 'and N more'". */
export const CARD_REQUESTS_SHOWN = 5;

/** D2 "Optional": the open P1–P4 questions, with the command that answers them. */
export interface OptionalLine {
  command: string;
  count: number;
  text: string;
}

/**
 * D2 "Optional", or null when no P1–P4 question is open. Shared with status
 * report Part 1 (home-base-j8q3e.1.7.2), so the card and Part 1 say the same.
 */
export function optionalLine(
  counts: Pick<StatusCounts, 'fyi' | 'optional'>,
  sessionBeadId: string,
): OptionalLine | null {
  const count = counts.optional + counts.fyi;
  if (count === 0) return null;
  return {
    command: sdkRun(`thread answer ${sessionBeadId}`),
    count,
    text: `${plural(count, 'optional question', 'optional questions')}; ${count === 1 ? 'its default applies if you skip it' : 'their defaults apply if you skip them'}. To answer:`,
  };
}

export interface CardRequest {
  /** ✅ closed · 🛑 open with an open P0 linked to it · 🔲 open. */
  icon: string;
  id: string;
  /** The rung after `stage`; null when `stage` is null or the last rung. */
  nextStage: string | null;
  /** The highest ladder stage its labels reach; null when none is marked. */
  stage: string | null;
  state: 'blocked' | 'closed' | 'open';
  /**
   * home-base-l2ejg.5 (D7): where the request is now and what comes next,
   * computed by request-state.ts; null when the card's caller computed none.
   * Printed through part-one.ts `requestStateText`, which adds the age.
   */
  stateLine: RequestStateLine | null;
  title: string;
}

export type YouAsked =
  /** Every request, oldest first; the printed card shows the first five. */
  | {kind: 'requests'; requests: CardRequest[]}
  /** No request filed: his first message, one line; null = none captured. */
  | {firstMessage: string | null; kind: 'noRequest'}
  /**
   * D6 (home-base-j8q3e.1.2): a session with no session bead has no requests
   * to read, only his first message (one line; null = none captured).
   */
  | {firstMessage: string | null; kind: 'untracked'}
  /**
   * The requests could not be read, so neither a list nor "none" is claimed;
   * his first message still says what the session was for (null = none).
   */
  | {firstMessage: string | null; kind: 'unknown'; reason: string};

/** One labelled git fact under "Where it is" (D2: only those that matter). */
export interface CardFact {
  label: string;
  value: string;
}

/**
 * F1 (home-base-yukaf.14): the second "You need to" line of a session that
 * has unsent text, kept beside the session's own action (an open P0 stays
 * "Answer: …"), and the section it is counted in besides ✍️.
 */
export interface UnsentLine {
  /** The section the session is in without its draft; it is counted there too. */
  beneath: InboxSection;
  command: string | null;
  text: string;
}

export interface SessionCard {
  action: CardAction;
  /** "3 hours ago"; null when nothing dates the last activity. */
  age: string | null;
  /** The status emoji the card's heading starts with. */
  emoji: string;
  /** Branch / Uncommitted / Unpushed / Checkout / Could not read. */
  facts: CardFact[];
  /**
   * home-base-idnon: the mayor mark and handoff number the heading shows
   * through sessionDisplayName. The inbox passes them with the number walked
   * when the bead has no label for it (handoff-marks.ts); otherwise from the
   * labels alone, as the tab title. None for an untracked or unloaded session.
   */
  marks: SessionMarks;
  /** The open P1–P4 questions (D2 "Optional"), or null when there are none. */
  optional: OptionalLine | null;
  /**
   * The command that selects its cmux pane (`paneCommandOf`): the live one,
   * else, when the live lookup failed, the one recorded at session start;
   * null when neither. The threads TUI runs it on `o`.
   */
  pane: string | null;
  /** D7 (home-base-j8q3e.7): what the card's Pane line says. */
  paneFact: PaneFact;
  /**
   * home-base-9fp8c.1 B: the live pane's workspace name and tab title as cmux
   * shows them (`paneNamesOf`). Every card builder sets it; null when the pane
   * is not live or not known. Absent: a card built by hand (tests).
   */
  paneNames?: PaneNames | null;
  /**
   * home-base-j2k6m: why the questions this card counts may be fewer than the
   * session has, while its handoff pickup carries them over
   * (`pickupQuestionsWords`). Every card builder sets it; null when the list is
   * whole or the session has none. Absent: a card built by hand (tests).
   */
  questionsIncomplete?: null | string;
  repo: string | null;
  /**
   * The tag the heading's "[TAG] <title>" starts with, resolved from this
   * session's own checkout (home-base-bomy5.7.1). `repo` stays the folder name.
   */
  repoTag: string | null;
  resume: string;
  section: InboxSection;
  sectionEmoji: string;
  sectionTitle: string;
  /** The derived status in words ("Where it is"). */
  status: string;
  title: string;
  /** F1: unsent text in the session's input box, or null when there is none. */
  unsent: UnsentLine | null;
  youAsked: YouAsked;
}

/** The compact git facts of the JSON record; null for an unloaded session. */
export interface CardGit {
  aheadOfDefault: SessionModel['git']['aheadOfDefault'];
  branch: SessionModel['git']['branch'];
  defaultBranch: SessionModel['git']['defaultBranch'];
  localDefaultBehind: SessionModel['git']['localDefaultBehind'];
  merged: SessionModel['git']['merged'];
  uncommitted: {ok: false; reason: string} | {ok: true; value: number};
  unpushed: SessionModel['git']['unpushed'];
}

export function cardGit(git: CardGitInput): CardGit {
  return {
    aheadOfDefault: git.aheadOfDefault,
    branch: git.branch,
    defaultBranch: git.defaultBranch,
    localDefaultBehind: git.localDefaultBehind,
    merged: git.merged,
    uncommitted: git.uncommitted.ok
      ? {ok: true, value: git.uncommitted.value.length}
      : {ok: false, reason: git.uncommitted.reason},
    unpushed: git.unpushed,
  };
}

/** "Where it is": the derived status in words, short — the facts say the rest. */
export function whereWords(status: SessionStatus, now?: Date): string {
  switch (status.kind) {
    case 'waiting':
      // home-base-5igc3.123.1 A5: the pop-up in its tab first, then the list.
      return status.popUp == null
        ? `🛑 Waiting on you (${plural(status.openP0, 'blocking question', 'blocking questions')})`
        : `🛑 Waiting on you: ${popUpWords(status.popUp, now ?? new Date())}${status.openP0 > 0 ? ` (and ${plural(status.openP0, 'blocking question', 'blocking questions')})` : ''}`;
    case 'working':
      return '🏃 Working';
    case 'handedOff':
      return status.notPickedUp === true
        ? '🤝 Handed off, not picked up'
        : '🤝 Handed off';
    case 'outOfContext':
      return '🧯 Past wind-down notice';
    case 'done':
      if (status.by === 'requests') return '✅ Done';
      if (status.reason?.startsWith(ARCHIVED_PREFIX) === true) {
        return `✅ Archived by you (${status.reason.slice(ARCHIVED_PREFIX.length)})`;
      }
      return '✅ Done (you marked it done)';
    case 'doneUnmerged':
      return '🔀 Done, not merged: every request is closed, but the work is not landed';
    case 'answered':
      return '💬 Answered';
    case 'exportBehind':
      return `⏳ Export behind: ${tildeText(exportBehindWords(status.behind))}`;
    case 'unknown':
      return '❔ Unknown';
    case 'openWork':
      return '⚠️ Open work, no blocker';
  }
}

const CHECKOUT_UNREADABLE = 'checkout unreadable:';

function unknownBecause(reason: string): string {
  return `unknown (${tildeText(reason)})`;
}

function branchFact(git: CardGitInput): CardFact | null {
  if (!git.branch.ok)
    return {label: 'Branch', value: unknownBecause(git.branch.reason)};
  const name = git.branch.value === 'HEAD' ? 'detached HEAD' : git.branch.value;
  const target = git.defaultBranch.ok
    ? git.defaultBranch.value
    : 'the default branch';
  const merged = git.merged;
  if (!merged.ok) {
    return {
      label: 'Branch',
      value: `${name}, whether it is merged into ${target} is unknown (${tildeText(merged.reason)})`,
    };
  }
  const state: MergeState = merged.value;
  if (state === 'isDefault') return null;
  if (state === 'merged')
    return {label: 'Branch', value: `${name}, merged into ${target}`};
  if (state === 'onRemoteDefault') {
    return {
      label: 'Branch',
      value: `${name}, landed: all its commits are on origin/${target}`,
    };
  }
  const ahead = git.aheadOfDefault.ok
    ? plural(git.aheadOfDefault.value, 'commit', 'commits')
    : `commits not counted: ${tildeText(git.aheadOfDefault.reason)}`;
  return {
    label: 'Branch',
    value: `${name}, not merged into ${target} (${ahead})`,
  };
}

/**
 * home-base-p05kz.3 item 3: local main being behind origin is its own fact, not
 * a reason to land anything. Only where it bears on landing this branch: not on
 * the default branch itself, nor on a branch already merged into local main.
 */
function localDefaultFact(git: CardGitInput): CardFact | null {
  if (!git.merged.ok || !git.defaultBranch.ok) return null;
  if (
    git.merged.value !== 'notMerged' &&
    git.merged.value !== 'onRemoteDefault'
  ) {
    return null;
  }
  const label = `Local ${git.defaultBranch.value}`;
  const behind = git.localDefaultBehind;
  if (!behind.ok) {
    return {
      label,
      value: `how far it is behind origin is ${unknownBecause(behind.reason)}`,
    };
  }
  if (behind.value == null || behind.value.count === 0) return null;
  return {
    label,
    value: `${plural(behind.value.count, 'commit', 'commits')} behind ${behind.value.remote}`,
  };
}

/**
 * D2 "Where it is": only the git facts that matter, one per line. Shared by
 * the untracked cards (D6, home-base-j8q3e.1.2).
 */
export function gitFacts(git: CardGitInput): CardFact[] {
  if (!git.branch.ok && git.branch.reason.startsWith(CHECKOUT_UNREADABLE)) {
    return [
      {
        label: 'Checkout',
        value: `⚠️ ${tildeText(git.branch.reason.slice(CHECKOUT_UNREADABLE.length).trim())}`,
      },
    ];
  }
  const facts: CardFact[] = [];
  const branch = branchFact(git);
  if (branch != null) facts.push(branch);
  const localDefault = localDefaultFact(git);
  if (localDefault != null) facts.push(localDefault);
  if (!git.uncommitted.ok) {
    facts.push({
      label: 'Uncommitted',
      value: unknownBecause(git.uncommitted.reason),
    });
  } else if (git.uncommitted.value.length > 0) {
    facts.push({
      label: 'Uncommitted',
      value: plural(git.uncommitted.value.length, 'file', 'files'),
    });
  }
  // No Unpushed line (home-base-j8q3e.1.10 F4): unpushed commits belong to
  // the CHECKOUT, so a default branch ahead of origin put the same line on
  // every session in it, and pushing is not part of landing (v4 D2). Part 1
  // keeps it in its repo facts; the JSON keeps `git.unpushed`.
  return facts;
}

function youAskedOf(
  model: SessionModel,
  states: ReadonlyMap<string, RequestStateLine> | null,
): YouAsked {
  const {beads} = model;
  if (beads.requests.length === 0) {
    const first = firstUserLine(model.log);
    const firstMessage =
      first.ok && first.value != null
        ? firstLineOf(first.value.text, FIRST_MESSAGE_CUT)
        : null;
    // home-base-jm5kg.11.2: the export's silence is not "no request filed".
    if (model.exportBehind != null) {
      return {
        firstMessage,
        kind: 'unknown',
        reason: tildeText(exportBehindWords(model.exportBehind)),
      };
    }
    if (beads.problems.length > 0) {
      return {
        firstMessage,
        kind: 'unknown',
        reason: tildeText(beads.problems.join('; ')),
      };
    }
    return {firstMessage, kind: 'noRequest'};
  }
  const blocked = new Set(
    openQuestions(model)
      .filter((question) => question.priority === 0)
      .flatMap((question) =>
        beads.requests
          .filter((node) =>
            node.questions.some((linked) => linked.id === question.id),
          )
          .map((node) => node.request.id),
      ),
  );
  return {
    kind: 'requests',
    requests: beads.requests.map((node) => {
      const reached = stageReached(node.request.labels, model.stages);
      const open = isOpen(node.request);
      const state = !open
        ? 'closed'
        : blocked.has(node.request.id)
          ? 'blocked'
          : 'open';
      return {
        icon: state === 'closed' ? '✅' : state === 'blocked' ? '🛑' : '🔲',
        id: node.request.id,
        nextStage: reached?.next ?? null,
        stage: reached?.reached ?? null,
        state,
        stateLine: states?.get(node.request.id) ?? null,
        title: node.request.title,
      };
    }),
  };
}

// ---------------------------------------------------------------------------
// The Pane line (home-base-j8q3e.7 D7)
// ---------------------------------------------------------------------------

/** The pane a session bead recorded when it was filed (its cmux labels). */
export interface RecordedPane {
  surface: string | null;
  workspace: string | null;
}

/**
 * D7: where a session's cmux pane is. `live` and `none` come from the run's
 * live lookup (pane-join.ts); `unknown` is a lookup that failed, carrying the
 * pane a tracked session recorded at its start (never presented as live: the
 * labels are written once and go stale).
 */
export type PaneFact =
  | {kind: 'live'; surfaceId: string; workspaceId: string}
  | {kind: 'none'}
  | {kind: 'unknown'; reason: string; recorded: RecordedPane | null};

export function selectWorkspaceCommand(workspaceId: string): string {
  return `cmux select-workspace --workspace ${workspaceId}`;
}

/** D7: the session's pane fact from the run's lookup. */
export function paneFactOf(
  panes: PaneLookup,
  sessionId: string,
  recorded: RecordedPane | null,
): PaneFact {
  const known =
    recorded != null && (recorded.workspace != null || recorded.surface != null)
      ? recorded
      : null;
  if (!panes.ok) {
    return {kind: 'unknown', reason: panes.reason, recorded: known};
  }
  const live = panes.bySession.get(sessionId);
  if (live != null) {
    return {
      kind: 'live',
      surfaceId: live.surfaceId,
      workspaceId: live.workspaceId,
    };
  }
  // j8q3e.17 D3: "none" only when the status line could check too.
  const {failure, unknownSessions} = panes.statusLine;
  const why = failure ?? unknownSessions.get(sessionId) ?? null;
  if (why != null) {
    return {
      kind: 'unknown',
      // j8q3e.13 F8: a shared pane's reason says what the join found itself;
      // so does a shared tty's (home-base-9fp8c.1 A).
      reason:
        failure == null &&
        (why.startsWith(SHARED_PANE_REASON) ||
          why.startsWith(SHARED_TTY_REASON))
          ? why
          : `the pid/tty join found none, and the status line could not be checked: ${why}`,
      recorded: known,
    };
  }
  return {kind: 'none'};
}

/** One names map per lookup's surface list, so a run's cards share it. */
const namesBySurfaces = new WeakMap<
  readonly LiveSurface[],
  Map<string, PaneNames>
>();

/**
 * home-base-9fp8c.1 B: what cmux shows for the session's live pane, from the
 * tree read that placed it (`live.surfaces`); null when the pane is not live
 * or not known, or the lookup carries no tree (a test's lookup).
 */
export function paneNamesOf(
  panes: PaneLookup,
  sessionId: string,
): PaneNames | null {
  if (!panes.ok || panes.live == null) return null;
  const pane = panes.bySession.get(sessionId);
  if (pane == null) return null;
  const {surfaces} = panes.live;
  let names = namesBySurfaces.get(surfaces);
  if (names == null) {
    names = paneNamesBySurfaceId(surfaces);
    namesBySurfaces.set(surfaces, names);
  }
  return names.get(pane.surfaceId) ?? null;
}

/** home-base-9fp8c.1 B: one name, quoted verbatim, or why there is none. */
function quotedName(name: string | null): string {
  return name == null ? '(cmux shows none)' : `"${name}"`;
}

/**
 * home-base-9fp8c.1 B: the two lines under the Pane line, label and value,
 * so each renderer styles the label. A workspace name that another open
 * workspace also has says so.
 */
export function paneNameLines(
  names: PaneNames,
): {label: string; value: string}[] {
  const others = names.workspacesWithName;
  const shared =
    others != null && others > 1
      ? ` (${others} open workspaces have this name)`
      : '';
  return [
    {
      label: 'cmux workspace',
      value: `${quotedName(names.workspace)}${shared}`,
    },
    {label: 'cmux tab', value: quotedName(names.tab)},
  ];
}

/** j8q3e.17 D3: the Pane line for a session neither source placed. */
export const PANE_NONE_FOUND =
  'none found by the pid/tty join or the status line';

/**
 * The command that selects the pane, for `card.pane` (the threads TUI runs it
 * on `o`): the live one; when the lookup failed, the one recorded at session
 * start (what `card.pane` always was); null when there is neither, or the join
 * found no live pane.
 */
export function paneCommandOf(fact: PaneFact): string | null {
  if (fact.kind === 'live') return selectWorkspaceCommand(fact.workspaceId);
  if (fact.kind === 'unknown' && fact.recorded?.workspace != null) {
    return selectWorkspaceCommand(fact.recorded.workspace);
  }
  return null;
}

/**
 * home-base-zoaly D4: what an unknown Pane line says before the focus
 * command, which looks for the tab again when it runs.
 */
export const PANE_FOCUS_LOOKS_AGAIN = 'this looks again when you run it:';

/**
 * D7's words for the Pane line, in three parts so a renderer can style the
 * command: `before`, the command (or null), `after`.
 *
 * home-base-zoaly D4: the command is `focus`, the `thread focus` command of
 * the session (focus-command.ts), as in part-one.ts's Pane line. It finds the
 * chain's newest session's own tab when it runs, where `cmux select-workspace`
 * opened whatever tab of the workspace was selected (home-base-9fp8c.9).
 *  - live: the focus command.
 *  - unknown: the reason, then the focus command. It replaces the workspace
 *    recorded at session start, which goes stale.
 *  - none: unchanged, no command.
 * `card.pane` (paneCommandOf) and the JSON keep `select-workspace`: the
 * threads TUI and the Triage app parse that exact form (F6).
 *
 * `summaryReason` (home-base-p05kz.3 item 5) is the lookup's failure when the
 * inbox's summary already printed it. A card with exactly that reason says
 * `unknown (see the summary)`, so a sandboxed run prints it once and not on
 * every card. Still unknown, never none. A reason of the card's own, such as
 * two sessions on one pane, keeps its words.
 */
export function paneLineParts(
  fact: PaneFact,
  focus: FocusCommand,
  summaryReason: string | null = null,
): {
  after: string;
  before: string;
  command: string | null;
} {
  const caveat = focus.caveat == null ? '' : ` (${tildeText(focus.caveat)})`;
  switch (fact.kind) {
    case 'live':
      return {after: caveat, before: '', command: focus.command};
    case 'none':
      return {
        after: '',
        before: PANE_NONE_FOUND,
        command: null,
      };
    case 'unknown': {
      const unknown = `unknown (${fact.reason === summaryReason ? 'see the summary' : tildeText(fact.reason)})`;
      return {
        after: caveat,
        before: `${unknown}; ${PANE_FOCUS_LOOKS_AGAIN} `,
        command: focus.command,
      };
    }
  }
}

/** A session bead the card can name as a predecessor or successor. */
export interface CardNeighbor {
  labels: readonly string[];
  title: string;
}

/** The card fact labels of the handoff chain (home-base-mbnjv.3, D9). */
export const CONTINUES_FACT_LABEL = 'Continues';
export const CONTINUED_BY_FACT_LABEL = 'Continued by';

/** How long the card's "handoff refused:" text may run before "…". */
export const CARD_REFUSAL_CHARS = 200;

/**
 * home-base-mbnjv.3 (D9): one neighbour in words. Its title and the state of
 * the link when its bead is known here; a link whose other half is missing is
 * said to be half-written, and one whose other bead was not read says so.
 */
export function neighborWords(input: {
  direction: 'continuedBy' | 'continues';
  neighborId: string;
  neighbors: ReadonlyMap<string, CardNeighbor> | null;
  selfId: string;
}): string {
  const {direction, neighborId, selfId} = input;
  const known = input.neighbors?.get(neighborId) ?? null;
  if (known == null) {
    return `${neighborId} (its session bead was not read here, so whether the link is complete is not checked)`;
  }
  const answer =
    direction === 'continues'
      ? `${CONTINUED_BY_LABEL_PREFIX}${selfId}`
      : `${CONTINUES_LABEL_PREFIX}${selfId}`;
  const titled = `"${tildeText(known.title)}" (${neighborId})`;
  return known.labels.includes(answer)
    ? titled
    : `${titled} ⚠️ half-written link: ${neighborId} has no ${answer}`;
}

/** The card's Continues / Continued by facts, from the session bead's labels. */
export function chainFacts(
  model: SessionModel,
  neighbors: ReadonlyMap<string, CardNeighbor> | null,
): CardFact[] {
  const session = model.beads.session;
  if (session == null) return [];
  const selfId = session.id;
  return [
    ...continuesOf(session.labels).map((neighborId) => ({
      label: CONTINUES_FACT_LABEL,
      value: neighborWords({
        direction: 'continues',
        neighborId,
        neighbors,
        selfId,
      }),
    })),
    ...continuedByOf(session.labels).map((neighborId) => ({
      label: CONTINUED_BY_FACT_LABEL,
      value: neighborWords({
        direction: 'continuedBy',
        neighborId,
        neighbors,
        selfId,
      }),
    })),
  ];
}

/**
 * home-base-mbnjv.3 (D2): "Where it is" with the newest "handoff refused:" or
 * "handoff deferred:" line after it, while the session has no successor, so a
 * session waiting to run its handoff again does not read as a plain Handed off
 * (home-base-89c8h.3). Once a successor is linked it is history, and `thread
 * show` still prints a refusal.
 *
 * home-base-dfilh.9 D2: a session that ran `thread handoff` and was refused or
 * deferred with no successor is no longer "Handed off" (D1), and gets
 * handoffStopLine instead of the raw note line: when, why, and that this
 * session is still the live one. A refusal label with no handoff run (a
 * subagent's refused call) keeps the raw line.
 */
export function statusWithRefusal(where: string, model: SessionModel): string {
  const session = model.beads.session;
  if (session == null) return where;
  const stop = handoffStopOf(session.labels, session.notes);
  if (stop == null) return where;
  const text =
    handoffStopLine(session.labels, session.notes) ??
    (stop.state === 'refused'
      ? handoffRefusalOf(session.labels, session.notes)
      : stop.reason == null
        ? `${HANDOFF_DEFERRED_WORDS} ${stop.detail}`
        : `${HANDOFF_DEFERRED_WORDS} ${stop.reason} — ${stop.detail}`);
  if (text == null) return where;
  const flat = tildeText(text.replace(/\s+/g, ' '));
  const cut =
    flat.length > CARD_REFUSAL_CHARS
      ? `${flat.slice(0, CARD_REFUSAL_CHARS).trimEnd()}…`
      : flat;
  return `${where}; ${cut}`;
}

export interface CardInput {
  action: ActionLine;
  age: string | null;
  counts: StatusCounts;
  /**
   * home-base-idnon: the marks, walked by the caller (walkedSessionMarks);
   * null or absent: from the session bead's labels alone.
   */
  marks?: SessionMarks | null;
  model: SessionModel;
  /**
   * Session beads by id, for naming this session's predecessor and successor
   * (the inbox passes every session it loaded); null or absent = none read.
   */
  neighbors?: ReadonlyMap<string, CardNeighbor> | null;
  /** The run's live pane lookup (j8q3e.7 D6). */
  panes: PaneLookup;
  /**
   * home-base-j2k6m: `pickupQuestionsWords` for this session's handoff
   * pickup; null or absent: its question list is whole.
   */
  questionsIncomplete?: null | string;
  /**
   * home-base-l2ejg.5: each request's state line by request id
   * (`requestStatesOf`, which follows the handoff chain); null or absent:
   * the card's requests carry none.
   */
  requestStates?: ReadonlyMap<string, RequestStateLine> | null;
  section: InboxSection;
  status: SessionStatus;
  title: string;
  /** What in the model could not be read (the inbox's `unreadable`), or null. */
  unreadable: string | null;
}

/** D2: a loaded session's card. */
export function buildCard(input: CardInput): SessionCard {
  const {action, counts, model, section, status} = input;
  const paneFact = paneFactOf(input.panes, model.sessionId, model.cmux);
  const where = whereWords(status);
  const facts = [
    ...chainFacts(model, input.neighbors ?? null),
    ...gitFacts(model.git),
  ];
  // Rule 10 already says what could not be read; any other line would hide it.
  if (input.unreadable != null && action.rule !== 10) {
    facts.push({label: 'Could not read', value: tildeText(input.unreadable)});
  }
  const info = sectionInfo(section);
  return {
    action,
    age: input.age,
    emoji: where.split(' ')[0] ?? '❔',
    facts,
    marks: input.marks ?? sessionMarksOf(model.beads.session?.labels ?? []),
    optional: optionalLine(counts, model.sessionBeadId),
    pane: paneCommandOf(paneFact),
    paneFact,
    paneNames: paneNamesOf(input.panes, model.sessionId),
    questionsIncomplete:
      input.questionsIncomplete == null
        ? null
        : tildeText(input.questionsIncomplete),
    repo: model.repo,
    repoTag: model.repoTag,
    resume: `claude --resume ${model.sessionId}`,
    section,
    sectionEmoji: info.emoji,
    sectionTitle: info.title,
    status: statusWithRefusal(where, model),
    title: input.title,
    unsent: null,
    youAsked: youAskedOf(model, input.requestStates ?? null),
  };
}

/** The card's "You typed, never sent" fact shows this much of the text, then "…". */
export const DRAFT_FACT_CHARS = 300;

/** The card fact's label (the renderers add the colon). */
export const DRAFT_FACT_LABEL = 'You typed, never sent';

/**
 * F23: added after the draft's text when it equals the session's newest
 * sent message (typed again, not sent).
 */
export const DRAFT_SENT_MATCH_NOTE = '(the same as your last sent message)';

/** The second "You need to" line of a card with unsent text (F1). */
export const DRAFT_ACTION_TEXT =
  'You have unsent text in that pane: open it and send or clear it:';

/**
 * D-DRAFTS (home-base-yukaf.4): a session with a live draft in the store goes
 * in the first section, its card leads with the text, and the one thing to do
 * is open its pane: the live one, else the one the draft was seen in.
 */
export function withInputDraft(
  card: SessionCard,
  draft: Pick<InputDraft, 'text' | 'workspaceId'> &
    Partial<Pick<InputDraft, 'sentMatch'>>,
): SessionCard {
  const info = sectionInfo('unsentDraft');
  const cut =
    draft.text.length > DRAFT_FACT_CHARS
      ? `${draft.text.slice(0, DRAFT_FACT_CHARS)}…`
      : draft.text;
  const text =
    draft.sentMatch === true ? `${cut} ${DRAFT_SENT_MATCH_NOTE}` : cut;
  // F1: the session's own action stays first ("Answer: <P0>" included); the
  // draft is a second line, and the session still counts in its own section.
  return {
    ...card,
    facts: [{label: DRAFT_FACT_LABEL, value: text}, ...card.facts],
    section: 'unsentDraft',
    sectionEmoji: info.emoji,
    sectionTitle: info.title,
    unsent: {
      beneath: card.section,
      command:
        card.pane ??
        (draft.workspaceId == null
          ? null
          : selectWorkspaceCommand(draft.workspaceId)),
      text: DRAFT_ACTION_TEXT,
    },
  };
}

/** D2 for a session the inbox could not load: what it knows, and rule 10. */
export function unreadableCard(input: {
  age: string | null;
  detail: string;
  /** The run's live pane lookup (j8q3e.7 D7: every card prints Pane). */
  panes: PaneLookup;
  repo: string | null;
  /** Resolved by the caller from the session's recorded checkout. */
  repoTag: string | null;
  sessionId: string;
  title: string;
}): SessionCard {
  const info = sectionInfo('checkByHand');
  const paneFact = paneFactOf(input.panes, input.sessionId, null);
  return {
    action: unreadableAction(input.detail),
    age: input.age,
    emoji: '❔',
    facts: [],
    marks: NO_MARKS,
    optional: null,
    pane: paneCommandOf(paneFact),
    paneFact,
    paneNames: paneNamesOf(input.panes, input.sessionId),
    questionsIncomplete: null,
    repo: input.repo,
    repoTag: input.repoTag,
    resume: `claude --resume ${input.sessionId}`,
    section: 'checkByHand',
    sectionEmoji: info.emoji,
    sectionTitle: info.title,
    status: '❔ Unknown (this session could not be loaded)',
    title: input.title,
    unsent: null,
    youAsked: {
      firstMessage: null,
      kind: 'unknown',
      reason: 'the session could not be loaded',
    },
  };
}
