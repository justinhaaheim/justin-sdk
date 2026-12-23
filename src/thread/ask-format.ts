/**
 * A QUESTION for Justin (an "ask"), as a bead (status report v4, epic
 * home-base-vzwbj.4 D1/D3; built by home-base-vzwbj.4.2).
 *
 * The bead itself carries the question (its TITLE), the priority (its
 * PRIORITY, P0–P4) and the labels `ask` + `sid:<session id>`. Everything else
 * Claude gives `thread ask` — a short header, context bullets, options with the
 * recommended one, the default, the form — is written into the bead's
 * DESCRIPTION in ONE fixed grammar that this module both writes and parses:
 *
 *   Form: pick
 *   Header: Export DB
 *
 *   Context:
 *   - The nightly export reads every table.
 *   - Postgres is already running.
 *
 *   Options:
 *   a. (Recommended) Postgres: already running, one less service
 *   b. SQLite: no server, but a second copy of the data
 *
 *   Default: I use Postgres.
 *
 * - `Form:` is always first: pick | approve | answer | do.
 * - `Header:` is optional (AskUserQuestion's short chip, ≤ 12 characters).
 * - `Run: <command>` is optional and only follows `Form: approve`
 *   (home-base-vy95a.17.1 D2): the one exact command the question asks him to
 *   approve, for `thread run-approved`. It sits after `Header:` (or after
 *   `Form:` when there is no header), and its command passes
 *   `runCommandProblem`, so it is one line that `oneLine` leaves unchanged.
 * - `Context:` and `Options:` are optional blocks. Options are lettered from
 *   `a` in order, there are none or at least two, and at most one carries
 *   `(Recommended) `. An option is `<Label>` or `<Label>: <why>`, split on the
 *   FIRST colon+space, so a why may itself contain colons (and a label never
 *   does: `--option` splits it the same way).
 * - Last comes EITHER `Default: <what Claude does if he never answers>` OR
 *   `No default: <why>` — a P0 records `No default: the session stops here`
 *   (it has none by definition) and a P4 filed without one records `No
 *   default: FYI, no reply expected`. Two keys, not a sentinel value, so no
 *   default text can be mistaken for "none".
 * - Every value is ONE line; blank lines between blocks carry nothing and are
 *   skipped. Anything else is a parse failure, and callers render the raw
 *   description under a ⚠️ line — never nothing (`renderAsks`).
 *
 * CONTRACT later dispatches rely on: `parseAsk(description)` →
 * `{ok: true, ask} | {ok: false, raw, reason}`, and the close-reason prefixes
 * below (`answer:`, `done: Justin`, `archived:`), and the label `archived`.
 *
 * Other labels on a question, each spelled only by a constant below and never
 * in the description, so the grammar above stays fixed and an older SDK still
 * parses every question: `default-judged`, `risky-default`, `default-waits`,
 * `run-approval`,
 * `run-used`, and `timeout:<N>h`, the timer on an optional question
 * (home-base-nt6em.5.3 T1): N whole hours, 1 to 2160, counted from the bead's
 * created time. `thread ask` writes it on every question that gets a timer, so
 * a later change to the defaults never moves an old question's deadline.
 * `readTimeout` reads it back, and a malformed one is `invalid`, never the
 * default (T3).
 */

export const ASK_LABEL = 'ask';
export const QUESTION_BEAD_TYPE = 'question';

/**
 * home-base-nt6em.5.1 D4: `thread ask --risky-default` labels the question
 * this way when its default deletes, publishes, spends, touches a real account
 * or cannot be undone cheaply. home-base's `session-restart` never restarts a
 * session on such a default. A label, not a description line, so the grammar
 * below is unchanged and every older question still parses.
 */
export const RISKY_DEFAULT_LABEL = 'risky-default';

/**
 * home-base-qzftf.34.2 F2: `thread ask --default-waits` labels the question
 * this way when its default builds, changes or runs nothing until Justin
 * answers ("nothing moves until you answer", "it stays off until you turn it
 * on", "I do not run it"). Such a default is never "used": `thread
 * default-used` refuses the question, and What to mark never names it, so
 * his pending decision stays in his inbox. A label, like `risky-default`.
 */
export const DEFAULT_WAITS_LABEL = 'default-waits';

/**
 * home-base-nt6em.5.1 F2: `thread ask` puts this label on EVERY question it
 * files that has a default, marked risky or not. It means "filed by an SDK in
 * which a default could be marked risky", so a reader can tell a default that
 * was judged from one filed where `--risky-default` did not exist. A date
 * cannot tell them apart: a repo pinning an older SDK files questions today.
 */
export const DEFAULT_JUDGED_LABEL = 'default-judged';

/**
 * home-base-vy95a.17.1 D2: `thread ask --approve --run '<command>'` labels
 * the question this way. Its description holds the `Run:` line.
 */
export const RUN_APPROVAL_LABEL = 'run-approval';

/**
 * home-base-vy95a.17.1 D3 check 5: `thread run-approved` puts this label on
 * the question before it runs the command, and refuses a question that
 * carries it. A session can remove a label, so it is a one-shot mark against
 * mistakes, not a boundary (D4).
 */
export const RUN_USED_LABEL = 'run-used';

/**
 * home-base-8etk4.1: `thread ask --anyway '<why>'` labels the question this
 * way when the permission check would have refused it, so the overrides can be
 * counted. Its reason is the question's first context line. The try check
 * (home-base-5igc3.139.1) uses the same label.
 */
export const ASKED_ANYWAY_LABEL = 'asked-anyway';

/** D2: the longest command `--run` takes. */
export const RUN_MAX = 500;

/**
 * home-base-zoaly D7: `thread ask --about <session>` labels the question
 * `about-session:<session bead id>`, the other session it is about. For a
 * chain name it is the chain's first session bead: `thread focus` walks
 * forward from it to the newest session. Only this module spells it.
 */
export const ABOUT_SESSION_LABEL_PREFIX = 'about-session:';

/** D7: the label naming the session a question is about. */
export function aboutSessionLabel(sessionBeadId: string): string {
  return `${ABOUT_SESSION_LABEL_PREFIX}${sessionBeadId}`;
}

/**
 * D7: the session a question is about, from its labels. `several` when it
 * carries more than one different one (labels can be edited by hand), so a
 * caller never picks one of them silently; `empty` for a label naming nothing.
 */
export type AboutSessionOf =
  | {beadId: string; kind: 'one'}
  | {beadIds: string[]; kind: 'several'}
  | {kind: 'empty'}
  | {kind: 'none'};

export function aboutSessionOf(
  labels: null | readonly string[] | undefined,
): AboutSessionOf {
  const named = (labels ?? [])
    .filter((label) => label.startsWith(ABOUT_SESSION_LABEL_PREFIX))
    .map((label) => label.slice(ABOUT_SESSION_LABEL_PREFIX.length).trim());
  if (named.length === 0) return {kind: 'none'};
  const beadIds = [...new Set(named.filter((id) => id !== ''))];
  const [only] = beadIds;
  if (beadIds.length === 0 || only == null) return {kind: 'empty'};
  return beadIds.length === 1
    ? {beadId: only, kind: 'one'}
    : {beadIds, kind: 'several'};
}

/**
 * home-base-nt6em.5.3 T1: the timer on an optional question is the label
 * `timeout:<N>h`. Only this module spells it: `thread ask` writes it, and
 * home-base's `session-restart` reads it with `readTimeout`.
 */
export const TIMEOUT_LABEL_PREFIX = 'timeout:';
/** T1: the shortest timer, in hours. */
export const TIMEOUT_MIN_HOURS = 1;
/** T1: the longest timer, in hours (90 days). */
export const TIMEOUT_MAX_HOURS = 2160;
/**
 * T1, as Justin set it on 2026-11-28: the timer a P2 or P3 question gets when
 * `--timeout` is not given, one delay for every priority that has one ("let's
 * just use the same delay for every non-blocking question for right now: 24
 * hours"). A P1 gets no timer: P0 and P1 are blocking, so a P1's session waits
 * for his answer. A constant, not a config key (anti-decision for now).
 */
export const DEFAULT_TIMEOUT_HOURS = 24;

/** T2: the priorities whose questions get a timer, P2 and P3. */
export function priorityHasTimer(priority: number | null): boolean {
  return priority === 2 || priority === 3;
}

const HOURS_PER_DAY = 24;
const MS_PER_HOUR = 3_600_000;

/** What `parseTimeoutFlag` makes of one `--timeout` value. */
export type TimeoutFlag =
  | {hours: number; ok: true}
  | {ok: false; reason: string};

/**
 * T2: one `--timeout` value as typed: `<N>h` or `<N>d`, N a whole number, the
 * result 1 to 2160 hours. Nothing is trimmed, so `48 h` is refused like `48`,
 * `1.5d` and `2w`. The reason is one clause, for the caller to wrap. Pure.
 */
export function parseTimeoutFlag(raw: string): TimeoutFlag {
  if (raw === '') return {ok: false, reason: 'the value is empty'};
  const match = /^([0-9]+)([dh])$/.exec(raw);
  if (match == null) {
    return {
      ok: false,
      reason: `${JSON.stringify(raw)} is not <N>h or <N>d with N a whole number`,
    };
  }
  const count = Number(match[1]);
  const hours = match[2] === 'd' ? count * HOURS_PER_DAY : count;
  if (hours < TIMEOUT_MIN_HOURS || hours > TIMEOUT_MAX_HOURS) {
    return {
      ok: false,
      reason: `${raw} is ${hours} hours, and a timer is ${TIMEOUT_MIN_HOURS} to ${TIMEOUT_MAX_HOURS} hours (90 days)`,
    };
  }
  return {hours, ok: true};
}

/**
 * T1: the label for a timer of `hours`, always in hours (`3d` is written
 * `timeout:72h`). Throws on hours that `parseTimeoutFlag` would not give:
 * that is a bug in the caller, and a label nothing can read must never be
 * written.
 */
export function timeoutLabel(hours: number): string {
  if (
    !Number.isInteger(hours) ||
    hours < TIMEOUT_MIN_HOURS ||
    hours > TIMEOUT_MAX_HOURS
  ) {
    throw new Error(
      `timeoutLabel: ${hours} is not a whole number of hours from ${TIMEOUT_MIN_HOURS} to ${TIMEOUT_MAX_HOURS}`,
    );
  }
  return `${TIMEOUT_LABEL_PREFIX}${hours}h`;
}

/**
 * T3: a question's timer, read from its labels.
 * - `label`: one well-formed `timeout:<N>h` label.
 * - `priorityDefault`: no `timeout:` label and a P2 or P3, so the question
 *   was filed before `thread ask` wrote the label; it gets
 *   `DEFAULT_TIMEOUT_HOURS`.
 * - `none`: no `timeout:` label and any other priority (P0, P1, P4, unknown).
 * - `invalid`: two or more `timeout:` labels, or one that is not exactly
 *   `timeout:<N>h` with N in range. Never the default (critical rule 7): a
 *   reader keeps the session out and prints the reason.
 *
 * A `timeout:` label is read and checked at any priority, P1 included: what a
 * timer on a P1 means is the reader's decision, not this module's.
 */
export type QuestionTimeout =
  | {hours: number; kind: 'label'}
  | {hours: number; kind: 'priorityDefault'}
  | {kind: 'invalid'; reason: string}
  | {kind: 'none'};

/** T3: read the timer from a question's labels and priority. Pure. */
export function readTimeout(
  labels: readonly string[],
  priority: number | null,
): QuestionTimeout {
  const timers = labels.filter((label) =>
    label.startsWith(TIMEOUT_LABEL_PREFIX),
  );
  if (timers.length > 1) {
    return {
      kind: 'invalid',
      reason: `the question carries ${timers.length} timeout labels (${timers.join(', ')}); it may carry one`,
    };
  }
  const [label] = timers;
  if (label == null) {
    return priorityHasTimer(priority)
      ? {hours: DEFAULT_TIMEOUT_HOURS, kind: 'priorityDefault'}
      : {kind: 'none'};
  }
  const match = /^([0-9]+)h$/.exec(label.slice(TIMEOUT_LABEL_PREFIX.length));
  const hours = match == null ? null : Number(match[1]);
  // The exact spelling `timeoutLabel` writes, so `timeout:048h` is refused.
  if (
    hours == null ||
    hours < TIMEOUT_MIN_HOURS ||
    hours > TIMEOUT_MAX_HOURS ||
    label !== timeoutLabel(hours)
  ) {
    return {
      kind: 'invalid',
      reason: `the label ${label} is not ${TIMEOUT_LABEL_PREFIX}<N>h with N a whole number of hours from ${TIMEOUT_MIN_HOURS} to ${TIMEOUT_MAX_HOURS}`,
    };
  }
  return {hours, kind: 'label'};
}

/**
 * T1: when a timer of `hours` runs out: the question's created time plus
 * `hours`. Null when the created time is null or is not an ISO 8601 date and
 * time with a zone (`2026-11-28T13:24:43.293939Z`, as br writes it): a time
 * that `Date.parse` would read in the local zone, or guess at, is not a
 * deadline. Fractions are cut to milliseconds first, as `parseInstant` in
 * answer-store.ts does (that module imports this one, so it cannot be used
 * here). Pure.
 */
export function timeoutDeadline(
  createdAt: string | null,
  hours: number,
): Date | null {
  if (createdAt == null) return null;
  const iso =
    /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]+)?)?(Z|[+-][0-9]{2}:[0-9]{2})$/;
  if (!iso.test(createdAt)) return null;
  const ms = Date.parse(createdAt.replace(/(\.[0-9]{3})[0-9]+/, '$1'));
  if (Number.isNaN(ms)) return null;
  return new Date(ms + hours * MS_PER_HOUR);
}

/** Close reasons — the v4 answer store is the bead's close reason, never a comment (critical rule 3.2). */
export const ANSWER_PREFIX = 'answer: ';
export const DEFAULT_TAKEN_PREFIX = 'default taken — ';
export const DONE_PREFIX = 'done: Justin';
export const ARCHIVED_PREFIX = 'archived: ';
export const ARCHIVED_LABEL = 'archived';

/**
 * home-base-qzftf.34 DU1: a session went ahead on the question's default
 * because Justin did not answer before its timer ran out. Kept distinct from
 * `DEFAULT_TAKEN_PREFIX`, which is HIS choice of the default (it is written
 * after `answer: `); `default used` is a session's, and is not an answer. The
 * question is closed with `defaultUsedReason` and labelled
 * `DEFAULT_USED_LABEL`, so it leaves every open-question list.
 */
export const DEFAULT_USED_PREFIX = 'default used: ';
export const DEFAULT_USED_LABEL = 'default-used';
/**
 * DU5: he answered a question after its default was used. The close reason
 * becomes `answer after default used: <his text> (earlier: <the DU1 reason>)`
 * and the question gets `ANSWERED_AFTER_DEFAULT_LABEL`, keeping
 * `DEFAULT_USED_LABEL`, so it is still found as one whose default was used.
 */
export const ANSWER_AFTER_DEFAULT_PREFIX = 'answer after default used: ';
export const ANSWERED_AFTER_DEFAULT_LABEL = 'answered-after-default';
const EARLIER_OPEN = ' (earlier: ';

/** DU1: what the mark says, each part as written in the close reason. */
export interface DefaultUsedMark {
  /** When the timer ran out, ISO 8601. */
  deadline: string;
  /** The default's text, as the question's `Default:` line holds it. */
  defaultText: string;
  /** The session bead of the session that went ahead. */
  session: string;
  /** When it went ahead, ISO 8601. */
  usedAt: string;
}

/** DU1: the close reason `thread default-used` writes. Pure. */
export function defaultUsedReason(mark: DefaultUsedMark): string {
  return `${DEFAULT_USED_PREFIX}${mark.defaultText} (no answer by ${mark.deadline}; ${mark.session} went ahead at ${mark.usedAt})`;
}

// The tail is anchored at the end and holds no spaces in its values, so a
// default text that itself holds parentheses still reads back whole.
const DEFAULT_USED_TAIL =
  / \(no answer by ([^\s;()]+); ([^\s;()]+) went ahead at ([^\s;()]+)\)$/u;

/**
 * DU1: a `defaultUsedReason` read back, or null when `reason` is not one
 * (critical rule 7: never a half-read mark). Pure.
 */
export function parseDefaultUsedReason(
  reason: null | string,
): DefaultUsedMark | null {
  if (reason?.startsWith(DEFAULT_USED_PREFIX) !== true) return null;
  const rest = reason.slice(DEFAULT_USED_PREFIX.length);
  const tail = DEFAULT_USED_TAIL.exec(rest);
  if (tail == null) return null;
  const [, deadline, session, usedAt] = tail;
  const defaultText = rest.slice(0, tail.index);
  if (
    defaultText === '' ||
    deadline == null ||
    session == null ||
    usedAt == null
  ) {
    return null;
  }
  return {deadline, defaultText, session, usedAt};
}

/** DU5: the close reason an answer given after DU1 is stored as. Pure. */
export function answerAfterDefaultReason(
  text: string,
  defaultUsed: string,
): string {
  return `${ANSWER_AFTER_DEFAULT_PREFIX}${text}${EARLIER_OPEN}${defaultUsed})`;
}

/** DU5: an `answerAfterDefaultReason` read back. */
export interface AnswerAfterDefault {
  /** The DU1 close reason it replaced, whole. */
  earlier: string;
  /** That reason read back. */
  mark: DefaultUsedMark;
  /** His answer, verbatim. */
  text: string;
}

/**
 * DU5: read an `answerAfterDefaultReason` back, or null when `reason` is not
 * one. His text may itself hold ` (earlier: `, so each place it occurs is
 * tried from the last, and the first whose remainder is a whole DU1 reason
 * wins. Pure.
 */
export function parseAnswerAfterDefault(
  reason: null | string,
): AnswerAfterDefault | null {
  if (reason?.startsWith(ANSWER_AFTER_DEFAULT_PREFIX) !== true) return null;
  const rest = reason.slice(ANSWER_AFTER_DEFAULT_PREFIX.length);
  if (!rest.endsWith(')')) return null;
  let at = rest.lastIndexOf(EARLIER_OPEN);
  while (at >= 0) {
    const earlier = rest.slice(at + EARLIER_OPEN.length, -1);
    const mark = parseDefaultUsedReason(earlier);
    if (mark != null) return {earlier, mark, text: rest.slice(0, at)};
    at = at === 0 ? -1 : rest.lastIndexOf(EARLIER_OPEN, at - 1);
  }
  return null;
}

/**
 * home-base-qx61b.2 R1: the light records `thread fyi` and `thread reply` file,
 * one label each beside the session's `sid:` label. Spelled only here, so the
 * triage app imports them and nothing else spells them. A record is a bead of
 * RECORD_BEAD_TYPE with NO parent: session-tree.ts reads every child of the
 * session bead that is not a question as a request.
 */
export const FYI_LABEL = 'fyi';
export const REPLY_LABEL = 'reply';
/** R1: a record is information, not work. */
export const RECORD_BEAD_TYPE = 'docs';

/** The question is the bead title; detail goes in `--context` (design item 1). */
export const QUESTION_MAX = 200;
/** AskUserQuestion's header cap. */
export const HEADER_MAX = 12;

export const P0_NO_DEFAULT = 'the session stops here';
export const P4_NO_DEFAULT = 'FYI, no reply expected';

export type AskForm = 'answer' | 'approve' | 'do' | 'pick';

export const ASK_FORMS: readonly AskForm[] = [
  'pick',
  'approve',
  'answer',
  'do',
];

export interface AskOption {
  label: string;
  /** The text after the first `: `, or null when the option is a bare label. */
  why: string | null;
}

/** What happens if Justin never answers. */
export type AskDefault =
  | {kind: 'none'; why: string}
  | {kind: 'text'; text: string};

/** The structured fields of one ask — everything but the question and the priority. */
export interface AskFields {
  context: string[];
  default: AskDefault;
  form: AskForm;
  header: string | null;
  options: AskOption[];
  /** Index into `options` of the recommended one, or null. */
  recommended: number | null;
  /**
   * home-base-vy95a.17.1 D2: the `Run:` line, the one exact command to
   * approve. Absent (not null) when the question has none, so every older
   * question's fields read exactly as before.
   */
  run?: string;
}

export type ParsedAsk =
  | {ask: AskFields; ok: true}
  | {ok: false; raw: string; reason: string};

/** Whitespace collapsed: every grammar value is one line. */
export function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * home-base-vy95a.17.1 D2: why `command` cannot be a `--run` command, or null
 * when it can. It must appear literally inside single quotes on a command
 * line, so it holds no newline, single quote, backslash or backtick, and it
 * must survive the description grammar unchanged, so `oneLine` must leave it
 * as it is (no leading or trailing space, no run of spaces, no tab). Pure.
 */
export function runCommandProblem(command: string): null | string {
  if (command === '') return 'the command is empty';
  if (command.length > RUN_MAX) {
    return `the command is ${command.length} characters; the limit is ${RUN_MAX}`;
  }
  if (/[\n\r]/.test(command)) return 'the command holds a newline';
  if (command.includes("'")) return 'the command holds a single quote';
  if (command.includes('\\')) return 'the command holds a backslash';
  if (command.includes('`')) return 'the command holds a backtick';
  if (oneLine(command) !== command) {
    return 'the command holds a tab, a run of spaces, or a leading or trailing space';
  }
  return null;
}

/** The letter of option `index`: a, b, c, … */
export function optionLetter(index: number): string {
  return String.fromCharCode('a'.charCodeAt(0) + index);
}

/** The index of option letter `letter`, or null when it is not a single a–z letter. */
export function optionIndex(letter: string): number | null {
  const normal = letter.trim().toLowerCase();
  if (!/^[a-z]$/.test(normal)) return null;
  return normal.charCodeAt(0) - 'a'.charCodeAt(0);
}

const RECOMMENDED_MARK = '(Recommended) ';
const OPTION_SPLIT = ': ';

/**
 * One `--option "Label: why"`, split on the FIRST colon+space so a why that
 * contains colons survives. No `: ` → a bare label.
 */
export function parseOptionFlag(raw: string): AskOption {
  const text = oneLine(raw);
  const at = text.indexOf(OPTION_SPLIT);
  if (at === -1) return {label: text, why: null};
  const label = text.slice(0, at).trim();
  const why = text.slice(at + OPTION_SPLIT.length).trim();
  return {label, why: why === '' ? null : why};
}

/** One option line's text, without its letter. */
function optionText(option: AskOption, recommended: boolean): string {
  const body =
    option.why == null
      ? option.label
      : `${option.label}${OPTION_SPLIT}${option.why}`;
  return `${recommended ? RECOMMENDED_MARK : ''}${body}`;
}

/** The description the ask bead carries. `parseAsk` reads it back exactly. */
export function renderAskDescription(ask: AskFields): string {
  const blocks: string[] = [];
  const head = [`Form: ${ask.form}`];
  if (ask.header != null) head.push(`Header: ${ask.header}`);
  if (ask.run != null) head.push(`Run: ${ask.run}`);
  blocks.push(head.join('\n'));
  if (ask.context.length > 0) {
    blocks.push(
      ['Context:', ...ask.context.map((line) => `- ${line}`)].join('\n'),
    );
  }
  if (ask.options.length > 0) {
    blocks.push(
      [
        'Options:',
        ...ask.options.map(
          (option, index) =>
            `${optionLetter(index)}. ${optionText(option, index === ask.recommended)}`,
        ),
      ].join('\n'),
    );
  }
  blocks.push(
    ask.default.kind === 'text'
      ? `Default: ${ask.default.text}`
      : `No default: ${ask.default.why}`,
  );
  return blocks.join('\n\n');
}

function isForm(value: string): value is AskForm {
  return (ASK_FORMS as readonly string[]).includes(value);
}

/** `Key: value` → value, or null when the line is not that key. */
function valueOf(line: string, key: string): string | null {
  const prefix = `${key}: `;
  return line.startsWith(prefix) ? line.slice(prefix.length) : null;
}

/**
 * Read an ask description back. STRICT: the keys, their order, the option
 * letters and the one-recommendation rule are all checked, and anything else
 * is `{ok: false, raw, reason}` so the caller can show the text as written.
 */
export function parseAsk(description: string | null): ParsedAsk {
  const raw = description ?? '';
  const fail = (reason: string): ParsedAsk => ({ok: false, raw, reason});
  const lines = raw
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line.trim() !== '');
  if (lines.length === 0) return fail('the description is empty');

  let cursor = 0;
  const next = (): string | null => lines[cursor] ?? null;

  const formText = valueOf(next() ?? '', 'Form');
  if (formText == null) return fail('the first line is not "Form: …"');
  if (!isForm(formText)) {
    return fail(
      `Form ${JSON.stringify(formText)} is not one of ${ASK_FORMS.join(', ')}`,
    );
  }
  cursor += 1;

  let header: string | null = null;
  const headerText = valueOf(next() ?? '', 'Header');
  if (headerText != null) {
    if (headerText.trim() === '') return fail('Header is empty');
    header = headerText;
    cursor += 1;
  }

  // home-base-vy95a.17.1 D2: the optional `Run:` line, approve only, and a
  // command that `--run` would have taken (strict, like every other key).
  let run: null | string = null;
  const runText = valueOf(next() ?? '', 'Run');
  if (runText != null) {
    if (formText !== 'approve') {
      return fail(`a "Run:" line needs "Form: approve", not ${formText}`);
    }
    const problem = runCommandProblem(runText);
    if (problem != null) return fail(`the "Run:" line is refused: ${problem}`);
    run = runText;
    cursor += 1;
  }

  const context: string[] = [];
  if (next() === 'Context:') {
    cursor += 1;
    while (next()?.startsWith('- ') === true) {
      context.push((next() ?? '').slice(2));
      cursor += 1;
    }
    if (context.length === 0) return fail('"Context:" has no "- " lines');
  }

  const options: AskOption[] = [];
  let recommended: number | null = null;
  if (next() === 'Options:') {
    cursor += 1;
    for (;;) {
      const line = next();
      const letter = optionLetter(options.length);
      if (line == null) break;
      if (!line.startsWith(`${letter}. `)) break;
      let text = line.slice(letter.length + 2);
      if (text.startsWith(RECOMMENDED_MARK)) {
        if (recommended != null)
          return fail('more than one option is (Recommended)');
        recommended = options.length;
        text = text.slice(RECOMMENDED_MARK.length);
      }
      const option = parseOptionFlag(text);
      if (option.label === '') return fail(`option ${letter} has no label`);
      options.push(option);
      cursor += 1;
    }
    if (options.length < 2) {
      return fail(
        `"Options:" lists ${options.length} lettered option(s); a choice needs two or more, lettered from a`,
      );
    }
  }

  const last = next() ?? '';
  const defaultText = valueOf(last, 'Default');
  const noDefault = valueOf(last, 'No default');
  let askDefault: AskDefault;
  if (defaultText != null && defaultText.trim() !== '') {
    askDefault = {kind: 'text', text: defaultText};
  } else if (noDefault != null && noDefault.trim() !== '') {
    askDefault = {kind: 'none', why: noDefault};
  } else {
    return fail(
      `expected "Default: …" or "No default: …", found ${JSON.stringify(last.slice(0, 80))}`,
    );
  }
  cursor += 1;
  if (cursor !== lines.length) {
    return fail(
      `unexpected text after the default: ${JSON.stringify((next() ?? '').slice(0, 80))}`,
    );
  }

  return {
    ask: {
      context,
      default: askDefault,
      form: formText,
      header,
      options,
      recommended,
      ...(run == null ? {} : {run}),
    },
    ok: true,
  };
}
