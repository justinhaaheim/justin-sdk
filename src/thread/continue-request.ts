/**
 * `thread continue-request` (home-base-qzftf.42.1; design sections 3 and 5 of
 * home-base-qzftf.42): after Justin submits answers in the Triage app, write
 * a request that the continue-on-answers mod, loaded in that session's tab,
 * turns into a turn of the session with an automated message saying what he
 * answered (continue-message.ts).
 *
 * It refuses, writing nothing, when the switch
 * componentConfig.thread.continueOnAnswers is not on in the USER config, when
 * the session's mod heartbeat is missing or older than HEARTBEAT_MAX_AGE_MS,
 * when the session's questions cannot be read (B5: unknown is never "nothing
 * blocking", critical rule 7), and when a named question is not a question of
 * the session closed as answered. A still-open blocking question does NOT
 * refuse (Q581, default a): the message lists it and tells the session not to
 * go past it.
 *
 * The blocking rule, B1 to B4, is written once here (`blockingOf`).
 *
 * The request is `<threads state dir>/continue-requests/<session id>.json`,
 * written atomically (a temp file in the same folder, then a rename), and
 * expires REQUEST_TTL_MS after it was written. The mod claims it by renaming
 * it; the app (dispatch 2) cancels it by renaming it to `.cancelled.json`;
 * whichever rename succeeds wins.
 */

import type {EnvLike} from './paths';
import type {TreeIssue} from './session-tree';

import {mkdirSync, readFileSync, renameSync, rmSync, writeFileSync} from 'fs';
import {join} from 'path';

import {answerFrom, isAnswered} from './answer-store';
import {
  ARCHIVED_LABEL,
  ARCHIVED_PREFIX,
  type AskForm,
  DEFAULT_JUDGED_LABEL,
  DEFAULT_WAITS_LABEL,
  parseAsk,
  RISKY_DEFAULT_LABEL,
} from './ask-format';
import {buildContinueMessage, type ListedQuestion} from './continue-message';
import {probeErrorMessage, threadsStateDir} from './paths';
import {parseShortId, questionIdOf, shortIdText} from './question-ids';

export const CONTINUE_REQUEST_VERSION = 1;

/** How long a request may wait for the mod before it is stale (2 minutes). */
export const REQUEST_TTL_MS = 2 * 60_000;

/** A heartbeat older than this means the mod is not running in that tab (3 minutes). */
export const HEARTBEAT_MAX_AGE_MS = 3 * 60_000;

/** The refusal when the heartbeat is missing or old. */
export const NO_MOD_REASON =
  "the session's tab has not loaded the Continue mod; start it again";

/** A session id is a file name here: letters, digits, `-` and `_` only. */
const SESSION_ID_SHAPE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/u;

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

export function continueRequestsDir(env: EnvLike): string {
  return join(threadsStateDir(env), 'continue-requests');
}

export function continueRequestPath(env: EnvLike, sessionId: string): string {
  return join(continueRequestsDir(env), `${sessionId}.json`);
}

export function continueHeartbeatPath(env: EnvLike, sessionId: string): string {
  return join(continueRequestsDir(env), 'mod', `${sessionId}.json`);
}

// ---------------------------------------------------------------------------
// The blocking rule (design section 3), written once
// ---------------------------------------------------------------------------

/** One question of the session as this command reads it. */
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
 * Whether a question holds the session back (section 3), and by which rule.
 * Null: not blocking. Only open questions and those archived without an
 * answer can block; an answered or otherwise closed question never does.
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

// ---------------------------------------------------------------------------
// Reading the session's questions
// ---------------------------------------------------------------------------

/** The session's questions, or why they cannot be known (B5). */
export type ChainRead =
  | {kind: 'read'; questions: ChainQuestion[]}
  | {kind: 'unreadable'; reason: string};

/** One question bead as a ChainQuestion. */
export function chainQuestionOf(issue: TreeIssue): ChainQuestion {
  const idRead = questionIdOf(issue.labels);
  const parsed = parseAsk(issue.description);
  const answered = isAnswered({
    closeReason: issue.closeReason,
    closedAt: issue.closedAt,
    id: issue.id,
    issueType: issue.issueType,
    labels: issue.labels,
    status: issue.status,
  });
  const archived =
    issue.labels.includes(ARCHIVED_LABEL) ||
    (issue.closeReason ?? '').startsWith(ARCHIVED_PREFIX);
  const state: ChainQuestion['state'] =
    issue.status !== 'closed'
      ? 'open'
      : answered
        ? 'answered'
        : archived
          ? 'archivedUnanswered'
          : 'closedOther';
  return {
    answer: answered ? answerFrom(issue.closeReason) : null,
    beadId: issue.id,
    defaultKind: parsed.ok ? parsed.ask.default.kind : null,
    form: parsed.ok ? parsed.ask.form : null,
    id: idRead.kind === 'one' ? shortIdText(idRead.number) : issue.id,
    labels: issue.labels,
    priority: issue.priority,
    state,
    title: issue.title,
  };
}

/**
 * The real read: the inbox, once, for this one session (readInbox with
 * `sessionIds`, no pane lookup, so no cmux call). Every way the questions may
 * be incomplete is B5.
 */
export async function readSessionQuestions(input: {
  cwd: string;
  env: EnvLike;
  now: Date;
  sessionId: string;
}): Promise<ChainRead> {
  const {readInbox} = await import('./session-inbox');
  const read = await readInbox({
    beforeRestart: null,
    chainNamer: null,
    cwd: input.cwd,
    days: 3650,
    env: input.env,
    now: input.now,
    repo: null,
    sessionIds: new Set([input.sessionId.toLowerCase()]),
  });
  if (read.kind === 'failed') {
    return {
      kind: 'unreadable',
      reason: `the inbox could not be read: ${read.reason}`,
    };
  }
  const row = read.read.rows.find(
    (candidate) =>
      candidate.sessionId.toLowerCase() === input.sessionId.toLowerCase(),
  );
  if (row == null) {
    return {
      kind: 'unreadable',
      reason: `session ${input.sessionId} is not in the sessions index, so its questions are not known`,
    };
  }
  if (row.loaded == null) {
    return {
      kind: 'unreadable',
      reason: `the questions of session ${input.sessionId} were not loaded${row.unreadable == null ? '' : `: ${row.unreadable}`}`,
    };
  }
  const {model} = row.loaded;
  if (model.exportBehind != null) {
    return {
      kind: 'unreadable',
      reason: `the beads export of session ${input.sessionId} is behind its database, so its questions are not known`,
    };
  }
  if (model.beads.problems.length > 0) {
    return {
      kind: 'unreadable',
      reason: `a beads export of session ${input.sessionId} could not be read: ${model.beads.problems.join('; ')}`,
    };
  }
  if (model.beads.session == null) {
    return {
      kind: 'unreadable',
      reason: `the session bead of session ${input.sessionId} was not found${model.beads.sessionMissing == null ? '' : `: ${model.beads.sessionMissing}`}`,
    };
  }
  const incomplete = row.card.questionsIncomplete ?? null;
  if (incomplete != null) {
    return {
      kind: 'unreadable',
      reason: `the questions of session ${input.sessionId} may be incomplete: ${incomplete}`,
    };
  }
  return {kind: 'read', questions: model.beads.questions.map(chainQuestionOf)};
}

// ---------------------------------------------------------------------------
// The heartbeat
// ---------------------------------------------------------------------------

export type HeartbeatRead =
  | {at: string; kind: 'fresh'}
  | {kind: 'refused'; reason: string};

/** Whether the mod's heartbeat for this session is fresh, from the file's text. */
export function judgeHeartbeat(input: {
  now: Date;
  path: string;
  sessionId: string;
  text: null | string;
}): HeartbeatRead {
  if (input.text == null) {
    return {
      kind: 'refused',
      reason: `${NO_MOD_REASON} (no heartbeat at ${input.path})`,
    };
  }
  let value: unknown;
  try {
    value = JSON.parse(input.text);
  } catch (error) {
    return {
      kind: 'refused',
      reason: `the heartbeat ${input.path} is not JSON (${probeErrorMessage(error)}), so whether the Continue mod runs in that tab is not known`,
    };
  }
  const record =
    value != null && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  const at = typeof record?.at === 'string' ? record.at : null;
  const ms = at == null ? Number.NaN : Date.parse(at);
  if (
    record?.version !== CONTINUE_REQUEST_VERSION ||
    record.sessionId !== input.sessionId ||
    at == null ||
    Number.isNaN(ms)
  ) {
    return {
      kind: 'refused',
      reason: `the heartbeat ${input.path} is not one the Continue mod writes for this session, so whether the mod runs in that tab is not known`,
    };
  }
  const age = input.now.getTime() - ms;
  if (age > HEARTBEAT_MAX_AGE_MS) {
    return {
      kind: 'refused',
      reason: `${NO_MOD_REASON} (its last heartbeat was at ${at}, more than ${HEARTBEAT_MAX_AGE_MS / 60_000} minutes ago)`,
    };
  }
  if (age < -60_000) {
    return {
      kind: 'refused',
      reason: `the heartbeat ${input.path} is dated in the future (${at}), so whether the Continue mod runs in that tab is not known`,
    };
  }
  return {at, kind: 'fresh'};
}

// ---------------------------------------------------------------------------
// The command
// ---------------------------------------------------------------------------

/** The request file the mod reads. */
export interface ContinueRequestFile {
  by: 'triage-app';
  expiresAt: string;
  questionIds: string[];
  requestedAt: string;
  sessionId: string;
  text: string;
  version: typeof CONTINUE_REQUEST_VERSION;
}

export interface ContinueRequestResult {
  /** Each still-blocking question with its rule, for the caller to show. */
  blocking: (ListedQuestion & Blocking)[];
  outcome: 'dryRun' | 'failed' | 'refused' | 'written';
  path: null | string;
  reason: null | string;
  /** The file's content (dryRun and written), else null. */
  request: ContinueRequestFile | null;
  text: null | string;
  version: typeof CONTINUE_REQUEST_VERSION;
}

export interface ContinueRequestOptions {
  answered: readonly string[];
  cwd: string;
  dryRun: boolean;
  env: EnvLike;
  now: Date;
  /** The seam: absent is readSessionQuestions. */
  readQuestions?: typeof readSessionQuestions;
  sessionId: null | string;
}

function refused(
  reason: string,
  path: null | string = null,
): ContinueRequestResult {
  return {
    blocking: [],
    outcome: 'refused',
    path,
    reason,
    request: null,
    text: null,
    version: CONTINUE_REQUEST_VERSION,
  };
}

function readTextOrNull(path: string): {text: null | string} | {error: string} {
  try {
    return {text: readFileSync(path, 'utf8')};
  } catch (error) {
    if (
      error != null &&
      typeof error === 'object' &&
      'code' in error &&
      (error as {code: unknown}).code === 'ENOENT'
    ) {
      return {text: null};
    }
    return {error: probeErrorMessage(error)};
  }
}

/** The named question among the session's, or why it is not one. */
function findNamed(
  name: string,
  questions: readonly ChainQuestion[],
): {question: ChainQuestion} | {reason: string} {
  const short = parseShortId(name);
  if (short?.kind === 'listPosition') {
    return {
      reason: `${short.text} could be a place in a list, not a question id; name the question by its id (above Q99) or bead id`,
    };
  }
  const matches =
    short?.kind === 'id'
      ? questions.filter((question) => {
          const read = questionIdOf(question.labels);
          return read.kind === 'one' && read.number === short.number;
        })
      : questions.filter((question) => question.beadId === name.trim());
  const [only] = matches;
  if (only == null) {
    return {reason: `${name} is not a question of this session`};
  }
  if (matches.length > 1) {
    return {
      reason: `${name} names ${matches.length} questions of this session (${matches.map((question) => question.beadId).join(', ')})`,
    };
  }
  return {question: only};
}

function listed(question: ChainQuestion): ListedQuestion {
  return {id: question.id, priority: question.priority, title: question.title};
}

/** Decide, and write unless refused or a dry run. Never throws for a refusal. */
export async function continueRequest(
  options: ContinueRequestOptions,
): Promise<ContinueRequestResult> {
  const {env, now} = options;
  const sessionId = options.sessionId?.trim() ?? '';
  if (sessionId === '') {
    return refused('no session was named: pass --session <session id>');
  }
  if (!SESSION_ID_SHAPE.test(sessionId)) {
    return refused(
      `${JSON.stringify(sessionId)} is not a session id (letters, digits, - and _ only)`,
    );
  }
  if (options.answered.length === 0) {
    return refused(
      'no answered question was named: pass --answered <Q id or bead id>',
    );
  }
  const path = continueRequestPath(env, sessionId);

  // The switch, from the user config only; anything else is off (fail closed).
  const {resolveThreadConfig} = await import('./config');
  const config = resolveThreadConfig({cwd: options.cwd, env});
  if (!config.continueOnAnswers.enabled) {
    const problems =
      config.problems.length > 0
        ? ` Config problems: ${config.problems.join(' ')}`
        : '';
    return refused(
      `componentConfig.thread.continueOnAnswers is off (decided by the ${config.continueOnAnswers.enabledSource} config; only true in the user config turns it on).${problems}`,
      path,
    );
  }

  // The mod's heartbeat: without it nothing would read the request.
  const heartbeatPath = continueHeartbeatPath(env, sessionId);
  const heartbeatText = readTextOrNull(heartbeatPath);
  if ('error' in heartbeatText) {
    return refused(
      `the heartbeat ${heartbeatPath} could not be read (${heartbeatText.error}), so whether the Continue mod runs in that tab is not known`,
      path,
    );
  }
  const heartbeat = judgeHeartbeat({
    now,
    path: heartbeatPath,
    sessionId,
    text: heartbeatText.text,
  });
  if (heartbeat.kind === 'refused') return refused(heartbeat.reason, path);

  // The session's questions, read once (B5 when they cannot be known).
  const read = await (options.readQuestions ?? readSessionQuestions)({
    cwd: options.cwd,
    env,
    now,
    sessionId,
  });
  if (read.kind === 'unreadable') return refused(read.reason, path);

  const answered: ChainQuestion[] = [];
  for (const name of options.answered) {
    const found = findNamed(name, read.questions);
    if ('reason' in found) return refused(found.reason, path);
    const {question} = found;
    if (question.state !== 'answered' || question.answer == null) {
      return refused(
        `${question.id} (${question.beadId}) is not closed as answered, so it is not his answer to send`,
        path,
      );
    }
    if (!answered.some((entry) => entry.beadId === question.beadId)) {
      answered.push(question);
    }
  }

  const blocking: (ListedQuestion & Blocking)[] = [];
  const otherOpen: ListedQuestion[] = [];
  for (const question of read.questions) {
    const verdict = blockingOf(question);
    if (verdict != null) {
      blocking.push({...listed(question), ...verdict});
    } else if (question.state === 'open') {
      otherOpen.push(listed(question));
    }
  }

  const text = buildContinueMessage({
    answered: answered.map((question) => ({
      answer: question.answer ?? '',
      id: question.id,
      title: question.title,
    })),
    otherOpen,
    stillBlocking: blocking.map(({id, priority, title}) => ({
      id,
      priority,
      title,
    })),
  });
  const request: ContinueRequestFile = {
    by: 'triage-app',
    expiresAt: new Date(now.getTime() + REQUEST_TTL_MS).toISOString(),
    questionIds: answered.map((question) => question.id),
    requestedAt: now.toISOString(),
    sessionId,
    text,
    version: CONTINUE_REQUEST_VERSION,
  };
  const result: ContinueRequestResult = {
    blocking,
    outcome: options.dryRun ? 'dryRun' : 'written',
    path,
    reason: null,
    request,
    text,
    version: CONTINUE_REQUEST_VERSION,
  };
  if (options.dryRun) return result;

  // Atomic: a temp file in the same folder, then a rename over the name.
  const temp = `${path}.${process.pid}.${now.getTime()}.tmp`;
  try {
    mkdirSync(continueRequestsDir(env), {recursive: true});
    writeFileSync(temp, `${JSON.stringify(request, null, 2)}\n`, {
      flag: 'wx',
    });
    renameSync(temp, path);
  } catch (error) {
    rmSync(temp, {force: true});
    return {
      ...result,
      outcome: 'failed',
      reason: `the request could not be written to ${path}: ${probeErrorMessage(error)}`,
      request: null,
    };
  }
  return result;
}

/** Exit codes: 0 written or dry run · 1 failed to write · 2 refused. */
export function continueRequestExitCode(result: ContinueRequestResult): number {
  if (result.outcome === 'refused') return 2;
  if (result.outcome === 'failed') return 1;
  return 0;
}

/** The CLI half: prints the result, returns the exit code. */
export async function runContinueRequest(
  options: ContinueRequestOptions & {json: boolean},
): Promise<number> {
  const result = await continueRequest(options);
  const {writeStdout} = await import('../write-stdout');
  if (options.json) {
    await writeStdout(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    const lines = [
      `outcome: ${result.outcome}`,
      ...(result.reason == null ? [] : [`reason:  ${result.reason}`]),
      ...(result.path == null ? [] : [`path:    ${result.path}`]),
      ...(result.text == null ? [] : ['', result.text]),
    ];
    await writeStdout(`${lines.join('\n')}\n`);
  }
  return continueRequestExitCode(result);
}
