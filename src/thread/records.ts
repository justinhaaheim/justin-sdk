/**
 * `thread fyi` and `thread reply` — light records for Justin's triage inbox
 * (home-base-qx61b.2, design R1 to R3). Justin, approving them (close reason
 * of home-base-kzo2b.4): "I believe we made the shift to have the answers
 * section be freeform because i was finding that the previous structure was
 * sometimes a bit prescriptive and unnecessary. But yeah, I guess it makes
 * sense to me that we re-promote answers and FYI items as real records so they
 * can be tracked." So a record is one line of text and optional free text,
 * with no required parts.
 *
 *   thread fyi "<one line he should know>" [--context "<detail>"]… | [--context-file <path>]
 *                                          [--to <id> | --no-to]
 *   thread reply "<his question, in his words>" --answer "<the answer>" | --answer-file <path>
 *                                          [--to <id> | --no-to]
 *
 * Each files ONE bead of type `docs` (RECORD_BEAD_TYPE) with the label `fyi`
 * or `reply` and `sid:<session id>`, plus `to:<request id>` when linked: `--to`,
 * else the session's only in-progress request, else none, chosen exactly as
 * `thread ask` chooses (ask.ts `fileAsk`, whose flow this copies minus the
 * question parts: no priority ladder, no default, no timer, no question id).
 * `--no-to` files it with no `to:` label at all (home-base-qx61b.2.3 F3: the
 * answer to a side question is not about the one request in progress).
 *
 * `--answer-file` and `--context-file` (F1b) read the text from a file, for a
 * long multi-line answer that a worktree-isolated session cannot pass inline
 * (Claude Code refuses long quoted values there). A file that cannot be read
 * files nothing (exit 1); an empty one is refused (exit 2). Never an empty
 * answer from a failed read.
 *
 * R1, NO PARENT: session-tree.ts reads every child of the session bead that is
 * not a question as a REQUEST, and handoff-pickup.ts carries the predecessor's
 * requests to its successor with `adoptBead`, which writes the `request` label.
 * A record under the session bead would show in Part 1 and be adopted at the
 * next handoff. A labels-only record is invisible to every older reader too,
 * which a reader-side exclusion would not be. Never `--parent <request>`
 * either: an open child keeps its request open.
 *
 * R2: a record is filed open and is Justin's to close (the triage app's
 * archive, or `thread done` / `thread archive` on its session). It never
 * changes a session's status, never blocks, and has no timer and no default.
 * Filed at P4. `br ready` lists open records as ready work; its default sort
 * (hybrid) orders P2 to P4 by age, so they are NOT last there, and
 * `--exclude-label fyi --exclude-label reply` hides them (br 0.7.6, measured
 * 2026-11-28; br 0.5.12 has no --exclude-label).
 *
 * Exit: 0 filed · 1 refused for a reason outside the input (subagent, no
 * session, knob off, br failed, an unknown --to, a file that cannot be read) ·
 * 2 the input is invalid.
 */

import type {EnvLike} from './paths';
import type {SessionBeadRepair} from './session-repair';

import {readFileSync} from 'fs';
import {resolve} from 'path';

import {
  brCreate,
  brList,
  brShow,
  describeBrFailed,
  findBeadsWorkspace,
} from '../beads/br';
import {FYI_LABEL, oneLine, RECORD_BEAD_TYPE, REPLY_LABEL} from './ask-format';
import {repeatedFlagsReason} from './flag-values';
import {
  REQUEST_LABEL,
  resolveSession,
  sidLabel,
  toLabelFor,
} from './session-bead';
import {repairMissingSessionBead, repairRefusalNote} from './session-repair';
import {sessionBeadsKnob, sessionIdFrom} from './session-select';

export type RecordKind = 'fyi' | 'reply';

/** The longest record title: one line, long enough for a spoken question. */
export const RECORD_TITLE_MAX = 500;

/**
 * Records are filed at P4 (the player's choice, 2026-11-28; the design names
 * no priority). `br ready --sort priority` puts them last; its default sort
 * does not (see the header).
 */
export const RECORD_PRIORITY = 4;

export interface RecordInput {
  /** `thread reply --answer`: the answer, free text. Ignored for `fyi`. */
  answer: string | null;
  /** `thread fyi --context`: free-text detail lines. Ignored for `reply`. */
  context: readonly string[];
  kind: RecordKind;
  /** The one line: what he should know, or his question in his words. */
  text: string | null;
}

export type RecordValidation =
  | {description: string | null; ok: true; title: string}
  | {ok: false; reason: string};

function commandOf(kind: RecordKind): 'thread fyi' | 'thread reply' {
  return kind === 'fyi' ? 'thread fyi' : 'thread reply';
}

/**
 * The record, checked. R3: only the one line is required, plus the answer for
 * a reply; the answer and the detail are free text. Every refusal is ONE line.
 * Pure: no I/O.
 */
export function validateRecord(input: RecordInput): RecordValidation {
  const refuse = (reason: string): RecordValidation => ({ok: false, reason});
  const title = input.text == null ? '' : oneLine(input.text);
  if (title === '') {
    return refuse(
      input.kind === 'fyi'
        ? 'give the one line Justin should know: thread fyi "<one line>"'
        : 'give his question, in his words: thread reply "<his question>" --answer "<the answer>"',
    );
  }
  if (title.length > RECORD_TITLE_MAX) {
    return refuse(
      `the text is ${title.length} characters; the limit is ${RECORD_TITLE_MAX}. Keep it to one line${input.kind === 'fyi' ? ' and put the detail in --context' : ''}`,
    );
  }
  if (input.kind === 'reply') {
    const answer = input.answer?.trim() ?? '';
    if (answer === '') {
      return refuse(
        'give the answer: thread reply "<his question>" --answer "<the answer>"',
      );
    }
    return {description: answer, ok: true, title};
  }
  const detail = input.context.map((line) => line.trim()).filter(Boolean);
  return {
    description: detail.length === 0 ? null : detail.join('\n'),
    ok: true,
    title,
  };
}

export interface ThreadRecordOptions extends RecordInput {
  /**
   * A hook payload's agent_id (subagent): refused, as `thread ask` does. No
   * CLI caller passes it (F9): a subagent's Bash environment equals its
   * parent's, so the command line cannot tell one apart; only a hook payload
   * carries agent_id.
   */
  agentId?: string | null;
  /**
   * `thread reply --answer-file <path>` (F1b): the answer is the file's text.
   * Refused with `--answer`; a file that cannot be read files nothing.
   */
  answerFile?: null | string;
  /**
   * `thread fyi --context-file <path>` (F1b): the detail is the file's text.
   * Refused with `--context`; a file that cannot be read files nothing.
   */
  contextFile?: null | string;
  cwd?: string;
  env?: EnvLike;
  /**
   * `--no-to` (F3): file it with no `to:` label, even when one request is in
   * progress. Refused with `--to`.
   */
  noTo?: boolean;
  /** When the repair's race window is measured from; tests pin it. */
  now?: Date;
  /**
   * F8: the one-value flags given more than once (yargs hands back an array):
   * refused, exit 2, nothing filed.
   */
  repeated?: readonly string[];
  sessionId: string | null;
  /** `--to <bead id>`: the request it is for, looked up as `thread ask` does. */
  to: string | null;
}

/**
 * `--to` / `--no-to` as yargs hands them back (F3, F8): `to` is a string for
 * `--to <id>`, `false` for `--no-to`, and an array when either is given more
 * than once or both are given (`--to a --no-to` is `['a', false]`, yargs
 * 18.0.0). Pure.
 */
export function recordToFlag(value: unknown): {
  noTo: boolean;
  repeated: boolean;
  to: null | string;
} {
  const values: unknown[] = Array.isArray(value) ? value : [value];
  const ids = values
    .filter(
      (item): item is number | string =>
        typeof item === 'string' || typeof item === 'number',
    )
    .map(String);
  const [first] = ids;
  return {
    noTo: values.includes(false),
    repeated: ids.length > 1,
    to: first ?? null,
  };
}

/**
 * Flags that cannot go together, or are given twice: the one-line refusal,
 * or null. Pure: checked before any file is read or any bead is touched.
 */
function flagProblem(options: ThreadRecordOptions): null | string {
  const repeated = repeatedFlagsReason(options.repeated ?? []);
  if (repeated != null) return repeated;
  const to = options.to?.trim() ?? '';
  if (options.noTo === true && to !== '') {
    return '--to and --no-to together: give --to <id> to link a request, or --no-to to link none';
  }
  if (options.answerFile != null && options.answer != null) {
    return '--answer and --answer-file together: give the answer one way';
  }
  if (options.contextFile != null && options.context.length > 0) {
    return '--context and --context-file together: give the detail one way';
  }
  return null;
}

/** A file's text, or why it could not be read. Relative paths are from `cwd`. */
function readTextFile(
  flag: string,
  path: string,
  cwd: string,
): {ok: false; reason: string} | {ok: true; text: string} {
  const full = resolve(cwd, path);
  try {
    return {ok: true, text: readFileSync(full, 'utf8')};
  } catch (error) {
    return {
      ok: false,
      reason: `${flag} ${full} could not be read, so nothing was filed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

export type ThreadRecordOutcome =
  | {
      id: string;
      kind: 'filed';
      labels: string[];
      record: RecordKind;
      /** The session bead filed or re-indexed by this command, else null. */
      repair: Extract<SessionBeadRepair, {kind: 'repaired'}> | null;
      /** The request it is for (its `to:` label), or null when not linked. */
      request: {id: string; title: string} | null;
      /** The session bead it belongs to, by its `sid:` label (never a parent). */
      sessionBead: string;
      title: string;
      /** Why it is not linked to a request, in words; null when it is. */
      unlinkedWhy: string | null;
    }
  | {agentId: string; kind: 'subagent'}
  | {checkoutPath: string; kind: 'checkoutMissing'}
  | {kind: 'disabled'; reason: string}
  | {kind: 'failed'; reason: string}
  | {kind: 'invalid'; reason: string}
  | {kind: 'noSession'; reason: string};

/** The decision half of `thread fyi` / `thread reply`: one bead, prints nothing. */
export async function fileRecord(
  options: ThreadRecordOptions,
): Promise<ThreadRecordOutcome> {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  if (options.agentId != null && options.agentId !== '') {
    return {agentId: options.agentId, kind: 'subagent'};
  }
  const problem = flagProblem(options);
  if (problem != null) return {kind: 'invalid', reason: problem};

  // F1b: the answer or the detail from a file. A read that fails files
  // nothing; an empty file is refused, never filed as an empty record.
  let input: RecordInput = options;
  if (options.kind === 'reply' && options.answerFile != null) {
    const read = readTextFile('--answer-file', options.answerFile, cwd);
    if (!read.ok) return {kind: 'failed', reason: read.reason};
    if (read.text.trim() === '') {
      return {
        kind: 'invalid',
        reason: `--answer-file ${resolve(cwd, options.answerFile)} is empty: put the answer in it`,
      };
    }
    input = {...input, answer: read.text};
  }
  let fileDetail: null | string = null;
  if (options.kind === 'fyi' && options.contextFile != null) {
    const read = readTextFile('--context-file', options.contextFile, cwd);
    if (!read.ok) return {kind: 'failed', reason: read.reason};
    if (read.text.trim() === '') {
      return {
        kind: 'invalid',
        reason: `--context-file ${resolve(cwd, options.contextFile)} is empty: put the detail in it, or drop the flag`,
      };
    }
    fileDetail = read.text.trim();
  }
  const checked = validateRecord(input);
  if (!checked.ok) return {kind: 'invalid', reason: checked.reason};
  // The detail file is kept as written (trimmed), like a reply's answer.
  const valid =
    fileDetail == null ? checked : {...checked, description: fileDetail};

  const session = sessionIdFrom(options.sessionId, env);
  if (!session.ok) return {kind: 'noSession', reason: session.reason};
  const knob = await sessionBeadsKnob(cwd, env);
  if (!knob.ok) return {kind: 'disabled', reason: knob.reason};
  let resolution = resolveSession({env, sessionId: session.id});
  let repair: Extract<SessionBeadRepair, {kind: 'repaired'}> | null = null;
  if (resolution.kind === 'none') {
    const attempted = await repairMissingSessionBead({
      by: commandOf(options.kind),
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

  // The request it is for, chosen exactly as `thread ask` chooses: --to
  // (looked up in the session's DB, then the current directory's), else the
  // session's only in-progress request, else none. A lookup that FAILED stops
  // here: "not there" is a claim it could not make. --no-to (F3): none, and
  // nothing is looked up.
  let request: {id: string; title: string} | null = null;
  let unlinkedWhy: string | null = null;
  const to = options.to?.trim() ?? '';
  if (options.noTo === true) {
    unlinkedWhy = '--no-to';
  } else if (to !== '') {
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
        reason: `could not list this session's requests to choose the one this record is for (pass --to <id> to skip the lookup): ${describeBrFailed(listed)}`,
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

  const labels = [
    options.kind === 'fyi' ? FYI_LABEL : REPLY_LABEL,
    sidLabel(session.id),
  ];
  if (request != null) {
    const link = toLabelFor(request.id);
    if (link.ok) {
      labels.push(link.label);
    } else {
      unlinkedWhy = `the link to ${request.id} could not be written: ${link.reason}`;
      request = null;
    }
  }

  // R1: no parent. The session is the `sid:` label, the request the `to:`.
  const created = brCreate(target, {
    description: valid.description,
    labels,
    priority: RECORD_PRIORITY,
    title: valid.title,
    type: RECORD_BEAD_TYPE,
  });
  if (created.kind === 'failed') {
    return {
      kind: 'failed',
      reason: `br create failed, nothing was filed: ${describeBrFailed(created)}`,
    };
  }
  return {
    id: created.id,
    kind: 'filed',
    labels,
    record: options.kind,
    repair,
    request,
    sessionBead: resolution.bead.id,
    title: valid.title,
    unlinkedWhy,
  };
}

/** The lines a record outcome prints, and its exit code. */
export function describeRecordOutcome(
  command: string,
  outcome: ThreadRecordOutcome,
): {exitCode: 0 | 1 | 2; lines: string[]} {
  switch (outcome.kind) {
    case 'filed':
      return {
        exitCode: 0,
        lines: [
          `${outcome.record} ${outcome.id} · for session ${outcome.sessionBead} (${outcome.request == null ? `not linked to a request: ${outcome.unlinkedWhy ?? 'none named'}` : `for ${outcome.request.id}: ${outcome.request.title}`})`,
        ],
      };
    case 'invalid':
      return {exitCode: 2, lines: [`${command}: refused — ${outcome.reason}`]};
    case 'checkoutMissing':
      return {
        exitCode: 1,
        lines: [
          `${command}: refused — this session's beads live in ${outcome.checkoutPath}, which no longer exists (or no longer holds a beads database).`,
        ],
      };
    case 'subagent':
      return {
        exitCode: 1,
        lines: [
          `${command}: refused — this is a subagent (agent_id=${outcome.agentId}); records for Justin belong to the session that dispatched it. Report it to that session instead.`,
        ],
      };
    case 'disabled':
    case 'failed':
    case 'noSession':
      return {exitCode: 1, lines: [`${command}: ${outcome.reason}`]};
  }
}

/** `thread fyi` / `thread reply`: validate, file, print, return the exit code. */
export async function runThreadRecord(
  options: ThreadRecordOptions,
): Promise<number> {
  const command = commandOf(options.kind);
  const outcome = await fileRecord(options);
  if (outcome.kind === 'filed' && outcome.repair != null) {
    console.error(outcome.repair.line);
  }
  const {exitCode, lines} = describeRecordOutcome(command, outcome);
  const write = exitCode === 0 ? console.log : console.error;
  for (const line of lines) write(line);
  return exitCode;
}
