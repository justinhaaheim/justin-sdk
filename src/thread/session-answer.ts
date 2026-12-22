/**
 * `thread answer` with the sessionBeads knob ON — Justin answers the session's
 * open questions in his terminal (status report v4, epic home-base-vzwbj.4
 * D5; built by home-base-vzwbj.4.2). With the knob off, command.ts runs the
 * old answer page / `--classic` walk (answer-ui.ts) exactly as before.
 *
 *   thread answer [session bead id | session id | question id]
 *       walks the session's OPEN questions, most urgent first. Each is printed
 *       in full, then one line is read:
 *         text   → br close <id> --reason "answer: <text>"
 *         Enter  → skipped; it stays open
 *         d      → "answer: default taken — <default>" (refused for a P0,
 *                  which has no default by definition)
 *       Each answer is written before the next question is shown, so a ctrl-C
 *       mid-walk loses nothing already typed.
 *   thread answer --ask <id> "<text>"
 *       answers one question, no prompt. <id> is its bead id, or its short id
 *       (`Q107`, or the older `BD107`; home-base-1rxt0.4 D4, home-base-4wfoz
 *       D2, home-base-88y8m D6): the one open question of this session that
 *       holds it. A `BD<n>` from an older report (per chain) still answers when
 *       it names one question here; an id this session does not hold, or that
 *       names two, is refused with where it lives, and nothing is written. A
 *       `Q<n>` at or below 99 could be a list position: refused with a
 *       question back, and nothing is written (D6).
 *   thread answer --ask <Q n | bead id> --relay "<text>"
 *       answers a question of any session in any repo at its source
 *       (home-base-l2ejg.6, D8; question-relay.ts). No session is needed.
 *       `--dry-run` runs every step and writes nothing; `--json` prints one
 *       JSON object instead of lines (home-base-qx61b.1). Both need --relay.
 *
 * The answer is the question bead's CLOSE REASON, never a comment (critical
 * rule 3.2). The web answer page is not retargeted in this push (D5).
 *
 * Exit: 0 ran (answered, skipped, or nothing open) · 1 a write or a read
 * failed, or the session/question could not be found · 2 usage · 3 (`--relay`
 * only) br was stopped during the write, so it may or may not be recorded
 * (home-base-1cyif C3).
 */

import type {BrIssue} from '../beads/br';
import type {OutputStyle} from '../cli-style';
import type {EnvLike} from './paths';
import type {FoundSession} from './session-select';

import {createInterface} from 'readline';

import {
  brClose,
  brShow,
  describeBrFailed,
  findBeadsWorkspace,
  resolveRecordedBeadsDb,
} from '../beads/br';
import {outputStyle} from '../cli-style';
import {writeStdout} from '../write-stdout';
import {
  closedByDefaultUsed,
  writeAnswerAfterDefault,
} from './answer-after-default';
import {changeRenderOf} from './ask-changes-git';
import {
  ANSWER_PREFIX,
  ASK_LABEL,
  DEFAULT_TAKEN_PREFIX,
  oneLine,
  parseAsk,
  QUESTION_BEAD_TYPE,
} from './ask-format';
import {renderAsk, sortAsks} from './ask-render';
import {
  crossStoreGate,
  type CrossStoreVerdict,
  crossStoreWrite,
  crossStoreWriter,
} from './cross-store';
import {locatedWords, locateQuestionId} from './question-id-locate';
import {
  chainNumbersOf,
  listPositionRefusal,
  parseShortId,
  questionIdLabel,
  questionIdOf,
  type ShortIdRead,
  shortIdText,
} from './question-ids';
import {readShownQuestionIds} from './question-ids-read';
import {
  relayAnswer,
  relayedLines,
  type RelayOutcome,
  wouldRelayLines,
} from './question-relay';
import {readSessionIndex} from './session-index';
import {
  selectSession,
  sessionBeadsKnob,
  sessionBeadsLabelled,
} from './session-select';

/** How the walk talks to the terminal. Tests inject a scripted one. */
export interface AnswerTerminal {
  print(text: string): void;
  /** One line, or null at end of input (ctrl-D, or a closed pipe). */
  readLine(prompt: string): Promise<string | null>;
}

export interface SessionAnswerOptions {
  /** `--ask <id>`: answer this one question with `text`, no prompt. */
  ask: string | null;
  cwd?: string;
  /**
   * `--dry-run` (home-base-qx61b.1), with `relay` only: run the whole relay,
   * the fresh read included, and write nothing (question-relay.ts).
   */
  dryRun?: boolean;
  env?: EnvLike;
  /**
   * `--json` (home-base-qx61b.1), with `relay` only: stdout is one JSON
   * object (`RelayJson`) and nothing else.
   */
  json?: boolean;
  /**
   * `--relay` (home-base-l2ejg.6, D8): answer the `--ask` question wherever it
   * lives, at its source (question-relay.ts). Off, an id this session does
   * not hold is refused with where it lives (D2), exactly as before.
   */
  relay?: boolean;
  /** A session bead id, a session id, or a question id (the positional). */
  selector: string | null;
  /** `--session`, else CLAUDE_CODE_SESSION_ID. */
  sessionId: string | null;
  style?: OutputStyle;
  terminal?: AnswerTerminal;
  /** The one-shot answer text (with `--ask`). */
  text: string | null;
}

/**
 * The exit of a relay whose write may or may not be recorded
 * (home-base-1cyif C3): br was stopped during the close. No other outcome of
 * `thread answer` exits 3.
 */
export const RELAY_MAY_BE_RECORDED_EXIT = 3;

/** The close reason an answer is stored as. */
export function answerReason(text: string): string {
  return `${ANSWER_PREFIX}${text}`;
}

/**
 * Why `--dry-run` or `--json` cannot be used as given, or null
 * (home-base-qx61b.1): both exist only for `--relay`. The CLI checks this
 * before it routes anywhere, so no other form of the command runs, and the
 * walk (which writes) is never reached.
 */
export function relayFlagsMisuse(flags: {
  dryRun: boolean;
  json: boolean;
  relay: boolean;
}): null | string {
  if (flags.relay) return null;
  if (flags.dryRun) {
    return '--dry-run needs --relay: only a relay has a dry run (thread answer --ask <id> --relay --dry-run "<answer>"). Nothing was written.';
  }
  if (flags.json) {
    return '--json needs --relay: only a relay prints JSON (thread answer --ask <id> --relay --json "<answer>"). Nothing was written.';
  }
  return null;
}

/**
 * What `thread answer --relay --json` prints: one object, the same keys every
 * time (home-base-qx61b.1; the fields the triage app's conductor asked for on
 * 2026-11-28). Null is "not established", never "none".
 */
export interface RelayJson {
  /** The close reason, exactly as written or as a dry run would write it; null with no answer text. */
  closeReason: null | string;
  /** The source database's path. */
  database: null | string;
  /** The question bead's id. */
  questionBead: null | string;
  /**
   * Why it was refused, or why it may or may not be recorded: the same text
   * the line form prints after `thread answer: `. null when neither.
   */
  reason: null | string;
  /** True when nothing was written because the relay stopped, or its write failed. */
  refused: boolean;
  repo: null | string;
  /** The bead the question is filed under. */
  sessionBead: null | string;
  /** Its `Q<n>`, or null when it has none. */
  shownId: null | string;
  title: null | string;
  /**
   * True only when the close was written; false when nothing was. null when
   * br was stopped during the close (home-base-1cyif C3), so it may or may
   * not be recorded: `refused` is then false and `reason` says so.
   */
  written: boolean | null;
}

/** A refusal's object: what is known so far, the rest null. */
export function relayRefusalJson(input: {
  known?: Extract<RelayOutcome, {kind: 'failed' | 'refused'}>['known'];
  reason: string;
  text: null | string;
}): RelayJson {
  const text = input.text == null ? '' : oneLine(input.text);
  return {
    closeReason: text === '' ? null : answerReason(text),
    database: input.known?.db ?? null,
    questionBead: input.known?.id ?? null,
    reason: input.reason,
    refused: true,
    repo: input.known?.repo ?? null,
    sessionBead: input.known?.session ?? null,
    shownId: input.known?.shortId ?? null,
    title: input.known?.title ?? null,
    written: false,
  };
}

/** Print one JSON object, and nothing else, on stdout. */
export async function printRelayJson(json: RelayJson): Promise<void> {
  await writeStdout(`${JSON.stringify(json)}\n`);
}

/** The default's text, or why `d` cannot take it. */
export function takeDefault(
  question: Pick<BrIssue, 'description' | 'priority'>,
): {ok: false; reason: string} | {ok: true; reason: string} {
  if (question.priority === 0) {
    return {
      ok: false,
      reason:
        'a P0 has no default — the session is stopped until you answer. Type an answer, or press Enter to skip.',
    };
  }
  const parsed = parseAsk(question.description);
  if (!parsed.ok) {
    return {
      ok: false,
      reason:
        'this question is not in the ask format, so its default is unknown. Type an answer, or press Enter to skip.',
    };
  }
  const text =
    parsed.ask.default.kind === 'text'
      ? parsed.ask.default.text
      : parsed.ask.default.why;
  return {ok: true, reason: answerReason(`${DEFAULT_TAKEN_PREFIX}${text}`)};
}

/**
 * The real terminal: readline's async iterator, which BUFFERS lines. A plain
 * `rl.question()` loses lines that arrive while no question is pending — a
 * piped answer file would drop every line after the first.
 */
function createReadlineTerminal(): {
  close: () => void;
  terminal: AnswerTerminal;
} {
  const rl = createInterface({input: process.stdin, terminal: false});
  const lines = rl[Symbol.asyncIterator]();
  return {
    close: () => rl.close(),
    terminal: {
      print: (text) => console.log(text),
      async readLine(prompt) {
        process.stdout.write(prompt);
        const next = await lines.next();
        if (next.done === true) {
          process.stdout.write('\n');
          return null;
        }
        return next.value;
      },
    },
  };
}

type Located =
  | {db: string; issue: BrIssue; kind: 'found'}
  | {kind: 'failed'; reason: string}
  | {kind: 'notFound'; searched: string[]};

/**
 * `failed` for a bead that no searched DB holds while some DB could not be
 * resolved (home-base-dj5m9.1.6 F3). Shared with session-handoff.
 */
export function notFoundButUnresolved(
  id: string,
  searched: readonly string[],
  unresolved: readonly string[],
): {kind: 'failed'; reason: string} {
  const unique = [...new Set(unresolved)];
  return {
    kind: 'failed',
    reason: `${id} is not in ${searched.length === 0 ? 'any database that could be searched' : searched.join(', ')}, but ${unique.length === 1 ? 'one database' : `${unique.length} databases`} could not be resolved, so it may be there: ${unique.join('; ')}`,
  };
}

/**
 * Find one bead by id: in the DBs of a session the index names it under (its
 * id starts with a recorded bead's id plus "."), then in the cwd's DB. Exported for
 * tests.
 */
export function locateBead(id: string, cwd: string, env: EnvLike): Located {
  const dbs: string[] = [];
  // DBs that could not be resolved (home-base-dj5m9.1.6 F3): when the bead is
  // not in any DB that was searched, it may be in one of these, so the answer
  // is `failed`, never "not found".
  const unresolved: string[] = [];
  const index = readSessionIndex(env);
  if (index.kind === 'failed') {
    return {
      kind: 'failed',
      reason: `the sessions index is unreadable: ${index.path}: ${index.error}`,
    };
  }
  if (index.kind === 'read') {
    for (const session of index.sessions) {
      for (const sighting of session.sightings) {
        if (id !== sighting.beadId && !id.startsWith(`${sighting.beadId}.`)) {
          continue;
        }
        const db = resolveRecordedBeadsDb(sighting.beadsDir);
        if (db.kind === 'found' && !dbs.includes(db.db)) dbs.push(db.db);
        if (db.kind === 'failed') {
          unresolved.push(`${sighting.beadsDir}: ${db.reason}`);
        }
      }
    }
  }
  const here = findBeadsWorkspace(cwd);
  if (here.kind === 'found' && !dbs.includes(here.db)) dbs.push(here.db);
  if (here.kind === 'failed') unresolved.push(`${cwd}: ${here.reason}`);
  for (const db of dbs) {
    const shown = brShow({db, env}, id);
    if (shown.kind === 'failed') {
      return {
        kind: 'failed',
        reason: `could not look up ${id} in ${db}: ${describeBrFailed(shown)}`,
      };
    }
    if (shown.kind === 'ok') return {db, issue: shown.issue, kind: 'found'};
  }
  if (unresolved.length > 0) return notFoundButUnresolved(id, dbs, unresolved);
  return {kind: 'notFound', searched: dbs};
}

function refuseNonQuestion(issue: BrIssue): string | null {
  if (issue.issueType !== QUESTION_BEAD_TYPE) {
    return `${issue.id} is a ${issue.issueType}, not a question`;
  }
  if (issue.status === 'closed') {
    return `${issue.id} is already closed (${issue.closeReason ?? 'no reason recorded'})`;
  }
  return null;
}

interface WalkItem {
  db: string;
  issue: BrIssue;
}

interface WalkResult {
  answered: string[];
  failures: string[];
  skipped: string[];
}

/** The walk itself: print, read, write, next. */
export async function walkQuestions(
  items: readonly WalkItem[],
  terminal: AnswerTerminal,
  style: OutputStyle,
  env?: EnvLike,
  /**
   * home-base-5igc3.97 D10(a): may this run write into a question's store?
   * A question it may not is not shown; its line is a failure (NOT recorded).
   * Absent: every store.
   */
  gate?: (db: string, what: string) => CrossStoreVerdict,
): Promise<WalkResult> {
  const result: WalkResult = {answered: [], failures: [], skipped: []};
  const ordered = sortAsks(items.map((item) => ({...item.issue, item})));
  // home-base-5igc3.127.1 S5: the command and commits of their changes.
  const about = changeRenderOf(ordered, {
    cwd: process.cwd(),
    env: env ?? process.env,
  });
  let stopped = false;
  for (const [index, entry] of ordered.entries()) {
    if (stopped) {
      result.skipped.push(entry.id);
      continue;
    }
    const {db, issue} = entry.item;
    const verdict = gate?.(db, `the answer to ${issue.id}`);
    if (verdict?.kind === 'skipped') {
      terminal.print('');
      terminal.print(`  ⚠️ ${verdict.reason}`);
      result.failures.push(verdict.reason);
      continue;
    }
    terminal.print('');
    terminal.print(
      renderAsk(issue, index + 1, style, 1, null, null, true, about),
    );
    terminal.print('');
    const hint =
      issue.priority === 0
        ? 'Enter skips'
        : 'Enter skips · d takes the default';
    for (;;) {
      const line = await terminal.readLine(`  Your answer (${hint}) › `);
      if (line == null) {
        stopped = true;
        result.skipped.push(issue.id);
        break;
      }
      const text = oneLine(line);
      if (text === '') {
        terminal.print(`  ↷ ${issue.id} skipped — it stays open.`);
        result.skipped.push(issue.id);
        break;
      }
      let reason: string;
      if (text.toLowerCase() === 'd') {
        const taken = takeDefault(issue);
        if (!taken.ok) {
          terminal.print(`  ✋ ${taken.reason}`);
          continue;
        }
        reason = taken.reason;
      } else {
        reason = answerReason(text);
      }
      const closed = brClose({db, env}, issue.id, reason);
      if (closed.kind === 'failed') {
        const failure = `${issue.id} was NOT recorded: ${describeBrFailed(closed)}`;
        terminal.print(`  ⚠️ ${failure}`);
        result.failures.push(failure);
      } else {
        terminal.print(`  ✓ ${issue.id} recorded: ${reason}`);
        result.answered.push(issue.id);
      }
      break;
    }
  }
  return result;
}

export type SessionAnswerOutcome =
  | Extract<RelayOutcome, {kind: 'relayed'}>
  | Extract<RelayOutcome, {kind: 'wouldRelay'}>
  | {
      id: string;
      kind: 'answeredOne';
      reason: string;
      /** Its id (`Q107`), or null when it has none. */
      shortId: null | string;
      /** The question, so the answer can be checked against it. */
      title: string;
    }
  | {kind: 'disabled'; reason: string}
  | {kind: 'failed'; reason: string}
  /** A relay whose close br was stopped during (home-base-1cyif C3). */
  | {kind: 'mayBeRecorded'; reason: string}
  | {kind: 'nothingOpen'; problems: string[]; session: string}
  | {kind: 'usage'; message: string}
  | {kind: 'walked'; problems: string[]; result: WalkResult};

function sessionLabel(session: FoundSession): string {
  return `${session.bead.id} "${session.bead.title}"`;
}

/** At most this many places are named in a refusal; the rest are counted. */
const PLACES_NAMED = 6;

/** A typed id that names a number to look up (D6: not a list position). */
type TypedShortId = Extract<ShortIdRead, {kind: 'id'}>;

/**
 * The refusal for an id this session does not hold: where it does live, and a
 * question back (home-base-4wfoz D2). Nothing is written.
 */
function notHeldRefusal(input: {
  env: EnvLike;
  session: FoundSession;
  short: TypedShortId;
}): string {
  // As he typed it (D6): `BD7` must not come back as `Q7`.
  const {text} = input.short;
  const here = `${text} is not an open question of this session (${sessionLabel(input.session)}), so nothing was recorded.`;
  let located: ReturnType<typeof locateQuestionId>;
  try {
    located = locateQuestionId({
      env: input.env,
      firstDirs: [input.session.beadsDir],
      number: input.short.number,
    });
  } catch (error) {
    return `${here} Where ${text} lives could not be looked up: ${error instanceof Error ? error.message : String(error)}. Which question did you mean? Answer it by its bead id.`;
  }
  const {found, problems} = located;
  const unread =
    problems.length > 0
      ? ` These could not be read, so it may be there too: ${problems.join('; ')}.`
      : '';
  if (found.length === 0) {
    return `${here} No question in any known repo holds ${text}.${unread} Which question did you mean? Answer it by its bead id.`;
  }
  const named = found.slice(0, PLACES_NAMED).map(locatedWords);
  const more =
    found.length > PLACES_NAMED
      ? `; and ${found.length - PLACES_NAMED} more`
      : '';
  return `${here} ${text} is ${found.length === 1 ? '' : `held by ${found.length} questions: `}${named.join('; ')}${more}.${unread} Did you mean ${found.length === 1 ? 'that question' : 'one of these'}? Answer it in its own session, or by its bead id.`;
}

/**
 * home-base-qzftf.34 DU5: the one question of this session, closed as default
 * used, that holds `Q<n>` (D2's form only), read fresh from its database; null
 * when none does, so the caller refuses as before. A lookup that could not
 * read every export, or two such questions, is a refusal, never a guess.
 */
function defaultUsedHolding(input: {
  env: EnvLike;
  session: FoundSession;
  short: TypedShortId;
}):
  | {db: string; issue: BrIssue; kind: 'found'; shortId: string}
  | {kind: 'failed'; reason: string}
  | null {
  const {session, short} = input;
  let located: ReturnType<typeof locateQuestionId>;
  try {
    located = locateQuestionId({
      env: input.env,
      firstDirs: [session.beadsDir],
      number: short.number,
    });
  } catch {
    return null;
  }
  const own = located.found.filter(
    (entry) =>
      entry.form === 'machine' &&
      closedByDefaultUsed(entry.issue) &&
      (entry.issue.parentIds.includes(session.bead.id) ||
        entry.issue.labels.includes(`sid:${session.sessionId}`)),
  );
  const [only] = own;
  if (only == null) return null;
  if (own.length > 1 || located.problems.length > 0) {
    return {
      kind: 'failed',
      reason: `${short.text} could not be told apart among this session's questions whose default was used${located.problems.length > 0 ? ` (these could not be read: ${located.problems.join('; ')})` : ''}, so nothing was recorded. Answer it by its bead id.`,
    };
  }
  const db = resolveRecordedBeadsDb(only.issue.beadsDir);
  if (db.kind !== 'found') {
    return {
      kind: 'failed',
      reason: `${short.text} is ${only.id}, whose beads DB in ${only.issue.beadsDir} could not be found${db.kind === 'failed' ? `: ${db.reason}` : ''}`,
    };
  }
  const fresh = brShow({db: db.db, env: input.env}, only.id);
  if (fresh.kind !== 'ok') {
    return {
      kind: 'failed',
      reason: `${short.text} is ${only.id}, which could not be read again in ${db.db}${fresh.kind === 'failed' ? `: ${describeBrFailed(fresh)}` : ' (it is not there)'}. Nothing was recorded.`,
    };
  }
  return {
    db: db.db,
    issue: fresh.issue,
    kind: 'found',
    shortId: shortIdText(short.number),
  };
}

/**
 * home-base-1rxt0.4 D4, home-base-4wfoz D2 and home-base-88y8m D6: the ONE
 * open question of this session that `Q<n>` or `BD<n>` names. It names a
 * question when that question carries the D2 label `qid:<n>`, or, for a
 * `BD<n>` from a report printed before D2, an old per-chain label numbered
 * `<n>` (a `Q<n>` was never shown before D2, so it names no old id). An id
 * that names no open question here, or two of them, is refused with a question
 * back and nothing is written: never a guess.
 */
function resolveShortId(input: {
  env: EnvLike;
  sessionId: null | string;
  short: TypedShortId;
}):
  | {db: string; issue: BrIssue; kind: 'found'; shortId: string}
  | {kind: 'failed'; reason: string} {
  const {number, text} = input.short;
  const readsOldIds = input.short.prefix === 'BD';
  const selection = selectSession({
    env: input.env,
    selector: null,
    sessionIdOption: input.sessionId,
  });
  if (selection.kind !== 'found') {
    const why =
      selection.kind === 'checkoutMissing'
        ? `this session's beads live in ${selection.checkoutPath}, which no longer exists`
        : selection.reason;
    return {
      kind: 'failed',
      reason: `${text} is the id of a question in one session's report, and which session could not be told: ${why}. Pass --session <session id>, or answer by the bead id`,
    };
  }
  // The ids the report shows, read the way it reads them
  // (question-ids-read.ts, shared with `thread ask`).
  const read = readShownQuestionIds({session: selection.session});
  if (read.kind === 'unreadable') {
    return {
      kind: 'failed',
      reason: `${text} could not be looked up, because some of this session's questions could not be read: ${read.problems.join('; ')}. Answer by the bead id`,
    };
  }
  const {open, shown} = read;
  const matches = open.filter((question) => {
    const id = questionIdOf(question.labels);
    if (id.kind === 'one' && id.number === number) return true;
    // A `bad` read (two D2 labels) still holds this number: it counts, so the
    // id names two questions rather than silently naming the other one.
    if (
      id.kind === 'bad' &&
      question.labels.includes(questionIdLabel(number))
    ) {
      return true;
    }
    return readsOldIds && chainNumbersOf(question.labels).includes(number);
  });
  const [only] = matches;
  if (only != null && matches.length === 1) {
    const db = resolveRecordedBeadsDb(only.beadsDir);
    if (db.kind !== 'found') {
      return {
        kind: 'failed',
        reason: `${text} is ${only.id}, whose beads DB in ${only.beadsDir} could not be found${db.kind === 'failed' ? `: ${db.reason}` : ''}`,
      };
    }
    // Recorded with the id the report shows for it now, which is the one to
    // check the answer against.
    const now = shown.byId.get(only.id);
    return {
      db: db.db,
      issue: only,
      kind: 'found',
      shortId: now != null && now.why == null ? now.text : text,
    };
  }
  if (matches.length > 1) {
    return {
      kind: 'failed',
      reason: `${text} names ${matches.length} open questions of ${sessionLabel(selection.session)}, so nothing was recorded: ${matches.map((question) => `${question.id} "${question.title}"`).join('; ')}. Which one did you mean? Answer it by its bead id.`,
    };
  }
  const afterDefault = defaultUsedHolding({
    env: input.env,
    session: selection.session,
    short: input.short,
  });
  if (afterDefault != null) return afterDefault;
  return {
    kind: 'failed',
    reason: notHeldRefusal({
      env: input.env,
      session: selection.session,
      short: input.short,
    }),
  };
}

/** The one-shot's id and answer text, or the usage refusal. */
function oneShotInput(
  options: Pick<SessionAnswerOptions, 'ask' | 'text'>,
):
  | {id: string; kind: 'input'; text: string}
  | {kind: 'usage'; message: string} {
  const id = (options.ask ?? '').trim();
  const text = options.text == null ? '' : oneLine(options.text);
  if (id === '' || text === '') {
    return {
      kind: 'usage',
      message:
        'give the question id and the answer: thread answer --ask <id> "<answer>"',
    };
  }
  return {id, kind: 'input', text};
}

/** `--relay`: the relay's own outcome, or why it did not run. */
type RelayRun =
  | {kind: 'disabled'; reason: string}
  | {kind: 'ran'; outcome: RelayOutcome}
  | {kind: 'usage'; message: string};

/**
 * The relay, in the order the one-shot always checked: the knob, then the id
 * and text, then question-relay.ts. Shared by the line and `--json` forms so
 * both run, refuse and exit alike.
 */
async function runRelay(options: SessionAnswerOptions): Promise<RelayRun> {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const knob = await sessionBeadsKnob(cwd, env);
  if (!knob.ok) return {kind: 'disabled', reason: knob.reason};
  const input = oneShotInput(options);
  if (input.kind === 'usage') return input;
  return {
    kind: 'ran',
    outcome: relayAnswer({
      ask: input.id,
      cwd,
      dryRun: options.dryRun === true,
      env,
      reason: answerReason(input.text),
      sessionId: options.sessionId,
      text: input.text,
    }),
  };
}

/** A relay run as the command's outcome: a refusal prints as before. */
function sessionOutcomeOfRelay(run: RelayRun): SessionAnswerOutcome {
  if (run.kind !== 'ran') return run;
  const {outcome} = run;
  if (outcome.kind === 'unknown') {
    return {kind: 'mayBeRecorded', reason: outcome.reason};
  }
  return outcome.kind === 'relayed' || outcome.kind === 'wouldRelay'
    ? outcome
    : {kind: 'failed', reason: outcome.reason};
}

/** A relay run as the `--json` object. */
function relayJsonOf(run: RelayRun, text: null | string): RelayJson {
  if (run.kind === 'disabled') {
    return relayRefusalJson({reason: run.reason, text});
  }
  if (run.kind === 'usage') {
    return relayRefusalJson({reason: run.message, text});
  }
  const {outcome} = run;
  if (outcome.kind === 'failed' || outcome.kind === 'refused') {
    return relayRefusalJson({
      known: outcome.known,
      reason: outcome.reason,
      text,
    });
  }
  if (outcome.kind === 'unknown') {
    // home-base-1cyif C3: not refused, and not known to be written.
    return {
      ...relayRefusalJson({known: outcome.known, reason: outcome.reason, text}),
      refused: false,
      written: null,
    };
  }
  return {
    closeReason: outcome.reason,
    database: outcome.db,
    questionBead: outcome.id,
    reason: null,
    refused: false,
    repo: outcome.repo,
    sessionBead: outcome.session?.id ?? null,
    shownId: outcome.shortId,
    title: outcome.title,
    written: outcome.kind === 'relayed',
  };
}

/** The whole command, minus printing the outcome. */
export async function answerSessionQuestions(
  options: SessionAnswerOptions,
): Promise<SessionAnswerOutcome> {
  const misuse = relayFlagsMisuse({
    dryRun: options.dryRun === true,
    json: options.json === true,
    relay: options.relay === true,
  });
  if (misuse != null) return {kind: 'usage', message: misuse};
  // A dry run goes to the relay even without --ask, where it is refused: it
  // never reaches the walk below, which writes.
  if (
    options.relay === true &&
    (options.ask != null || options.dryRun === true)
  ) {
    return sessionOutcomeOfRelay(await runRelay(options));
  }
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const style = options.style ?? outputStyle(process.stdout);
  const knob = await sessionBeadsKnob(cwd, env);
  if (!knob.ok) return {kind: 'disabled', reason: knob.reason};

  // ---- one-shot ----
  if (options.ask != null) {
    const input = oneShotInput(options);
    if (input.kind === 'usage') return input;
    const {id, text} = input;
    let target: {db: string; issue: BrIssue; shortId: null | string};
    const short = parseShortId(id);
    if (short?.kind === 'listPosition') {
      // D6: `Q7` could be the seventh question of a list. Ask back.
      return {kind: 'failed', reason: listPositionRefusal(short.text)};
    }
    if (short != null) {
      const resolved = resolveShortId({
        env,
        sessionId: options.sessionId,
        short,
      });
      if (resolved.kind === 'failed') {
        return {kind: 'failed', reason: resolved.reason};
      }
      target = resolved;
    } else {
      const located = locateBead(id, cwd, env);
      if (located.kind === 'failed')
        return {kind: 'failed', reason: located.reason};
      if (located.kind === 'notFound') {
        return {
          kind: 'failed',
          reason: `${id} was not found${located.searched.length > 0 ? ` in ${located.searched.join(' or ')}` : ' (no beads DB to look in: not a recorded session and no beads workspace here)'}`,
        };
      }
      const read = questionIdOf(located.issue.labels);
      target = {
        db: located.db,
        issue: located.issue,
        shortId: read.kind === 'one' ? shortIdText(read.number) : null,
      };
    }
    // home-base-5igc3.97 D10(a): a private session never writes an answer
    // into another repo's store.
    const gate = crossStoreWrite({
      ...crossStoreWriter({cwd, env, sessionId: options.sessionId}),
      env,
      targetDb: target.db,
      what: `the answer to ${target.issue.id}`,
    });
    if (gate.kind === 'skipped') return {kind: 'failed', reason: gate.reason};
    // home-base-qzftf.34 DU5: a question whose default a session used is
    // closed, and still takes his answer.
    if (
      target.issue.issueType === QUESTION_BEAD_TYPE &&
      closedByDefaultUsed(target.issue)
    ) {
      const after = writeAnswerAfterDefault(
        {db: target.db, env},
        target.issue,
        text,
      );
      if (after.kind === 'failed')
        return {kind: 'failed', reason: after.reason};
      return {
        id: target.issue.id,
        kind: 'answeredOne',
        reason: after.reason,
        shortId: target.shortId,
        title: target.issue.title,
      };
    }
    const refusal = refuseNonQuestion(target.issue);
    if (refusal != null) return {kind: 'failed', reason: refusal};
    const reason = answerReason(text);
    const closed = brClose({db: target.db, env}, target.issue.id, reason);
    if (closed.kind === 'failed') {
      return {
        kind: 'failed',
        reason: `${target.issue.id} was NOT recorded: ${describeBrFailed(closed)}`,
      };
    }
    return {
      id: target.issue.id,
      kind: 'answeredOne',
      reason,
      shortId: target.shortId,
      title: target.issue.title,
    };
  }

  // ---- the walk: a session's open questions, or one question ----
  const selection = selectSession({
    env,
    selector: options.selector,
    sessionIdOption: options.sessionId,
  });
  let items: WalkItem[];
  let problems: string[] = [];
  let label: string;
  if (selection.kind === 'found') {
    const open = sessionBeadsLabelled(
      selection.session,
      {
        all: false,
        label: ASK_LABEL,
        types: [QUESTION_BEAD_TYPE],
      },
      env,
    );
    problems = open.problems;
    items = open.issues
      .filter((entry) => entry.issue.status !== 'closed')
      .map((entry) => ({db: entry.db, issue: entry.issue}));
    label = sessionLabel(selection.session);
  } else if (
    selection.kind === 'noSession' &&
    options.selector != null &&
    options.selector.trim() !== ''
  ) {
    // Not a session: perhaps the id of one question.
    const id = options.selector.trim();
    const located = locateBead(id, cwd, env);
    if (located.kind === 'failed')
      return {kind: 'failed', reason: located.reason};
    if (located.kind === 'notFound') {
      return {
        kind: 'failed',
        reason: `${id} is not a session bead, a session id or a question that could be found (${selection.reason})`,
      };
    }
    const refusal = refuseNonQuestion(located.issue);
    if (refusal != null) return {kind: 'failed', reason: refusal};
    items = [{db: located.db, issue: located.issue}];
    label = id;
  } else if (selection.kind === 'checkoutMissing') {
    return {
      kind: 'failed',
      reason: `this session's beads live in ${selection.checkoutPath}, which no longer exists`,
    };
  } else {
    return {
      kind: 'failed',
      reason:
        selection.kind === 'noSession'
          ? `${selection.reason}. From a plain terminal, name the session: thread answer <session bead id>`
          : selection.reason,
    };
  }

  if (items.length === 0) {
    if (problems.length > 0) {
      return {kind: 'failed', reason: problems.join('; ')};
    }
    return {kind: 'nothingOpen', problems, session: label};
  }
  const own = options.terminal == null ? createReadlineTerminal() : null;
  const terminal = options.terminal ?? own?.terminal;
  if (terminal == null) return {kind: 'failed', reason: 'no terminal'};
  try {
    terminal.print(
      `${items.length} open question${items.length === 1 ? '' : 's'} for ${label}:`,
    );
    const gate = crossStoreGate(
      crossStoreWriter({cwd, env, sessionId: options.sessionId}),
      env,
    );
    const result = await walkQuestions(items, terminal, style, env, gate);
    return {kind: 'walked', problems, result};
  } finally {
    own?.close();
  }
}

export function describeSessionAnswerOutcome(outcome: SessionAnswerOutcome): {
  exitCode: 0 | 1 | 2 | 3;
  lines: string[];
} {
  switch (outcome.kind) {
    case 'answeredOne':
      return {
        exitCode: 0,
        lines: [
          `✓ ${outcome.id}${outcome.shortId == null ? '' : ` [${outcome.shortId}]`} recorded: ${outcome.reason}`,
          // home-base-1rxt0.4 D4: the question too, so a wrong id shows.
          `  Question: ${outcome.title}`,
        ],
      };
    case 'nothingOpen':
      return {
        exitCode: 0,
        lines: [`No open questions for ${outcome.session}.`],
      };
    case 'relayed':
      return {exitCode: 0, lines: relayedLines(outcome)};
    case 'wouldRelay':
      return {exitCode: 0, lines: wouldRelayLines(outcome)};
    case 'walked': {
      const {answered, failures, skipped} = outcome.result;
      const lines = [
        '',
        `Answered ${answered.length} · skipped ${skipped.length}${failures.length > 0 ? ` · NOT recorded ${failures.length}` : ''}`,
        ...outcome.problems.map(
          (problem) => `⚠️ ${problem} — questions there were not shown.`,
        ),
      ];
      return {
        exitCode: failures.length > 0 || outcome.problems.length > 0 ? 1 : 0,
        lines,
      };
    }
    case 'usage':
      return {exitCode: 2, lines: [`thread answer: ${outcome.message}`]};
    case 'mayBeRecorded':
      return {
        exitCode: RELAY_MAY_BE_RECORDED_EXIT,
        lines: [`thread answer: ${outcome.reason}`],
      };
    case 'disabled':
    case 'failed':
      return {exitCode: 1, lines: [`thread answer: ${outcome.reason}`]};
  }
}

/**
 * `thread answer --relay --json` (home-base-qx61b.1): the object, and the
 * exit code the line form gives for the same outcome.
 */
export async function answerRelayJson(
  options: SessionAnswerOptions,
): Promise<{exitCode: 0 | 1 | 2 | 3; json: RelayJson}> {
  const run = await runRelay(options);
  return {
    exitCode: describeSessionAnswerOutcome(sessionOutcomeOfRelay(run)).exitCode,
    json: relayJsonOf(run, options.text),
  };
}

/** `thread answer` (knob on): answer, print, return the exit code. */
export async function runSessionAnswer(
  options: SessionAnswerOptions,
): Promise<number> {
  if (options.json === true && options.relay === true) {
    // home-base-qx61b.1: one JSON object on stdout, nothing else.
    const {exitCode, json} = await answerRelayJson(options);
    await printRelayJson(json);
    return exitCode;
  }
  const {exitCode, lines} = describeSessionAnswerOutcome(
    await answerSessionQuestions(options),
  );
  const write =
    exitCode === 1 || exitCode === RELAY_MAY_BE_RECORDED_EXIT
      ? console.error
      : console.log;
  for (const line of lines) write(line);
  return exitCode;
}
