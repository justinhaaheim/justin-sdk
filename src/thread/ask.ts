/**
 * `thread ask` — Claude files a question for Justin as a bead, at the moment
 * it needs the answer (status report v4, epic home-base-vzwbj.4 D1/D3; built
 * by home-base-vzwbj.4.2).
 *
 *   thread ask "<one-line question>" --priority <0-4> [--header "<≤12>"]
 *       [--context "<text>"]… [--option "<Label>: <why>"]… [--recommend <a|b|…>]
 *       [--default "<what I do if he never answers>"] [--to <bead id>]
 *       [--do | --approve] [--timeout <N>h|<N>d] [--anyway "<why>"]
 *       [--change <repo>:<branch|commit|range>]… [--pr <url>] [--document <file>]…
 *       [--no-change "<why>"]
 *
 * Creates ONE `question` bead (priority = the ask's, labels `ask` +
 * `sid:<session id>`) in the beads DB that holds the session bead, as a CHILD
 * OF THE SESSION BEAD (home-base-vzwbj.4.16 G1). The request it is for —
 * `--to`, else the session's only in-progress request — is a `to:` label
 * (`toLabel`), never a parent: br will not close a parent with open children,
 * and an optional question must never keep a request open. RETRACTED: the
 * question as a child of its request (epic D1 before 2026-10-12).
 * The structured fields go into the description in the grammar of
 * ask-format.ts. It does NOT block: the turn goes on (AskUserQuestion holds the
 * turn, which is the pane-sits-waiting pattern this replaces — D3).
 *
 * The P0–P4 calibration is the status-report rule's, unchanged (Justin,
 * 2026-10-11): P0 = the session stops without it, so it has NO default; P1–P3
 * need `--default`; P4 is FYI and may have none.
 *
 * Exit: 0 filed · 1 refused for a reason outside the ask (no session, knob
 * off, br failed) · 2 the ask itself is invalid (one-line reason), or a check
 * sent it back: the permission check (home-base-8etk4.1, off by default), the
 * try check (home-base-5igc3.139.1, off by default), or the change check
 * (home-base-5igc3.127.3, on by default).
 */

import type {OutputStyle} from '../cli-style';
import type {AboutVia} from './ask-about';
import type {ChangeRefusalCommands} from './ask-change-refusal';
import type {ChangeResolution, PullRequestReader} from './ask-changes-git';
import type {DocumentsWritten, DocumentToFile} from './ask-documents';
import type {AskDefault, AskFields, AskForm, AskOption} from './ask-format';
import type {PermissionAction} from './ask-permission-check';
import type {AboutSessionRender} from './ask-render';
import type {EnvLike} from './paths';
import type {reserveQuestionNumbers} from './question-counter';
import type {IdQuestion} from './question-ids';
import type {SessionBeadRepair} from './session-repair';
import type {FoundSession} from './session-select';

import {
  brCreate,
  brFailureMayHaveWritten,
  brList,
  brShow,
  brUpdate,
  describeBrFailed,
  findBeadsWorkspace,
} from '../beads/br';
import {outputStyle} from '../cli-style';
import {carriesChange, changeAskedFor} from './ask-change-check';
import {
  CHANGE_PLACEHOLDER,
  changeRefusalCommands,
  DOCUMENT_PLACEHOLDER,
  isNoChangePlaceholder,
  NO_CHANGE_PLACEHOLDER,
  noChangeContextLine,
  renderChangeRefusal,
} from './ask-change-refusal';
import {
  askChangesOf,
  changeContextLine,
  documentContextLine,
  handWrittenChangeProblem,
  isPullRequestUrl,
  pullRequestContextLine,
} from './ask-changes';
import {
  aboutSessionLabel,
  ASK_LABEL,
  ASKED_ANYWAY_LABEL,
  DEFAULT_JUDGED_LABEL,
  DEFAULT_TIMEOUT_HOURS,
  DEFAULT_WAITS_LABEL,
  HEADER_MAX,
  oneLine,
  optionIndex,
  optionLetter,
  P0_NO_DEFAULT,
  P4_NO_DEFAULT,
  parseOptionFlag,
  parseTimeoutFlag,
  priorityHasTimer,
  QUESTION_BEAD_TYPE,
  QUESTION_MAX,
  renderAskDescription,
  RISKY_DEFAULT_LABEL,
  RUN_APPROVAL_LABEL,
  RUN_MAX,
  runCommandProblem,
  TIMEOUT_MAX_HOURS,
  TIMEOUT_MIN_HOURS,
  timeoutLabel,
} from './ask-format';
import {permissionAskedFor} from './ask-permission-check';
import {
  ANYWAY_PLACEHOLDER,
  anywayContextLine,
  askAnywayCommand,
  isAnywayPlaceholder,
  renderPermissionRefusal,
} from './ask-permission-refusal';
import {priorityBadge, renderAsk} from './ask-render';
import {tryAskedFor} from './ask-try-check';
import {renderTryRefusal, tryAnywayContextLine} from './ask-try-refusal';
import {repeatedFlagsReason} from './flag-values';
import {nextQuestionIdLabel} from './question-id-assign';
import {shortIdText} from './question-ids';
import {readShownQuestionIds} from './question-ids-read';
import {
  REQUEST_LABEL,
  resolveSession,
  sidLabel,
  toLabelFor,
} from './session-bead';
import {repairMissingSessionBead, repairRefusalNote} from './session-repair';
import {sessionBeadsKnob, sessionIdFrom} from './session-select';

export interface AskInput {
  /**
   * home-base-zoaly D7: `--about <session>`, the other session this question
   * is about, as typed: a claude session id, a session bead id or a chain
   * name. Absent or null: none. Given twice: `repeatedFlags` holds `about`.
   */
  about?: null | string;
  /**
   * home-base-8etk4.1: `--anyway '<why>'`, why a question the permission check
   * would refuse is asked all the same, and the try check
   * (home-base-5igc3.139.1). Absent or null: not given. Empty is refused. It
   * changes nothing where neither check refuses the question.
   */
  anyway?: null | string;
  approve: boolean;
  /**
   * home-base-5igc3.127.1 (D-CHANGES C1): each `--change <spec>` as typed, a
   * change the question asks about. Absent: none.
   */
  changes?: readonly string[];
  context: readonly string[];
  default: string | null;
  /**
   * home-base-qzftf.34.2 F2: `--default-waits`, the default builds, changes
   * or runs nothing until Justin answers, so it is never "used". Absent is
   * false.
   */
  defaultWaits?: boolean;
  do: boolean;
  /** C1, C4: each `--document <file>` as typed, copied when it is filed. */
  documents?: readonly string[];
  header: string | null;
  /**
   * home-base-5igc3.127.3 N4: `--no-change '<why>'`, why a question that asks
   * for an approval has no change to show. Absent or null: not given. Empty is
   * refused. It becomes the last context line of every question it is given on.
   */
  noChange?: null | string;
  options: readonly string[];
  /** C5: `--pr <url>`, the pull request that holds the change. */
  pr?: null | string;
  /** As typed: `0`–`4`, or `P0`–`P4`. */
  priority: string | null;
  question: string | null;
  recommend: string | null;
  /**
   * home-base-qx61b.2.3 F8: the one-value flags other than `--run` and
   * `--timeout` that were given more than once (yargs hands back an array,
   * which `.trim()` threw on). Refused in one line, nothing filed.
   */
  repeatedFlags?: readonly string[];
  /**
   * home-base-nt6em.5.1 D4: `--risky-default`, the default deletes,
   * publishes, spends, touches a real account or cannot be undone cheaply.
   * Absent is false.
   */
  riskyDefault?: boolean;
  /**
   * home-base-vy95a.17.1 D2: `--run '<command>'`, the one exact command this
   * approval is for, as typed (never trimmed or collapsed). Absent or null:
   * no `--run`. Given more than once: `runRepeated`.
   */
  run?: null | string;
  /** `--run` was given more than once: refused, nothing filed. */
  runRepeated?: boolean;
  /**
   * home-base-nt6em.5.3 T2: `--timeout <N>h|<N>d` as typed. Absent or null:
   * no flag, so a question that gets a timer gets `DEFAULT_TIMEOUT_HOURS`.
   * Given more than once: `timeoutRepeated`.
   */
  timeout?: null | string;
  /** `--timeout` was given more than once: refused, nothing filed. */
  timeoutRepeated?: boolean;
}

export type AskValidation =
  | {
      /** home-base-8etk4.1: `--anyway`'s reason. Absent when not given. */
      anyway?: string;
      /** home-base-qzftf.34.2 F2: `--default-waits`, labelled default-waits. */
      defaultWaits: boolean;
      fields: AskFields;
      /** home-base-5igc3.127.3: `--no-change`'s reason. Absent when not given. */
      noChange?: string;
      ok: true;
      priority: number;
      question: string;
      riskyDefault: boolean;
      /** True only when `timeoutHours` came from `--timeout`. */
      timeoutFromFlag: boolean;
      /**
       * T2: the question's timer in hours, written as its `timeout:` label:
       * `--timeout`'s hours, else `DEFAULT_TIMEOUT_HOURS`. Null when the
       * question gets no timer (not a P2 or P3, no text default, `--do`, or
       * `--risky-default`).
       */
      timeoutHours: number | null;
    }
  | {ok: false; reason: string};

/**
 * home-base-nt6em.5.3 T2 (with Justin's change of 2026-11-28: one 24-hour
 * delay, and no timer on a P1): a question gets a timer when ALL hold: a P2
 * or P3, a text default, not `--do`, not `--risky-default`. That is the set a
 * restart may act on. `--timeout` anywhere else is refused, in one line that
 * says what to change. Pure.
 */
function resolveTimer(input: {
  askDefault: AskDefault;
  form: AskForm;
  priority: number;
  riskyDefault: boolean;
  timeout: null | string;
  timeoutRepeated: boolean;
}):
  | {fromFlag: boolean; hours: number | null; ok: true}
  | {ok: false; reason: string} {
  const refuse = (reason: string) => ({ok: false as const, reason});
  if (input.timeoutRepeated) {
    return refuse('--timeout was given more than once; give one');
  }
  const {priority, timeout} = input;
  let flagHours: null | number = null;
  if (timeout != null) {
    if (priority === 0) {
      return refuse(
        '--timeout is refused on a P0: a P0 has no default, so its session waits for Justin and no timer runs out. Drop --timeout',
      );
    }
    if (priority === 1) {
      return refuse(
        '--timeout is refused on a P1: a P1 waits for Justin to answer, and no timer resumes its session. Drop --timeout, or use P2 or P3 if the session may go ahead on the default',
      );
    }
    if (priority === 4) {
      return refuse(
        '--timeout is refused on a P4: a P4 is FYI, and no session waits on it. Drop --timeout, or use P2 or P3 if a session should act on its default',
      );
    }
    if (input.form === 'do') {
      return refuse(
        '--timeout is refused with --do: a step Justin has to do has no default a session can take. Drop --timeout',
      );
    }
    if (input.riskyDefault) {
      return refuse(
        '--timeout is refused with --risky-default: no tool restarts a session on a risky default, so its timer would never run out. Drop one of them',
      );
    }
    const parsed = parseTimeoutFlag(timeout);
    if (!parsed.ok) {
      return refuse(
        `--timeout is refused: ${parsed.reason}. Give <N>h or <N>d from ${TIMEOUT_MIN_HOURS}h to 90d (${TIMEOUT_MAX_HOURS}h), such as 48h or 3d`,
      );
    }
    flagHours = parsed.hours;
  }
  const getsTimer =
    priorityHasTimer(priority) &&
    input.askDefault.kind === 'text' &&
    input.form !== 'do' &&
    !input.riskyDefault;
  if (!getsTimer) {
    // The refusals above leave no such case; if one appears, the flag is
    // refused rather than dropped without a word.
    if (flagHours != null) {
      return refuse(
        '--timeout is refused: this question gets no timer. Drop --timeout',
      );
    }
    return {fromFlag: false, hours: null, ok: true};
  }
  return flagHours == null
    ? {fromFlag: false, hours: DEFAULT_TIMEOUT_HOURS, ok: true}
    : {fromFlag: true, hours: flagHours, ok: true};
}

/**
 * The ask, checked. Every refusal is ONE line saying what to change (design
 * item 1): no priority; P0 with a default; P1–P3 without one; exactly one
 * option; `--recommend` naming a missing option; a question over 200
 * characters. Pure: no I/O.
 */
export function validateAsk(input: AskInput): AskValidation {
  const refuse = (reason: string): AskValidation => ({ok: false, reason});
  const repeated = repeatedFlagsReason(input.repeatedFlags ?? []);
  if (repeated != null) return refuse(repeated);
  const question = input.question == null ? '' : oneLine(input.question);
  if (question === '') {
    return refuse(
      'give the question: thread ask "<one-line question>" --priority <0-4> …',
    );
  }
  if (question.length > QUESTION_MAX) {
    return refuse(
      `the question is ${question.length} characters; the limit is ${QUESTION_MAX}. Keep it to one line and put the detail in --context`,
    );
  }
  const rawPriority = input.priority?.trim() ?? '';
  if (rawPriority === '') {
    return refuse(
      '--priority is required: 0 = I cannot go on without the answer, 1–3 = I go on with my --default, 4 = FYI',
    );
  }
  const priorityMatch = /^[Pp]?([0-4])$/.exec(rawPriority);
  if (priorityMatch == null) {
    return refuse(
      `--priority must be 0–4 (got ${JSON.stringify(rawPriority)})`,
    );
  }
  const priority = Number(priorityMatch[1]);

  const headerText = input.header == null ? '' : oneLine(input.header);
  if (headerText.length > HEADER_MAX) {
    return refuse(
      `--header is ${headerText.length} characters; the limit is ${HEADER_MAX} (a short tag like "Export DB")`,
    );
  }

  const options: AskOption[] = input.options.map(parseOptionFlag);
  for (const [index, option] of options.entries()) {
    if (option.label === '') {
      return refuse(
        `option ${optionLetter(index)} has no label: --option "<Label>: <why>"`,
      );
    }
    if (/^\(recommended\)/i.test(option.label)) {
      return refuse(
        `option ${optionLetter(index)} starts with "(Recommended)"; mark the recommended option with --recommend <letter> instead`,
      );
    }
  }
  if (options.length === 1) {
    return refuse(
      'exactly one --option: a choice needs two or more. For a yes/no question use --approve; for an open question give no options',
    );
  }
  if (options.length > 26) {
    return refuse(`${options.length} options; the letters stop at z (26)`);
  }

  let recommended: number | null = null;
  if (input.recommend != null && input.recommend.trim() !== '') {
    const index = optionIndex(input.recommend);
    if (index == null || index >= options.length) {
      return refuse(
        `--recommend ${input.recommend.trim()} names an option that does not exist (${options.length === 0 ? 'there are no --option values' : `the options are ${options.map((_, i) => optionLetter(i)).join(', ')}`})`,
      );
    }
    recommended = index;
  }

  if (input.do && input.approve) {
    return refuse('--do and --approve are two different forms; give one');
  }

  // home-base-vy95a.17.1 D2: one exact command, approve only, and a command
  // that appears literally inside single quotes on a command line.
  if (input.runRepeated === true) {
    return refuse('--run was given more than once; give one command');
  }
  const run = input.run ?? null;
  if (run != null) {
    if (!input.approve) {
      return refuse(
        '--run needs --approve: it asks Justin to approve one exact command',
      );
    }
    const problem = runCommandProblem(run);
    if (problem != null) {
      return refuse(
        `--run is refused: ${problem}. The command must fit inside single quotes on one line, at most ${RUN_MAX} characters, with no newline, single quote, backslash or backtick`,
      );
    }
  }

  const defaultText = input.default == null ? '' : oneLine(input.default);
  let askDefault: AskDefault;
  if (priority === 0) {
    if (defaultText !== '') {
      return refuse(
        'a P0 has no --default: P0 means the session stops without the answer. Drop --default, or use P1–P3 if you would go on without it',
      );
    }
    askDefault = {kind: 'none', why: P0_NO_DEFAULT};
  } else if (defaultText !== '') {
    askDefault = {kind: 'text', text: defaultText};
  } else if (priority === 4) {
    askDefault = {kind: 'none', why: P4_NO_DEFAULT};
  } else {
    return refuse(
      `a P${priority} needs --default: what you will do if Justin never answers (only a P0 stops the session)`,
    );
  }

  // home-base-nt6em.5.1 D4: the mark says a default is risky, so a question
  // with no default (every P0, a P4 filed without one) has nothing to mark.
  const riskyDefault = input.riskyDefault === true;
  if (riskyDefault && askDefault.kind === 'none') {
    return refuse(
      priority === 0
        ? '--risky-default marks a default as risky, and a P0 has no default. Drop --risky-default'
        : `--risky-default marks a default as risky, and this P${priority} has no --default. Give one, or drop --risky-default`,
    );
  }

  let form: AskForm;
  if (input.do) form = 'do';
  else if (input.approve) form = 'approve';
  else if (options.length > 0) form = 'pick';
  else form = 'answer';

  // home-base-qzftf.34.2 F2: the mark says a default waits for Justin, so it
  // is refused where no session could go ahead on a default anyway: a P0 (no
  // default), a P4 (FYI) and --do (his own hands), like --risky-default.
  const defaultWaits = input.defaultWaits === true;
  if (defaultWaits) {
    if (priority === 0) {
      return refuse(
        '--default-waits marks a default that waits for Justin, and a P0 has no default. Drop --default-waits',
      );
    }
    if (priority === 4) {
      return refuse(
        '--default-waits marks a default that waits for Justin, and a P4 is FYI: no session waits on it. Drop --default-waits, or use P2 or P3',
      );
    }
    if (form === 'do') {
      return refuse(
        '--default-waits is refused with --do: a step Justin has to do has no default a session could take. Drop --default-waits',
      );
    }
  }

  const timer = resolveTimer({
    askDefault,
    form,
    priority,
    riskyDefault,
    timeout: input.timeout ?? null,
    timeoutRepeated: input.timeoutRepeated === true,
  });
  if (!timer.ok) return refuse(timer.reason);

  // home-base-5igc3.127.1 C3: a line that only looks like a stored change
  // would show Justin a change that nothing can open.
  const handWritten = handWrittenChangeProblem(input.context);
  if (handWritten != null) return refuse(handWritten);
  // C5. A pull request goes with a change: `thread changes` shows the commits
  // of a --change, never what a link holds.
  const pr = input.pr ?? null;
  if (pr != null) {
    if (!isPullRequestUrl(pr)) {
      return refuse(
        `--pr ${JSON.stringify(pr)} is not the address of a GitHub pull request; give https://github.com/<owner>/<repo>/pull/<number>`,
      );
    }
    if ((input.changes ?? []).length === 0) {
      return refuse(
        '--pr goes with --change: give the branch or the commits it holds too, so the question keeps the change he was asked about',
      );
    }
  }

  const anyway = input.anyway == null ? null : oneLine(input.anyway);
  if (anyway === '') {
    return refuse(
      '--anyway is empty; say why this case is different, or drop --anyway',
    );
  }
  if (anyway != null && isAnywayPlaceholder(anyway)) {
    return refuse(
      `--anyway still holds the placeholder '${ANYWAY_PLACEHOLDER}'; replace it with your reason, or drop --anyway`,
    );
  }

  // home-base-5igc3.127.3 N4, N6: a placeholder of the change refusal, left in.
  if ((input.changes ?? []).includes(CHANGE_PLACEHOLDER)) {
    return refuse(
      `--change still holds the placeholder '${CHANGE_PLACEHOLDER}'; replace it with the change you ask about`,
    );
  }
  if ((input.documents ?? []).includes(DOCUMENT_PLACEHOLDER)) {
    return refuse(
      `--document still holds the placeholder '${DOCUMENT_PLACEHOLDER}'; replace it with the file he must read`,
    );
  }
  const noChange = input.noChange == null ? null : oneLine(input.noChange);
  if (noChange === '') {
    return refuse(
      '--no-change is empty; say why there is no change to show, or drop --no-change',
    );
  }
  if (noChange != null && isNoChangePlaceholder(noChange)) {
    return refuse(
      `--no-change still holds the placeholder '${NO_CHANGE_PLACEHOLDER}'; replace it with your reason, or drop --no-change`,
    );
  }
  if (
    noChange != null &&
    (input.changes ?? []).length + (input.documents ?? []).length > 0
  ) {
    return refuse(
      '--no-change says there is no change to show, and --change or --document gives one; drop one of them',
    );
  }

  return {
    ...(anyway == null ? {} : {anyway}),
    ...(noChange == null ? {} : {noChange}),
    defaultWaits,
    fields: {
      context: input.context.map(oneLine).filter((line) => line !== ''),
      default: askDefault,
      form,
      header: headerText === '' ? null : headerText,
      options,
      recommended,
      ...(run == null ? {} : {run}),
    },
    ok: true,
    priority,
    question,
    riskyDefault,
    timeoutFromFlag: timer.fromFlag,
    timeoutHours: timer.hours,
  };
}

export interface ThreadAskOptions extends AskInput {
  /** A hook payload's agent_id (subagent): refused, as `thread request` does. */
  agentId?: string | null;
  /** The change check (home-base-5igc3.127.3); tests inject one that throws. */
  changeAskedFor?: typeof changeAskedFor;
  cwd?: string;
  env?: EnvLike;
  /**
   * home-base-5igc3.127.1 C5: finds the open pull request of a branch; tests
   * inject one, so none asks GitHub.
   */
  lookUpPullRequest?: PullRequestReader;
  /** When the race window is measured from (home-base-4ay2j); tests pin it. */
  now?: Date;
  /** The permission check (home-base-8etk4.1); tests inject one that throws. */
  permissionAskedFor?: typeof permissionAskedFor;
  /** How the report's ids are read after filing; tests inject a failing one. */
  readShownIds?: typeof readShownQuestionIds;
  /** The question counter (home-base-4wfoz); tests inject a failing one. */
  reserveQuestionNumbers?: typeof reserveQuestionNumbers;
  sessionId: string | null;
  style?: OutputStyle;
  /**
   * `--to <bead id>`: the request this question is for (its `to:` label).
   * Looked up in the session's DB, then the current directory's.
   */
  to: string | null;
  /** The try check (home-base-5igc3.139.1); tests inject one that throws. */
  tryAskedFor?: typeof tryAskedFor;
}

/**
 * home-base-sg9q9.11 F4: what the report shows for a question just filed, so
 * `thread ask` prints exactly that and nothing a reader could relay wrongly.
 * - `short`: its id, `Q107`.
 * - `beadId`: its bead id, because its number is also an older question's
 *   (questionIdsShown); `Q107` there would answer the older one.
 * - `unchecked`: a label was written but the report's questions could not be
 *   read, so which id it shows is unknown; never a guess.
 * - `none`: no label was written; the next `thread status` gives it one.
 */
export type AskShownAs =
  | {kind: 'beadId'; why: string}
  | {kind: 'none'; why: string}
  | {kind: 'short'; text: string}
  | {kind: 'unchecked'; why: string};

export type ThreadAskOutcome =
  | {
      /**
       * home-base-zoaly D7: the session `--about` named, as its session bead
       * and how the reference was read; null without `--about`. Optional
       * only so an outcome built by hand (a test fixture) reads as none.
       */
      aboutSession?: null | {beadId: string; via: AboutVia};
      /**
       * home-base-5igc3.127.3 N7: why the change check did not run, so the
       * question was filed without it. Null when it ran, is switched off, or
       * does not apply; optional only so an outcome built by hand reads as null.
       */
      changeCheckNotRun?: null | string;
      /**
       * home-base-5igc3.127.1: what the asking session must know of the change
       * it gave: a pull request that was not looked up, a document whose copy
       * is not in its own folder. Absent or empty: nothing.
       */
      changeNotes?: string[];
      description: string;
      fields: AskFields;
      id: string;
      kind: 'filed';
      /** Always the session bead (home-base-vzwbj.4.16 G1). */
      parent: string;
      /**
       * home-base-8etk4.1 P2: why the permission check did not run on this P0,
       * so it was filed unchecked. Null when it ran, is switched off, or does
       * not apply; optional only so an outcome built by hand reads as null.
       */
      permissionCheckNotRun?: null | string;
      priority: number;
      question: string;
      /**
       * home-base-4ay2j: this command filed or re-indexed the session bead the
       * capture hook had failed to file; null when it was already there.
       */
      repair: Extract<SessionBeadRepair, {kind: 'repaired'}> | null;
      /** The request it is for (its `to:` label), or null when not linked. */
      request: {id: string; title: string} | null;
      /**
       * home-base-1rxt0.4 D4: the id its label was given (`Q107`), or null when
       * no label was written. Not always what the report shows: print
       * `shownAs`.
       */
      shortId: null | string;
      /** What the report shows in its brackets (home-base-sg9q9.11 F4). */
      shownAs: AskShownAs;
      /**
       * home-base-nt6em.5.3 T2: the timer written as its `timeout:` label, or
       * null when it got none. `fileAsk` always sets it; it is optional only
       * so an outcome built by hand without it (a test fixture) still reads
       * as "no timer".
       */
      timer?: {fromFlag: boolean; hours: number} | null;
      /**
       * home-base-5igc3.139.1 T8: why the try check did not run on this P0, as
       * `permissionCheckNotRun` says it of the permission check.
       */
      tryCheckNotRun?: null | string;
      /** Why it is not linked to a request, in words; null when it is. */
      unlinkedWhy: string | null;
    }
  | {agentId: string; kind: 'subagent'}
  | {checkoutPath: string; kind: 'checkoutMissing'}
  | {kind: 'disabled'; reason: string}
  | {kind: 'failed'; reason: string}
  | {kind: 'invalid'; reason: string}
  | {kind: 'noSession'; reason: string}
  | {
      /** home-base-8etk4.1: what it asks permission for. Nothing was filed. */
      action: PermissionAction;
      /** The same ask with `--anyway`, ready to paste once its reason is replaced. */
      command: string;
      kind: 'permissionNotNeeded';
    }
  | {
      /** home-base-5igc3.127.3: the same ask, with a change and with none. */
      commands: ChangeRefusalCommands;
      kind: 'changeNotNamed';
    }
  | {
      /** home-base-5igc3.139.1: the same ask with `--anyway`. Nothing was filed. */
      command: string;
      kind: 'onlyToTry';
    };

/**
 * home-base-8etk4.1: the permission check on one valid ask. Only a P0, and only
 * where `componentConfig.thread.permissionCheck.enabled` is on. FAILS OPEN
 * (decision P2): a switch that cannot be read, or a check that throws, is
 * `notRun`, and the question is filed. This is the one place where "could not
 * check" means "go on", because swallowing a question is the harm here.
 */
async function checkPermission(input: {
  check: typeof permissionAskedFor | undefined;
  cwd: string;
  env: EnvLike;
  valid: Extract<AskValidation, {ok: true}>;
}): Promise<
  | {action: PermissionAction; kind: 'fires'}
  | {kind: 'notRun'; why: string}
  | {kind: 'passes'}
> {
  const {cwd, env, valid} = input;
  if (valid.priority !== 0) return {kind: 'passes'};
  try {
    const {resolveThreadConfig} = await import('./config');
    const knob = resolveThreadConfig({cwd, env}).permissionCheck;
    if (knob.unknown != null) return {kind: 'notRun', why: knob.unknown};
    if (!knob.enabled) return {kind: 'passes'};
    const action = (input.check ?? permissionAskedFor)({
      context: valid.fields.context,
      form: valid.fields.form,
      priority: valid.priority,
      question: valid.question,
    });
    return action == null ? {kind: 'passes'} : {action, kind: 'fires'};
  } catch (error) {
    return {
      kind: 'notRun',
      why: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * home-base-5igc3.139.1: the try check on one valid ask. Only a P0, only where
 * `componentConfig.thread.tryCheck.enabled` is on, and FAILS OPEN (T8), as
 * `checkPermission` does and for the same reason.
 */
async function checkTry(input: {
  check: typeof tryAskedFor | undefined;
  cwd: string;
  env: EnvLike;
  valid: Extract<AskValidation, {ok: true}>;
}): Promise<{kind: 'fires' | 'passes'} | {kind: 'notRun'; why: string}> {
  const {cwd, env, valid} = input;
  if (valid.priority !== 0) return {kind: 'passes'};
  try {
    const {resolveThreadConfig} = await import('./config');
    const knob = resolveThreadConfig({cwd, env}).tryCheck;
    if (knob.unknown != null) return {kind: 'notRun', why: knob.unknown};
    if (!knob.enabled) return {kind: 'passes'};
    const asked = (input.check ?? tryAskedFor)({
      context: valid.fields.context,
      form: valid.fields.form,
      options: valid.fields.options.length,
      priority: valid.priority,
      question: valid.question,
    });
    return {kind: asked == null ? 'passes' : 'fires'};
  } catch (error) {
    return {
      kind: 'notRun',
      why: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * home-base-5igc3.127.3: the change check on one valid ask, of any priority and
 * any form but `do`, which never reads the config. On unless
 * `componentConfig.thread.changeCheck.enabled` is false. FAILS OPEN (N7) as
 * `checkPermission` does, for the same reason.
 */
async function checkChange(input: {
  check: typeof changeAskedFor | undefined;
  cwd: string;
  env: EnvLike;
  fields: AskFields;
  question: string;
}): Promise<{kind: 'fires' | 'passes'} | {kind: 'notRun'; why: string}> {
  const {cwd, env, fields, question} = input;
  if (fields.form === 'do') return {kind: 'passes'};
  try {
    const {resolveThreadConfig} = await import('./config');
    const knob = resolveThreadConfig({cwd, env}).changeCheck;
    if (knob.unknown != null) return {kind: 'notRun', why: knob.unknown};
    if (!knob.enabled) return {kind: 'passes'};
    const change = (input.check ?? changeAskedFor)({
      context: fields.context,
      form: fields.form,
      question,
    });
    return {kind: change == null ? 'passes' : 'fires'};
  } catch (error) {
    return {
      kind: 'notRun',
      why: error instanceof Error ? error.message : String(error),
    };
  }
}

/** C5: the pull request lines of the changes, and what to say of a lookup. */
async function pullRequestsOf(input: {
  env: EnvLike;
  lookUp: PullRequestReader | undefined;
  pr: null | string;
  resolved: readonly Extract<ChangeResolution, {kind: 'resolved'}>[];
}): Promise<{lines: string[]; notes: string[]}> {
  const {env, pr, resolved} = input;
  const lines: string[] = [];
  const notes: string[] = [];
  for (const {branch, change} of resolved) {
    lines.push(changeContextLine(change));
    if (pr != null || branch == null) continue;
    const lookUp =
      input.lookUp ?? (await import('./ask-changes-git')).lookUpPullRequest;
    const found = lookUp({branch, env, repo: change.repo});
    if (found.kind === 'open') {
      lines.push(pullRequestContextLine(found.url));
      if (!found.head.startsWith(change.head)) {
        notes.push(
          `⚠️ ${found.url} ends at ${found.head.slice(0, change.head.length)}, and this change at ${change.head}: the pull request does not show the same commits.`,
        );
      }
    } else if (found.kind === 'notLookedUp') {
      notes.push(
        `⚠️ Pull request of ${branch}: not looked up, so there may be one (${found.reason}). The question was filed without it; --pr <address> gives it.`,
      );
    }
  }
  if (pr != null) lines.push(pullRequestContextLine(pr));
  return {lines: [...new Set(lines)], notes};
}

/**
 * home-base-sg9q9.11 F4: the id the report will show for the question just
 * filed, by the report's own rule (questionIdsShown over the session's open
 * questions). A read that fails or throws is `unchecked`: the question is
 * already filed, so this never fails the command.
 */
function shownAfterFiling(input: {
  filed: IdQuestion;
  read: typeof readShownQuestionIds;
  session: FoundSession;
}): AskShownAs {
  const unchecked = (why: string): AskShownAs => ({kind: 'unchecked', why});
  let read: ReturnType<typeof readShownQuestionIds>;
  try {
    read = input.read({include: input.filed, session: input.session});
  } catch (error) {
    return unchecked(
      `reading this session's questions threw: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (read.kind === 'unreadable') {
    return unchecked(
      `some of this session's questions could not be read: ${read.problems.join('; ')}`,
    );
  }
  const shown = read.shown.byId.get(input.filed.id);
  if (shown == null) {
    return unchecked('the report gives it no id, though it carries one');
  }
  return shown.why == null
    ? {kind: 'short', text: shown.text}
    : {kind: 'beadId', why: shown.why};
}

/** The decision half of `thread ask`: validates, writes one bead, prints nothing. */
export async function fileAsk(
  options: ThreadAskOptions,
): Promise<ThreadAskOutcome> {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  if (options.agentId != null && options.agentId !== '') {
    return {agentId: options.agentId, kind: 'subagent'};
  }
  const valid = validateAsk(options);
  if (!valid.ok) return {kind: 'invalid', reason: valid.reason};
  // home-base-vy95a.17.3 criterion 3: an approval for one command is filed
  // only where the experimental runner is switched on, so nothing invites
  // its use while it is off.
  if (valid.fields.run != null) {
    const {resolveThreadConfig} = await import('./config');
    if (!resolveThreadConfig({cwd, env}).runApproved.enabled) {
      return {
        kind: 'invalid',
        reason:
          '--run is refused: the experimental thread run-approved feature is off here (componentConfig.thread.runApproved.enabled is not true in the user config). Ask without --run',
      };
    }
  }

  // home-base-8etk4.1: a P0 that only asks permission for what needs none goes
  // back, unless --anyway says why this case is different. Before anything is
  // read or written for this session, so a refusal files nothing.
  const permission = await checkPermission({
    check: options.permissionAskedFor,
    cwd,
    env,
    valid,
  });
  if (permission.kind === 'fires' && valid.anyway == null) {
    return {
      action: permission.action,
      command: askAnywayCommand({...options, question: valid.question}),
      kind: 'permissionNotNeeded',
    };
  }
  // home-base-5igc3.139.1: a P0 that only asks him to try finished work goes
  // back the same way. After the permission check and before the change check
  // (T9), so it speaks only when that one passes, is off, or was answered.
  const tryIt = await checkTry({
    check: options.tryAskedFor,
    cwd,
    env,
    valid,
  });
  if (tryIt.kind === 'fires' && valid.anyway == null) {
    return {
      command: askAnywayCommand({...options, question: valid.question}),
      kind: 'onlyToTry',
    };
  }
  let fields = valid.fields;
  const sentBack = permission.kind === 'fires' || tryIt.kind === 'fires';
  if (sentBack && valid.anyway != null) {
    // First, so Justin reads why he is asked before anything else. T7: one
    // reason, whichever of the two checks it answers, so one line.
    const line =
      permission.kind === 'fires'
        ? anywayContextLine(valid.anyway)
        : tryAnywayContextLine(valid.anyway);
    fields = {...fields, context: [line, ...fields.context]};
  }

  // home-base-5igc3.127.3: a question that asks him to approve a change must
  // name it. After the permission check, so a question that needs no asking is
  // never told to add a diff (N5), and before anything is read or written for
  // this session. A change, a document or a command settles it (N3).
  const namesChange =
    (options.changes ?? []).length > 0 ||
    (options.documents ?? []).length > 0 ||
    carriesChange(valid.fields);
  const changeCheck: Awaited<ReturnType<typeof checkChange>> =
    namesChange || valid.noChange != null
      ? {kind: 'passes'}
      : await checkChange({
          check: options.changeAskedFor,
          cwd,
          env,
          fields: valid.fields,
          question: valid.question,
        });
  if (changeCheck.kind === 'fires') {
    return {
      commands: changeRefusalCommands(
        {...options, question: valid.question},
        {anyway: valid.anyway ?? null, priority: String(valid.priority)},
      ),
      kind: 'changeNotNamed',
    };
  }
  if (valid.noChange != null) {
    // N4: last, and whether or not the check would have fired.
    fields = {
      ...fields,
      context: [...fields.context, noChangeContextLine(valid.noChange)],
    };
  }

  // home-base-zoaly D7: the session --about names, settled from the sessions
  // index and the chain-name registry (no br read: the mayor files inside the
  // sandbox). Before anything is read or written for this session, so a
  // refusal files nothing and repairs nothing.
  let aboutSession: {beadId: string; via: AboutVia} | null = null;
  if (options.about != null) {
    const {resolveAboutSession} = await import('./ask-about');
    const about = resolveAboutSession(options.about, env);
    if (about.kind === 'refused') {
      return {kind: 'invalid', reason: about.reason};
    }
    aboutSession = {beadId: about.beadId, via: about.via};
  }

  // home-base-5igc3.127.1 C1, C2, C4: the changes and documents, checked
  // before anything is read or written for this session.
  const resolvedChanges: Extract<ChangeResolution, {kind: 'resolved'}>[] = [];
  const changeSpecs = options.changes ?? [];
  if (changeSpecs.length > 0) {
    const {resolveChange} = await import('./ask-changes-git');
    for (const spec of changeSpecs) {
      const change = resolveChange(spec, {cwd, env});
      if (change.kind === 'refused') {
        return {kind: 'invalid', reason: change.reason};
      }
      resolvedChanges.push(change);
    }
  }
  let documents: DocumentToFile[] = [];
  const documentPaths = options.documents ?? [];
  if (documentPaths.length > 0) {
    const {expandTilde, readDocuments} = await import('./ask-documents');
    const read = readDocuments(documentPaths, {cwd, expand: expandTilde});
    if (read.kind === 'refused') return {kind: 'invalid', reason: read.reason};
    documents = read.documents;
  }

  const session = sessionIdFrom(options.sessionId, env);
  if (!session.ok) return {kind: 'noSession', reason: session.reason};
  const knob = await sessionBeadsKnob(cwd, env);
  if (!knob.ok) return {kind: 'disabled', reason: knob.reason};
  let resolution = resolveSession({env, sessionId: session.id});
  // home-base-4ay2j D1: past the race, a bead the capture hook failed to file
  // is filed (or re-indexed) here, once, under the capture lock (D3).
  let repair: Extract<SessionBeadRepair, {kind: 'repaired'}> | null = null;
  if (resolution.kind === 'none') {
    const attempted = await repairMissingSessionBead({
      by: 'thread ask',
      cwd,
      env,
      now: options.now ?? new Date(),
      sessionId: session.id,
    });
    if (attempted.kind === 'repaired') {
      repair = attempted;
      resolution = resolveSession({env, sessionId: session.id});
    }
    const note =
      attempted.kind === 'repaired'
        ? attempted.line
        : repairRefusalNote(attempted);
    if (resolution.kind === 'none') {
      return {
        kind: 'noSession',
        reason:
          note == null ? resolution.reason : `${resolution.reason} ${note}`,
      };
    }
  }
  if (resolution.kind === 'failed') {
    return {
      kind: 'failed',
      reason:
        repair == null
          ? resolution.reason
          : `${resolution.reason} (${repair.line})`,
    };
  }
  if (resolution.kind === 'checkoutMissing') {
    return {checkoutPath: resolution.checkoutPath, kind: 'checkoutMissing'};
  }
  const target = {db: resolution.db, env};

  // home-base-vzwbj.4.16 G1: the PARENT is always the session bead. A question
  // under a request kept it open — br refuses `br close` on a parent with open
  // children, and P1–P3 questions may never be answered (Justin, 2026-10-11:
  // only P0 blocks). The request it is for is the `to:` LABEL instead:
  // --to, else the session's only in-progress request, else none.
  const parent = resolution.bead.id;
  let request: {id: string; title: string} | null = null;
  let unlinkedWhy: string | null = null;
  const to = options.to?.trim() ?? '';
  if (to !== '') {
    // Looked up in the session's DB, then the current directory's (the
    // conductor in main files for a request in its worktree's DB). A lookup
    // that FAILED stops here: "not there" is a claim it could not make.
    const places = [resolution.db];
    const space = findBeadsWorkspace(cwd);
    if (space.kind === 'found' && space.db !== resolution.db) {
      places.push(space.db);
    }
    for (const db of places) {
      const shown = brShow({db, env}, to);
      if (shown.kind === 'failed') {
        return {
          kind: 'failed',
          reason: `could not look up --to ${to} in ${db}: ${describeBrFailed(shown)}`,
        };
      }
      if (shown.kind === 'ok') {
        request = {id: to, title: shown.issue.title};
        break;
      }
    }
    if (request == null) {
      return {
        kind: 'failed',
        reason: `--to ${to} is in neither this session's beads DB nor the current directory's (searched: ${places.join(', ')}${space.kind === 'found' ? '' : `; the current directory has no beads workspace: ${space.reason}`})`,
      };
    }
  } else {
    const listed = brList(target, {
      all: false,
      labels: [REQUEST_LABEL, sidLabel(session.id)],
    });
    if (listed.kind === 'failed') {
      return {
        kind: 'failed',
        reason: `could not list this session's requests to choose the one this question is for (pass --to <id> to skip the lookup): ${describeBrFailed(listed)}`,
      };
    }
    const inProgress = listed.issues.filter(
      (issue) => issue.status === 'in_progress',
    );
    const [only] = inProgress;
    if (inProgress.length === 1 && only != null) {
      request = {id: only.id, title: only.title};
    } else {
      unlinkedWhy =
        inProgress.length === 0
          ? 'no request is in progress'
          : `${inProgress.length} requests are in progress: ${inProgress.map((issue) => issue.id).join(', ')} — pass --to to link one`;
    }
  }

  const labels = [ASK_LABEL, sidLabel(session.id)];
  if (valid.fields.default.kind === 'text') labels.push(DEFAULT_JUDGED_LABEL);
  if (valid.riskyDefault) labels.push(RISKY_DEFAULT_LABEL);
  if (valid.defaultWaits) labels.push(DEFAULT_WAITS_LABEL);
  // home-base-nt6em.5.3 T1: the resolved timer, written whether or not
  // --timeout was given, so a later change to the default never moves this
  // question's deadline.
  if (valid.timeoutHours != null) labels.push(timeoutLabel(valid.timeoutHours));
  if (valid.fields.run != null) labels.push(RUN_APPROVAL_LABEL);
  if (sentBack) labels.push(ASKED_ANYWAY_LABEL);
  if (aboutSession != null) labels.push(aboutSessionLabel(aboutSession.beadId));
  if (request != null) {
    const link = toLabelFor(request.id);
    if (link.ok) {
      labels.push(link.label);
    } else {
      unlinkedWhy = `the link to ${request.id} could not be written: ${link.reason}`;
      request = null;
    }
  }

  // home-base-5igc3.127.1 C3 to C5: the change lines go first in the context.
  // Last before the write: the lookup may take 5 seconds and the copies are
  // files, so a question refused above costs neither.
  const pullRequests = await pullRequestsOf({
    env,
    lookUp: options.lookUpPullRequest,
    pr: options.pr ?? null,
    resolved: resolvedChanges,
  });
  const changeNotes = pullRequests.notes;
  const authored = fields.context;
  const withDocuments = (paths: readonly string[]): AskFields => ({
    ...fields,
    context: [
      ...pullRequests.lines,
      ...paths.map(documentContextLine),
      ...authored,
    ],
  });
  let filing: Extract<DocumentsWritten, {kind: 'written'}> | null = null;
  if (documents.length > 0) {
    const {filingFolderName, writeDocuments} = await import('./ask-documents');
    const written = writeDocuments(documents, filingFolderName(), env);
    if (written.kind === 'failed') {
      return {
        kind: 'failed',
        reason: `${written.reason}. Nothing was filed. In a sandboxed session, run the same command with the sandbox off`,
      };
    }
    filing = written;
  }
  let filed = withDocuments(filing?.paths ?? []);

  // home-base-4wfoz D2: the next number of the machine-wide counter, written
  // in the same br write that files the question. No id is never fatal: the
  // question is filed without one, the reason is printed, and the next `thread
  // status` gives it one.
  const nextId = nextQuestionIdLabel({
    beadsDir: resolution.beadsDir,
    env,
    reserve: options.reserveQuestionNumbers,
  });
  if (nextId.kind === 'label') labels.push(nextId.label);

  let description = renderAskDescription(filed);
  const created = brCreate(target, {
    description,
    labels,
    parent,
    priority: valid.priority,
    title: valid.question,
    type: QUESTION_BEAD_TYPE,
  });
  if (created.kind === 'failed') {
    // The copy stays only where br may have written a question that names it.
    if (filing != null && !brFailureMayHaveWritten(created)) {
      (await import('./ask-documents')).removeFilingCopy(filing);
    }
    return {
      kind: 'failed',
      reason: `br create failed, nothing was filed: ${describeBrFailed(created)}`,
    };
  }
  // C4: the question has its id now, so its documents move to their own
  // folder. Until the update lands it names the first copies, which stay when
  // a step here fails.
  if (filing != null) {
    const {removeFilingCopy, writeDocuments} = await import('./ask-documents');
    const own = writeDocuments(documents, created.id, env);
    const moved = own.kind === 'written' ? withDocuments(own.paths) : null;
    const text = moved == null ? null : renderAskDescription(moved);
    const updated =
      text == null ? null : brUpdate(target, created.id, {description: text});
    if (moved != null && text != null && updated?.kind === 'ok') {
      filed = moved;
      description = text;
      removeFilingCopy(filing);
    } else {
      changeNotes.push(
        `⚠️ The document stays in ${filing.folder}, which the question names: ${own.kind === 'failed' ? own.reason : updated?.kind === 'failed' ? describeBrFailed(updated) : 'the question could not be updated'}`,
      );
    }
  }
  return {
    aboutSession,
    changeCheckNotRun: changeCheck.kind === 'notRun' ? changeCheck.why : null,
    changeNotes,
    description,
    fields: filed,
    id: created.id,
    kind: 'filed',
    parent,
    permissionCheckNotRun: permission.kind === 'notRun' ? permission.why : null,
    priority: valid.priority,
    question: valid.question,
    repair,
    request,
    shortId: nextId.kind === 'label' ? shortIdText(nextId.number) : null,
    shownAs:
      nextId.kind === 'none'
        ? {kind: 'none', why: nextId.reason}
        : shownAfterFiling({
            filed: {
              // Only used when the export does not hold it yet: it was filed
              // just now, so it is the newest of its number.
              createdAt: new Date().toISOString(),
              id: created.id,
              labels,
              priority: valid.priority,
            },
            read: options.readShownIds ?? readShownQuestionIds,
            session: resolution,
          }),
    timer:
      valid.timeoutHours == null
        ? null
        : {fromFlag: valid.timeoutFromFlag, hours: valid.timeoutHours},
    tryCheckNotRun: tryIt.kind === 'notRun' ? tryIt.why : null,
    unlinkedWhy,
  };
}

/**
 * home-base-nt6em.5.3 T9: the timer, in the asking session's own output and
 * nowhere in Part 1, worded with "may": nothing starts a session today. A P1
 * gets a line that says it has no timer; any other question with no timer
 * gets nothing.
 */
function askTimerLines(
  outcome: Extract<ThreadAskOutcome, {kind: 'filed'}>,
): string[] {
  const {timer} = outcome;
  // A P1 says so: P0 and P1 are blocking, so no timer resumes its session.
  if (timer == null && outcome.priority === 1) {
    return [
      '',
      '⏱️ No timer: this is a P1, so its session is not restarted until Justin answers.',
    ];
  }
  if (timer == null) return [];
  const how = timer.fromFlag
    ? 'set with --timeout'
    : `the default for a P${outcome.priority}`;
  // A blank line first, so the line before "Justin will see:" stays the
  // first line or its id warning, followed by a blank, as before.
  return [
    '',
    `⏱️ Timer: ${timer.hours} hours, ${how}. If it runs out with no answer, a restart of this session may act on the default.`,
  ];
}

/** The text in the brackets of the question's line, as the report shows it. */
function askBracket(
  outcome: Extract<ThreadAskOutcome, {kind: 'filed'}>,
): null | string {
  switch (outcome.shownAs.kind) {
    case 'short':
      return outcome.shownAs.text;
    case 'beadId':
      return outcome.id;
    case 'none':
    case 'unchecked':
      return null;
  }
}

/** The warning under the first line, when the question has no usable short id. */
function askIdWarning(
  outcome: Extract<ThreadAskOutcome, {kind: 'filed'}>,
): string[] {
  const {shownAs} = outcome;
  switch (shownAs.kind) {
    case 'short':
      return [];
    case 'none':
      return [
        `⚠️ No id like Q107 yet, so refer to it by its bead id: ${outcome.id}. The next thread status tries again. Why: ${shownAs.why}`,
      ];
    case 'beadId':
      return [
        `⚠️ The report shows this question by its bead id, because ${shownAs.why}. Answer it by its bead id: ${outcome.id}.`,
      ];
    case 'unchecked':
      return [
        `⚠️ Could not check which id the report shows for this question, so refer to it by its bead id: ${outcome.id}. Why: ${shownAs.why}`,
      ];
  }
}

/** Where a filed question went, in words: `for <id>: <title>` or why not linked. */
export function askLinkWords(
  outcome: Extract<ThreadAskOutcome, {kind: 'filed'}>,
): string {
  return outcome.request != null
    ? `for ${outcome.request.id}: ${outcome.request.title}`
    : `not linked to a request: ${outcome.unlinkedWhy ?? 'none named'}`;
}

/** D7: how a resolved `--about` reads in the asking session's own output. */
function aboutViaWords(resolved: {beadId: string; via: AboutVia}): string {
  switch (resolved.via.kind) {
    case 'chain':
      return `${resolved.beadId}, the first session of chain ${resolved.via.name}`;
    case 'sessionBead':
      return resolved.beadId;
    case 'sessionId':
      return `${resolved.beadId}, the session bead of session ${resolved.via.sessionId}`;
  }
}

/**
 * home-base-zoaly D7: which session `--about` recorded, in the asking
 * session's own output, so a chain name or a session id shows the session
 * bead it became. Nothing without `--about`.
 */
function askAboutLines(
  outcome: Extract<ThreadAskOutcome, {kind: 'filed'}>,
): string[] {
  const about = outcome.aboutSession ?? null;
  if (about == null) return [];
  return ['', `🔗 About: ${aboutViaWords(about)}`];
}

/** home-base-5igc3.127.1: the change notes, each with a blank line before it. */
function askChangeLines(
  outcome: Extract<ThreadAskOutcome, {kind: 'filed'}>,
): string[] {
  return (outcome.changeNotes ?? []).flatMap((note) => ['', note]);
}

/**
 * The lines an ask outcome prints, and its exit code. `about` (D7) is the
 * focus root for a question filed with `--about`; absent, its Its tab line
 * is the bare command with where to run it.
 */
export function describeAskOutcome(
  outcome: ThreadAskOutcome,
  style: OutputStyle,
  about: AboutSessionRender = {},
): {exitCode: 0 | 1 | 2; lines: string[]} {
  switch (outcome.kind) {
    case 'filed':
      // home-base-sg9q9.11 F4: only what the report shows. The first line
      // keeps the shape `ask <bead id> · …`, which a caller parses (1cecf024).
      return {
        exitCode: 0,
        lines: [
          `ask ${outcome.id} · ${outcome.shownAs.kind === 'short' ? `${outcome.shownAs.text} · ` : ''}${priorityBadge(outcome.priority)} · filed under ${outcome.parent} (${askLinkWords(outcome)})`,
          ...askIdWarning(outcome),
          ...askTimerLines(outcome),
          ...askAboutLines(outcome),
          ...askChangeLines(outcome),
          '',
          'Justin will see:',
          '',
          renderAsk(
            {
              description: outcome.description,
              id: outcome.id,
              labels:
                outcome.aboutSession == null
                  ? []
                  : [aboutSessionLabel(outcome.aboutSession.beadId)],
              priority: outcome.priority,
              title: outcome.question,
            },
            1,
            style,
            // Markdown when piped: Claude may paste it, and Claude Code drops
            // one empty line between list items (home-base-j8q3e.1.10 F7).
            2,
            null,
            askBracket(outcome),
            true,
            about,
          ),
        ],
      };
    case 'invalid':
      return {exitCode: 2, lines: [`thread ask: refused — ${outcome.reason}`]};
    case 'permissionNotNeeded':
      return {exitCode: 2, lines: [renderPermissionRefusal(outcome, style)]};
    case 'changeNotNamed':
      return {
        exitCode: 2,
        lines: [renderChangeRefusal(outcome.commands, style)],
      };
    case 'onlyToTry':
      return {exitCode: 2, lines: [renderTryRefusal(outcome.command, style)]};
    case 'checkoutMissing':
      return {
        exitCode: 1,
        lines: [
          `thread ask: refused — this session's beads live in ${outcome.checkoutPath}, which no longer exists (or no longer holds a beads database).`,
        ],
      };
    case 'subagent':
      return {
        exitCode: 1,
        lines: [
          `thread ask: refused — this is a subagent (agent_id=${outcome.agentId}); questions for Justin belong to the session that dispatched it. Report the question to it instead.`,
        ],
      };
    case 'disabled':
    case 'failed':
    case 'noSession':
      return {exitCode: 1, lines: [`thread ask: ${outcome.reason}`]};
  }
}

/**
 * What stderr says of a check that did not run (home-base-8etk4.1 P2,
 * home-base-5igc3.127.3 N7, home-base-5igc3.139.1 T8). One line for all that
 * were stopped by the same thing, which an unreadable config always is.
 */
function checkNotRunLines(
  outcome: Extract<ThreadAskOutcome, {kind: 'filed'}>,
): string[] {
  const notRun = [
    {name: 'permission check', why: outcome.permissionCheckNotRun ?? null},
    {name: 'try check', why: outcome.tryCheckNotRun ?? null},
    {name: 'change check', why: outcome.changeCheckNotRun ?? null},
  ];
  const reasons = new Set(
    notRun.flatMap(({why}) => (why == null ? [] : [why])),
  );
  return [...reasons].map((reason) => {
    const [first, ...others] = notRun
      .filter(({why}) => why === reason)
      .map(({name}) => name);
    const nor = others.map((name) => `, nor did the ${name}`).join('');
    const how =
      first === 'change check' ? 'filed without it' : 'filed unchecked';
    return `thread ask: the ${first} did not run${nor}, so the question was ${how}: ${oneLine(reason)}`;
  });
}

/** `thread ask`: validate, file, print, return the exit code. */
export async function runThreadAsk(options: ThreadAskOptions): Promise<number> {
  const outcome = await fileAsk(options);
  // The refusal goes to stderr, so its style is that stream's.
  const style =
    options.style ??
    outputStyle(
      outcome.kind === 'permissionNotNeeded' ||
        outcome.kind === 'onlyToTry' ||
        outcome.kind === 'changeNotNamed'
        ? process.stderr
        : process.stdout,
    );
  if (outcome.kind === 'filed') {
    for (const line of checkNotRunLines(outcome)) console.error(line);
  }
  // home-base-4ay2j D1: the one loud line, on stderr so stdout keeps its shape.
  if (outcome.kind === 'filed' && outcome.repair != null) {
    console.error(outcome.repair.line);
  }
  // home-base-zoaly D7: one git call for the Its tab line, and only for a
  // question filed with --about. home-base-5igc3.127.1 S5: and for one that
  // carries a change, whose command and commits it prints.
  let about: AboutSessionRender = {};
  if (outcome.kind === 'filed') {
    const {entries} = askChangesOf(outcome.fields.context);
    if (outcome.aboutSession != null || entries.length > 0) {
      const {resolveFocusRoot} = await import('./focus-command');
      about = {focusRoot: resolveFocusRoot(options.cwd ?? process.cwd())};
    }
    if (entries.length > 0) {
      const {readChangeCommits} = await import('./ask-changes-git');
      about = {
        ...about,
        changeCommits: readChangeCommits(entries, {
          env: options.env ?? process.env,
        }),
      };
    }
  }
  const {exitCode, lines} = describeAskOutcome(outcome, style, about);
  const write = exitCode === 0 ? console.log : console.error;
  for (const line of lines) write(line);
  return exitCode;
}
