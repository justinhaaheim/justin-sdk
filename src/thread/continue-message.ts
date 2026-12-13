/**
 * The message a tool sends into an open session after Justin submits answers
 * in the Triage app (home-base-qzftf.42.1, design section 2 of
 * home-base-qzftf.42; the safe-nudge rules are criteria 3, 4, 7 and 9 of
 * home-base-taxig.2).
 *
 * Pure: the answered questions, the still-blocking ones and the other open
 * ones in, the text out. Every required sentence is a named constant, so a
 * test fails when one is removed (taxig.2 criterion 9), and the message log
 * classifies the opening line as machine text (MACHINE_TEXT in
 * handoff-chain.ts), never as Justin's words (home-base-hgfdl).
 *
 * The answers are quoted as `thread answer` recorded them, each cut at
 * ANSWER_CUT characters; the session is still told to run `thread answers`,
 * which shows them whole and marks them delivered.
 */

/** taxig.2 criterion 3: automated, a tool wrote it, he did not type it, it can be wrong. */
export const AUTOMATED_LINE =
  '[Automated message from the Triage app. Justin did not type this. He pressed Submit, and a new tool wrote this text. The tool can be wrong.]';

/** The answered list's heading (criterion 7: each answered question by id). */
export const ANSWERED_HEADING =
  'Justin answered these questions of this session in the Triage app. His answers are recorded:';

/** What the session runs before it acts: it shows the answers whole and marks them delivered. */
export const THREAD_ANSWERS_COMMAND = 'bun run justin-sdk thread answers';

export const READ_ANSWERS_LINE = `Read his answers with \`${THREAD_ANSWERS_COMMAND}\` before you act.`;

/** Criterion 7: go on only if the answers are clear and enough, otherwise ask again. */
export const GO_ON_LINE =
  'Go on only where his answers are clear and give you what you need. If an answer is unclear, does not fit its question, or leaves you unsure, ask again with `thread ask`. Do not guess.';

/** Q581 default a: the still-blocking questions are listed, and the session stops at them. */
export const BLOCKING_HEADING =
  'These questions of this session still block you, and he has not answered them. Do not go past these: act only on what his answers unblock.';

/** Criterion 4: he may not have seen them, and his click is not approval of their defaults. */
export const OTHER_OPEN_HEADING =
  'He did not answer these open questions. He may not have seen them; his Submit is not approval of their defaults.';

/** Criterion 5's raise-to-P0 part, which design section 2 keeps for the click case. */
export const RAISE_LINE =
  'If any of them now looks like one you should not go on without him, raise it to P0 and stop.';

/** Criterion 6, kept for the click case (design section 2). */
export const PRIME_DIRECTIVE_LINE =
  'The prime directive applies in full. If you have any doubt, consult the advisor. Stopping, or asking again, is a fine outcome.';

/** How long an answer may be before it is cut. */
export const ANSWER_CUT = 600;

/** What follows a cut answer. */
export const ANSWER_CUT_NOTE = `(cut; read it whole with \`${THREAD_ANSWERS_COMMAND}\`)`;

export interface AnsweredQuestion {
  /** His answer exactly as `thread answer` recorded it (the close reason after `answer: `). */
  answer: string;
  /** What he reads and types: `Q<n>`, or the bead id. */
  id: string;
  title: string;
}

/** After a question that sits on an earlier session of the chain (home-base-5igc3.75 S3, J3 a). */
export const EARLIER_SESSION_NOTE =
  '(left on an earlier session of this work, not carried to this one)';

export interface ListedQuestion {
  id: string;
  /** True when it sits on an earlier session of the chain (J3 a); absent or false: on this one. */
  leftOnEarlierSession?: boolean;
  /** 0 to 4, or null when the question's priority is not known. */
  priority: null | number;
  title: string;
}

export interface ContinueMessageInput {
  answered: readonly AnsweredQuestion[];
  /** Open questions that are not blocking (section 3), which he did not answer. */
  otherOpen: readonly ListedQuestion[];
  /** Questions that still block the session (section 3, rules B1 to B4). */
  stillBlocking: readonly ListedQuestion[];
}

function oneLineTitle(title: string): string {
  return title.replace(/\s+/gu, ' ').trim();
}

/** The answer as recorded, cut at ANSWER_CUT characters (code points) with the note. */
export function cutAnswer(answer: string): string {
  const characters = [...answer];
  if (characters.length <= ANSWER_CUT) return answer;
  return `${characters.slice(0, ANSWER_CUT).join('')}… ${ANSWER_CUT_NOTE}`;
}

function priorityText(priority: null | number): string {
  return priority == null ? 'priority unknown' : `P${priority}`;
}

function listedLine(question: ListedQuestion): string {
  const note =
    question.leftOnEarlierSession === true ? ` ${EARLIER_SESSION_NOTE}` : '';
  return `- ${question.id} (${priorityText(question.priority)}): ${oneLineTitle(question.title)}${note}`;
}

function answeredLines(question: AnsweredQuestion): string[] {
  // Each line of his answer stays his; later lines are indented under it.
  const answer = cutAnswer(question.answer).replace(/\r?\n/gu, '\n    ');
  return [
    `- ${question.id}: ${oneLineTitle(question.title)}`,
    `  His answer: ${answer}`,
  ];
}

/** The whole message. A list that is empty drops its section, heading included. */
export function buildContinueMessage(input: ContinueMessageInput): string {
  const sections: string[][] = [[AUTOMATED_LINE]];
  if (input.answered.length > 0) {
    sections.push([
      ANSWERED_HEADING,
      ...input.answered.flatMap(answeredLines),
      READ_ANSWERS_LINE,
    ]);
  }
  sections.push([GO_ON_LINE]);
  if (input.stillBlocking.length > 0) {
    sections.push([BLOCKING_HEADING, ...input.stillBlocking.map(listedLine)]);
  }
  if (input.otherOpen.length > 0) {
    sections.push([
      OTHER_OPEN_HEADING,
      ...input.otherOpen.map(listedLine),
      RAISE_LINE,
    ]);
  }
  sections.push([PRIME_DIRECTIVE_LINE]);
  return `${sections.map((lines) => lines.join('\n')).join('\n\n')}\n`;
}
