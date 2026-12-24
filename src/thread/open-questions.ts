/**
 * `thread questions` (home-base-5igc3.95.1, decision D4 of home-base-5igc3.95):
 * one session chain's open questions, for the open-questions mod in
 * home-base's `mods/open-questions/`, which draws them above the prompt.
 *
 * WHICH QUESTIONS: the set `thread status` prints under "Questions for you":
 * `openQuestions` of the session's tree, read by `readSessionTree` from the
 * beads exports the sessions index names for the session. A handoff carries
 * each open question to the successor by adding the successor's `sid:` label
 * (handoff-pickup.ts), so the newest session's tree holds the chain's open
 * questions. No second walker: this module only orders and shapes what the
 * tree holds.
 *
 * Why not `thread threads --json` (D4): it reads every session (about 2 s),
 * and its question shape carries no options and no recommendation.
 *
 * FAILURE IS NOT EMPTY (critical rule 7). An unreadable sessions index, a
 * corrupt index line that names the session, an export that cannot be read,
 * or a session bead missing from its export is `failed`: exit 1, the reason on
 * stderr, nothing on stdout. Never an empty list. A session with no session
 * bead at all (a repo not enrolled, or a capture that has not filed it yet) is
 * `untracked`: exit 0, `tracked: false`. A question whose description does not
 * parse is listed, with `form` and `recommended` null; it is never dropped.
 *
 * MAYOR (home-base-5igc3.95.2, D12): `mayor` says whether the session is a
 * mayor session, from the SDK's durable mark: the `session-role:mayor` label
 * on its session bead (what `thread mark --mayor` writes, and what the status
 * report reads through `sessionMarksOf` for its mayor-only lines). A handoff
 * carries the label to the successor, so a restart or resume keeps it. Never
 * a guess from prompt text. The mark is read from the same export as the
 * questions, so a mark that cannot be read (an unreadable export, a session
 * bead whose labels do not parse) fails the whole read: exit 1, never
 * `mayor: false`. An untracked session has no session bead, so no mark:
 * `mayor: false`.
 */

import type {AskForm} from './ask-format';
import type {EnvLike} from './paths';
import type {SessionTree, TreeIssue} from './session-tree';

import {parseInstant} from './answer-store';
import {optionLetter, parseAsk} from './ask-format';
import {questionIdOf, shortIdText} from './question-ids';
import {
  corruptSightingsNote,
  readSessionSightings,
  sessionBeadSighting,
} from './session-index';
import {sessionMarksOf} from './session-name';
import {sessionIdFrom} from './session-select';
import {isOpen} from './session-status';
import {readSessionTree} from './session-tree';

/** One open question, as `thread questions --json` prints it. */
export interface OpenQuestionItem {
  /** The bead that holds it. */
  beadId: string;
  /** When it was filed (the bead's `created_at`), or null when unknown. */
  createdAt: null | string;
  /** What ask-format.ts reads from its description; null when that does not parse. */
  form: AskForm | null;
  /** Its id as Justin sees it (`Q583`), or the bead id when it has no readable one. */
  id: string;
  /** 0 to 4, or null when the bead has none. */
  priority: null | number;
  /** The option marked `(Recommended) `, or null: none marked, or no parse. */
  recommended: {label: string; letter: string} | null;
  /** The question itself. */
  title: string;
}

/** What one read came to. */
export type OpenQuestionsRead =
  | {kind: 'failed'; reason: string}
  | {
      kind: 'tracked';
      /** D12: the session bead carries `session-role:mayor`. */
      mayor: boolean;
      questions: OpenQuestionItem[];
      sessionId: string;
    }
  | {kind: 'untracked'; sessionId: string};

/** The fields of a question bead this module reads. `TreeIssue` satisfies it. */
export type QuestionBead = Pick<
  TreeIssue,
  | 'createdAt'
  | 'description'
  | 'id'
  | 'labels'
  | 'priority'
  | 'status'
  | 'title'
>;

/** One question bead as the JSON item. Pure. */
export function questionItemOf(bead: QuestionBead): OpenQuestionItem {
  const qid = questionIdOf(bead.labels);
  const parsed = parseAsk(bead.description);
  const ask = parsed.ok ? parsed.ask : null;
  const index = ask?.recommended ?? null;
  const option = index == null ? null : (ask?.options[index] ?? null);
  return {
    beadId: bead.id,
    createdAt: bead.createdAt,
    form: ask?.form ?? null,
    id: qid.kind === 'one' ? shortIdText(qid.number) : bead.id,
    priority: bead.priority,
    recommended:
      index == null || option == null
        ? null
        : {label: option.label, letter: optionLetter(index)},
    title: bead.title,
  };
}

/** Unknown priority sorts after P4; unknown time after every known one. */
const UNKNOWN_RANK = 99;

function rankOf(priority: null | number): number {
  return priority ?? UNKNOWN_RANK;
}

/**
 * Open questions only (the `isOpen` of `thread status`), most urgent first:
 * priority ascending (P0 first), then oldest first, then bead id. Pure.
 */
export function openQuestionItems(
  questions: readonly QuestionBead[],
): OpenQuestionItem[] {
  return questions
    .filter(isOpen)
    .map((bead) => ({at: parseInstant(bead.createdAt), bead}))
    .sort((a, b) => {
      const byRank = rankOf(a.bead.priority) - rankOf(b.bead.priority);
      if (byRank !== 0) return byRank;
      if (a.at != null && b.at != null && a.at !== b.at) return a.at - b.at;
      if (a.at != null && b.at == null) return -1;
      if (a.at == null && b.at != null) return 1;
      return a.bead.id.localeCompare(b.bead.id, 'en', {numeric: true});
    })
    .map(({bead}) => questionItemOf(bead));
}

/** A session's tree as the read's outcome: a tree with any problem is failed. Pure. */
export function outcomeOfTree(
  sessionId: string,
  tree: SessionTree,
): OpenQuestionsRead {
  if (tree.problems.length > 0) {
    return {
      kind: 'failed',
      reason: `the question list may be incomplete: ${tree.problems.join('; ')}`,
    };
  }
  if (tree.session == null) {
    return {
      kind: 'failed',
      reason:
        tree.sessionMissing ??
        'the session bead is in none of the exports that were read',
    };
  }
  return {
    kind: 'tracked',
    // D12: the status report's own reader of the mark.
    mayor: sessionMarksOf(tree.session.labels).mayor,
    questions: openQuestionItems(tree.questions),
    sessionId,
  };
}

/** Reads one session's open questions (see the header for what each outcome means). */
export function readOpenQuestions(input: {
  env: EnvLike;
  /** `--session`; null or '' falls back to CLAUDE_CODE_SESSION_ID. */
  sessionIdOption: null | string;
}): OpenQuestionsRead {
  const {env} = input;
  const id = sessionIdFrom(input.sessionIdOption, env);
  if (!id.ok) return {kind: 'failed', reason: id.reason};
  const sessionId = id.id;
  const read = readSessionSightings(sessionId, env);
  if (read.kind === 'failed') {
    return {
      kind: 'failed',
      reason: `the sessions index is unreadable: ${read.path}: ${read.error}`,
    };
  }
  // A corrupt line naming the session may hide its bead or a second DB.
  const corrupt = corruptSightingsNote(read);
  if (corrupt != null) return {kind: 'failed', reason: corrupt};
  const sightings = read.kind === 'read' ? read.sightings : [];
  const created = sessionBeadSighting(sightings);
  if (created == null) return {kind: 'untracked', sessionId};
  const tree = readSessionTree({
    // The session bead's own DB first, then every other DB the index names
    // (loadSession's order).
    beadsDirs: [created.beadsDir, ...sightings.map((entry) => entry.beadsDir)],
    sessionBeadId: created.beadId,
    sessionId,
  });
  return outcomeOfTree(sessionId, tree);
}

/** The `--json` line for a read that worked; null for a failed one (nothing goes on stdout). Pure. */
export function questionsJsonOf(read: OpenQuestionsRead): null | string {
  if (read.kind === 'failed') return null;
  return JSON.stringify({
    // D12: no session bead, so no mark: an untracked session is no mayor.
    mayor: read.kind === 'tracked' && read.mayor,
    ok: true,
    questions: read.kind === 'tracked' ? read.questions : [],
    sessionId: read.sessionId,
    tracked: read.kind === 'tracked',
  });
}

function priorityText(priority: null | number): string {
  return priority == null ? 'P?' : `P${priority}`;
}

/** The short human list printed without `--json`; null for a failed read. Pure. */
export function questionsTextOf(read: OpenQuestionsRead): null | string {
  if (read.kind === 'failed') return null;
  if (read.kind === 'untracked') {
    return `Session ${read.sessionId} has no session bead, so it has no questions to list.\n`;
  }
  const {questions} = read;
  if (questions.length === 0) {
    return `Session ${read.sessionId} has no open questions.\n`;
  }
  const items = questions.map((question) => {
    const line = `  ${question.id} · ${priorityText(question.priority)} · ${question.title}`;
    return question.recommended == null
      ? line
      : `${line}\n      recommends ${question.recommended.letter}: ${question.recommended.label}`;
  });
  const count =
    questions.length === 1
      ? '1 open question'
      : `${questions.length} open questions`;
  return `Session ${read.sessionId}: ${count}\n\n${items.join('\n\n')}\n`;
}

/** `thread questions`: prints the list or the JSON line; returns the exit code. */
export function runThreadQuestions(input: {
  env?: EnvLike;
  json: boolean;
  sessionId: null | string;
  stderr?: (text: string) => void;
  stdout?: (text: string) => void;
}): number {
  const stdout =
    input.stdout ?? ((text: string) => void process.stdout.write(text));
  const stderr =
    input.stderr ?? ((text: string) => void process.stderr.write(text));
  let read: OpenQuestionsRead;
  try {
    read = readOpenQuestions({
      env: input.env ?? process.env,
      sessionIdOption: input.sessionId,
    });
  } catch (error) {
    read = {
      kind: 'failed',
      reason: `the questions could not be read: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  if (read.kind === 'failed') {
    stderr(`thread questions: could not read: ${read.reason}\n`);
    return 1;
  }
  const text = input.json ? questionsJsonOf(read) : questionsTextOf(read);
  stdout(input.json ? `${text ?? ''}\n` : (text ?? ''));
  return 0;
}
