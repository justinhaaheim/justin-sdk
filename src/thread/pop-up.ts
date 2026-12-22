/**
 * A session stopped at a pop-up in its own tab (home-base-5igc3.123.1; A2 and
 * A5 in the design of home-base-5igc3.123): the inbox's rule, over the one
 * detector of an open main-chain tool call (transcript-ending.ts,
 * `openToolOfFold`) and Claude Code's session registry (claude-process.ts).
 * home-base's `triage live` applies the same rule with its window fact
 * (src/triage/live.ts).
 *
 * Found on 2026-12-21: a session sat eleven hours at an AskUserQuestion
 * pop-up while the inbox said "Waiting on you (1 blocking question)" about a
 * different question, and repo-status said it waited on its own background
 * work. Nothing in a session's own records says it waits on Justin except
 * the open call; the registry says `status: "waiting"`.
 */

import type {SessionProcess} from '../claude-process';
import type {OpenToolRead, PopUpQuestion} from './transcript-ending';

import {oneLine} from './ask-format';
import {ASK_USER_QUESTION_TOOL, endingWhen} from './transcript-ending';

/** What a session at a pop-up waits on; each field null when not known. */
export interface PopUpAsk {
  /** AskUserQuestion's questions; null for another tool, or input that could not be read. */
  questions: PopUpQuestion[] | null;
  /** ISO: the registry's `statusUpdatedAt` when it says waiting, else the call's time. */
  since: string | null;
  /** The open call's tool name. */
  tool: string | null;
  /** The registry's `waitingFor` ("input needed"). */
  waitingFor: string | null;
}

/** A2's verdict: asking, or unknown with why (never "not asking" when the sources disagree). */
export type PopUpFact =
  | {ask: PopUpAsk; kind: 'asking'}
  | {kind: 'unknown'; reason: string};

function isoOfMs(ms: number | null): string | null {
  if (ms == null) return null;
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function isoOf(at: string | null): string | null {
  if (at == null) return null;
  const ms = Date.parse(at);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

/**
 * A2, pure. `process` is the session's process from the registry (null: the
 * registry was not read), `openTool` the detector's answer (absent: not read).
 *
 *  - A live, running process whose registry entry says `waiting`: asking,
 *    since its `statusUpdatedAt`.
 *  - A stopped process: never asking (paused, or stopped some other way,
 *    comes first, A3).
 *  - A registry read whole with no live entry for the session (`none`): its
 *    process is gone, and its pop-up with it. Never asking, whatever the
 *    transcript ends in (F1 of the review of home-base-5igc3.123.1).
 *  - The newest open main-chain call is an AskUserQuestion: asking when the
 *    registry cannot say (not read, it or the process listing could not be
 *    read, a live entry with no status), since the call's time; unknown with
 *    why when a live entry says another status (busy, idle).
 *  - Anything else: null, not asking.
 */
export function popUpFact(
  process: SessionProcess | null,
  openTool: OpenToolRead | undefined,
): PopUpFact | null {
  const open = openTool?.kind === 'open' ? openTool.tool : null;
  const ask = (since: string | null, waitingFor: string | null): PopUpFact => ({
    ask: {
      questions: open?.questions ?? null,
      since: since ?? isoOf(open?.at ?? null),
      tool: open?.name ?? null,
      waitingFor,
    },
    kind: 'asking',
  });
  if (process?.kind === 'live') {
    if (process.stopped) return null;
    if (process.registryStatus === 'waiting') {
      return ask(isoOfMs(process.statusUpdatedAtMs), process.waitingFor);
    }
  }
  // NC-U1's rule: no live entry in a registry that was read means no process.
  if (process?.kind === 'none') return null;
  if (open?.name !== ASK_USER_QUESTION_TOOL) return null;
  if (process?.kind === 'live' && process.registryStatus != null) {
    return {
      kind: 'unknown',
      reason: `Claude Code's session registry says ${JSON.stringify(process.registryStatus)}, but its transcript ends in an AskUserQuestion with no answer`,
    };
  }
  return ask(null, null);
}

/** "Which lantern…? (Brass / Paper)": the first question, its choices, and how many more. */
function questionWords(questions: readonly PopUpQuestion[]): string {
  const [first] = questions;
  if (first == null) return '';
  const header = first.header == null ? '' : `${oneLine(first.header)}: `;
  const choices =
    first.options.length === 0
      ? ''
      : ` (${first.options.map((option) => oneLine(option)).join(' / ')})`;
  const more =
    questions.length > 1
      ? ` (and ${questions.length - 1} more ${questions.length === 2 ? 'question' : 'questions'})`
      : '';
  return `${header}${oneLine(first.question)}${choices}${more}`;
}

/**
 * A5's words: "a question in its tab since 10:34am: Lantern: Which lantern…?
 * (Brass / Paper)", or "a prompt in its tab since …: Bash (input needed)" for
 * another tool.
 */
export function popUpWords(ask: PopUpAsk, now: Date): string {
  const since = ask.since == null ? '' : ` since ${endingWhen(ask.since, now)}`;
  if (ask.questions != null && ask.questions.length > 0) {
    return `a question in its tab${since}: ${questionWords(ask.questions)}`;
  }
  const what = [ask.tool, ask.waitingFor == null ? null : `(${ask.waitingFor})`]
    .filter((part): part is string => part != null)
    .join(' ');
  return `a prompt in its tab${since}${what === '' ? '' : `: ${what}`}`;
}
